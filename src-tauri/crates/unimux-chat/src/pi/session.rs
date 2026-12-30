//! One Pi thread: its `pi --mode rpc` process and the adapter the actor drives.
//!
//! The answer to a prompt or a steered message is handled where the events are read, in their order: `send` never waits for
//! it (an extension command of the user may run for minutes before Pi answers). The process ends when its stdin closes; it
//! gets [`EXIT_GRACE`] for that, then what is left of its tree is killed.

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use futures::future::BoxFuture;
use parking_lot::Mutex;
use serde_json::{Value, json};
use tokio::io::AsyncWriteExt;
use tokio::process::{ChildStdin, ChildStdout};
use tokio::sync::{Notify, mpsc, oneshot};
use unimux_exec::{ChildHandle, LineReader, MAX_LINE, PipedOptions, spawn_piped};
use unimux_providers::flavor::{AgentLaunch, agent_argv};
use unimux_providers::{ProviderDescriptor, ProviderId};

use super::map::{PiCommand, PiMapper, command_value, failure, message_parts, model_name, summary_told, thinking_levels};
use crate::adapter::{
    AdapterCaps, ApprovalDecision, ChatError, ChatErrorCode, EventSink, McpGrant, PermissionLevel, ProviderAdapter, SendMode,
    SessionSpec, SessionStarted, UserInput, piped_start,
};
use crate::aside::{Listener, as_message, stopped, until_stopped};
use crate::event::{ContextUse, NoticeLevel, SessionEndReason, ThreadEvent, TurnStatus};
use crate::factory::AdapterContext;
use crate::handoff::packet_of;
use crate::hosts::{HostKey, HostPools, env_hash};
use crate::ids::{RequestId, ThreadId, TurnId};
use crate::models::{Unheard, own_effort, with_groups};
use crate::notices;
use crate::redact::redact;
use crate::service::MIN_SECRET_CHARS;
use crate::store::{ChatDirs, has_output};
use crate::thread::{ModelChoice, ModelInfo};

/// How long the process may take to end once its stdin is closed.
const EXIT_GRACE: Duration = Duration::from_secs(2);
/// How long the last lines of stderr may take after stdout ended.
const STDERR_WAIT: Duration = Duration::from_millis(50);
const CALL_TIMEOUT: Duration = Duration::from_secs(30);
/// How long an interrupt waits for Pi to take the prompt (an `abort` before that stops nothing), and then for the run to
/// end. After it the actor stops the session.
const ACCEPT_WAIT: Duration = Duration::from_secs(5);
const ABORT_WAIT: Duration = Duration::from_secs(10);
/// How long a stop waits for each of its steps; the app's exit gives all sessions 800 ms.
const STOP_WAIT: Duration = Duration::from_millis(300);
/// How long the end of a summary may take after its stop. Pi names no command for that, so after it the session stops.
const COMPACT_STOP_WAIT: Duration = Duration::from_secs(1);
/// What a process for a side question gets besides `--mode rpc`: it saves nothing, runs nothing, and leaves out what the user
/// added to Pi. The text of the chat comes with the question.
const ASIDE_ARGS: [&str; 3] = ["--no-session", "--no-tools", "--no-extensions"];
/// How much of stderr an error message carries, from its end.
const ERROR_TAIL_CHARS: usize = 400;

/// Requests of an extension that expect no answer.
const UI_WITHOUT_ANSWER: &[&str] = &["notify", "setStatus", "setWidget", "setTitle", "set_editor_text"];

/// The models a Pi thread can pick, from a process that runs now, at best one with the env of the hash `env`; empty without
/// one. The flag tells whether it has that env.
pub async fn models(pools: &HostPools, provider: &str, env: u64) -> (Vec<ModelInfo>, bool) {
    let same = pools.pi.find(provider, |process: &Process| process.open() && process.env_hash == env);
    match same.or_else(|| pools.pi.find(provider, Process::open)) {
        Some(process) => (process.models().await.unwrap_or_default(), process.env_hash == env),
        None => (Vec::new(), false),
    }
}

/// The models a process started only to tell them lists; it ends with the answer.
pub(crate) async fn models_of_new(
    descriptor: &ProviderDescriptor,
    provider: &ProviderId,
    binary: PathBuf,
    base_env: Vec<(String, String)>,
    env: Vec<(String, String)>,
    args: &[String],
    cwd: &Path,
) -> Result<Vec<ModelInfo>, ChatError> {
    let spec = SessionSpec {
        thread: ThreadId::new(),
        provider: provider.clone(),
        binary,
        cwd: cwd.to_path_buf(),
        project_root: cwd.to_path_buf(),
        extra_roots: Vec::new(),
        skill_files: Vec::new(),
        model: None,
        effort: None,
        effort_due: false,
        permission: PermissionLevel::Ask,
        is_level_new: false,
        resume: None,
        fork: false,
        instructions: None,
        mcp: McpGrant::default(),
        base_env,
        env,
        agents_json: None,
        strict_mcp: false,
    };
    let sink: Arc<dyn EventSink> = Arc::new(Unheard);
    // Pi saves no session without a message.
    let live = Live(Process::spawn(descriptor, &spec, args, &sink)?);
    let state = live.0.call(PiCommand::GetState, CALL_TIMEOUT).await?;
    live.0.note_defaults(&state);
    live.0.models().await
}

