//! One Codex thread on the shared app-server: the adapter the actor drives, and the session that turns what the server says
//! about the thread into its events.

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use futures::future::BoxFuture;
use parking_lot::Mutex;
use serde_json::{Map, Value, json};
use tokio::runtime::Handle;
use tokio::sync::{Notify, oneshot};
use tokio::task::JoinHandle;
use unimux_agents::launch::user_mcp;
use unimux_providers::flavor::{CODEX_GATEWAY, codex_gateway_config};
use unimux_providers::{ProviderDescriptor, ProviderId};
use uuid::Uuid;

use super::host::CodexHost;
use super::map::{CodexMapper, decision_result, policy_for, turn_input};
use crate::adapter::{
    AdapterCaps, ApprovalDecision, ChatError, ChatErrorCode, EventSink, McpGrant, PermissionLevel, ProviderAdapter, SendMode,
    SessionSpec, SessionStarted, UserInput,
};
use crate::approvals::question_minutes;
use crate::aside::{Listener, as_message, stopped, until_stopped};
use crate::event::{ApprovalRequest, NoticeLevel, SessionEndReason, ThreadEvent};
use crate::factory::AdapterContext;
use crate::footprint::serialized;
use crate::hosts::{HostKey, HostPools, env_hash};
use crate::ids::{RequestId, ThreadId};
use crate::jsonrpc::RpcError;
use crate::mcp_inject;
use crate::notices;
use crate::thread::{ModelChoice, ModelInfo};

/// How long one tool call of the unimux MCP server may take at least.
const MCP_TOOL_TIMEOUT_SEC: u64 = 600;

/// The same when the call may wait for the user: [`question_minutes`], so the answer to a question that expired still reaches
/// Codex.
fn tool_timeout(approval_minutes: u32) -> u64 {
    (question_minutes(approval_minutes) * 60).max(MCP_TOOL_TIMEOUT_SEC)
}
/// How long a stop waits for each of its calls; the app's exit gives all sessions 800 ms.
const STOP_WAIT: Duration = Duration::from_millis(300);
/// How long a turn may take to end after Codex took the stop. One that does not end keeps its thread working for good.
const END_WAIT: Duration = Duration::from_secs(5);
/// How long the two calls that end a side question may take.
const BESIDE_WAIT: Duration = Duration::from_secs(10);

