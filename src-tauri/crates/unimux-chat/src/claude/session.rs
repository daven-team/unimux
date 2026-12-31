//! The Claude adapter: one `claude -p` process per live thread, the user's own CLI. Messages go in as stream-json lines, what
//! comes out goes through [`ClaudeMapper`], permissions come back through the `approval` MCP tool (`claude/approval.rs`).
//!
//! The CLI says nothing before the first message, so a start only spawns it under a session id chosen here. Closing its stdin
//! ends an idle process; it then saves the totals its `result` lines go on from when the session is resumed. A killed one
//! does not, so the totals to subtract are read from the session file.
use std::fs::File;
use std::io::{self, BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::time::Duration;

use futures::FutureExt;
use futures::future::BoxFuture;
use parking_lot::Mutex;
use serde_json::{Map, Value, json};
use tokio::io::AsyncWriteExt;
use tokio::process::{ChildStdin, ChildStdout};
use tokio::runtime::Handle;
use tokio::sync::{mpsc, oneshot, watch};
use tokio::task::JoinHandle;
use tokio::time::timeout;
use unimux_core::json_file::{ensure_private_dir, write_private_file};
use unimux_exec::{ChildHandle, LineReader, MAX_LINE, PipedChild, PipedOptions, spawn_piped};
use unimux_providers::flavor::{AgentLaunch, agent_argv};
use unimux_providers::{ProviderDescriptor, ProviderId, is_chat_model, is_effort, registry};
use uuid::Uuid;

use super::auto::{self, AutoMode};
use super::map::{CAPS, ClaudeMapper, UsageMode, UsageTotals, encode_user, model_totals};
use crate::adapter::{
    AdapterCaps, ApprovalDecision, ChatError, ChatErrorCode, EventSink, McpGrant, PermissionLevel, ProviderAdapter, SendMode,
    SessionSpec, SessionStarted, UserInput, piped_start,
};
use crate::approvals::question_minutes;
use crate::aside::{is_compact_notice, stopped};
use crate::event::{ContextUse, NoticeLevel, SessionEndReason, ThreadEvent};
use crate::factory::AdapterContext;
use crate::ids::{RequestId, ThreadId};
use crate::mcp_inject;
use crate::models::Leave;
use crate::notices;
use crate::service::ChatDeps;
use crate::store::ChatDirs;
use crate::thread::{ModelChoice, ModelInfo};

/// The approval tool as the CLI names it.
const PROMPT_TOOL: &str = "mcp__unimux__approval";
/// How long an interrupted turn may take to end before the process is killed.
const INTERRUPT_WAIT: Duration = Duration::from_secs(5);
/// How long an idle process may take to end by itself. The quit gives every session 800 ms.
const STOP_WAIT: Duration = Duration::from_millis(600);
/// How long a process that told its models may take to end by itself: it may be writing a sign-in it renewed.
const LIST_STOP_WAIT: Duration = Duration::from_secs(10);
/// How long a process may run on after it closed its stdout.
const EXIT_WAIT: Duration = Duration::from_secs(2);
/// The last lines of stderr may arrive after the exit.
const STDERR_WAIT: Duration = Duration::from_millis(50);

/// The id of the request for what the CLI knows. Its answer is the only way to its models, and changes nothing in the session.
const HELLO: &str = "unimux-hello";
/// The id of the request for the model that runs when nobody chooses one.
const OWN_MODEL: &str = "unimux-own-model";
/// How long a CLI that told its models may take to say which one it runs by itself.
const OWN_MODEL_WAIT: Duration = Duration::from_secs(2);
/// The id of the request for how full the conversation is.
const CONTEXT: &str = "unimux-context";
/// The ids of the side questions begin with it.
const ASIDE: &str = "unimux-aside-";
/// What a CLI that answers side questions with the earlier ones in mind says of itself.
const SIDE_CAPABILITY: &str = "side_question_message_v1";
/// How long a side question waits for a CLI that just started to say what it can do. One that ends is not waited for.
const SIDE_WAIT: Duration = Duration::from_secs(30);
/// The row of the CLI for no choice at all.
pub(crate) const NO_MODEL: &str = "default";

/// The session a process runs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClaudeSession {
    New(String),
    Resume(String),
}

/// The files a thread's process is started with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThreadFiles {
    pub mcp_config: PathBuf,
    pub prompt: PathBuf,
    /// The settings of the Auto level (`auto.rs`).
    pub auto: PathBuf,
}

impl ThreadFiles {
    fn of(dirs: &ChatDirs, thread: &ThreadId) -> ThreadFiles {
        ThreadFiles { mcp_config: dirs.mcp(thread), prompt: dirs.prompt(thread), auto: dirs.claude_auto() }
    }
}

/// The unimux MCP server listens (its URL is empty while it does not).
fn has_unimux(grant: &McpGrant) -> bool {
    !grant.url.is_empty()
}

fn has_servers(grant: &McpGrant) -> bool {
    has_unimux(grant) || !mcp_inject::claude_entries(&grant.servers).is_empty()
}

/// The arguments of the CLI, without the binary. Without the unimux MCP server there is no approval tool to name: the CLI
/// refuses what it would have asked for.
pub fn claude_argv(spec: &SessionSpec, files: &ThreadFiles, session: &ClaudeSession) -> Vec<String> {
    let known = registry();
    let descriptor = known.get(spec.provider.as_str()).or_else(|| known.get(ProviderId::CLAUDE));
    let launch = AgentLaunch { cwd: &spec.cwd, model: None, resume: None, extra: &[] };
    let base = descriptor.and_then(|d| agent_argv(d, &launch)).expect("the registry has an Agent mode argv for Claude");
    let mut argv: Vec<String> = base.into_iter().skip(1).collect();
    let mut add = |args: &[&str]| argv.extend(args.iter().map(|a| a.to_string()));
    match session {
        ClaudeSession::New(id) => add(&["--session-id", id]),
        ClaudeSession::Resume(id) if spec.fork => add(&["--resume", id, "--fork-session"]),
        ClaudeSession::Resume(id) => add(&["--resume", id]),
    }
    if let Some(model) = &spec.model {
        add(&["--model", model]);
    }
    if let Some(effort) = &spec.effort {
        add(&["--effort", effort]);
    }
    let mode = match spec.permission {
        PermissionLevel::Ask => "default",
        // The CLI is asked for its `auto` once it runs: one without it would refuse to start.
        PermissionLevel::Auto => "acceptEdits",
        PermissionLevel::Full => "bypassPermissions",
    };
    add(&["--permission-mode", mode]);
    if spec.permission == PermissionLevel::Auto {
        add(&["--settings", &files.auto.to_string_lossy()]);
    }
    if has_unimux(&spec.mcp) {
        add(&["--permission-prompt-tool", PROMPT_TOOL]);
    }
    if has_servers(&spec.mcp) {
        add(&["--mcp-config", &files.mcp_config.to_string_lossy()]);
    }
    if spec.strict_mcp {
        add(&["--strict-mcp-config"]);
    }
    if spec.instructions.is_some() {
        add(&["--append-system-prompt-file", &files.prompt.to_string_lossy()]);
    }
    for root in &spec.extra_roots {
        add(&["--add-dir", &root.to_string_lossy()]);
    }
    if let Some(agents) = &spec.agents_json {
        add(&["--agents", &agents.to_string()]);
    }
    argv
}