/// Who waits for the answer to a command.
enum Waiting {
    Call(oneshot::Sender<Result<Value, String>>),
    /// The prompt of a turn.
    Prompt,
    /// A steered message, with the prompt it becomes when the turn has ended meanwhile.
    Steer(Value),
    /// The message Pi keeps for a turn that will not come: taken back to start one.
    Late(Value),
    /// What Pi had not read when the user stopped it.
    Unread,
    /// The summary the user asked for.
    Compact,
    /// How full the conversation is.
    Stats,
}

/// A steered message that Pi has not read yet.
struct Steered {
    input: UserInput,
    /// Its text as Pi has it.
    text: String,
    /// Pi will not read it any more.
    is_back: bool,
}

/// The prompt whose run has not ended.
struct Prompt {
    id: String,
    /// Pi has started its run or put it in the queue.
    accepted: bool,
}

struct State {
    mapper: PiMapper,
    prompt: Option<Prompt>,
    waiting: HashMap<String, Waiting>,
    /// The oldest first.
    unread: VecDeque<Steered>,
    /// The tokens the model takes, as Pi said last.
    window: Option<u64>,
    /// What Pi reckons is left after its last summary. It counts again only with the next answer.
    left: Option<u64>,
    /// Pi answered something or summed up since it started: what was known of the conversation before is old.
    has_moved: bool,
    next_id: u64,
    /// Our end is closed: the process is about to end and says nothing more.
    closing: bool,
    /// The process has ended.
    closed: bool,
}

impl State {
    fn busy(&self) -> bool {
        self.prompt.is_some() || self.mapper.running()
    }

    /// The summary the user asked for is not done.
    fn compacting(&self) -> bool {
        self.waiting.values().any(|waiting| matches!(waiting, Waiting::Compact))
    }

    /// Pi read the message `text` of the user.
    fn read(&mut self, text: &str) {
        if let Some(at) = self.unread.iter().position(|steered| !steered.is_back && steered.text == text) {
            self.unread.remove(at);
        }
    }

    /// Pi gave the message `text` back.
    fn give_back(&mut self, text: &str) {
        if let Some(steered) = self.unread.iter_mut().find(|steered| !steered.is_back && steered.text == text) {
            steered.is_back = true;
        }
    }
}

struct Process {
    thread: ThreadId,
    sink: Arc<dyn EventSink>,
    argv: Vec<String>,
    secrets: Vec<String>,
    /// The writer of stdin; closed with `None`.
    out: Mutex<Option<mpsc::UnboundedSender<String>>>,
    child: Mutex<ChildHandle>,
    /// What the reader of stdout holds.
    line_bytes: Arc<AtomicUsize>,
    state: Mutex<State>,
    /// The state changed.
    changed: Notify,
    close: Notify,
    /// The model Pi picked by itself.
    default_model: OnceLock<String>,
    /// The thinking level it has by itself.
    default_level: OnceLock<String>,
    /// The model a new session began with and its level, which Pi fits to a model the user chose.
    first_level: OnceLock<(String, String)>,
    /// [`env_hash`] of the env it runs with.
    env_hash: u64,
    /// Why Pi did not take the last level.
    refused_level: Mutex<Option<String>>,
}

impl Process {
    /// Starts the process of `spec`; must run inside a tokio runtime.
    fn spawn(
        descriptor: &ProviderDescriptor,
        spec: &SessionSpec,
        extra: &[String],
        sink: &Arc<dyn EventSink>,
    ) -> Result<Arc<Process>, ChatError> {
        let failed = |message: String| ChatError::new(ChatErrorCode::Failed, message);
        let launch = AgentLaunch { cwd: &spec.cwd, model: None, resume: None, extra };
        let argv = agent_argv(descriptor, &launch).ok_or_else(|| failed("Pi has no Agent mode".into()))?;
        let (program, extra_env) = piped_start(&spec.binary, &argv[1..], &spec.base_env, &spec.env)
            .ok_or_else(|| failed(format!("{} cannot be started with its arguments", spec.binary.display())))?;
        let options = PipedOptions { cwd: Some(spec.cwd.clone()), extra_env, ..PipedOptions::default() };
        let (stdin, stdout, child) = spawn_piped(&program, &options).map_err(|e| failed(e.to_string()))?.split();
        let secrets = spec.env.iter().map(|(_, v)| v.clone()).filter(|v| v.chars().count() >= MIN_SECRET_CHARS).collect();
        let (out, lines) = mpsc::unbounded_channel();
        let state = State {
            mapper: PiMapper::new(spec.cwd.clone()),
            prompt: None,
            waiting: HashMap::new(),
            unread: VecDeque::new(),
            window: None,
            left: None,
            has_moved: false,
            next_id: 1,
            closing: false,
            closed: false,
        };
        let process = Arc::new(Process {
            thread: spec.thread.clone(),
            sink: sink.clone(),
            argv,
            secrets,
            out: Mutex::new(Some(out)),
            child: Mutex::new(child),
            line_bytes: Arc::default(),
            state: Mutex::new(state),
            changed: Notify::new(),
            close: Notify::new(),
            default_model: OnceLock::new(),
            default_level: OnceLock::new(),
            first_level: OnceLock::new(),
            env_hash: env_hash(&spec.env),
            refused_level: Mutex::default(),
        });
        tokio::spawn(write_lines(stdin, lines));
        tokio::spawn(process.clone().run(stdout));
        Ok(process)
    }