/// The models a Codex thread can pick, from a process that runs now, at best one with the env of the hash `env`; empty
/// without one. The flag tells whether it has that env.
pub async fn models(pools: &HostPools, provider: &str, env: u64) -> (Vec<ModelInfo>, bool) {
    let same = pools.codex.find(provider, |host: &CodexHost| host.takes(None) && host.env_hash == env);
    match same.or_else(|| pools.codex.find(provider, |host: &CodexHost| host.takes(None))) {
        Some(host) => (host.models().await, host.env_hash == env),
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
    Ok(side_host(descriptor, provider, binary, base_env, env, args, cwd).await?.models().await)
}

/// How long Codex may take to put one session away.
const ARCHIVE_WAIT: Duration = Duration::from_secs(10);

/// Asks a process started only for that to put the sessions into the archive of Codex; it ends with the last answer. Answers the
/// sessions it did not take: an older Codex does not know the call, and a session may be gone already.
pub(crate) async fn archive_with_new(
    descriptor: &ProviderDescriptor,
    provider: &ProviderId,
    binary: PathBuf,
    base_env: Vec<(String, String)>,
    env: Vec<(String, String)>,
    args: &[String],
    cwd: &Path,
    ids: Vec<String>,
) -> Vec<String> {
    let Ok(host) = side_host(descriptor, provider, binary, base_env, env, args, cwd).await else { return ids };
    let mut left = Vec::new();
    for id in ids {
        let asked = tokio::time::timeout(ARCHIVE_WAIT, host.call("thread/archive", json!({ "threadId": id }))).await;
        if !matches!(asked, Ok(Ok(_))) {
            left.push(id);
        }
    }
    left
}

/// A process beside the sessions, ready for calls.
async fn side_host(
    descriptor: &ProviderDescriptor,
    provider: &ProviderId,
    binary: PathBuf,
    base_env: Vec<(String, String)>,
    env: Vec<(String, String)>,
    args: &[String],
    cwd: &Path,
) -> Result<Arc<CodexHost>, ChatError> {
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
    let host = CodexHost::spawn(descriptor, &spec, args, cwd)?;
    if let Err(e) = host.ready().await {
        return Err(host.error(e, &spec).await);
    }
    Ok(host)
}

/// A request of the server that waits for the user.
struct Pending {
    id: Value,
    method: String,
    request: ApprovalRequest,
}

struct State {
    mapper: CodexMapper,
    /// `turn/start` was sent and its turn has not ended.
    busy: bool,
    /// The server's id of the turn that started last, and of the one that ended last. The answer to `turn/start` and
    /// `turn/started` come in either order, the end of a short turn may even come before the answer is read.
    started: Option<String>,
    ended: Option<String>,
    pending: HashMap<RequestId, Pending>,
    /// The messages of `turn/steer` that Codex has not read yet, by the id it shows them with, the oldest first. A stop makes
    /// it forget them.
    unread: VecDeque<(String, UserInput)>,
}

/// The thread's end of the connection.
pub(super) struct Session {
    thread: ThreadId,
    sink: Arc<dyn EventSink>,
    state: Mutex<State>,
    /// A turn began or ended, or the process ended.
    turn_over: Notify,
    /// The session of a side question: nobody is asked for it, so what it wants to do is refused.
    is_beside: bool,
}

impl Session {
    pub(super) fn new(thread: ThreadId, sink: Arc<dyn EventSink>, mapper: CodexMapper) -> Session {
        let state = State { mapper, busy: false, started: None, ended: None, pending: HashMap::new(), unread: VecDeque::new() };
        Session { thread, sink, state: Mutex::new(state), turn_over: Notify::new(), is_beside: false }
    }

    pub(super) fn notification(&self, method: &str, params: &Value) {
        // Held while emitting: the events of two messages must not mix.
        let mut state = self.state.lock();
        let turn = || params["turn"]["id"].as_str().map(str::to_string);
        match method {
            "turn/started" => {
                state.started = turn();
                state.busy = true;
            }
            "turn/completed" => {
                state.ended = turn();
                state.busy = false;
                if params["turn"]["status"] == "completed" {
                    state.unread.clear();
                }
            }
            "item/started" | "item/completed" => {
                if let Some(id) = params["item"]["clientId"].as_str() {
                    state.unread.retain(|(unread, _)| unread != id);
                }
            }
            // Answered, or no longer of interest to the server.
            "serverRequest/resolved" => state.pending.retain(|_, p| p.id != params["requestId"]),
            _ => {}
        }
        for event in state.mapper.on_notification(method, params) {
            let found = state.mapper.take_found(&event);
            self.sink.emit_with(&self.thread, event, found);
        }
        if matches!(method, "turn/started" | "turn/completed") {
            self.turn_over.notify_waiters();
        }
    }

    /// Asks the user; `false` when `method` is no question, or none for them.
    pub(super) fn ask(&self, id: &Value, method: &str, params: &Value) -> bool {
        if self.is_beside {
            return false;
        }
        let mut state = self.state.lock();
        let Some(request) = state.mapper.approval_for(method, params) else { return false };
        let pending = Pending { id: id.clone(), method: method.to_string(), request: request.clone() };
        state.pending.insert(request.request_id.clone(), pending);
        self.sink.emit(&self.thread, ThreadEvent::Approval { request });
        true
    }

    pub(super) fn process_ended(&self) {
        let mut state = self.state.lock();
        let reason = if state.busy { SessionEndReason::Crashed } else { SessionEndReason::Exit };
        state.ended = state.started.clone();
        self.sink.emit(&self.thread, ThreadEvent::SessionEnded { reason });
        self.turn_over.notify_waiters();
    }

    /// The turn that runs. The one of a summary is known only once the server tells of it.
    async fn running_turn(&self) -> Option<String> {
        let begun = async {
            loop {
                let over = self.turn_over.notified();
                tokio::pin!(over);
                over.as_mut().enable();
                if !self.state.lock().busy || self.active_turn().is_some() {
                    return;
                }
                over.await;
            }
        };
        let _ = tokio::time::timeout(END_WAIT, begun).await;
        self.active_turn()
    }

    /// Waits until `turn` no longer runs.
    async fn until_over(&self, turn: &str) {
        loop {
            let over = self.turn_over.notified();
            tokio::pin!(over);
            // Before the look: an end right after it is not missed.
            over.as_mut().enable();
            if self.active_turn().as_deref() != Some(turn) {
                return;
            }
            over.await;
        }
    }

    /// The bytes of the requests and items that are not finished.
    fn buffered_bytes(&self) -> usize {
        let state = self.state.lock();
        let pending: usize = state.pending.values().map(|p| p.method.capacity() + serialized(&p.request)).sum();
        pending + state.mapper.buffered_bytes()
    }

    fn active_turn(&self) -> Option<String> {
        let state = self.state.lock();
        state.started.clone().filter(|turn| state.ended.as_ref() != Some(turn))
    }
}

/// A session attached to its host.
struct Live {
    host: Arc<CodexHost>,
    /// The server's id of the thread.
    id: String,
    session: Arc<Session>,
}

impl Live {
    /// Whether the process has other sessions; with its last one it ends.
    fn is_shared(&self) -> bool {
        Arc::strong_count(&self.host) > 1
    }

    fn attach(host: &Arc<CodexHost>, id: &str, session: &Arc<Session>) -> Result<Live, RpcError> {
        host.attach(id, session)?;
        Ok(Live { host: host.clone(), id: id.to_string(), session: session.clone() })
    }

    async fn start_turn(&self, input: &Value, choice: Option<&ModelChoice>) -> Result<(), RpcError> {
        self.session.state.lock().busy = true;
        let mut params = json!({ "threadId": self.id, "input": input });
        let model = choice.and_then(|choice| choice.model.as_deref());
        for (key, value) in [("model", model), ("effort", choice.and_then(|choice| choice.effort.as_deref()))] {
            if let Some(value) = value {
                params[key] = value.into();
            }
        }
        let answer = self.host.call("turn/start", params).await;
        let mut state = self.session.state.lock();
        match answer {
            Ok(answer) => {
                state.started = answer["turn"]["id"].as_str().map(str::to_string).or(state.started.take());
                if let Some(model) = model {
                    state.mapper.set_model(model);
                }
                Ok(())
            }
            Err(e) => {
                // Without an answer the turn may run all the same; an ended process ends it as a crash.
                state.busy = matches!(e.code, RpcError::TIMEOUT | RpcError::CLOSED);
                Err(e)
            }
        }
    }

    fn diagnostics(&self) -> String {
        let state = self.session.state.lock();
        format!("{}unknown messages: {:?}\n", self.host.diagnostics(), state.mapper.unknown_counts())
    }
}

impl Drop for Live {
    fn drop(&mut self) {
        self.host.detach(&self.id);
    }
}

/// The copy of a thread that answers one side question. The server keeps it in memory alone, and forgets it once this is gone.
struct Fork {
    live: Option<Live>,
    runtime: Handle,
}

impl Drop for Fork {
    fn drop(&mut self) {
        let Some(live) = self.live.take() else { return };
        self.runtime.spawn(async move {
            let calls = async {
                if let Some(turn) = live.session.running_turn().await {
                    let _ = live.host.call("turn/interrupt", json!({ "threadId": live.id, "turnId": turn })).await;
                }
                let _ = live.host.call("thread/unsubscribe", json!({ "threadId": live.id })).await;
            };
            let _ = tokio::time::timeout(BESIDE_WAIT, calls).await;
        });
    }
}

/// What a side question needs of its thread.
#[derive(Clone)]
struct Beside {
    cwd: PathBuf,
    env: Vec<(String, String)>,
    home: PathBuf,
    /// The model and the effort of the thread as far as the user chose them.
    choice: ModelChoice,
}

/// The params of the fork that answers a side question. Nothing of [`open_params`]: with the servers of the thread and its token
/// it could act in the name of the chat. The folder counts as not trusted, so that Codex reads no config of the project, and
/// what else reaches out of the sandbox stays off: the user's own MCP servers (`servers`, by name), plugins, the apps of the
/// account and the search on the web.
///
/// VERIFIED with 0.174.0 (`config/read` and `experimentalFeature/list`), without a sign-in: the settings join those of the
/// user's config.toml and win over them. `connectors` is the old name of `apps`, read after it: one that stands in the config
/// turns the apps on again. A `mcp_servers` table, also an empty one, takes the place of the servers on the command line.
fn beside_params(thread: &str, beside: &Beside, servers: &[String], has_sandbox: bool) -> Value {
    let folder = beside.cwd.to_string_lossy();
    // Without a sandbox Codex asks before each command, and is refused.
    let approval_policy = if has_sandbox { "never" } else { "untrusted" };
    // By a table, not by a dotted path: a name may have a dot or a quote. Codex joins it with the user's own table.
    let off: Map<String, Value> = servers.iter().map(|name| (name.clone(), json!({ "enabled": false }))).collect();
    let mut config = json!({
        "projects": { folder.clone(): { "trust_level": "untrusted" } },
        "mcp_servers": off,
        "features.plugins": false,
        "features.apps": false,
        "features.connectors": false,
        "web_search": "disabled",
    });
    if let Some(effort) = &beside.choice.effort {
        config["model_reasoning_effort"] = effort.as_str().into();
    }
    json!({
        "threadId": thread, "ephemeral": true, "excludeTurns": true, "cwd": folder, "sandbox": "read-only",
        "approvalPolicy": approval_policy, "approvalsReviewer": "user", "disableImplicitProjectTrust": true, "config": config,
    })
}

/// Asks `question` in a new fork of the thread `id`. One for each question: a fork that is kept would not know what was said in
/// the chat since.
async fn ask_beside(host: Arc<CodexHost>, id: String, beside: Beside, question: String) -> Result<String, ChatError> {
    let home = beside.home.clone();
    let servers = tokio::task::spawn_blocking(move || user_mcp::read_codex_config_servers(&home));
    // One that nobody switched off could act.
    let unread = |why: String| ChatError::new(ChatErrorCode::Refused, why).with_key(notices::CODEX_CONFIG);
    let servers = servers.await.map_err(|e| unread(e.to_string()))?.map_err(unread)?;
    let servers: Vec<String> = servers.keys().cloned().collect();
    let mut params = beside_params(&id, &beside, &servers, host.has_sandbox().await);
    set_config(&mut params, &host.gateway_config(&beside.env));
    // A fork takes the model and the effort of its config, not those of the thread.
    keep_model(&saved_thread(&host, &id).await, &mut params);
    if let Some(model) = &beside.choice.model {
        params["model"] = model.as_str().into();
    }
    let (listener, answer) = Listener::new();
    let mut session = Session::new(ThreadId(String::new()), listener, CodexMapper::resumed());
    session.is_beside = true;
    // In a task of its own, which goes on when nobody waits any more: the server makes the copy all the same, and it goes with
    // the drop of what the task gives back.
    let opened = tokio::spawn(async move {
        let opened = host.call("thread/fork", params).await?;
        let (live, _) = attach_opened(&host, Arc::new(session), &opened)?;
        Ok::<_, RpcError>(Fork { live: Some(live), runtime: Handle::current() })
    });
    let fork = opened.await.map_err(|e| ChatError::new(ChatErrorCode::Failed, e.to_string()))?.map_err(chat_error)?;
    let input = turn_input(&UserInput { text: question, attachments: Vec::new() })?;
    if let Some(live) = &fork.live {
        live.start_turn(&input, None).await.map_err(chat_error)?;
    }
    answer.await.map_err(|_| stopped())?
}

/// The adapter of one Codex thread.
pub struct CodexAdapter {
    ctx: AdapterContext,
    live: Option<Live>,
    /// The model and the effort the next turn switches to.
    next: Option<ModelChoice>,
    beside: Option<Beside>,
    /// Ends the side question under way with its drop.
    aside: Option<oneshot::Sender<()>>,
    /// Reads the limits and the models of the account.
    limits: Option<JoinHandle<()>>,
    /// The models the server listed, until the actor takes them.
    told: Arc<Mutex<Vec<ModelInfo>>>,
    /// The diagnostics of the session that ended.
    last: String,
}

impl CodexAdapter {
    pub fn new(ctx: &AdapterContext) -> CodexAdapter {
        CodexAdapter {
            ctx: ctx.clone(),
            live: None,
            next: None,
            beside: None,
            aside: None,
            limits: None,
            told: Arc::default(),
            last: String::new(),
        }
    }

    fn live(&self) -> Result<&Live, ChatError> {
        self.live.as_ref().ok_or_else(|| ChatError::new(ChatErrorCode::ProcessExited, "no Codex session"))
    }

    async fn open(&mut self, spec: &SessionSpec, sink: &Arc<dyn EventSink>) -> Result<SessionStarted, ChatError> {
        let tool_timeout_sec = tool_timeout(self.ctx.deps.settings().approval_timeout_minutes);
        let descriptor = self.ctx.deps.descriptor(&spec.provider);
        let descriptor = descriptor.ok_or_else(|| ChatError::new(ChatErrorCode::NotInstalled, "unknown provider"))?;
        let home = descriptor.account_home_env.as_ref().and_then(|name| spec.env.iter().rev().find(|(k, _)| k == name));
        let key = HostKey {
            provider: spec.provider.as_str().to_string(),
            home: home.map(|(_, dir)| dir.into()),
            root: None,
            env_hash: env_hash(&spec.env),
            // The MCP servers are in the config of each thread.
            thread: None,
        };
        let resume = spec.resume.as_deref().filter(|_| !spec.fork);
        loop {
            let takes = |host: &CodexHost| host.takes(resume);
            let args = || self.ctx.deps.extra_args(&spec.provider);
            let spawn = || CodexHost::spawn(&descriptor, spec, &args(), &self.ctx.data_dir);
            let (host, new) = self.ctx.pools.codex.get_or_insert(&key, takes, spawn)?;
            match open_thread(&host, spec, tool_timeout_sec, sink).await {
                Ok((live, started)) => {
                    self.live = Some(live);
                    self.beside = Some(Beside {
                        cwd: spec.cwd.clone(),
                        env: spec.env.clone(),
                        home: codex_home(spec),
                        choice: ModelChoice { model: spec.model.clone(), effort: spec.effort.clone() },
                    });
                    // Once for each time it is chosen: "Auto" promises work without questions.
                    let is_news = spec.resume.is_none() || spec.is_level_new;
                    if spec.permission == PermissionLevel::Auto && is_news && !host.has_sandbox().await {
                        let (level, key) = (NoticeLevel::Info, notices::CODEX_NO_SANDBOX.to_string());
                        sink.emit(&spec.thread, ThreadEvent::Notice { level, key, params: Default::default() });
                    }
                    return Ok(started);
                }
                // The shared process ended under another thread just now: a new one takes this thread.
                Err(e) if e.code == RpcError::CLOSED && !new => {}
                Err(e) => return Err(host.error(e, spec).await),
            }
        }
    }

    /// The models of the account, and its limits before the server reports them on its own.
    fn read_account(&mut self) {
        let Some(live) = &self.live else { return };
        let (peer, session) = (live.host.peer().clone(), live.session.clone());
        let (models, told) = (live.host.models(), self.told.clone());
        self.limits = Some(tokio::spawn(async move {
            *told.lock() = models.await;
            // Refused without a sign-in to ChatGPT.
            if let Ok(answer) = peer.call("account/rateLimits/read", Value::Null, Some(Duration::from_secs(30))).await {
                session.notification("account/rateLimits/updated", &json!({ "rateLimits": answer["rateLimits"] }));
            }
        }));
    }

    async fn deliver(&mut self, input: UserInput, mode: SendMode) -> Result<(), ChatError> {
        // Looks at the attached images.
        let encoded = tokio::task::spawn_blocking(move || turn_input(&input).map(|encoded| (encoded, input))).await;
        let (input, message) = encoded.map_err(|e| ChatError::new(ChatErrorCode::Failed, e.to_string()))??;
        let live = self.live()?;
        let turn = live.session.active_turn().filter(|_| mode == SendMode::Steer);
        if let Some(turn) = turn {
            let id = Uuid::new_v4().to_string();
            let params = json!({ "threadId": live.id, "input": input, "expectedTurnId": turn, "clientUserMessageId": id });
            // Before the call: Codex may read it before its answer is read here.
            live.session.state.lock().unread.push_back((id.clone(), message));
            let answer = live.host.call("turn/steer", params).await;
            if answer.is_err() {
                live.session.state.lock().unread.retain(|(unread, _)| *unread != id);
            }
            match answer {
                Ok(_) => return Ok(()),
                Err(e) if matches!(e.code, RpcError::TIMEOUT | RpcError::CLOSED) => return Err(chat_error(e)),
                // The turn has just ended: the message starts the next one.
                Err(_) => {}
            }
        }
        live.start_turn(&input, self.next.as_ref()).await.map_err(chat_error)?;
        if let (Some(choice), Some(beside)) = (self.next.take(), self.beside.as_mut()) {
            beside.choice = choice;
        }
        Ok(())
    }

    /// Ends the running turn and waits for its end; nothing to do when it has just ended by itself. An error closes the session
    /// of this thread alone: the process goes on for the others, and maybe the turn with it, so the user hears of that.
    fn interrupt_turn(&self) -> BoxFuture<'static, Result<(), ChatError>> {
        // `is_shared` counts the holders of the host: before this one.
        let live = self.live().map(|live| (live.is_shared(), live.host.clone(), live.id.clone(), live.session.clone()));
        Box::pin(async move {
            let (is_shared, host, id, session) = live?;
            let Some(turn) = session.running_turn().await else { return Ok(()) };
            let unconfirmed = |error: ChatError| if is_shared { error.with_key(notices::STOP_NOT_CONFIRMED) } else { error };
            match host.call("turn/interrupt", json!({ "threadId": id, "turnId": turn })).await {
                Err(e) if session.active_turn().as_ref() == Some(&turn) => {
                    // A process that has ended works on nothing.
                    Err(if e.code == RpcError::CLOSED { chat_error(e) } else { unconfirmed(chat_error(e)) })
                }
                _ => tokio::time::timeout(END_WAIT, session.until_over(&turn))
                    .await
                    .map_err(|_| unconfirmed(ChatError::new(ChatErrorCode::Failed, "Codex did not end the turn"))),
            }
        })
    }

    /// The answer comes with the end of a turn that the server starts by itself.
    async fn sum_up(&self) -> Result<(), ChatError> {
        let live = self.live()?;
        live.session.state.lock().busy = true;
        let answer = live.host.call("thread/compact/start", json!({ "threadId": live.id })).await;
        if let Err(e) = answer {
            live.session.state.lock().busy = matches!(e.code, RpcError::TIMEOUT | RpcError::CLOSED);
            return Err(chat_error(e));
        }
        Ok(())
    }

    async fn leave(&mut self) {
        self.aside = None;
        if let Some(limits) = self.limits.take() {
            limits.abort();
        }
        let _ = tokio::time::timeout(STOP_WAIT, self.interrupt_turn()).await;
        let Some(live) = self.live.take() else { return };
        let pending = std::mem::take(&mut live.session.state.lock().pending);
        for Pending { id, method, request } in pending.into_values() {
            let denied = ApprovalDecision { option_id: "deny".into(), ..Default::default() };
            live.host.peer().respond(id, Ok(decision_result(&method, &request, &denied)));
        }
        if live.is_shared() {
            let unsubscribe = live.host.call("thread/unsubscribe", json!({ "threadId": live.id }));
            let _ = tokio::time::timeout(STOP_WAIT, unsubscribe).await;
        }
        self.last = live.diagnostics();
    }
}