/// The `--mcp-config` file: unimux with the token of the thread (while it listens), then the user's servers. `timeout_ms` is
/// how long the CLI waits for a tool, so for the user's answer.
pub fn claude_mcp_config(grant: &McpGrant, timeout_ms: u64) -> String {
    let mut servers = Map::new();
    if has_unimux(grant) {
        let headers = json!({ "Authorization": format!("Bearer {}", grant.token) });
        servers.insert("unimux".into(), json!({ "type": "http", "url": grant.url, "headers": headers, "timeout": timeout_ms }));
    }
    servers.extend(mcp_inject::claude_entries(&grant.servers));
    json!({ "mcpServers": servers }).to_string()
}

/// The CLI's config folder as the process sees it.
pub fn config_home(env: &[(String, String)]) -> PathBuf {
    named_home(env).unwrap_or_else(unimux_core::home::claude_dir)
}

/// The config folder `env` names.
pub fn named_home(env: &[(String, String)]) -> Option<PathBuf> {
    let own = env.iter().rev().find(|(k, v)| k == "CLAUDE_CONFIG_DIR" && !v.is_empty());
    own.map(|(_, dir)| PathBuf::from(dir))
}

/// The file of session `id`, `None` when the CLI has no such session. The CLI names the folder after the project.
fn session_file(home: &Path, id: &str) -> io::Result<Option<PathBuf>> {
    let name = format!("{id}.jsonl");
    match std::fs::read_dir(home.join("projects")) {
        Ok(projects) => Ok(projects.flatten().map(|dir| dir.path().join(&name)).find(|file| file.is_file())),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// The totals a process that resumes the session of `file` goes on from: those of its last `cost-state` line.
fn saved_totals(file: &Path) -> io::Result<UsageTotals> {
    let mut reader = BufReader::new(File::open(file)?);
    let (mut line, mut totals) = (Vec::new(), UsageTotals::new());
    while reader.read_until(b'\n', &mut line)? > 0 {
        // Few lines hold the name: the others are not parsed.
        if String::from_utf8_lossy(&line).contains("\"cost-state\"")
            && let Ok(state) = serde_json::from_slice::<Value>(&line)
            && state["type"] == "cost-state"
        {
            totals = model_totals(&state["modelUsage"]);
        }
        line.clear();
    }
    Ok(totals)
}

/// A process that just started.
struct Spawned {
    child: PipedChild,
    session_id: String,
    totals: UsageTotals,
    /// The session to resume was gone.
    expired: bool,
    command: String,
}

fn failed(message: impl Into<String>) -> ChatError {
    ChatError::new(ChatErrorCode::Failed, message)
}

/// Writes the files of the thread and starts the CLI. Blocking; needs the runtime's context for the pipes.
fn spawn(spec: &SessionSpec, dirs: &ChatDirs, timeout_ms: u64) -> Result<Spawned, ChatError> {
    let files = ThreadFiles::of(dirs, &spec.thread);
    let write = |file: &Path, text: &str| {
        let done = ensure_private_dir(file.parent().unwrap_or(file)).and_then(|()| write_private_file(file, text));
        done.map_err(|e| failed(format!("{}: {e}", file.display())))
    };
    if has_servers(&spec.mcp) {
        write(&files.mcp_config, &claude_mcp_config(&spec.mcp, timeout_ms))?;
    }
    if let Some(instructions) = &spec.instructions {
        write(&files.prompt, instructions)?;
    }
    if spec.permission == PermissionLevel::Auto {
        write(&files.auto, &auto::settings())?;
    }

    let own_id = Uuid::new_v4().to_string();
    let (mut totals, mut expired) = (UsageTotals::new(), false);
    let session = match &spec.resume {
        None => ClaudeSession::New(own_id.clone()),
        Some(old) => match session_file(&config_home(&spec.env), old) {
            // The CLI deletes old sessions and saves none that ended before its first message: it would refuse this one.
            Ok(None) if spec.fork => return Err(failed("the session to branch from is gone")),
            Ok(None) => {
                expired = true;
                ClaudeSession::New(own_id.clone())
            }
            Ok(Some(file)) => {
                totals = saved_totals(&file).unwrap_or_default();
                ClaudeSession::Resume(old.clone())
            }
            Err(_) => ClaudeSession::Resume(old.clone()),
        },
    };
    let mut argv = claude_argv(spec, &files, &session);
    let session_id = match session {
        ClaudeSession::Resume(old) if !spec.fork => old,
        ClaudeSession::Resume(_) => {
            // The fork gets its id here too: the CLI would tell its own only after the first message.
            argv.extend(["--session-id".into(), own_id.clone()]);
            own_id
        }
        ClaudeSession::New(id) => id,
    };

    let refused = || {
        let message = format!("{} cannot take the arguments of this thread", spec.binary.display());
        ChatError::new(ChatErrorCode::Refused, message)
    };
    let (program, mut extra_env) = piped_start(&spec.binary, &argv, &spec.base_env, &spec.env).ok_or_else(refused)?;
    extra_env.push(("MCP_TOOL_TIMEOUT".into(), timeout_ms.to_string().into()));
    // A `cd` ends with its command, so each runs in the folder its card names. Documented for Bash and PowerShell in the main
    // session (a subagent never keeps one); 2.1.358 knows the name.
    extra_env.push(("CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR".into(), "1".into()));
    let options = PipedOptions { cwd: Some(spec.cwd.clone()), extra_env, ..PipedOptions::default() };
    let child = spawn_piped(&program, &options).map_err(|e| failed(e.to_string()))?;
    let command = format!("{} {}", spec.binary.display(), argv.join(" "));
    Ok(Spawned { child, session_id, totals, expired, command })
}

/// The turns of a process.
#[derive(Debug, Clone, Copy, Default)]
struct Turns {
    running: bool,
    ended: u64,
}

/// Whether the CLI answers side questions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Side {
    /// It has not said it yet.
    Unknown,
    Can,
    Cannot,
    /// Its process ended or is about to.
    Ended,
}

/// Waits until the CLI of `shared` says that it answers side questions; else the error.
async fn takes_asides(side: &watch::Sender<Side>, ended: impl Fn() -> ChatError) -> Result<(), ChatError> {
    let refused = |message: &str, key| ChatError::new(ChatErrorCode::Refused, message).with_key(key);
    let mut side = side.subscribe();
    let told = timeout(SIDE_WAIT, side.wait_for(|side| *side != Side::Unknown)).await.map(|told| told.map(|side| *side));
    match told {
        Ok(Ok(Side::Can)) => Ok(()),
        Ok(Ok(Side::Cannot)) => Err(refused("this version of Claude Code answers no side questions", notices::CLAUDE_NO_ASIDES)),
        Ok(_) => Err(ended()),
        Err(_) => Err(refused("Claude Code has not said yet what it can do", notices::CLAUDE_STILL_STARTS)),
    }
}

/// Who waits for the answer to a side question.
type AnswerTo = oneshot::Sender<Result<String, ChatError>>;

/// What the adapter and the task reading stdout share.
struct Shared {
    mapper: Mutex<ClaudeMapper>,
    process: tokio::sync::Mutex<ChildHandle>,
    turns: watch::Sender<Turns>,
    /// The process ended (`None` inside: by a signal).
    exit: Mutex<Option<Option<i32>>>,
    skipped: AtomicU64,
    /// What the reader of stdout holds.
    line_bytes: Arc<AtomicUsize>,
    /// The adapter ends the process: that is no event.
    stopping: AtomicBool,
    /// The models the CLI told, until the actor takes them.
    models: Mutex<Vec<ModelInfo>>,
    auto: Mutex<AutoMode>,
    /// The id and the model of the session as it started.
    started: (String, Option<String>),
    side: watch::Sender<Side>,
    /// The side question under way: the id of its request, and who waits for the answer.
    aside: Mutex<Option<(String, AnswerTo)>>,
}

impl Shared {
    fn new(mapper: ClaudeMapper, process: ChildHandle, started: (String, Option<String>)) -> Shared {
        Shared {
            mapper: Mutex::new(mapper),
            process: tokio::sync::Mutex::new(process),
            turns: watch::Sender::new(Turns::default()),
            exit: Mutex::new(None),
            skipped: AtomicU64::new(0),
            line_bytes: Arc::default(),
            stopping: AtomicBool::new(false),
            models: Mutex::default(),
            auto: Mutex::default(),
            started,
            side: watch::Sender::new(Side::Unknown),
            aside: Mutex::default(),
        }
    }

    /// No side question gets an answer any more: whoever waits for one hears why ([`Self::aside_error`]).
    fn no_asides(&self) {
        self.side.send_replace(Side::Ended);
        drop(self.aside.lock().take());
    }

    /// Why a side question got no answer: the process ended, or somebody stopped it.
    fn aside_error(&self) -> ChatError {
        match *self.exit.lock() {
            Some(_) => ChatError::new(ChatErrorCode::ProcessExited, "the Claude process ended"),
            None => stopped(),
        }
    }

    /// Reads the answer to one of our own requests: the events it makes, `None` for any other line.
    fn on_answer(&self, line: &str) -> Option<Vec<ThreadEvent>> {
        if let Some(hello) = answer_to(HELLO, line) {
            *self.models.lock() = told_models(&hello).into_iter().map(|(model, _)| model).collect();
            let can = hello["capabilities"].as_array().is_some_and(|all| all.iter().any(|one| one == SIDE_CAPABILITY));
            self.side.send_replace(if can { Side::Can } else { Side::Cannot });
            return Some(if can { Vec::new() } else { vec![self.mapper.lock().has_no_side(&self.started)] });
        }
        if let Some(told) = answer_to(CONTEXT, line) {
            return Some(told_context(&told).map(|context| self.mapper.lock().context_told(context)).into_iter().collect());
        }
        if self.auto.lock().read(line) {
            return Some(Vec::new());
        }
        let mut aside = self.aside.lock();
        let answer = answer_to_aside(&aside.as_ref()?.0, line)?;
        if let Some((_, asked)) = aside.take() {
            let _ = asked.send(answer);
        }
        Some(Vec::new())
    }
}

fn control_request(id: &str, subtype: &str) -> String {
    json!({ "type": "control_request", "request_id": id, "request": { "subtype": subtype } }).to_string()
}

/// Without the lists of what fills the conversation, which take the CLI longer.
fn context_request() -> String {
    let request = json!({ "subtype": "get_context_usage", "detail": "summary" });
    json!({ "type": "control_request", "request_id": CONTEXT, "request": request }).to_string()
}

/// How full the conversation is by the answer to [`context_request`]; `None` from a CLI that does not know the request.
/// VERIFIED with 2.1.358, which counts the window without the part it keeps free as `maxTokens` and the whole as `rawMaxTokens`.
fn told_context(told: &Value) -> Option<ContextUse> {
    let number = |key: &str| told[key].as_u64();
    let window = number("rawMaxTokens").or_else(|| number("maxTokens")).filter(|n| *n > 0)?;
    let compact_at = number("autoCompactThreshold").filter(|_| told["isAutoCompactEnabled"] == true);
    Some(ContextUse { used: number("totalTokens")?, window, compact_at })
}

/// What `line` answers to the side question `id`, `None` when it is another line. VERIFIED with 2.1.358: an error of the API
/// comes as an answer the CLI made up itself.
fn answer_to_aside(id: &str, line: &str) -> Option<Result<String, ChatError>> {
    if !line.contains(id) {
        return None;
    }
    let message = serde_json::from_str::<Value>(line).ok()?;
    let response = &message["response"];
    if message["type"] != "control_response" || response["request_id"] != id {
        return None;
    }
    if response["subtype"] == "error" {
        let why = response["error"].as_str().unwrap_or("Claude refused the side question");
        let code = match response["error_code"].as_str() {
            Some("side_question_busy") => ChatErrorCode::Busy,
            Some("unsupported_request") => ChatErrorCode::Refused,
            _ => ChatErrorCode::Failed,
        };
        return Some(Err(ChatError::new(code, why)));
    }
    let told = &response["response"];
    let text = told["response"].as_str().map(str::trim).filter(|text| !text.is_empty());
    Some(match text {
        Some(text) if told["synthetic"] == true => Err(failed(text)),
        Some(text) => Ok(text.to_string()),
        None => Err(failed("Claude gave no answer to the side question")),
    })
}

/// The answer to the control request `id`, `None` when `line` is another one. It is null for a request the CLI does not know.
fn answer_to(id: &str, line: &str) -> Option<Value> {
    if !line.contains(id) {
        return None;
    }
    let mut message = serde_json::from_str::<Value>(line).ok()?;
    let is_it = message["type"] == "control_response" && message["response"]["request_id"] == id;
    is_it.then(|| message["response"]["response"].take())
}

/// `claude-opus-5-6` without the mark of its long context.
fn plain(model: &str) -> &str {
    model.strip_suffix("[1m]").unwrap_or(model)
}

/// `name` with the version of the model it stands for: "Opus 5.6" of "Opus" and `claude-opus-5-6`.
fn with_version(name: &str, resolved: &str) -> String {
    let mut parts = plain(resolved).strip_prefix("claude-").unwrap_or_default().split('-');
    let family = parts.next().unwrap_or_default();
    let is_number = |part: &&str| (1..=2).contains(&part.len()) && part.bytes().all(|b| b.is_ascii_digit());
    let version = parts.take_while(is_number).collect::<Vec<_>>().join(".");
    match name.split_once(' ').unwrap_or((name, "")) {
        (first, rest)
            if !version.is_empty() && first.eq_ignore_ascii_case(family) && !rest.starts_with(|c: char| c.is_ascii_digit()) =>
        {
            format!("{first} {version} {rest}").trim_end().into()
        }
        _ => name.into(),
    }
}

/// The models in the answer to [`HELLO`], each with the one it stands for. A CLI that does not know the request tells none.
fn told_models(hello: &Value) -> Vec<(ModelInfo, String)> {
    let told = hello["models"].as_array().into_iter().flatten().filter_map(|model| {
        let id = model["value"].as_str().filter(|id| is_chat_model(id))?;
        let resolved = model["resolvedModel"].as_str().unwrap_or(id);
        let label = model["displayName"].as_str().map(|name| name.split(" (recommended)").next().unwrap_or(name).trim());
        let efforts = model["supportedEffortLevels"].as_array().into_iter().flatten().filter_map(Value::as_str);
        let info = ModelInfo {
            id: id.to_string(),
            label: with_version(label.filter(|name| !name.is_empty()).unwrap_or(id), resolved),
            default: id == NO_MODEL,
            efforts: efforts.filter(|e| is_effort(e)).map(str::to_string).collect(),
            ..ModelInfo::default()
        };
        Some((info, resolved.to_string()))
    });
    told.collect()
}

/// `models` with the mark on the one that runs when nobody chooses: what the settings and the variables of the user make of it
/// (`own`, the answer to [`OWN_MODEL`]), else what the CLI takes for `default`.
fn with_own(mut models: Vec<(ModelInfo, String)>, own: &Value) -> Vec<ModelInfo> {
    let applied = own["applied"]["model"].as_str().map(str::to_string);
    let own_id = applied.or_else(|| Some(models.iter().find(|(m, _)| m.id == NO_MODEL)?.1.clone()));
    if let Some(own_id) = own_id {
        let runs = |(model, resolved): &(ModelInfo, String)| model.id != NO_MODEL && plain(resolved) == plain(&own_id);
        // `opus` and `opus[1m]` are one model: the settings name the row.
        let named = own["effective"]["model"].as_str();
        let at = models.iter().position(|row| runs(row) && Some(row.0.id.as_str()) == named);
        if let Some(at) = at.or_else(|| models.iter().position(runs)) {
            models[at].0.default = true;
        }
    }
    models.into_iter().map(|(model, _)| model).collect()
}

/// A CLI that runs only to tell its models. It works with the sign-in of the user and may renew it, so once nobody waits for it
/// any more its stdin closes, and it gets some time before it is killed.
struct ListCli {
    /// Taken by the drop.
    open: Option<(ChildStdin, LineReader<ChildStdout>, ChildHandle, Leave)>,
    runtime: Handle,
}

impl Drop for ListCli {
    fn drop(&mut self) {
        let Some((stdin, mut lines, mut process, mut leave)) = self.open.take() else { return };
        // A runtime that ends drops this at once, and that kills it as well.
        self.runtime.spawn(async move {
            drop(stdin);
            // Its stdout stays open: a write to a closed one could end it early.
            let read_on = async {
                while let Some(Ok(_)) = lines.next_line().await {}
                std::future::pending::<()>().await;
            };
            let quit = async {
                leave.quit().await;
                tokio::time::sleep(STOP_WAIT).await;
            };
            tokio::select! {
                _ = process.wait() => {}
                () = read_on => {}
                () = quit => {}
                () = tokio::time::sleep(LIST_STOP_WAIT) => {}
            }
            // Also what it left running.
            process.kill_tree();
        });
    }
}

/// The models a CLI started only to tell them lists; it gets no message, and it ends with the answer or with this future. None
/// from one that ends or answers without telling any: it does not know a flag or the request, and asking again changes nothing.
///
/// VERIFIED with 2.1.358: it answers both requests without a message, in under a second, and with these flags it runs no hook and
/// no MCP server of the user and writes nothing below `projects`. The settings of the user are read, for they may name a model or
/// a gateway; without that source some versions also clean up conversations the user wants to keep.
///
/// It relies on `--no-session-persistence`, `--setting-sources`, `--settings` and `--strict-mcp-config`. unimux asks for no
/// version of Claude Code, and one that does not know a flag ends at once.
pub(crate) async fn models_of_new(
    descriptor: &ProviderDescriptor,
    binary: &Path,
    base_env: &[(String, String)],
    env: &[(String, String)],
    data_dir: &Path,
    leave: Leave,
) -> Result<Vec<ModelInfo>, ChatError> {
    let settings = ChatDirs::in_data_dir(data_dir).claude_list();
    ensure_private_dir(settings.parent().unwrap_or(data_dir))
        .and_then(|()| write_private_file(&settings, &json!({ "disableAllHooks": true }).to_string()))
        .map_err(|e| failed(format!("{}: {e}", settings.display())))?;
    let launch = AgentLaunch { cwd: data_dir, model: None, resume: None, extra: &[] };
    let base = agent_argv(descriptor, &launch).ok_or_else(|| failed("Claude has no Agent mode"))?;
    let settings = settings.to_string_lossy();
    let only_list = ["--no-session-persistence", "--setting-sources", "user", "--settings", &settings, "--strict-mcp-config"];
    let argv: Vec<String> = base.into_iter().skip(1).chain(only_list.map(str::to_string)).collect();
    let refused = || ChatError::new(ChatErrorCode::Refused, format!("{} cannot take the arguments", binary.display()));
    let (program, extra_env) = piped_start(binary, &argv, base_env, env).ok_or_else(refused)?;
    let options = PipedOptions { cwd: Some(data_dir.to_path_buf()), extra_env, ..PipedOptions::default() };
    let child = spawn_piped(&program, &options).map_err(|e| failed(e.to_string()))?;
    let (stdin, stdout, process) = child.split();
    let mut cli = ListCli { open: Some((stdin, LineReader::new(stdout, MAX_LINE), process, leave)), runtime: Handle::current() };
    let Some((stdin, lines, ..)) = &mut cli.open else { return Ok(Vec::new()) };
    let requests = format!("{}\n{}\n", control_request(HELLO, "initialize"), control_request(OWN_MODEL, "get_settings"));
    let _ = stdin.write_all(requests.as_bytes()).await;
    let _ = stdin.flush().await;

    let (mut models, mut own) = (None, None);
    while models.is_none() || own.is_none() {
        let wait = if models.is_some() { OWN_MODEL_WAIT } else { Duration::MAX };
        let line = match timeout(wait, lines.next_line()).await {
            Ok(Some(Ok(line))) => line,
            Ok(Some(Err(e))) if models.is_none() => return Err(failed(e.to_string())),
            _ => break,
        };
        if let Some(hello) = answer_to(HELLO, &line) {
            models = Some(told_models(&hello));
        } else if let Some(answer) = answer_to(OWN_MODEL, &line) {
            own = Some(answer);
        }
    }
    Ok(with_own(models.unwrap_or_default(), &own.unwrap_or_default()))
}

struct Process {
    shared: Arc<Shared>,
    /// Lines for stdin, which closes with the sender.
    lines: Option<mpsc::UnboundedSender<String>>,
    reader: JoinHandle<()>,
    command: String,
}

/// A task of its own, so a process that does not read never holds up the thread.
async fn write_lines(mut stdin: ChildStdin, mut lines: mpsc::UnboundedReceiver<String>) {
    while let Some(mut line) = lines.recv().await {
        line.push('\n');
        if stdin.write_all(line.as_bytes()).await.is_err() || stdin.flush().await.is_err() {
            return;
        }
    }
}

/// `ask` writes to the CLI without keeping its stdin open.
async fn read_lines(
    stdout: ChildStdout,
    shared: Arc<Shared>,
    thread: ThreadId,
    events: Arc<dyn EventSink>,
    ask: mpsc::WeakUnboundedSender<String>,
) {
    let mut lines = LineReader::with_gauge(stdout, MAX_LINE, shared.line_bytes.clone());
    while let Some(Ok(line)) = lines.next_line().await {
        if let Some(told) = shared.on_answer(&line) {
            told.into_iter().for_each(|event| events.emit(&thread, event));
            continue;
        }
        let mapped: Vec<_> = {
            let mut mapper = shared.mapper.lock();
            mapper.count_dropped(lines.skipped());
            let events = mapper.on_line(&line);
            events.into_iter().map(|event| (mapper.take_found(&event), event)).collect()
        };
        for (found, event) in mapped {
            let running = match event {
                ThreadEvent::TurnStarted { .. } => Some(true),
                ThreadEvent::TurnEnded { .. } => Some(false),
                _ => None,
            };
            let is_shorter = matches!(&event, ThreadEvent::Notice { key, .. } if is_compact_notice(key));
            events.emit_with(&thread, event, found);
            if (running == Some(false) || is_shorter)
                && let Some(ask) = ask.upgrade()
            {
                let _ = ask.send(context_request());
            }
            if let Some(running) = running {
                shared.turns.send_modify(|t| {
                    t.running = running;
                    t.ended += u64::from(!running);
                });
            }
        }
        shared.skipped.store(lines.skipped(), Ordering::Relaxed);
    }
    let code = {
        let mut process = shared.process.lock().await;
        let code = match timeout(EXIT_WAIT, process.wait()).await {
            Ok(code) => code.ok().flatten(),
            Err(_) => {
                process.kill_tree();
                None
            }
        };
        tokio::time::sleep(STDERR_WAIT).await;
        code
    };
    *shared.exit.lock() = Some(code);
    if !shared.stopping.load(Ordering::SeqCst) {
        let reason = if code == Some(0) { SessionEndReason::Exit } else { SessionEndReason::Crashed };
        events.emit(&thread, ThreadEvent::SessionEnded { reason });
    }
    // After it, so that the thread still knows of the question when it hears of the end.
    shared.no_asides();
    shared.turns.send_modify(|t| t.running = false);
}

/// The Claude session of one thread.
pub struct ClaudeAdapter {
    dirs: ChatDirs,
    deps: Arc<dyn ChatDeps>,
    /// Kept after its end for the diagnostics.
    process: Option<Process>,
}

impl ClaudeAdapter {
    pub fn new(ctx: &AdapterContext) -> ClaudeAdapter {
        ClaudeAdapter { dirs: ChatDirs::in_data_dir(&ctx.data_dir), deps: ctx.deps.clone(), process: None }
    }

    /// The process that takes messages.
    fn live(&self) -> Result<(&Process, &mpsc::UnboundedSender<String>), ChatError> {
        let live = self.process.as_ref().and_then(|p| Some((p, p.lines.as_ref()?)));
        live.ok_or_else(|| ChatError::new(ChatErrorCode::ProcessExited, "no Claude process runs"))
    }

    /// The turns from the one on that was asked to end; `None` when none runs.
    fn ask_to_stop(&self) -> Result<Option<(watch::Receiver<Turns>, Turns)>, ChatError> {
        let mut turns = self.live()?.0.shared.turns.subscribe();
        let before = *turns.borrow_and_update();
        if !before.running {
            return Ok(None);
        }
        let id = Uuid::new_v4().to_string();
        let mut request = json!({ "type": "control_request", "request_id": id, "request": { "subtype": "interrupt" } });
        // The CLI goes on with what it has not read, unless it is told not to. Only then: this also takes a message whose turn
        // has not begun, which would never end.
        let mut mapper = self.live()?.0.shared.mapper.lock();
        if mapper.stopping() {
            request["request"]["cancel_queued"] = json!(true);
        }
        self.write(request.to_string())?;
        drop(mapper);
        Ok(Some((turns, before)))
    }

    fn write(&self, line: String) -> Result<(), ChatError> {
        let gone = |_| ChatError::new(ChatErrorCode::ProcessExited, "the Claude process ended");
        self.live()?.1.send(line).map_err(gone)
    }
}

impl ProviderAdapter for ClaudeAdapter {
    fn caps(&self) -> AdapterCaps {
        CAPS
    }

    fn start(&mut self, spec: SessionSpec, events: Arc<dyn EventSink>) -> BoxFuture<'_, Result<SessionStarted, ChatError>> {
        async move {
            // The answer to a request that expired still reaches the CLI.
            let timeout_ms = question_minutes(self.deps.settings().approval_timeout_minutes) * 60_000;
            let (thread, cwd, model) = (spec.thread.clone(), spec.cwd.clone(), spec.model.clone());
            let resumes = spec.resume.is_some();
            let is_auto = spec.permission == PermissionLevel::Auto;
            let dirs = self.dirs.clone();
            let spawned = tokio::task::spawn_blocking(move || spawn(&spec, &dirs, timeout_ms));
            let Spawned { child, session_id, totals, expired, command } = spawned.await.map_err(|e| failed(e.to_string()))??;
            if expired {
                let key = notices::SESSION_EXPIRED.to_string();
                events.emit(&thread, ThreadEvent::Notice { level: NoticeLevel::Warning, key, params: Default::default() });
            }
            let mut mapper = ClaudeMapper::with_usage_mode(cwd, UsageMode::default());
            mapper.seed_usage_baseline(totals);
            if resumes && !expired {
                mapper.resumed();
            }
            let (stdin, stdout, handle) = child.split();
            let shared = Arc::new(Shared::new(mapper, handle, (session_id.clone(), model.clone())));
            let (lines, queued) = mpsc::unbounded_channel();
            tokio::spawn(write_lines(stdin, queued));
            let reader = tokio::spawn(read_lines(stdout, shared.clone(), thread, events, lines.downgrade()));
            self.process = Some(Process { shared, lines: Some(lines), reader, command });
            self.write(control_request(HELLO, "initialize"))?;
            for request in auto::requests().into_iter().filter(|_| is_auto) {
                self.write(request)?;
            }
            self.write(context_request())?;
            Ok(SessionStarted { provider_session_id: session_id, model, caps: CAPS })
        }
        .boxed()
    }

    /// A message sent into a turn is taken by the CLI at its next opportunity, so both modes write the same line.
    fn send(&mut self, input: UserInput, mode: SendMode) -> BoxFuture<'_, Result<(), ChatError>> {
        async move {
            // Reads the attached images.
            let id = (mode == SendMode::Steer).then(|| Uuid::new_v4().to_string());
            let named = id.clone();
            let encoded = tokio::task::spawn_blocking(move || encode_user(&input, named.as_deref()).map(|line| (line, input)));
            let (line, input) = encoded.await.map_err(|e| failed(e.to_string()))??;
            let shared = &self.live()?.0.shared;
            let Some(id) = id else {
                shared.turns.send_modify(|t| t.running = true);
                return self.write(line);
            };
            // Under the lock: what the CLI says after the message is read after it is noted.
            let mut mapper = shared.mapper.lock();
            self.write(line)?;
            mapper.steered(id, input);
            Ok(())
        }
        .boxed()
    }

    /// After a turn that was not stopped the CLI goes on with these itself.
    fn take_unsent(&mut self, is_gone: bool) -> Vec<UserInput> {
        self.process.as_ref().map(|p| p.shared.mapper.lock().take_unread(is_gone)).unwrap_or_default()
    }

    fn unsent(&self) -> usize {
        self.process.as_ref().map_or(0, |p| p.shared.mapper.lock().unread())
    }

    /// Asks the CLI to end the turn and waits until it did. An error (a version that does not know the request or goes on with
    /// the messages it has not read, a turn that hangs) makes the caller stop the session; the next message resumes it.
    fn interrupt(&mut self) -> BoxFuture<'static, Result<(), ChatError>> {
        let asked = self.ask_to_stop();
        let shared = self.process.as_ref().map(|p| p.shared.clone());
        async move {
            let Some((mut turns, before)) = asked? else { return Ok(()) };
            match timeout(INTERRUPT_WAIT, turns.wait_for(|t| !t.running || t.ended != before.ended)).await {
                Ok(_) if shared.is_some_and(|s| s.mapper.lock().goes_on()) => Err(failed("Claude goes on after the stop")),
                Ok(_) => Ok(()),
                Err(_) => Err(failed("Claude did not stop the turn")),
            }
        }
        .boxed()
    }

    /// Claude's requests come through the MCP tool and are answered there.
    fn respond(&mut self, _request: RequestId, _decision: ApprovalDecision) -> BoxFuture<'_, Result<(), ChatError>> {
        async { Ok(()) }.boxed()
    }

    fn set_model(&mut self, _choice: ModelChoice) -> BoxFuture<'_, Result<bool, ChatError>> {
        async { Ok(false) }.boxed()
    }

    fn take_models(&mut self) -> Vec<ModelInfo> {
        self.process.as_ref().map(|p| std::mem::take(&mut *p.shared.models.lock())).unwrap_or_default()
    }

    /// The command of the CLI itself. How it went comes in its lines, and `/compact` starts no turn it would be asked about.
    fn compact(&mut self) -> BoxFuture<'_, Result<(), ChatError>> {
        let write = || {
            let line = encode_user(&UserInput { text: "/compact".into(), attachments: Vec::new() }, None)?;
            let shared = &self.live()?.0.shared;
            // Under the lock: what the CLI says to it is read after it is noted.
            let mut mapper = shared.mapper.lock();
            self.write(line)?;
            mapper.compacting();
            shared.turns.send_modify(|t| t.running = true);
            Ok(())
        };
        std::future::ready(write()).boxed()
    }

    /// The CLI answers beside its turn and with the conversation it has in its cache.
    fn ask_aside(&mut self, question: String, before: Vec<(String, String)>) -> BoxFuture<'static, Result<String, ChatError>> {
        let live = self.live().map(|(process, lines)| (process.shared.clone(), lines.downgrade()));
        async move {
            let (shared, lines) = live?;
            takes_asides(&shared.side, || shared.aside_error()).await?;
            let id = format!("{ASIDE}{}", Uuid::new_v4());
            let history: Vec<Value> = before.iter().map(|(q, a)| json!({ "question": q, "response": a })).collect();
            let request = json!({ "subtype": "side_question", "question": question, "history": history });
            let line = json!({ "type": "control_request", "request_id": id, "request": request }).to_string();
            let (reply, answer) = oneshot::channel();
            // The one before it, if any, was stopped.
            *shared.aside.lock() = Some((id, reply));
            // One that ended meanwhile let go of the question before this one.
            let lines = lines.upgrade().filter(|_| *shared.side.borrow() != Side::Ended).ok_or_else(|| shared.aside_error())?;
            lines.send(line).map_err(|_| shared.aside_error())?;
            drop(lines);
            answer.await.map_err(|_| shared.aside_error())?
        }
        .boxed()
    }

    fn stop_aside(&mut self) {
        let Some(process) = &self.process else { return };
        let asked = process.shared.aside.lock().take();
        if let Some((id, _)) = asked {
            let _ = self.write(json!({ "type": "control_cancel_request", "request_id": id }).to_string());
        }
    }

    fn asks_on_purpose(&self) -> bool {
        self.process.as_ref().is_none_or(|p| p.shared.auto.lock().asks_on_purpose())
    }

    fn is_planning(&self) -> bool {
        self.process.as_ref().is_some_and(|p| p.shared.auto.lock().is_planning)
    }

    fn stop(&mut self) -> BoxFuture<'_, ()> {
        async move {
            let Some(process) = self.process.as_mut() else { return };
            // Closes stdin. A running turn would go on without it.
            if process.lines.take().is_none() {
                return;
            }
            let shared = &process.shared;
            shared.stopping.store(true, Ordering::SeqCst);
            shared.no_asides();
            let idle = !shared.turns.borrow().running;
            if !idle || timeout(STOP_WAIT, &mut process.reader).await.is_err() {
                process.reader.abort();
                let _ = (&mut process.reader).await;
            }
            // Also what the CLI left running.
            let mut child = shared.process.lock().await;
            child.kill_tree();
            let _ = timeout(EXIT_WAIT, child.wait()).await;
        }
        .boxed()
    }

    fn diagnostics(&self) -> String {
        let Some(Process { shared, command, .. }) = &self.process else { return String::new() };
        let exit = match *shared.exit.lock() {
            None => String::new(),
            Some(code) => format!("exit code: {}\n", code.map_or("none".into(), |c| c.to_string())),
        };
        let skipped = shared.skipped.load(Ordering::Relaxed);
        let unknown = json!(shared.mapper.lock().unknown_counts());
        // Held only while the process ends.
        let stderr = shared.process.try_lock().map(|p| p.stderr_tail()).unwrap_or_default();
        format!("command: {command}\n{exit}skipped lines: {skipped}\nunknown frames: {unknown}\nstderr:\n{stderr}")
    }

    fn pid(&self) -> Option<u32> {
        // Held only while the process ends.
        self.process.as_ref()?.shared.process.try_lock().ok().map(|child| child.pid())
    }

    fn footprint(&self) -> usize {
        let Some(Process { shared, .. }) = &self.process else { return 0 };
        // Held only while the process ends.
        let stderr = shared.process.try_lock().map(|p| p.buffered_bytes()).unwrap_or_default();
        stderr + shared.line_bytes.load(Ordering::Relaxed) + shared.mapper.lock().buffered_bytes()
    }
}