    /// Reads the process until it ends, by itself or because we closed our end.
    async fn run(self: Arc<Process>, stdout: ChildStdout) {
        let mut lines = LineReader::with_gauge(stdout, MAX_LINE, self.line_bytes.clone());
        tokio::select! {
            () = self.read(&mut lines) => tokio::time::sleep(STDERR_WAIT).await,
            () = self.close.notified() => {
                let _ = tokio::time::timeout(EXIT_GRACE, self.read(&mut lines)).await;
            }
        }
        self.child.lock().kill_tree();
        let mut state = self.state.lock();
        state.closed = true;
        let compacts = state.compacting();
        state.waiting.clear();
        if !state.closing {
            let reason = if state.busy() || compacts { SessionEndReason::Crashed } else { SessionEndReason::Exit };
            self.emit(ThreadEvent::SessionEnded { reason });
        }
        drop(state);
        self.changed.notify_waiters();
    }

    async fn read(&self, lines: &mut LineReader<ChildStdout>) {
        while let Some(Ok(line)) = lines.next_line().await {
            self.receive(&line, lines.skipped());
        }
    }

    fn emit(&self, event: ThreadEvent) {
        self.sink.emit(&self.thread, event);
    }

    /// `dropped`: how many lines were too long so far.
    fn receive(&self, line: &str, dropped: u64) {
        // Held while emitting: the events of two lines must not mix.
        let mut state = self.state.lock();
        state.mapper.count_dropped(dropped);
        let message = serde_json::from_str::<Value>(line).unwrap_or_default();
        match message["type"].as_str() {
            // Counted there.
            None => drop(state.mapper.on_line(line)),
            Some("response") => self.answered(&mut state, &message),
            Some("extension_ui_request") => {
                // Nobody can answer a dialog here; without an answer the extension would wait for ever.
                if !message["method"].as_str().is_some_and(|m| UI_WITHOUT_ANSWER.contains(&m)) {
                    self.write(&json!({ "type": "extension_ui_response", "id": message["id"], "cancelled": true }));
                }
            }
            Some(kind) => {
                if kind == "agent_settled" {
                    state.prompt = None;
                    // The run took all the others, except one whose answer is still to come.
                    if !state.waiting.values().any(|waiting| matches!(waiting, Waiting::Steer(_))) {
                        state.unread.retain(|steered| steered.is_back);
                    }
                }
                if kind == "message_start" && message["message"]["role"] == "user" {
                    let blocks = message["message"]["content"].as_array().into_iter().flatten();
                    state.read(&blocks.filter_map(|block| block["text"].as_str()).collect::<String>());
                }
                for event in state.mapper.on_event(&message) {
                    let found = state.mapper.take_found(&event);
                    self.sink.emit_with(&self.thread, event, found);
                }
                if kind == "compaction_end" && message["result"].is_object() {
                    (state.left, state.has_moved) = (message["result"]["estimatedTokensAfter"].as_u64(), true);
                }
                if kind == "agent_settled" {
                    state.has_moved = true;
                    self.ask_stats(&mut state);
                }
            }
        }
        drop(state);
        self.changed.notify_waiters();
    }