impl Drop for CodexAdapter {
    fn drop(&mut self) {
        if let Some(limits) = self.limits.take() {
            limits.abort();
        }
    }
}

fn chat_error(error: RpcError) -> ChatError {
    let code = if error.code == RpcError::CLOSED { ChatErrorCode::ProcessExited } else { ChatErrorCode::Failed };
    ChatError::new(code, error.message)
}

/// The CODEX_HOME the process of `spec` sees.
fn codex_home(spec: &SessionSpec) -> PathBuf {
    let own = spec.base_env.iter().chain(&spec.env).rev().find(|(name, _)| name == "CODEX_HOME");
    own.filter(|(_, dir)| !dir.is_empty()).map_or_else(unimux_core::home::codex_dir, |(_, dir)| dir.into())
}

/// Starts, resumes or forks the thread of `spec` on `host`.
async fn open_thread(
    host: &Arc<CodexHost>,
    spec: &SessionSpec,
    tool_timeout_sec: u64,
    sink: &Arc<dyn EventSink>,
) -> Result<(Live, SessionStarted), RpcError> {
    host.ready().await?;
    let mut params = open_params(spec, tool_timeout_sec, spec.permission == PermissionLevel::Full || host.has_sandbox().await);
    let gateway = host.gateway_config(&spec.env);
    set_config(&mut params, &gateway);
    let home = codex_home(spec);
    let session = |mapper: CodexMapper| Arc::new(Session::new(spec.thread.clone(), sink.clone(), mapper.in_home(home.clone())));
    let new_thread = async || {
        let answer = host.call("thread/start", params.clone()).await?;
        attach_opened(host, session(CodexMapper::new()), &answer)
    };
    let Some(known) = &spec.resume else { return new_thread().await };
    let mut params = params.clone();
    params["threadId"] = known.as_str().into();
    // The history of a long thread would not fit in a line, and we have our own.
    params["excludeTurns"] = true.into();
    let fork = async |params: Value| {
        let answer = host.call("thread/fork", params).await?;
        attach_opened(host, session(CodexMapper::resumed()), &answer)
    };
    if spec.fork {
        return fork(params).await;
    }
    // Codex resumes a thread only with the provider it was saved under. One that has to change it, because the user set or
    // removed the gateway since, goes on as a fork, which takes the provider of its config.
    let wanted = codex_gateway_config(&spec.env);
    if !wanted.is_empty() {
        let saved = saved_thread(host, known).await;
        let moves = saved["modelProvider"].as_str().is_some_and(|provider| provider != CODEX_GATEWAY);
        if (moves || !gateway.is_empty()) && spec.model.is_none() {
            keep_model(&saved, &mut params);
        }
        if moves {
            set_config(&mut params, &wanted);
            return fork(params).await;
        }
    }
    if let Some(model) = spec.model.as_deref().filter(|_| spec.effort.is_none())
        && (spec.effort_due || saved_thread(host, known).await["model"].as_str().is_some_and(|saved| saved != model))
        && let Some(effort) = own_effort(host, model).await
    {
        // The user took the level of the thread back, or it was meant for another model.
        params["config"]["model_reasoning_effort"] = effort.into();
    }
    let resumed = params.clone();
    let session = session(CodexMapper::resumed());
    // Before the call: the server may repeat the usage of the thread right after its answer.
    let live = Live::attach(host, known, &session)?;
    match host.call("thread/resume", params).await {
        Ok(answer) => Ok((live, started(known, &session, &answer))),
        Err(e) if lost_thread(&e) => {
            drop(live);
            let opened = new_thread().await?;
            let key = notices::SESSION_EXPIRED.to_string();
            sink.emit(&spec.thread, ThreadEvent::Notice { level: NoticeLevel::Warning, key, params: Default::default() });
            Ok(opened)
        }
        // "This chat uses model provider ..., which is no longer configured."
        Err(e) if wanted.is_empty() && e.message.contains(CODEX_GATEWAY) => {
            drop(live);
            let mut params = resumed;
            if spec.model.is_none() {
                // The gateway may have names of its own for its models: only what Codex offers without it is kept.
                let saved = saved_thread(host, known).await;
                let offered = host.models().await;
                if let Some(model) = offered.iter().find(|model| saved["model"] == model.id.as_str()) {
                    params["model"] = model.id.as_str().into();
                    keep_effort(&saved, &mut params);
                }
            }
            fork(params).await
        }
        Err(e) => Err(e),
    }
}