impl Drop for ClaudeAdapter {
    fn drop(&mut self) {
        let Some(process) = &self.process else { return };
        process.shared.no_asides();
        process.reader.abort();
        if let Ok(mut child) = process.shared.process.try_lock() {
            child.kill_tree();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::content::tests::{Seen, encoded, png};

    fn spec(thread: &str) -> SessionSpec {
        SessionSpec {
            thread: ThreadId(thread.into()),
            provider: ProviderId::new("claude").unwrap(),
            binary: "claude".into(),
            cwd: "/p".into(),
            project_root: "/p".into(),
            extra_roots: vec![],
            skill_files: Vec::new(),
            model: None,
            effort: None,
            effort_due: false,
            permission: PermissionLevel::Ask,
            is_level_new: false,
            resume: None,
            fork: false,
            instructions: None,
            mcp: McpGrant { url: "http://127.0.0.1:5000/mcp".into(), token: "tok-123".into(), servers: vec![] },
            base_env: vec![],
            env: vec![],
            agents_json: None,
            strict_mcp: false,
        }
    }

    fn files_for(thread: &str) -> ThreadFiles {
        ThreadFiles {
            mcp_config: format!("/d/chat/mcp/{thread}.json").into(),
            prompt: format!("/d/chat/prompts/{thread}.md").into(),
            auto: "/d/chat/claude-auto.json".into(),
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_side_question_waits_for_what_the_cli_can_and_says_why_it_cannot() {
        let key = async |side: &watch::Sender<Side>| match takes_asides(side, stopped).await {
            Ok(()) => "can".to_string(),
            Err(e) => e.key.unwrap_or(e.message),
        };
        let of = |side: Side| watch::Sender::new(side);
        assert_eq!(key(&of(Side::Can)).await, "can");
        assert_eq!(key(&of(Side::Cannot)).await, notices::CLAUDE_NO_ASIDES);
        assert_eq!(key(&of(Side::Ended)).await, stopped().message);
        // A CLI that is slow is not an old one.
        assert_eq!(key(&of(Side::Unknown)).await, notices::CLAUDE_STILL_STARTS);
        // One that ends is not waited for.
        let (side, begun) = (of(Side::Unknown), tokio::time::Instant::now());
        let end = async {
            tokio::time::sleep(Duration::from_secs(1)).await;
            side.send_replace(Side::Ended);
        };
        assert_eq!(tokio::join!(key(&side), end).0, stopped().message);
        assert_eq!(begun.elapsed(), Duration::from_secs(1));
    }

    /// What a process that only prints `lines` tells.
    async fn seen_of(lines: &[Value]) -> Arc<Seen> {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("out.jsonl");
        std::fs::write(&file, lines.iter().map(|line| format!("{line}\n")).collect::<String>()).unwrap();
        let print =
            if cfg!(windows) { ("cmd.exe", vec!["/d".into(), "/c".into(), "type".into()]) } else { ("/bin/cat", Vec::new()) };
        let args = print.1.into_iter().chain([file.into_os_string()]).collect();
        let program = unimux_exec::Program::Args { program: print.0.into(), args };
        let (_stdin, stdout, handle) = spawn_piped(&program, &PipedOptions::default()).unwrap().split();
        let shared = Arc::new(Shared::new(ClaudeMapper::new("/p".into()), handle, ("s".into(), None)));
        let seen = Seen::new();
        let (ask, _) = mpsc::unbounded_channel();
        read_lines(stdout, shared, ThreadId("t".into()), seen.clone(), ask.downgrade()).await;
        seen
    }

    /// The rows of 2.1.358, without what nobody reads here.
    fn hello() -> Value {
        let row = |id: &str, resolved: &str, name: &str| json!({ "value": id, "resolvedModel": resolved, "displayName": name, "supportedEffortLevels": ["low", "max"] });
        json!({ "models": [
            row("default", "claude-opus-5-6", "Default (recommended)"), row("opus", "claude-opus-5-6", "Opus"),
            row("fable", "claude-fable-5-2", "Fable"), row("sonnet", "claude-sonnet-5-6", "Sonnet"),
            row("claude-opus-5-5[1m]", "claude-opus-5-5", "Opus 5.5"),
        ] })
    }

    #[test]
    fn a_name_without_a_version_gets_the_one_of_its_model() {
        let named = |name, resolved| with_version(name, resolved);
        assert_eq!(named("Opus", "claude-opus-5-6"), "Opus 5.6");
        assert_eq!(named("Opus (1M context)", "claude-opus-5-6[1m]"), "Opus 5.6 (1M context)");
        assert_eq!(named("Haiku", "claude-haiku-4-5-20251001"), "Haiku 4.5");
        assert_eq!(named("Fable", "claude-fable-5"), "Fable 5");
        for (name, resolved) in [("Opus 5.5", "claude-opus-5-5"), ("Default", "claude-opus-5-6"), ("Opus", "opus"), ("Mine", "")]
        {
            assert_eq!(named(name, resolved), name);
        }
    }

    #[test]
    fn the_model_that_runs_without_a_choice_is_marked() {
        let marked = |own: Value| {
            let models = with_own(told_models(&hello()), &own).into_iter();
            models.filter(|m| m.default && m.id != NO_MODEL).map(|m| m.label).collect::<Vec<_>>()
        };
        // A CLI that does not say it: its default.
        assert_eq!(marked(Value::Null), ["Opus 5.6"]);
        assert_eq!(
            marked(json!({ "effective": { "model": "sonnet" }, "applied": { "model": "claude-sonnet-5-6" } })),
            ["Sonnet 5.6"]
        );
        let own = json!({ "effective": { "model": "claude-opus-5-5[1m]" }, "applied": { "model": "claude-opus-5-5" } });
        assert_eq!(marked(own), ["Opus 5.5"]);
        // A variable names another one than the settings.
        assert_eq!(
            marked(json!({ "effective": { "model": "sonnet" }, "applied": { "model": "claude-fable-5-2" } })),
            ["Fable 5.2"]
        );
        // One that is not in the list is never called by the name of another.
        assert!(marked(json!({ "effective": {}, "applied": { "model": "their-own" } })).is_empty());
    }

    #[tokio::test]
    async fn the_pictures_of_a_result_go_out_with_its_call() {
        let call = json!({ "type": "tool_use", "id": "t", "name": "Read", "input": { "file_path": "/p/a.png" } });
        let image =
            json!({ "type": "image", "source": { "type": "base64", "media_type": "image/png", "data": encoded(&png()) } });
        let result = json!({ "type": "tool_result", "tool_use_id": "t", "content": [image] });
        let lines = [
            json!({ "type": "assistant", "message": { "id": "m", "role": "assistant", "content": [call] } }),
            json!({ "type": "user", "message": { "role": "user", "content": [result] } }),
        ];
        assert_eq!(seen_of(&lines).await.completed(), [(1, Vec::new())]);
    }

    #[test]
    fn argv_for_a_new_and_a_resumed_thread() {
        let mut spec = spec("t1");
        spec.model = Some("sonnet".into());
        spec.permission = PermissionLevel::Auto;
        spec.extra_roots = vec!["/extra".into()];
        spec.instructions = Some("be brief".into());
        let files = files_for("t1");
        #[rustfmt::skip]
        assert_eq!(claude_argv(&spec, &files, &ClaudeSession::New("s-1".into())), [
            "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
            "--session-id", "s-1", "--model", "sonnet", "--permission-mode", "acceptEdits", "--settings", "/d/chat/claude-auto.json",
            "--permission-prompt-tool", "mcp__unimux__approval", "--mcp-config", "/d/chat/mcp/t1.json",
            "--append-system-prompt-file", "/d/chat/prompts/t1.md", "--add-dir", "/extra",
        ]);
        spec.fork = true;
        let argv = claude_argv(&spec, &files, &ClaudeSession::Resume("s-1".into()));
        assert!(argv.windows(3).any(|w| w == ["--resume", "s-1", "--fork-session"]));
        for (level, mode) in [(PermissionLevel::Ask, "default"), (PermissionLevel::Full, "bypassPermissions")] {
            spec.permission = level;
            let argv = claude_argv(&spec, &files, &ClaudeSession::New("x".into()));
            assert!(argv.windows(2).any(|w| w == ["--permission-mode", mode]));
            assert!(!argv.iter().any(|a| a == "--settings"));
        }
    }

    #[test]
    fn strict_servers_and_subagents_are_passed_when_the_agent_has_them() {
        let mut spec = spec("t1");
        let new = ClaudeSession::New("s".into());
        let has = |spec: &SessionSpec, flag: &str| claude_argv(spec, &files_for("t1"), &new).iter().any(|a| a == flag);
        assert!(!has(&spec, "--strict-mcp-config") && !has(&spec, "--agents"));
        spec.strict_mcp = true;
        spec.agents_json = Some(json!({ "reviewer": { "description": "d", "prompt": "p" } }));
        assert!(has(&spec, "--strict-mcp-config"));
        let argv = claude_argv(&spec, &files_for("t1"), &new);
        let agents = argv.iter().position(|a| a == "--agents").unwrap();
        assert_eq!(serde_json::from_str::<Value>(&argv[agents + 1]).unwrap(), spec.agents_json.unwrap());
    }

    #[test]
    fn the_token_is_in_the_config_file_not_the_argv() {
        let grant = McpGrant { url: "http://127.0.0.1:5000/mcp".into(), token: "tok-123".into(), servers: vec![] };
        let cfg: Value = serde_json::from_str(&claude_mcp_config(&grant, 1_860_000)).unwrap();
        assert_eq!(cfg["mcpServers"]["unimux"]["headers"]["Authorization"], "Bearer tok-123");
        assert_eq!(cfg["mcpServers"]["unimux"]["timeout"], 1_860_000);
        assert_eq!(cfg["mcpServers"]["unimux"]["type"], "http");
        let argv = claude_argv(&spec("t1"), &files_for("t1"), &ClaudeSession::New("s".into()));
        assert!(!argv.iter().any(|a| a.contains("tok-123")));
    }

    #[test]
    fn claude_mcp_config_includes_user_servers() {
        let mut spec = spec("t1");
        spec.mcp.servers = vec![crate::testing::user_server()];
        let text = claude_mcp_config(&spec.mcp, 1);
        let servers = serde_json::from_str::<Value>(&text).unwrap()["mcpServers"].take();
        assert_eq!(servers.as_object().unwrap().keys().collect::<Vec<_>>(), ["unimux", "gh"]);
        assert_eq!(servers["gh"]["env"], json!({ "LOG": "1", "GH_TOKEN": "${GH_TOKEN}" }));
        assert!(!text.contains("s3cr3t"));
        // Also while unimux's own server does not listen.
        spec.mcp.url.clear();
        let argv = claude_argv(&spec, &files_for("t1"), &ClaudeSession::New("s".into()));
        assert!(argv.iter().any(|a| a == "--mcp-config"));
    }

    #[test]
    fn a_server_that_does_not_listen_is_left_out() {
        let mut spec = spec("t1");
        spec.mcp.url.clear();
        let argv = claude_argv(&spec, &files_for("t1"), &ClaudeSession::New("s".into()));
        assert!(!argv.iter().any(|a| a == "--mcp-config" || a == "--permission-prompt-tool"));
        assert_eq!(claude_mcp_config(&spec.mcp, 1), r#"{"mcpServers":{}}"#);
    }

    #[test]
    fn a_session_is_found_with_the_last_totals_it_saved() {
        let home = tempfile::tempdir().unwrap();
        assert!(session_file(home.path(), "s1").unwrap().is_none());
        let project = home.path().join("projects").join("D--work");
        std::fs::create_dir_all(&project).unwrap();
        let state = |n: u64| json!({ "type": "cost-state", "modelUsage": { "m": { "outputTokens": n, "costUSD": 0.5 } } });
        let quote = json!({ "type": "user", "message": { "content": "\"cost-state\"" } });
        let text = format!("{}\n{}\n{quote}\n{{\"torn", state(5), state(9));
        std::fs::write(project.join("s1.jsonl"), text).unwrap();
        let file = session_file(home.path(), "s1").unwrap().unwrap();
        assert_eq!(saved_totals(&file).unwrap()["m"].tokens.output, Some(9));
        assert!(session_file(home.path(), "s2").unwrap().is_none());
    }
}