    fn answered(&self, state: &mut State, message: &Value) {
        let id = message["id"].as_str().unwrap_or("");
        let Some(waiting) = state.waiting.remove(id) else { return };
        let answer = if message["success"] == true {
            Ok(&message["data"])
        } else {
            Err(message["error"].as_str().unwrap_or("Pi refused the command").to_string())
        };
        // The turn is this prompt's own and nothing of it runs.
        let unstarted = state.prompt.as_ref().is_some_and(|p| p.id == id) && !state.mapper.running();
        match (waiting, answer) {
            (Waiting::Call(reply), answer) => {
                let _ = reply.send(answer.cloned());
            }
            // An extension took the message: no run comes, so no end of one either.
            (Waiting::Prompt, Ok(data)) if data["disposition"] == "handled" => {
                if unstarted {
                    self.end_turn(state, TurnStatus::Completed);
                }
            }
            (Waiting::Prompt, Ok(_)) => {
                if let Some(prompt) = state.prompt.as_mut().filter(|p| p.id == id) {
                    prompt.accepted = true;
                }
            }
            (Waiting::Prompt, Err(message)) if unstarted => self.end_turn(state, failure(&message)),
            (Waiting::Steer(prompt), Ok(_)) => {
                if !state.busy() {
                    self.request(state, command_value(PiCommand::ClearQueue), Waiting::Late(prompt));
                }
            }
            (Waiting::Compact, answer) => self.compacted(state, answer),
            // An error: a Pi that does not know the command, or one without a model.
            (Waiting::Stats, answer) => {
                if let Some(use_) = answer.ok().map(|data| &data["contextUsage"]).filter(|told| told.is_object()) {
                    state.window = use_["contextWindow"].as_u64().filter(|n| *n > 0);
                    let used = use_["tokens"].as_u64();
                    if used.is_some() {
                        state.left = None;
                    }
                    // A session that was summed up before it was opened again knows nothing yet: what the chat kept still holds.
                    if used.is_some() || state.has_moved {
                        self.context(state, used.or(state.left));
                    }
                }
            }
            // Empty: the run took it before it ended.
            (Waiting::Late(prompt), Ok(data)) => {
                if data["steering"].as_array().is_some_and(|s| !s.is_empty()) {
                    self.prompt(state, prompt);
                } else {
                    state.read(prompt["message"].as_str().unwrap_or_default());
                }
            }
            (Waiting::Unread, answer) => {
                let texts = answer.ok().and_then(|data| data["steering"].as_array()).into_iter().flatten();
                texts.filter_map(Value::as_str).for_each(|text| state.give_back(text));
            }
            // A command that cannot go into a turn, say: it starts the next one.
            (Waiting::Steer(prompt), Err(_)) => match state.busy() {
                true => state.give_back(prompt["message"].as_str().unwrap_or_default()),
                false => self.prompt(state, prompt),
            },
            (Waiting::Prompt | Waiting::Late(_), Err(message)) => {
                self.emit(ThreadEvent::Notice { level: NoticeLevel::Error, key: message, params: Default::default() });
            }
        }
    }

    /// The summary the user asked for is there, or `Err` says why not.
    fn compacted(&self, state: &mut State, answer: Result<&Value, String>) {
        state.mapper.is_asked_to_compact = false;
        let status = match answer {
            Ok(result) => {
                self.emit(summary_told(result));
                // Pi counts again only with the next answer.
                match result["estimatedTokensAfter"].as_u64().filter(|_| state.window.is_some()) {
                    Some(after) => self.context(state, Some(after)),
                    None => self.ask_stats(state),
                }
                TurnStatus::Completed
            }
            Err(why) if why.to_lowercase().contains("cancel") || why.to_lowercase().contains("abort") => TurnStatus::Interrupted,
            Err(why) => failure(&why),
        };
        self.emit(ThreadEvent::TurnEnded { turn_id: TurnId(String::new()), status, duration_ms: 0 });
    }

    /// Tells how full the conversation is; without `used` nobody knows until the next answer.
    fn context(&self, state: &State, used: Option<u64>) {
        let context = used.zip(state.window).map(|(used, window)| ContextUse { used, window, compact_at: None });
        self.emit(ThreadEvent::Context { context });
    }

    fn ask_stats(&self, state: &mut State) {
        self.request(state, command_value(PiCommand::GetSessionStats), Waiting::Stats);
    }

    /// Asks for a summary. How it went comes with the answer, in [`Self::compacted`].
    fn compact(&self) -> Result<(), ChatError> {
        let mut state = self.state.lock();
        if state.closing || state.closed {
            return Err(ended(""));
        }
        state.mapper.is_asked_to_compact = true;
        self.request(&mut state, command_value(PiCommand::Compact), Waiting::Compact);
        Ok(())
    }

    /// Ends the turn of a prompt that started no run.
    fn end_turn(&self, state: &mut State, status: TurnStatus) {
        state.prompt = None;
        self.emit(ThreadEvent::TurnEnded { turn_id: TurnId(String::new()), status, duration_ms: 0 });
    }

    fn write(&self, message: &Value) {
        if let Some(out) = self.out.lock().as_ref() {
            let _ = out.send(message.to_string());
        }
    }

    /// Sends `command` under an id of its own.
    fn request(&self, state: &mut State, mut command: Value, waiting: Waiting) -> String {
        let id = state.next_id.to_string();
        state.next_id += 1;
        command["id"] = id.as_str().into();
        state.waiting.insert(id.clone(), waiting);
        self.write(&command);
        id
    }

    fn prompt(&self, state: &mut State, mut message: Value) {
        if state.busy() {
            // Pi refuses a second prompt that does not say what to do with the first.
            message["streamingBehavior"] = "followUp".into();
        }
        let id = self.request(state, message, Waiting::Prompt);
        state.prompt = Some(Prompt { id, accepted: false });
    }

    fn deliver(&self, input: &UserInput, mode: SendMode) -> Result<(), ChatError> {
        let (text, images) = message_parts(input)?;
        let with_images = |command: PiCommand| {
            let mut message = command_value(command);
            if !images.is_empty() {
                message["images"] = images.clone().into();
            }
            message
        };
        let mut state = self.state.lock();
        if state.closing || state.closed {
            return Err(ended(""));
        }
        let prompt = with_images(PiCommand::Prompt(text.clone()));
        if mode == SendMode::Steer && state.busy() {
            state.unread.push_back(Steered { input: input.clone(), text: text.clone(), is_back: false });
            self.request(&mut state, with_images(PiCommand::Steer(text)), Waiting::Steer(prompt));
        } else {
            self.prompt(&mut state, prompt);
        }
        Ok(())
    }