fn set_config(params: &mut Value, settings: &[(String, String)]) {
    for (key, value) in settings {
        params["config"][key] = value.as_str().into();
    }
}

/// What Codex has saved about a thread; null when it cannot be read.
async fn saved_thread(host: &CodexHost, known: &str) -> Value {
    let read = host.call("thread/read", json!({ "threadId": known, "includeTurns": false })).await;
    read.map(|mut answer| answer["thread"].take()).unwrap_or_default()
}

/// Codex restores the model and the effort of a thread only for a resume whose config names no provider: with the gateway in
/// it, and for a fork, they have to be named too. A thread that cannot be read gets the defaults.
fn keep_model(saved: &Value, params: &mut Value) {
    if saved["model"].is_string() {
        params["model"] = saved["model"].clone();
    }
    keep_effort(saved, params);
}

fn keep_effort(saved: &Value, params: &mut Value) {
    if saved["reasoningEffort"].is_string() && params["config"].get("model_reasoning_effort").is_none() {
        params["config"]["model_reasoning_effort"] = saved["reasoningEffort"].clone();
    }
}

/// The effort `model` has by itself.
async fn own_effort(host: &CodexHost, model: &str) -> Option<String> {
    host.models().await.into_iter().find(|known| known.id == model)?.default_effort
}