    async fn call(&self, command: PiCommand, limit: Duration) -> Result<Value, ChatError> {
        let failed = |message: String| ChatError::new(ChatErrorCode::Failed, message);
        let message = command_value(command);
        let name = message["type"].as_str().unwrap_or("").to_string();
        let (reply, answer) = oneshot::channel();
        {
            let mut state = self.state.lock();
            if !state.closed {
                self.request(&mut state, message, Waiting::Call(reply));
            }
        }
        match tokio::time::timeout(limit, answer).await {
            Ok(Ok(answer)) => answer.map_err(failed),
            // `run` has waited for the last lines of stderr.
            Ok(Err(_)) => Err(ended(&self.stderr_tail())),
            Err(_) => Err(failed(format!("no answer to {name} within {} ms", limit.as_millis()))),
        }
    }

    /// Waits until `done`, at most `limit`; whether it is.
    async fn wait(&self, limit: Duration, done: impl Fn(&State) -> bool) -> bool {
        let wait = async {
            loop {
                let changed = self.changed.notified();
                tokio::pin!(changed);
                changed.as_mut().enable();
                if done(&self.state.lock()) {
                    return;
                }
                changed.await;
            }
        };
        tokio::time::timeout(limit, wait).await.is_ok()
    }

    /// Ends the running turn; nothing to do when it has just ended by itself.
    async fn interrupt(&self) -> Result<(), ChatError> {
        if self.state.lock().compacting() {
            self.write(&command_value(PiCommand::Abort));
            let has_ended = self.wait(COMPACT_STOP_WAIT, |s| s.closed || !s.compacting()).await;
            return if has_ended { Ok(()) } else { Err(ChatError::new(ChatErrorCode::Failed, "Pi did not stop the summary")) };
        }
        self.wait(ACCEPT_WAIT, |s| s.closed || s.prompt.as_ref().is_none_or(|p| p.accepted)).await;
        {
            let mut state = self.state.lock();
            if !state.busy() || state.closed {
                return Ok(());
            }
            // The messages in the queue would start the next run.
            self.request(&mut state, command_value(PiCommand::ClearQueue), Waiting::Unread);
        }
        // Answered after the end of the run.
        self.call(PiCommand::Abort, ABORT_WAIT).await?;
        if self.state.lock().busy() {
            return Err(ChatError::new(ChatErrorCode::Failed, "Pi did not stop the turn"));
        }
        Ok(())
    }

    /// Whether the process takes commands.
    fn open(&self) -> bool {
        let state = self.state.lock();
        !state.closing && !state.closed
    }

    /// The model and the level Pi has when nobody chose one; `state` as it told it first.
    fn note_defaults(&self, state: &Value) {
        if let Some(model) = model_name(&state["model"]["provider"], &state["model"]["id"]) {
            let _ = self.default_model.set(model);
        }
        if let Some(level) = level_of(state) {
            let _ = self.default_level.set(level);
        }
    }

    /// Takes the thinking level `effort`, without one the level Pi has by itself; `saved` knows that of a session it did not
    /// begin. A refused one leaves the model as chosen.
    async fn think(&self, effort: Option<String>, saved: impl FnOnce() -> Option<String>) {
        let own = || self.default_level.get().or(self.first_level.get().map(|(_, level)| level)).cloned();
        let Some(level) = effort.or_else(own).or_else(saved) else { return };
        let refused = self.call(PiCommand::SetThinkingLevel(level.clone()), CALL_TIMEOUT).await.err();
        *self.refused_level.lock() = refused.map(|e| format!("{level}: {}", e.message));
    }

    async fn models(&self) -> Result<Vec<ModelInfo>, ChatError> {
        let answer = self.call(PiCommand::GetModels, CALL_TIMEOUT).await?;
        let models = answer["models"].as_array().into_iter().flatten().filter_map(|model| {
            let id = model_name(&model["provider"], &model["id"])?;
            let efforts = thinking_levels(model);
            let first = self.first_level.get().filter(|(model, _)| *model == id).map(|(_, level)| level);
            Some(ModelInfo {
                label: model["name"].as_str().unwrap_or(&id).to_string(),
                default: self.default_model.get() == Some(&id),
                // The same model comes from several providers.
                group: model["provider"].as_str().map(str::to_string),
                default_effort: self.default_level.get().or(first).filter(|level| efforts.contains(level)).cloned(),
                efforts,
                id,
                ..ModelInfo::default()
            })
        });
        Ok(with_groups(models.collect()))
    }

    /// Closes our end, which ends the process.
    fn close(&self) {
        self.state.lock().closing = true;
        self.out.lock().take();
        self.close.notify_one();
    }

    /// The end of stderr for an error message, without the secrets of the session.
    fn stderr_tail(&self) -> String {
        let stderr = redact(self.child.lock().stderr_tail().trim(), &self.secrets);
        let skip = stderr.chars().count().saturating_sub(ERROR_TAIL_CHARS);
        stderr.chars().skip(skip).collect()
    }