/// A thread whose id came with the answer to the call that opened it.
fn attach_opened(host: &Arc<CodexHost>, session: Arc<Session>, answer: &Value) -> Result<(Live, SessionStarted), RpcError> {
    let id = answer["thread"]["id"].as_str().ok_or_else(|| RpcError::new(RpcError::INTERNAL, "Codex returned no thread id"))?;
    let live = Live::attach(host, id, &session)?;
    Ok((live, started(id, &session, answer)))
}

fn started(id: &str, session: &Session, answer: &Value) -> SessionStarted {
    let model = answer["model"].as_str().map(str::to_string);
    if let Some(model) = &model {
        session.state.lock().mapper.set_model(model);
    }
    SessionStarted { provider_session_id: id.to_string(), model, caps: caps() }
}

/// The server has no saved history of the thread (deleted, or of another account).
fn lost_thread(error: &RpcError) -> bool {
    let message = error.message.to_ascii_lowercase();
    message.contains("no rollout found") || message.contains("thread not found")
}

/// `set_mode` is off: a permission change restarts the session.
fn caps() -> AdapterCaps {
    AdapterCaps { set_mode: false, ..AdapterCaps::all() }
}

/// The params `thread/start`, `thread/resume` and `thread/fork` share.
fn open_params(spec: &SessionSpec, tool_timeout_sec: u64, has_sandbox: bool) -> Value {
    let (approval_policy, sandbox) = policy_for(spec.permission, has_sandbox);
    let mut params = json!({ "cwd": spec.cwd.to_string_lossy(), "approvalPolicy": approval_policy, "sandbox": sandbox });
    // Its questions are for the user, whoever answers them in the terminal.
    params["approvalsReviewer"] = "user".into();
    for (key, value) in [("model", &spec.model), ("developerInstructions", &spec.instructions)] {
        if let Some(value) = value {
            params[key] = value.as_str().into();
        }
    }
    // Codex writes the folder of a thread with full access down as trusted, for its terminal too. unimux has its own answer of
    // the user (`trust.rs`) and tells it to this thread alone: with it Codex reads the folder's config and writes nothing. The
    // flag is for the versions that know it; the others ignore it.
    params["disableImplicitProjectTrust"] = true.into();
    params["config"] = thread_config(spec, tool_timeout_sec).into();
    params
}

/// The thread's own config, by dotted path. Without a URL (the MCP server does not listen) unimux's server is left out.
fn thread_config(spec: &SessionSpec, tool_timeout_sec: u64) -> Map<String, Value> {
    let mut config = Map::new();
    config.insert("projects".into(), json!({ spec.cwd.to_string_lossy(): { "trust_level": "trusted" } }));
    if let Some(effort) = &spec.effort {
        config.insert("model_reasoning_effort".into(), effort.as_str().into());
    }
    if !spec.mcp.url.is_empty() {
        let bearer = format!("Bearer {}", spec.mcp.token);
        config.insert("mcp_servers.unimux.url".into(), spec.mcp.url.as_str().into());
        config.insert("mcp_servers.unimux.http_headers.Authorization".into(), bearer.into());
        config.insert("mcp_servers.unimux.tool_timeout_sec".into(), tool_timeout_sec.into());
    }
    if !spec.extra_roots.is_empty() {
        let roots: Value = spec.extra_roots.iter().map(|root| root.to_string_lossy().into_owned()).collect();
        config.insert("sandbox_workspace_write.writable_roots".into(), roots);
    }
    config.extend(mcp_inject::codex_overrides(&spec.mcp.servers));
    config
}

impl ProviderAdapter for CodexAdapter {
    fn caps(&self) -> AdapterCaps {
        caps()
    }