    /// The command line, what the parser did not know and the end of stderr.
    fn diagnostics(&self) -> String {
        let state = self.state.lock();
        let child = self.child.lock();
        format!(
            "argv: {}\npid: {}\nrefused level: {}\nunknown messages: {:?}\nstderr:\n{}\n",
            self.argv.join(" "),
            child.pid(),
            self.refused_level.lock().as_deref().unwrap_or("none"),
            state.mapper.unknown_counts(),
            child.stderr_tail(),
        )
    }
}

/// The thinking level of a state, when its model takes one.
fn level_of(state: &Value) -> Option<String> {
    state["thinkingLevel"].as_str().filter(|_| state["model"]["reasoning"] == true).map(str::to_string)
}

fn ended(stderr: &str) -> ChatError {
    let message = ["Pi ended", stderr].into_iter().filter(|p| !p.is_empty()).collect::<Vec<_>>().join(": ");
    ChatError::new(ChatErrorCode::ProcessExited, message)
}

async fn write_lines(mut stdin: ChildStdin, mut lines: mpsc::UnboundedReceiver<String>) {
    while let Some(mut line) = lines.recv().await {
        line.push('\n');
        // The process is gone; its reader reports it.
        if stdin.write_all(line.as_bytes()).await.is_err() || stdin.flush().await.is_err() {
            return;
        }
    }
}

/// The adapter's hold on its process, which ends with it.
struct Live(Arc<Process>);

impl Drop for Live {
    fn drop(&mut self) {
        self.0.close();
    }
}

/// The adapter of one Pi thread.
pub struct PiAdapter {
    ctx: AdapterContext,
    /// Of the session that was opened last.
    provider: Option<ProviderId>,
    live: Option<Live>,
    /// How that session started, with the model it has now: a side question gets a process like it.
    spec: Option<SessionSpec>,
    /// Ends the side question under way with its drop.
    aside: Option<oneshot::Sender<()>>,
    /// The models Pi listed, until the actor takes them.
    told: Arc<Mutex<Vec<ModelInfo>>>,
    /// The diagnostics of the session that ended.
    last: String,
}

impl PiAdapter {
    pub fn new(ctx: &AdapterContext) -> PiAdapter {
        PiAdapter {
            ctx: ctx.clone(),
            provider: None,
            live: None,
            spec: None,
            aside: None,
            told: Arc::default(),
            last: String::new(),
        }
    }

    fn process(&self) -> Result<&Process, ChatError> {
        self.live.as_ref().map(|live| &*live.0).ok_or_else(|| ended(""))
    }

    async fn open(&mut self, spec: SessionSpec, sink: Arc<dyn EventSink>) -> Result<SessionStarted, ChatError> {
        if spec.fork {
            return Err(ChatError::new(ChatErrorCode::Refused, "a Pi thread cannot be branched"));
        }
        let descriptor = self.ctx.deps.descriptor(&spec.provider);
        let descriptor = descriptor.ok_or_else(|| ChatError::new(ChatErrorCode::NotInstalled, "unknown provider"))?;
        let extra = self.arguments(&spec)?;
        let provider = spec.provider.as_str().to_string();
        let key = HostKey { provider, home: None, root: None, env_hash: env_hash(&spec.env), thread: None };
        // Every thread has a process of its own.
        let spawn = || Process::spawn(&descriptor, &spec, &extra, &sink);
        let (process, _) = self.ctx.pools.pi.get_or_insert(&key, |_: &Process| false, spawn)?;
        let live = Live(process.clone());
        let state = process.call(PiCommand::GetState, CALL_TIMEOUT).await?;
        let session = state["sessionId"].as_str().filter(|id| !id.is_empty());
        let session = session.ok_or_else(|| ChatError::new(ChatErrorCode::Failed, "Pi returned no session id"))?;
        let model = model_name(&state["model"]["provider"], &state["model"]["id"]);
        if spec.resume.is_none() {
            if spec.model.is_none() {
                process.note_defaults(&state);
            }
            if let Some(first) = model.clone().zip(level_of(&state)) {
                let _ = process.first_level.set(first);
            }
        }
        if spec.effort.is_some() || spec.effort_due {
            process.think(spec.effort.clone(), || self.saved_level(&spec.provider, model.as_deref()?)).await;
        }
        self.provider = Some(spec.provider.clone());
        process.ask_stats(&mut process.state.lock());
        // Without the token of the chat: nothing that answers beside it acts in its name.
        self.spec = Some(SessionSpec { mcp: McpGrant::default(), instructions: None, resume: None, ..spec.clone() });
        let told = self.told.clone();
        tokio::spawn(async move { *told.lock() = process.models().await.unwrap_or_default() });
        // Pi makes a new session when it has none with this id. One whose prompts were all refused was never saved, and
        // nothing of it is lost.
        let dirs = ChatDirs::in_data_dir(&self.ctx.data_dir);
        if spec.resume.is_some() && state["messageCount"] == 0 && has_output(&dirs, &spec.thread) {
            let key = notices::SESSION_EXPIRED.to_string();
            sink.emit(&spec.thread, ThreadEvent::Notice { level: NoticeLevel::Warning, key, params: Default::default() });
        }
        self.live = Some(live);
        Ok(SessionStarted { provider_session_id: session.to_string(), model, caps: caps() })
    }

    /// What the command line of `spec` has besides `--mode rpc`.
    fn arguments(&self, spec: &SessionSpec) -> Result<Vec<String>, ChatError> {
        let mut extra = Vec::new();
        let mut add = |flag: &str, value: String| extra.extend([flag.to_string(), value]);
        if let Some(model) = &spec.model {
            add("--model", model.clone());
        }
        // `--session` would ask on the terminal about a session of another folder.
        if let Some(id) = &spec.resume {
            add("--session-id", id.clone());
        }
        if let Some(text) = &spec.instructions {
            // The flag takes a file too: a long text does not fit on every command line.
            let file = ChatDirs::in_data_dir(&self.ctx.data_dir).prompt(&spec.thread);
            let write = || {
                std::fs::create_dir_all(file.parent().unwrap_or(&self.ctx.data_dir))?;
                std::fs::write(&file, text)
            };
            write().map_err(|e| ChatError::new(ChatErrorCode::Failed, format!("{}: {e}", file.display())))?;
            add("--append-system-prompt", file.to_string_lossy().into_owned());
        }
        // Over RPC Pi cannot ask about the folder and leaves out what `.pi` and `.agents/skills` of the project hold. No session
        // gets here before the user trusts the folder (`trust.rs`).
        extra.push("--approve".into());
        Ok(extra)
    }

    fn saved_level(&self, provider: &ProviderId, model: &str) -> Option<String> {
        own_effort(&*self.ctx.deps, provider, model)
    }

    async fn switch_model(&mut self, choice: ModelChoice) -> bool {
        // Pi takes no "default", and a name without its provider only on the command line.
        let Some(model) = choice.model.filter(|m| m.contains('/')) else { return false };
        let Ok(process) = self.process() else { return false };
        if process.call(PiCommand::SetModel(model.clone()), CALL_TIMEOUT).await.is_err() {
            return false;
        }
        process.think(choice.effort.clone(), || self.saved_level(self.provider.as_ref()?, &model)).await;
        process.ask_stats(&mut process.state.lock());
        if let Some(spec) = self.spec.as_mut() {
            (spec.model, spec.effort) = (Some(model), choice.effort);
        }
        true
    }

    /// The answer of a Pi that runs only for this question and gets the text of the chat with it.
    fn beside(
        &self,
        question: &str,
        before: &[(String, String)],
    ) -> Result<impl Future<Output = Result<String, ChatError>> + Send + 'static, ChatError> {
        let spec = self.spec.clone().filter(|_| self.live.is_some()).ok_or_else(|| ended(""))?;
        let descriptor = self.ctx.deps.descriptor(&spec.provider);
        let descriptor = descriptor.ok_or_else(|| ChatError::new(ChatErrorCode::NotInstalled, "unknown provider"))?;
        let mut args: Vec<String> = ASIDE_ARGS.map(str::to_string).into();
        args.extend(spec.model.iter().flat_map(|model| ["--model".to_string(), model.clone()]));
        let (dirs, question) = (ChatDirs::in_data_dir(&self.ctx.data_dir), as_message(question, before));
        Ok(async move {
            let failed = |e: String| ChatError::new(ChatErrorCode::Failed, e);
            let thread = spec.thread.clone();
            let packet = tokio::task::spawn_blocking(move || packet_of(&dirs, &thread)).await;
            let packet = packet.map_err(|e| failed(e.to_string()))?.map_err(|e| failed(e.to_string()))?;
            let (listener, answer) = Listener::new();
            let sink: Arc<dyn EventSink> = listener;
            // Ends with this future.
            let live = Live(Process::spawn(&descriptor, &spec, &args, &sink)?);
            if let Some(effort) = spec.effort.clone() {
                live.0.think(Some(effort), || None).await;
            }
            let text = format!("{packet}\n{question}");
            live.0.deliver(&UserInput { text, attachments: Vec::new() }, SendMode::Queue)?;
            answer.await.map_err(|_| stopped())?
        })
    }

    async fn leave(&mut self) {
        self.aside = None;
        let Some(live) = self.live.take() else { return };
        let process = &live.0;
        let _ = tokio::time::timeout(STOP_WAIT, process.interrupt()).await;
        process.close();
        // A resume must not find the session in use.
        process.wait(STOP_WAIT, |s| s.closed).await;
        self.last = process.diagnostics();
    }
}

/// Nothing asks for approval, so `approvals` is off; a permission change has nothing to change.
fn caps() -> AdapterCaps {
    AdapterCaps {
        steer: true,
        interrupt: true,
        resume: true,
        models: true,
        usage: true,
        images: Some(true),
        ..AdapterCaps::default()
    }
}

impl ProviderAdapter for PiAdapter {
    fn caps(&self) -> AdapterCaps {
        caps()
    }