    fn start(&mut self, spec: SessionSpec, events: Arc<dyn EventSink>) -> BoxFuture<'_, Result<SessionStarted, ChatError>> {
        Box::pin(async move {
            let started = self.open(&spec, &events).await?;
            self.read_account();
            Ok(started)
        })
    }

    fn send(&mut self, input: UserInput, mode: SendMode) -> BoxFuture<'_, Result<(), ChatError>> {
        Box::pin(self.deliver(input, mode))
    }

    fn take_unsent(&mut self, _is_gone: bool) -> Vec<UserInput> {
        let unread = self.live.as_ref().map(|live| std::mem::take(&mut live.session.state.lock().unread));
        unread.into_iter().flatten().map(|(_, input)| input).collect()
    }

    fn unsent(&self) -> usize {
        self.live.as_ref().map_or(0, |live| live.session.state.lock().unread.len())
    }

    fn interrupt(&mut self) -> BoxFuture<'static, Result<(), ChatError>> {
        self.interrupt_turn()
    }

    fn respond(&mut self, request: RequestId, decision: ApprovalDecision) -> BoxFuture<'_, Result<(), ChatError>> {
        Box::pin(async move {
            let live = self.live()?;
            // Gone: the turn ended before the user answered.
            let pending = live.session.state.lock().pending.remove(&request);
            if let Some(Pending { id, method, request }) = pending {
                live.host.peer().respond(id, Ok(decision_result(&method, &request, &decision)));
            }
            Ok(())
        })
    }

    fn set_model(&mut self, mut choice: ModelChoice) -> BoxFuture<'_, Result<bool, ChatError>> {
        Box::pin(async move {
            // The server takes no "default" for a turn.
            if choice.model.is_none() && choice.effort.is_none() {
                self.next = None;
                return Ok(false);
            }
            // The server keeps the level of the model before it when the turn names none.
            if let (Some(model), None, Some(live)) = (&choice.model, &choice.effort, &self.live) {
                choice.effort = own_effort(&live.host, model).await;
            }
            self.next = Some(choice);
            Ok(true)
        })
    }

    fn take_models(&mut self) -> Vec<ModelInfo> {
        std::mem::take(&mut *self.told.lock())
    }

    fn compact(&mut self) -> BoxFuture<'_, Result<(), ChatError>> {
        Box::pin(self.sum_up())
    }

    fn ask_aside(&mut self, question: String, before: Vec<(String, String)>) -> BoxFuture<'static, Result<String, ChatError>> {
        let live = self.live().map(|live| (live.host.clone(), live.id.clone()));
        let (host, id) = match live {
            Ok(live) => live,
            Err(e) => return Box::pin(std::future::ready(Err(e))),
        };
        let Some(beside) = self.beside.clone() else { return Box::pin(std::future::ready(Err(stopped()))) };
        let (hold, answer) = until_stopped(ask_beside(host, id, beside, as_message(&question, &before)));
        self.aside = Some(hold);
        answer
    }

    fn stop_aside(&mut self) {
        self.aside = None;
    }

    /// It asks when a command needs more than its sandbox gives, or has none: that is never ordinary.
    fn asks_on_purpose(&self) -> bool {
        true
    }

    fn stop(&mut self) -> BoxFuture<'_, ()> {
        Box::pin(self.leave())
    }

    fn diagnostics(&self) -> String {
        self.live.as_ref().map_or_else(|| self.last.clone(), Live::diagnostics)
    }

    fn pid(&self) -> Option<u32> {
        self.live.as_ref().map(|live| live.host.pid())
    }

    fn footprint(&self) -> usize {
        self.live.as_ref().map_or(0, |live| live.host.buffered_bytes() + live.session.buffered_bytes())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::content::tests::{Seen, encoded, png};
    use crate::testing::pid;

    fn spec() -> SessionSpec {
        SessionSpec {
            thread: ThreadId("t".into()),
            provider: pid("codex"),
            binary: "codex".into(),
            cwd: "/work".into(),
            project_root: "/work".into(),
            extra_roots: Vec::new(),
            skill_files: Vec::new(),
            model: None,
            effort: None,
            effort_due: false,
            permission: PermissionLevel::Auto,
            is_level_new: false,
            resume: None,
            fork: false,
            instructions: None,
            mcp: McpGrant::default(),
            base_env: Vec::new(),
            env: Vec::new(),
            agents_json: None,
            strict_mcp: false,
        }
    }

    #[test]
    fn a_thread_without_an_mcp_url_gets_only_the_trust_in_its_folder() {
        let mut spec = spec();
        spec.mcp.token = "tok".into();
        let params = json!({
            "cwd": "/work",
            "approvalPolicy": "on-request",
            "sandbox": "workspace-write",
            "approvalsReviewer": "user",
            "disableImplicitProjectTrust": true,
            "config": { "projects": { "/work": { "trust_level": "trusted" } } },
        });
        assert_eq!(open_params(&spec, 600, true), params);
    }

    #[test]
    fn a_thread_gets_its_model_instructions_grant_and_folders() {
        let mut spec = spec();
        spec.model = Some("m".into());
        spec.instructions = Some("be brief".into());
        spec.mcp = McpGrant { url: "http://127.0.0.1:5/mcp".into(), token: "tok".into(), servers: Vec::new() };
        spec.extra_roots = vec!["/extra".into()];
        let params = open_params(&spec, tool_timeout(30), true);
        assert_eq!((&params["model"], &params["developerInstructions"]), (&json!("m"), &json!("be brief")));
        let config = json!({
            "projects": { "/work": { "trust_level": "trusted" } },
            "mcp_servers.unimux.url": "http://127.0.0.1:5/mcp",
            "mcp_servers.unimux.http_headers.Authorization": "Bearer tok",
            "mcp_servers.unimux.tool_timeout_sec": 3660,
            "sandbox_workspace_write.writable_roots": ["/extra"],
        });
        assert_eq!(params["config"], config);
    }

    #[test]
    fn a_thread_gets_the_servers_of_the_user_without_their_secrets() {
        let mut spec = spec();
        spec.mcp.servers = vec![crate::testing::user_server()];
        let config = json!({
            "projects": { "/work": { "trust_level": "trusted" } },
            "mcp_servers.gh.command": "npx",
            "mcp_servers.gh.args": ["-y", "gh-mcp"],
            "mcp_servers.gh.env": { "LOG": "1" },
            "mcp_servers.gh.env_vars": ["GH_TOKEN"],
            "mcp_servers.gh.enabled": true,
        });
        assert_eq!(open_params(&spec, 600, true)["config"], config);
    }

    #[test]
    fn the_fork_of_a_side_question_reaches_nothing_whatever_else_its_config_says() {
        let choice = ModelChoice { model: None, effort: Some("low".into()) };
        let env = vec![("OPENAI_BASE_URL".to_string(), "https://gate.example/v1".to_string())];
        let beside = Beside { cwd: "/work".into(), env, home: "/home".into(), choice };
        let gateway = codex_gateway_config(&beside.env);
        assert!(!gateway.is_empty());
        for (servers, off) in [(vec![], json!({})), (vec!["a.b".to_string()], json!({ "a.b": { "enabled": false } }))] {
            let mut params = beside_params("t", &beside, &servers, true);
            set_config(&mut params, &gateway);
            keep_model(&json!({ "model": "m", "reasoningEffort": "high" }), &mut params);
            let mut config = json!({
                "projects": { "/work": { "trust_level": "untrusted" } },
                "mcp_servers": off,
                "features.plugins": false,
                "features.apps": false,
                "features.connectors": false,
                "web_search": "disabled",
                "model_reasoning_effort": "low",
            });
            for (key, value) in &gateway {
                config[key] = value.as_str().into();
            }
            assert_eq!(params["config"], config);
        }
    }

    #[test]
    fn a_tool_call_lasts_longer_than_two_questions_to_the_user() {
        assert_eq!([1, 4, 5, 30, 240].map(tool_timeout), [600, 600, 660, 3660, 28_860]);
    }

    struct NoSink;

    impl EventSink for NoSink {
        fn emit(&self, _: &ThreadId, _: ThreadEvent) {}
    }

    #[test]
    fn a_turn_that_ended_before_its_start_was_answered_is_not_active() {
        let session = Session::new(ThreadId("t".into()), Arc::new(NoSink), CodexMapper::new());
        assert_eq!(session.active_turn(), None);
        session.state.lock().started = Some("1".into());
        assert_eq!(session.active_turn().as_deref(), Some("1"));
        session.notification("turn/completed", &json!({ "turn": { "id": "1", "status": "completed" } }));
        // The answer to `turn/start`, read last.
        session.state.lock().started = Some("1".into());
        assert_eq!(session.active_turn(), None);
    }

    #[test]
    fn a_message_codex_shows_in_a_turn_that_ended_well_or_by_its_id_was_read() {
        let texts =
            |session: &Session| -> Vec<String> { session.state.lock().unread.iter().map(|(_, m)| m.text.clone()).collect() };
        for (status, left) in [("interrupted", vec!["two"]), ("failed", vec!["two"]), ("completed", vec![])] {
            let session = Session::new(ThreadId("t".into()), Seen::new(), CodexMapper::new());
            session.notification("turn/started", &json!({ "turn": { "id": "1" } }));
            session.state.lock().unread = ["one", "two"].map(|id| (id.to_string(), crate::testing::input(id))).into();
            for client in [Value::Null, json!("one")] {
                let item = json!({ "type": "userMessage", "id": "i", "clientId": client, "content": [] });
                session.notification("item/started", &json!({ "threadId": "t", "turnId": "1", "item": item }));
            }
            assert_eq!(texts(&session), ["two"]);
            session.notification("turn/completed", &json!({ "turn": { "id": "1", "status": status } }));
            assert_eq!(texts(&session), left, "{status}");
        }
    }

    #[test]
    fn the_pictures_of_an_item_go_out_with_it() {
        let seen = Seen::new();
        let session = Session::new(ThreadId("t".into()), seen.clone(), CodexMapper::new());
        let content = json!([{ "type": "image", "data": encoded(&png()), "mimeType": "image/png" }]);
        let item = json!({ "type": "mcpToolCall", "id": "m", "server": "s", "tool": "t", "status": "completed", "result": { "content": content } });
        session.notification("item/completed", &json!({ "threadId": "t", "turnId": "u", "item": item }));
        assert_eq!(seen.completed(), [(1, Vec::new())]);
    }

    #[test]
    fn the_home_of_codex_is_the_one_its_process_gets() {
        let set = |value: &str| ("CODEX_HOME".to_string(), value.to_string());
        assert_eq!(codex_home(&spec()), unimux_core::home::codex_dir());
        assert_eq!(codex_home(&SessionSpec { env: vec![set("")], ..spec() }), unimux_core::home::codex_dir());
        let account = SessionSpec { base_env: vec![set("/a")], ..spec() };
        assert_eq!(codex_home(&account), PathBuf::from("/a"));
        assert_eq!(codex_home(&SessionSpec { env: vec![set("/b")], ..account }), PathBuf::from("/b"));
    }

    #[test]
    fn only_a_thread_the_server_does_not_know_is_lost() {
        let error = |message: &str| RpcError::new(-32600, message);
        assert!(lost_thread(&error("no rollout found for thread id 1")));
        assert!(!lost_thread(&error("invalid config")));
    }
}