    fn start(&mut self, spec: SessionSpec, events: Arc<dyn EventSink>) -> BoxFuture<'_, Result<SessionStarted, ChatError>> {
        Box::pin(self.open(spec, events))
    }

    fn send(&mut self, input: UserInput, mode: SendMode) -> BoxFuture<'_, Result<(), ChatError>> {
        Box::pin(std::future::ready(self.process().and_then(|process| process.deliver(&input, mode))))
    }

    fn take_unsent(&mut self, is_gone: bool) -> Vec<UserInput> {
        let Some(Live(process)) = &self.live else { return Vec::new() };
        let mut state = process.state.lock();
        let (back, unread) = state.unread.drain(..).partition(|steered| is_gone || steered.is_back);
        state.unread = unread;
        VecDeque::into_iter(back).map(|steered| steered.input).collect()
    }

    fn unsent(&self) -> usize {
        self.live.as_ref().map_or(0, |Live(process)| process.state.lock().unread.len())
    }

    fn interrupt(&mut self) -> BoxFuture<'static, Result<(), ChatError>> {
        let process = self.live.as_ref().map(|live| live.0.clone());
        Box::pin(async move { process.ok_or_else(|| ended(""))?.interrupt().await })
    }

    fn respond(&mut self, _: RequestId, _: ApprovalDecision) -> BoxFuture<'_, Result<(), ChatError>> {
        Box::pin(std::future::ready(Ok(())))
    }

    fn set_model(&mut self, choice: ModelChoice) -> BoxFuture<'_, Result<bool, ChatError>> {
        Box::pin(async move { Ok(self.switch_model(choice).await) })
    }

    /// Pi sums up outside of a turn: the end of the actor's own one comes with the answer.
    fn compact(&mut self) -> BoxFuture<'_, Result<(), ChatError>> {
        Box::pin(std::future::ready(self.process().and_then(Process::compact)))
    }

    fn ask_aside(&mut self, question: String, before: Vec<(String, String)>) -> BoxFuture<'static, Result<String, ChatError>> {
        match self.beside(&question, &before) {
            Ok(work) => {
                let (hold, answer) = until_stopped(work);
                self.aside = Some(hold);
                answer
            }
            Err(e) => Box::pin(std::future::ready(Err(e))),
        }
    }

    fn stop_aside(&mut self) {
        self.aside = None;
    }

    fn take_models(&mut self) -> Vec<ModelInfo> {
        std::mem::take(&mut *self.told.lock())
    }

    fn stop(&mut self) -> BoxFuture<'_, ()> {
        Box::pin(self.leave())
    }

    fn diagnostics(&self) -> String {
        self.live.as_ref().map_or_else(|| self.last.clone(), |live| live.0.diagnostics())
    }

    fn pid(&self) -> Option<u32> {
        self.live.as_ref().map(|live| live.0.child.lock().pid())
    }

    fn footprint(&self) -> usize {
        let Some(Live(process)) = &self.live else { return 0 };
        let pipes = process.child.lock().buffered_bytes() + process.line_bytes.load(Ordering::Relaxed);
        pipes + process.state.lock().mapper.buffered_bytes()
    }
}

#[cfg(test)]
mod tests {
    use unimux_exec::Program;

    use super::*;
    use crate::content::Note;
    use crate::content::tests::{Seen, encoded, png};

    #[tokio::test]
    async fn the_pictures_of_a_result_go_out_with_its_call() {
        let nothing = if cfg!(windows) { ("cmd.exe", vec!["/c".into(), "exit".into()]) } else { ("/usr/bin/true", Vec::new()) };
        let program = Program::Args { program: nothing.0.into(), args: nothing.1 };
        let (_, _, child) = spawn_piped(&program, &PipedOptions::default()).unwrap().split();
        let seen = Seen::new();
        let process = Process {
            thread: ThreadId("t".into()),
            sink: seen.clone(),
            argv: Vec::new(),
            secrets: Vec::new(),
            out: Mutex::new(None),
            child: Mutex::new(child),
            line_bytes: Arc::default(),
            state: Mutex::new(State {
                mapper: PiMapper::new("/p".into()),
                prompt: None,
                waiting: HashMap::new(),
                unread: VecDeque::new(),
                window: None,
                left: None,
                has_moved: false,
                next_id: 1,
                closing: false,
                closed: false,
            }),
            changed: Notify::new(),
            close: Notify::new(),
            default_model: OnceLock::new(),
            default_level: OnceLock::new(),
            first_level: OnceLock::new(),
            env_hash: 0,
            refused_level: Mutex::default(),
        };
        let tool = |id: &str| json!({ "type": "tool_execution_start", "toolCallId": id, "toolName": "shot", "args": {} });
        let result = json!({ "content": [{ "type": "image", "data": encoded(&png()), "mimeType": "image/png" }] });
        let end = json!({ "type": "tool_execution_end", "toolCallId": "a", "result": result, "isError": false });
        for event in [json!({ "type": "agent_start" }), tool("a"), end, tool("b")] {
            process.receive(&event.to_string(), 0);
        }
        process.receive(&json!({ "type": "agent_settled" }).to_string(), 1);
        assert_eq!(seen.completed(), [(1, Vec::new()), (0, vec![Note::NotReceived])]);
    }
}
