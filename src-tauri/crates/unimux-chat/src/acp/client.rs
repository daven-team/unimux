//! The ACP client (spec 5.5.6). [`AcpHost`] is one agent process with its connection, shared by the threads of a provider,
//! account home, project and environment when each session keeps its own MCP servers (`flavor.rs`), else by none; it routes
//! what the agent sends by session id. [`AcpAdapter`] is one session on it.
//!
//! The agent's messages are handled one at a time in the order they arrive, and so are the answers to `session/new`,
//! `session/load` and `session/prompt`: a turn ends only after its last update.
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Weak};
use std::time::Duration;

use agent_client_protocol::schema::ProtocolVersion;
use agent_client_protocol::v1::{ConnectionTo, Responder, schema};
use agent_client_protocol::{Agent, Client, Error, Lines, UntypedMessage};
use futures::future::{BoxFuture, ready};
use parking_lot::Mutex;
use serde::Serialize;
use serde_json::{Value, json};
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt};
use tokio::sync::{oneshot, watch};
use unimux_exec::{ChildHandle, LineReader, MAX_LINE, PipedOptions, spawn_piped};
use unimux_providers::flavor::{AgentLaunch, agent_argv};
use unimux_providers::{AgentSpec, ProviderDescriptor, ProviderId, is_effort, registry};

use super::RpcError;
use super::bridge::{mcp_servers_for, write_bridge_file};
use super::flavor::{AcpFlavor, UsageSource, credits_window, flavor_for, mode_for};
use super::fs::FsGate;
use super::map::{AcpMapper, permission_request};
use crate::adapter::{
    AdapterCaps, ApprovalDecision, Attachment, AttachmentKind, ChatError, ChatErrorCode, EventSink, McpGrant, PermissionLevel,
    ProviderAdapter, SendMode, SessionSpec, SessionStarted, UserInput, piped_start,
};
use crate::event::{ApprovalOption, FailKind, NoticeLevel, OptionKind, SessionEndReason, ThreadEvent, TurnStatus, refuses_model};
use crate::factory::AdapterContext;
use crate::footprint::serialized;
use crate::hosts::{HostKey, env_hash};
use crate::ids::{RequestId, ThreadId, TurnId};
use crate::media::{NO_PICTURES, read_picture};
use crate::models::{Unheard, own_effort, split_house, with_groups};
use crate::notices;
use crate::redact::redact;
use crate::service::ChatDeps;
use crate::store::{ChatDirs, only_commands};
use crate::thread::{ModelChoice, ModelInfo};
use crate::thread_rules::is_command;

/// A cold start through npm takes seconds; an agent that says nothing for this long is not one.
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(60);
/// `session/new` and `session/load` (which replays the whole conversation first).
const SESSION_TIMEOUT: Duration = Duration::from_secs(120);
/// Mode and model changes.
const CONTROL_TIMEOUT: Duration = Duration::from_secs(30);
/// How long an agent that ended at its start gets to say why.
const LAST_WORDS: Duration = Duration::from_millis(500);
/// An agent whose models are read has to end anyway.
const CLOSE_TIMEOUT: Duration = Duration::from_secs(2);
/// How long a cancelled prompt may take to end before the session is stopped instead.
const CANCEL_GRACE: Duration = Duration::from_secs(10);
/// How long an agent that just started gets to name its commands.
const COMMANDS_WAIT: Duration = Duration::from_secs(3);
/// The commands that make a conversation shorter, as the agents call them.
const COMPACT_COMMANDS: [&str; 2] = ["compact", "compress"];
/// Where an agent says whether it takes pictures.
const TAKES_IMAGES: &str = "/promptCapabilities/image";

const AUTH_REQUIRED: i32 = -32000;
/// `resource_not_found` and `session_not_found` of the ACP schema.
const NOT_FOUND: i32 = -32002;
/// `quota_exceeded` of the ACP schema.
const QUOTA_EXCEEDED: i32 = -32003;

/// The live hosts by key. Each key has its own lock, so two threads starting together share one process.
#[derive(Debug, Default)]
pub struct AcpPool {
    hosts: Mutex<HashMap<HostKey, Arc<tokio::sync::Mutex<Weak<AcpHost>>>>>,
}

impl AcpPool {
    /// Forgets every host of `provider`: the next sessions start new ones, the sessions of the old ones keep them.
    pub fn forget(&self, provider: &str) {
        self.hosts.lock().retain(|key, _| key.provider != provider);
    }

    /// The live host of `key`, else the one `start` makes.
    async fn get(
        &self,
        key: HostKey,
        start: impl Future<Output = Result<AcpHost, ChatError>>,
    ) -> Result<Arc<AcpHost>, ChatError> {
        let slot = {
            let mut hosts = self.hosts.lock();
            // A slot someone holds is starting or being read.
            hosts.retain(|_, slot| slot.try_lock().map_or(true, |host| host.strong_count() > 0));
            hosts.entry(key).or_default().clone()
        };
        let mut held = slot.lock().await;
        if let Some(host) = held.upgrade().filter(|h| !h.shared.closed.load(Ordering::SeqCst)) {
            return Ok(host);
        }
        let host = Arc::new(start.await?);
        *held = Arc::downgrade(&host);
        Ok(host)
    }
}

/// What an agent process is started from.
#[derive(Clone, Copy)]
pub(super) struct AgentStart<'a> {
    pub provider: &'a ProviderId,
    pub binary: &'a Path,
    /// Where it runs: the project's folder (each session has its own `cwd`).
    pub root: &'a Path,
    /// `ChatDeps::program_vars`.
    pub base_env: &'a [(String, String)],
    pub env: &'a [(String, String)],
    /// The account's CLI home, when it is known.
    pub home: Option<&'a Path>,
}

/// One agent process and its connection. Dropping it ends both.
pub struct AcpHost {
    cx: ConnectionTo<Agent>,
    shared: Arc<Shared>,
    /// The answer to `initialize`: `agentCapabilities`, `authMethods`, `agentInfo`.
    initialize: Value,
    /// Dropped with the host: the connection's task ends.
    _stop: oneshot::Sender<()>,
    child: Option<Child>,
}

struct Child {
    handle: ChildHandle,
    command: String,
}

/// What the connection's handlers and the sessions share.
#[derive(Default)]
struct Shared {
    routes: Mutex<HashMap<String, Arc<Route>>>,
    /// What no session took, by method.
    counts: Mutex<BTreeMap<String, u64>>,
    /// Lines over [`MAX_LINE`].
    long_lines: Arc<AtomicU64>,
    /// Lines that are not JSON objects (agents print banners and warnings).
    other_lines: AtomicU64,
    /// What the reader of stdout holds.
    line_bytes: Arc<AtomicUsize>,
    closed: AtomicBool,
}

/// One session of a thread.
struct Route {
    thread: ThreadId,
    provider: ProviderId,
    flavor: AcpFlavor,
    sink: Arc<dyn EventSink>,
    gate: FsGate,
    /// See [`Shared::long_lines`].
    long_lines: Arc<AtomicU64>,
    state: Mutex<RouteState>,
    /// The options of the session as the agent told them last by itself.
    options: Mutex<Option<Value>>,
    /// A prompt runs.
    prompting: watch::Sender<bool>,
    commands: watch::Sender<Commands>,
}

/// What the commands of an agent say about summaries.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Commands {
    /// It has not named any yet.
    Unknown,
    /// The one that makes the conversation shorter, if it has one.
    Known(Option<&'static str>),
}

impl Commands {
    fn read(list: &[Value]) -> Commands {
        let is_listed = |name: &&str| list.iter().any(|c| c["name"].as_str().is_some_and(|n| n.trim_start_matches('/') == *name));
        Commands::Known(COMPACT_COMMANDS.into_iter().find(is_listed))
    }

    /// [`AdapterCaps::compact`].
    fn can_compact(self) -> Option<bool> {
        match self {
            Commands::Unknown => None,
            Commands::Known(command) => Some(command.is_some()),
        }
    }
}

struct RouteState {
    mapper: AcpMapper,
    /// What the thread was told of its session, once it is open.
    told: Option<Told>,
    /// The adapter still wants events.
    live: bool,
    /// `session/load` replays the past, which the thread has already.
    replaying: bool,
    /// The running prompt was cancelled: nothing asks the user any more.
    cancelled: bool,
    /// Permission requests on screen.
    pending: HashMap<RequestId, Pending>,
    next_request: u64,
}

struct Told {
    id: String,
    cwd: String,
    caps: AdapterCaps,
}

struct Pending {
    responder: Responder<Value>,
    /// The options the agent knows.
    options: Vec<ApprovalOption>,
    /// The tool call it is about.
    call: String,
}

fn acp_error(e: RpcError) -> Error {
    Error::new(i32::try_from(e.code).unwrap_or(-32603), e.message).data(e.data)
}

/// A permission request without an answer.
fn no_answer() -> Value {
    json!({ "outcome": { "outcome": "cancelled" } })
}

/// The agent's words about an error, with the details agents put in `data`.
fn describe(e: &Error) -> String {
    let details = e.data.as_ref().and_then(|d| {
        d.as_str().or_else(|| ["details", "message", "error"].iter().find_map(|k| d[k].as_str())).filter(|t| !t.is_empty())
    });
    match details {
        Some(details) if details != e.message => format!("{}: {details}", e.message),
        _ => e.message.clone(),
    }
}

/// The free models of OpenCode are used up for now; its other models may answer (read in 2.6.7, never recorded).
fn is_free_limit(e: &Error) -> bool {
    e.data.as_ref().is_some_and(|data| data["errorName"] == "provider.free-limit")
}

/// The connection ended before the answer came.
fn is_lost(e: &Error) -> bool {
    agent_client_protocol::is_connection_terminated(e) || agent_client_protocol::is_incoming_transport_closed(e)
}

fn exited() -> ChatError {
    ChatError::new(ChatErrorCode::ProcessExited, "the agent process ended")
}

fn chat_error(e: &Error) -> ChatError {
    if is_lost(e) {
        return exited();
    }
    let code = if i32::from(e.code) == AUTH_REQUIRED { ChatErrorCode::SignedOut } else { ChatErrorCode::Failed };
    ChatError::new(code, describe(e))
}

/// The start error of an agent that does not trust the folder; the actor turns it into the notice.
fn untrusted() -> ChatError {
    ChatError::new(ChatErrorCode::Refused, notices::FOLDER_NOT_TRUSTED)
}

/// Why a session did not open; `code` is the agent's error code (0: it did not answer).
struct OpenError {
    code: i64,
    error: ChatError,
}

impl From<ChatError> for OpenError {
    fn from(error: ChatError) -> OpenError {
        OpenError { code: 0, error }
    }
}

impl OpenError {
    /// The error `e` of the call that opened the session, `resume` when it loads one.
    fn of(e: &Error, resume: Option<&str>) -> OpenError {
        // Not found, but the error names something else than the session, like a file.
        let named = e.data.as_ref().and_then(|d| d["uri"].as_str());
        let other = i32::from(e.code) == NOT_FOUND && named.is_some() && named != resume;
        OpenError { code: if other { 0 } else { i32::from(e.code).into() }, error: chat_error(e) }
    }
}

fn message(method: &str, params: impl Serialize) -> Result<UntypedMessage, ChatError> {
    UntypedMessage::new(method, params).map_err(|e| chat_error(&e))
}

impl Shared {
    fn count(&self, what: &str) {
        *self.counts.lock().entry(what.to_string()).or_default() += 1;
    }

    fn route(&self, params: &Value) -> Option<Arc<Route>> {
        self.routes.lock().get(params["sessionId"].as_str()?).cloned()
    }

    fn on_notification(&self, method: &str, params: &Value) {
        match self.route(params) {
            Some(route) => route.on_notification(method, params),
            None => self.count(method),
        }
    }

    fn on_request(&self, m: UntypedMessage, responder: Responder<Value>) {
        let UntypedMessage { method, params, .. } = m;
        // Answering fails only when the connection is gone.
        let _ = match (method.as_str(), self.route(&params)) {
            ("session/request_permission", Some(route)) => return route.ask(&params, responder),
            ("fs/read_text_file" | "fs/write_text_file", Some(route)) => {
                // Off the connection's task: the agent's other sessions go on while a slow disk answers.
                tokio::task::spawn_blocking(move || {
                    let _ = match route.file_request(&method, &params) {
                        Ok(result) => responder.respond(result),
                        Err(e) => responder.respond_with_error(acp_error(e)),
                    };
                });
                return;
            }
            ("session/request_permission" | "fs/read_text_file" | "fs/write_text_file", None) => {
                self.count(&method);
                responder.respond_with_error(acp_error(RpcError::invalid_params("unknown session")))
            }
            _ => {
                self.count(&method);
                responder.respond_with_error(Error::method_not_found())
            }
        };
    }

    /// The connection ended: every session still in use crashed.
    fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
        let routes: Vec<_> = self.routes.lock().drain().map(|(_, route)| route).collect();
        for route in routes {
            route.crashed();
        }
    }
}

impl Route {
    fn new(spec: &SessionSpec, sink: Arc<dyn EventSink>, long_lines: Arc<AtomicU64>, replaying: bool) -> Arc<Route> {
        let roots = std::iter::once(&spec.cwd).chain(&spec.extra_roots).cloned().collect();
        Arc::new(Route {
            thread: spec.thread.clone(),
            provider: spec.provider.clone(),
            flavor: flavor_for(spec.provider.as_str()),
            sink,
            gate: FsGate::new(roots).reading(&spec.skill_files),
            long_lines,
            state: Mutex::new(RouteState {
                mapper: AcpMapper::with_clock(unimux_core::time::now_ms),
                told: None,
                live: true,
                replaying,
                cancelled: false,
                pending: HashMap::new(),
                next_request: 0,
            }),
            options: Mutex::default(),
            prompting: watch::channel(false).0,
            commands: watch::channel(Commands::Unknown).0,
        })
    }

    /// Whether the registry says that `model` costs nothing.
    fn is_free_model(&self, model: &str) -> bool {
        let agent = registry().get(self.provider.as_str()).and_then(|d| d.agent.as_ref());
        agent.is_some_and(|agent| agent.is_free_model(model))
    }

    /// Sends events in order; call it with the state locked.
    fn emit(&self, events: Vec<ThreadEvent>) {
        for event in events {
            self.sink.emit(&self.thread, event);
        }
    }

    /// Sends events the mapper made, with their pictures.
    fn emit_mapped(&self, mapper: &mut AcpMapper, events: Vec<ThreadEvent>) {
        for event in events {
            let found = mapper.take_found(&event);
            self.sink.emit_with(&self.thread, event, found);
        }
    }

    /// Tells the mapper how many lines were dropped so far. In a process that serves several threads nobody knows whose line it
    /// was, so nothing is said there.
    fn count_dropped(&self, mapper: &mut AcpMapper) {
        if !self.flavor.own_mcp_servers {
            mapper.count_dropped(self.long_lines.load(Ordering::Relaxed));
        }
    }

    fn on_notification(&self, method: &str, params: &Value) {
        let mut state = self.state.lock();
        if params["update"]["sessionUpdate"] == "config_option_update" && params["update"]["configOptions"].is_array() {
            *self.options.lock() = Some(params["update"]["configOptions"].clone());
        }
        if params["update"]["sessionUpdate"] == "available_commands_update"
            && let Some(list) = params["update"]["availableCommands"].as_array()
        {
            self.commands.send_replace(Commands::read(list));
            self.tell_caps(&mut state);
        }
        if state.replaying {
            state.mapper.on_replayed(params);
        } else if state.live {
            let events = state.mapper.on_notification(method, params);
            self.emit_mapped(&mut state.mapper, events);
        }
    }

    /// Tells the thread what its agent can do, when the commands change that. Agents name them only after the session is open.
    fn tell_caps(&self, state: &mut RouteState) {
        let compact = self.commands.borrow().can_compact();
        let model = Some(state.mapper.model().to_string()).filter(|model| !model.is_empty());
        let Some(told) = state.told.as_mut().filter(|told| state.live && told.caps.compact != compact) else { return };
        told.caps.compact = compact;
        self.emit(vec![ThreadEvent::SessionReady {
            provider_session_id: told.id.clone(),
            model,
            cwd: told.cwd.clone(),
            capabilities: told.caps,
        }]);
    }

    /// Puts a permission request on screen; the answer comes through [`Route::answer`].
    fn ask(&self, params: &Value, responder: Responder<Value>) {
        let mut state = self.state.lock();
        if state.live {
            // The request may be the first the agent says about the call.
            let events = state.mapper.on_permission(params);
            self.emit_mapped(&mut state.mapper, events);
        }
        let mut request = permission_request(&state.mapper.describe_permission(params));
        if !state.live || state.cancelled || request.options.is_empty() {
            let _ = responder.respond(no_answer());
            return;
        }
        state.next_request += 1;
        request.request_id = RequestId(format!("acp-{}", state.next_request));
        let call = params["toolCall"]["toolCallId"].as_str().unwrap_or_default().to_string();
        let pending = Pending { responder, options: request.options.clone(), call };
        state.pending.insert(request.request_id.clone(), pending);
        self.emit(vec![ThreadEvent::Approval { request }]);
    }

    /// The user's answer. A request that is gone (cancelled, the turn ended) needs none.
    fn answer(&self, request: &RequestId, option: String) {
        let mut state = self.state.lock();
        let Some(Pending { responder, options, call }) = state.pending.remove(request) else { return };
        let picked = options.iter().find(|o| o.id == option);
        if picked.is_some_and(|o| o.kind != OptionKind::Deny) {
            state.mapper.on_allowed(&call);
        }
        let _ = responder.respond(match picked {
            Some(_) => json!({ "outcome": { "outcome": "selected", "optionId": option } }),
            None => no_answer(),
        });
    }

    fn file_request(&self, method: &str, params: &Value) -> Result<Value, RpcError> {
        let text = |key: &str| params[key].as_str().ok_or_else(|| RpcError::invalid_params(format!("missing `{key}`")));
        let number = |key: &str| params[key].as_u64().map(|n| u32::try_from(n).unwrap_or(u32::MAX));
        if method == "fs/read_text_file" {
            return Ok(json!({ "content": self.gate.read(text("path")?, number("line"), number("limit"))? }));
        }
        if !self.state.lock().live {
            return Err(RpcError::invalid_params("the session is closed"));
        }
        let change = self.gate.write(text("path")?, text("content")?)?;
        let mut state = self.state.lock();
        if state.live {
            let events = state.mapper.on_file_written(change);
            self.emit(events);
        }
        Ok(json!({}))
    }

    /// Sends the `session/prompt` of a turn. The lock keeps this apart from [`Route::prompt_ended`], whose `turnEnded` may
    /// bring the next one before it is through.
    fn prompt(self: &Arc<Self>, cx: &ConnectionTo<Agent>, prompt: UntypedMessage) -> Result<(), ChatError> {
        let mut state = self.state.lock();
        if *self.prompting.borrow() {
            return Err(ChatError::new(ChatErrorCode::Busy, "the agent takes one prompt at a time"));
        }
        state.cancelled = false;
        self.count_dropped(&mut state.mapper);
        state.mapper.begin_turn();
        self.send_prompt(cx, prompt).map_err(|e| chat_error(&e))?;
        self.prompting.send_replace(true);
        Ok(())
    }

    /// Call it with the state locked.
    fn send_prompt(self: &Arc<Self>, cx: &ConnectionTo<Agent>, prompt: UntypedMessage) -> Result<(), Error> {
        let (route, connection) = (self.clone(), cx.clone());
        cx.prepare_request(prompt).on_receiving_result(move |result| {
            route.prompt_ended(&connection, result);
            ready(Ok(()))
        })
    }

    /// The answer to `session/prompt`: the turn is over. A lost connection is reported by [`Route::crashed`].
    fn prompt_ended(self: &Arc<Self>, cx: &ConnectionTo<Agent>, result: Result<Value, Error>) {
        let status = match &result {
            Ok(answer) if answer["stopReason"] == "cancelled" => TurnStatus::Interrupted,
            Ok(_) => TurnStatus::Completed,
            Err(e) if is_lost(e) => return,
            Err(e) => {
                let is_free = self.is_free_model(self.state.lock().mapper.model());
                let kind = match i32::from(e.code) {
                    // No sign-in helps a model that needs none.
                    AUTH_REQUIRED if !is_free => FailKind::Auth,
                    QUOTA_EXCEEDED => FailKind::Limit,
                    _ if is_free_limit(e) => FailKind::Limit,
                    _ => FailKind::Provider,
                };
                let message = describe(e);
                let model_refused = match kind {
                    FailKind::Provider => i32::from(e.code) == AUTH_REQUIRED || refuses_model(&message),
                    FailKind::Limit => is_free_limit(e),
                    _ => false,
                };
                TurnStatus::Failed { kind, message, model_refused }
            }
        };
        let mut state = self.state.lock();
        self.drop_requests(&mut state);
        self.count_dropped(&mut state.mapper);
        let mut events = state.mapper.finish_turn();
        state.cancelled = false;
        events.push(ThreadEvent::TurnEnded { turn_id: TurnId(String::new()), status, duration_ms: 0 });
        if state.live {
            self.emit_mapped(&mut state.mapper, events);
            self.ask_limits(cx);
        }
        self.prompting.send_replace(false);
    }

    /// Asks an agent that has a method for it how much of the account is used. A build without the method says nothing.
    fn ask_limits(self: &Arc<Self>, cx: &ConnectionTo<Agent>) {
        let Some(method) = self.flavor.ext_limits else { return };
        let Ok(request) = UntypedMessage::new(method, json!({})) else { return };
        let route = self.clone();
        let _ = cx.prepare_request(request).on_receiving_result(move |result| {
            let window = result.ok().as_ref().and_then(credits_window);
            let mut state = route.state.lock();
            match window {
                Some(window) if state.live => {
                    route.emit(vec![ThreadEvent::Limits { provider: route.provider.clone(), windows: vec![window] }]);
                }
                Some(_) => {}
                None => state.mapper.count(method),
            }
            ready(Ok(()))
        });
    }

    fn drop_requests(&self, state: &mut RouteState) {
        for (_, pending) in state.pending.drain() {
            let _ = pending.responder.respond(no_answer());
        }
    }

    /// The bytes of the requests and items that are not finished.
    fn buffered_bytes(&self) -> usize {
        let state = self.state.lock();
        let pending: usize = state.pending.values().map(|p| p.call.capacity() + serialized(&p.options)).sum();
        pending + state.mapper.buffered_bytes()
    }

    fn crashed(&self) {
        let mut state = self.state.lock();
        state.pending.clear();
        if std::mem::take(&mut state.live) {
            self.count_dropped(&mut state.mapper);
            let mut events = state.mapper.finish_turn();
            events.push(ThreadEvent::SessionEnded { reason: SessionEndReason::Crashed });
            self.emit_mapped(&mut state.mapper, events);
        }
        self.prompting.send_replace(false);
    }
}

/// The agent's stdout as JSON lines: too long lines and whatever is not an object are skipped and counted.
fn incoming<R: AsyncRead + Send + Unpin + 'static>(
    stdout: R,
    shared: Arc<Shared>,
) -> impl futures::Stream<Item = std::io::Result<String>> + Send + 'static {
    let lines = LineReader::with_gauge(stdout, MAX_LINE, shared.line_bytes.clone());
    futures::stream::unfold((lines, shared), |(mut reader, shared)| async move {
        loop {
            let line = reader.next_line().await;
            shared.long_lines.store(reader.skipped(), Ordering::Relaxed);
            // A read error is the end of the pipe: the process is gone.
            let line = line?.ok()?;
            if line.trim_start().starts_with('{') && serde_json::from_str::<serde::de::IgnoredAny>(&line).is_ok() {
                return Some((Ok(line), (reader, shared)));
            }
            if !line.trim().is_empty() {
                shared.other_lines.fetch_add(1, Ordering::Relaxed);
            }
        }
    })
}

fn outgoing<W: AsyncWrite + Send + Unpin + 'static>(
    stdin: W,
) -> impl futures::Sink<String, Error = std::io::Error> + Send + 'static {
    futures::sink::unfold(stdin, |mut stdin, mut line: String| async move {
        line.push('\n');
        stdin.write_all(line.as_bytes()).await?;
        stdin.flush().await?;
        Ok(stdin)
    })
}

impl AcpHost {
    /// Starts the agent and shakes hands.
    pub(super) async fn spawn(start: AgentStart<'_>, deps: &dyn ChatDeps) -> Result<AcpHost, ChatError> {
        let AgentStart { provider, binary, root, base_env, env, home } = start;
        let failed = |message: String| ChatError::new(ChatErrorCode::Failed, message);
        let launch = AgentLaunch { cwd: root, model: None, resume: None, extra: &[] };
        let argv = deps.descriptor(provider).and_then(|d| agent_argv(&d, &launch));
        let argv =
            argv.ok_or_else(|| ChatError::new(ChatErrorCode::Refused, format!("{} has no Agent mode", provider.as_str())))?;
        // Without a known home the agent uses its own default.
        let args: Vec<String> = argv[1..]
            .iter()
            .filter_map(|a| match home {
                Some(home) => Some(a.replace("{accountHome}", &home.to_string_lossy())),
                None => (!a.contains("{accountHome}")).then(|| a.clone()),
            })
            .collect();
        let (program, extra_env) = piped_start(binary, &args, base_env, env)
            .ok_or_else(|| failed(format!("{} cannot be started safely", binary.display())))?;
        let options = PipedOptions { cwd: Some(root.to_path_buf()), extra_env, ..PipedOptions::default() };
        let (stdin, stdout, mut handle) = spawn_piped(&program, &options).map_err(|e| failed(e.to_string()))?.split();
        let command = format!("{} {}", binary.display(), args.join(" "));
        match AcpHost::connect(stdout, stdin).await {
            Ok(host) => Ok(AcpHost { child: Some(Child { handle, command }), ..host }),
            Err(mut e) => {
                if e.code == ChatErrorCode::ProcessExited {
                    // The end of stdout may come before the words on stderr.
                    let words = async {
                        let _ = handle.wait().await;
                        while handle.stderr_tail().is_empty() {
                            tokio::time::sleep(Duration::from_millis(10)).await;
                        }
                    };
                    let _ = tokio::time::timeout(LAST_WORDS, words).await;
                }
                // The agent's last words say why (a missing node version, a broken config).
                let secrets: Vec<String> = env.iter().map(|(_, v)| v.clone()).filter(|v| v.len() >= 8).collect();
                let stderr = redact(&handle.stderr_tail(), &secrets);
                let flavor = flavor_for(provider.as_str());
                if flavor.is_untrusted(&stderr) || flavor.is_untrusted(&e.message) {
                    return Err(untrusted());
                }
                if let Some(line) = stderr.lines().rev().map(str::trim).find(|l| !l.is_empty())
                    && e.code == ChatErrorCode::ProcessExited
                {
                    e.message = format!("{}: {line}", e.message);
                }
                Err(e)
            }
        }
    }

    /// The connection over an agent's pipes, after `initialize`.
    async fn connect(
        stdout: impl AsyncRead + Send + Unpin + 'static,
        stdin: impl AsyncWrite + Send + Unpin + 'static,
    ) -> Result<AcpHost, ChatError> {
        let shared = Arc::new(Shared::default());
        let transport = Lines::new(outgoing(stdin), incoming(stdout, shared.clone()));
        let (cx_tx, cx_rx) = oneshot::channel();
        let (stop_tx, stop_rx) = oneshot::channel::<()>();
        let (notified, requested, ended) = (shared.clone(), shared.clone(), shared.clone());
        tokio::spawn(async move {
            let builder = Client
                .v1()
                .name("unimux")
                .on_receive_notification(
                    async move |m: UntypedMessage, _cx| {
                        notified.on_notification(&m.method, &m.params);
                        Ok(())
                    },
                    agent_client_protocol::on_receive_notification!(),
                )
                .on_receive_request(
                    async move |m: UntypedMessage, responder: Responder<Value>, _cx| {
                        requested.on_request(m, responder);
                        Ok(())
                    },
                    agent_client_protocol::on_receive_request!(),
                );
            // An error is a connection that ended, like the end of the agent's stdout.
            let _ = builder
                .connect_with(transport, async move |cx: ConnectionTo<Agent>| {
                    let _ = cx_tx.send(cx.clone());
                    tokio::select! {
                        _ = stop_rx => {}
                        () = cx.incoming_closed() => {}
                    }
                    Ok(())
                })
                .await;
            ended.close();
        });
        let cx = cx_rx.await.map_err(|_| exited())?;
        let hello = schema::InitializeRequest::new(ProtocolVersion::V1)
            .client_capabilities(
                schema::ClientCapabilities::new()
                    .fs(schema::FileSystemCapabilities::new().read_text_file(true).write_text_file(true))
                    .terminal(false)
                    .session(schema::ClientSessionCapabilities::new().compaction(schema::CompactionCapabilities::new())),
            )
            .client_info(schema::Implementation::new("unimux", env!("CARGO_PKG_VERSION")).title("unimux".to_string()));
        let answer = tokio::time::timeout(HANDSHAKE_TIMEOUT, cx.send_request(message("initialize", hello)?).block_task());
        let initialize = match answer.await {
            Ok(Ok(initialize)) => initialize,
            Ok(Err(e)) => {
                // The crate refuses every other version itself and says so in `data`.
                let version = e.data.as_ref().and_then(Value::as_str).is_some_and(|d| d.contains("ACP protocol version"));
                let mut error = chat_error(&e);
                if version {
                    error.code = ChatErrorCode::VersionBlocked;
                }
                return Err(error);
            }
            Err(_) => return Err(no_reply("initialize")),
        };
        Ok(AcpHost { cx, shared, initialize, _stop: stop_tx, child: None })
    }

    fn capability(&self, pointer: &str) -> bool {
        let value = self.initialize["agentCapabilities"].pointer(pointer);
        value.is_some_and(|v| v == true)
    }

    async fn control(&self, method: &str, params: Value) -> Result<Value, ChatError> {
        self.call(method, params, CONTROL_TIMEOUT).await
    }

    pub(super) async fn call(&self, method: &str, params: impl Serialize, limit: Duration) -> Result<Value, ChatError> {
        let sent = self.cx.send_request(message(method, params)?);
        match tokio::time::timeout(limit, sent.block_task()).await {
            Ok(result) => result.map_err(|e| chat_error(&e)),
            Err(_) => Err(no_reply(method)),
        }
    }

    /// Opens a session for `route` with the MCP servers `mcp`: loads `resume`, else makes a new one. Its id and state (modes,
    /// models, options).
    async fn open(
        &self,
        route: &Arc<Route>,
        resume: Option<&str>,
        cwd: &Path,
        mcp: &[Value],
    ) -> Result<(String, Value), OpenError> {
        let mut request = match resume {
            Some(id) => message("session/load", schema::LoadSessionRequest::new(id.to_string(), cwd))?,
            None => message("session/new", schema::NewSessionRequest::new(cwd))?,
        };
        request.params["mcpServers"] = json!(mcp);
        let method = request.method.clone();
        // Also when nobody waits any more: a stop ends a start at any point.
        let mut leaving = Leaving { host: self, route, id: resume.unwrap_or_default(), leaves: true };
        // A loaded session replays its past before the answer; the updates of a new one start after it.
        if let Some(id) = resume {
            self.shared.routes.lock().insert(id.to_string(), route.clone());
        }
        let (tx, rx) = oneshot::channel();
        let (shared, opened, resumed) = (self.shared.clone(), route.clone(), resume.map(str::to_string));
        let sent = self.cx.prepare_request(request).on_receiving_result(move |result| {
            let result = result.map_err(|e| OpenError::of(&e, resumed.as_deref())).and_then(|state: Value| {
                let id = resumed.or_else(|| state["sessionId"].as_str().map(str::to_string));
                let id = id.ok_or_else(|| ChatError::new(ChatErrorCode::Failed, "the agent gave the session no id"))?;
                Ok((id, state))
            });
            let mut state = opened.state.lock();
            state.replaying = false;
            if let Ok((id, _)) = &result
                && state.live
            {
                shared.routes.lock().insert(id.clone(), opened.clone());
            }
            drop(state);
            let _ = tx.send(result);
            ready(Ok(()))
        });
        let result = match sent {
            Err(e) => Err(OpenError::of(&e, resume)),
            Ok(()) => match tokio::time::timeout(SESSION_TIMEOUT, rx).await {
                Ok(answer) => answer.unwrap_or_else(|_| Err(exited().into())),
                Err(_) => Err(no_reply(&method).into()),
            },
        };
        leaving.leaves = result.is_err();
        result
    }

    /// Nobody listens to session `id` of `route` any more.
    fn leave(&self, route: &Arc<Route>, id: &str) {
        route.state.lock().live = false;
        let mut routes = self.shared.routes.lock();
        if routes.get(id).is_some_and(|r| Arc::ptr_eq(r, route)) {
            routes.remove(id);
        }
    }

    /// Opens the session of `spec`, following the agent's rules: a forgotten session is replaced by a new one, and a missing
    /// sign-in is asked about again after each of `rechecks` ([`AcpFlavor::auth_recheck`]).
    async fn open_for(
        &self,
        spec: &SessionSpec,
        sink: &Arc<dyn EventSink>,
        mcp: &[Value],
        rechecks: &[Duration],
    ) -> Result<Opened, ChatError> {
        let flavor = flavor_for(spec.provider.as_str());
        let mut resume = spec.resume.as_deref().filter(|_| self.capability("/loadSession"));
        let mut waits = rechecks.iter();
        loop {
            let route = Route::new(spec, sink.clone(), self.shared.long_lines.clone(), resume.is_some());
            let e = match self.open(&route, resume, &spec.cwd, mcp).await {
                Ok((id, state)) if no_sign_in(&flavor, &state) => {
                    self.leave(&route, &id);
                    ChatError::new(ChatErrorCode::SignedOut, "the agent offers no models").into()
                }
                Ok((id, state)) => return Ok(Opened { route, id, state, resumed: resume.is_some() }),
                Err(e) => e,
            };
            if resume.is_some() && flavor.lost_session_codes.contains(&e.code) {
                resume = None;
            } else if e.error.code == ChatErrorCode::SignedOut
                && let Some(wait) = waits.next()
            {
                tokio::time::sleep(*wait).await;
            } else if flavor.is_untrusted(&e.error.message) {
                return Err(untrusted());
            } else {
                return Err(e.error);
            }
        }
    }
}

/// Leaves the session that [`AcpHost::open`] was opening, unless it is open.
struct Leaving<'a> {
    host: &'a AcpHost,
    route: &'a Arc<Route>,
    id: &'a str,
    leaves: bool,
}

impl Drop for Leaving<'_> {
    fn drop(&mut self) {
        if self.leaves {
            self.host.leave(self.route, self.id);
        }
    }
}

/// A session of [`AcpHost::open_for`].
struct Opened {
    route: Arc<Route>,
    id: String,
    state: Value,
    /// It is the one that was asked for, not a new one.
    resumed: bool,
}

/// Whether the opened session shows that nobody is signed in: it offers a list of models with nothing in it.
pub(super) fn no_sign_in(flavor: &AcpFlavor, state: &Value) -> bool {
    flavor.signed_out_when_no_models && choice(state, "model").is_some_and(|c| c.ids.is_empty())
}

fn no_reply(method: &str) -> ChatError {
    ChatError::new(ChatErrorCode::Failed, format!("the agent did not answer {method} in time"))
}

/// What a session lets the client pick, and the call that picks it.
struct Choice {
    ids: Vec<String>,
    current: Option<String>,
    method: &'static str,
    /// The params next to `sessionId`; the picked id goes under `key`.
    params: Value,
    key: &'static str,
}

/// The session's modes (`what` = "mode"), models ("model") or efforts ("thought_level"): its config option of that category,
/// else the older lists, which have no efforts.
fn choice(state: &Value, what: &str) -> Option<Choice> {
    let texts = |list: Vec<&Value>, key: &str| -> Vec<String> {
        list.into_iter().filter_map(|o| o[key].as_str().map(str::to_string)).collect()
    };
    let mut options = state["configOptions"].as_array().into_iter().flatten();
    if let Some(option) = options.find(|o| o["category"] == what || o["id"] == what) {
        // Values may come in groups that hold their own `options`.
        let values = option["options"].as_array().into_iter().flatten();
        let flat = values.flat_map(|v| v["options"].as_array().map_or_else(|| vec![v], |group| group.iter().collect()));
        return Some(Choice {
            ids: texts(flat.collect(), "value"),
            current: option["currentValue"].as_str().map(str::to_string),
            method: "session/set_config_option",
            params: json!({ "configId": option["id"] }),
            key: "value",
        });
    }
    let (group, list, id, current, method, key) = match what {
        "mode" => ("modes", "availableModes", "id", "currentModeId", "session/set_mode", "modeId"),
        "model" => ("models", "availableModels", "modelId", "currentModelId", "session/set_model", "modelId"),
        _ => return None,
    };
    let offered = state[group][list].as_array()?;
    Some(Choice {
        ids: texts(offered.iter().collect(), id),
        current: state[group][current].as_str().map(str::to_string),
        method,
        params: json!({}),
        key,
    })
}

/// The models a session offers with the names, the houses and the efforts the agent gives them. It tells the efforts of the model
/// in use only.
fn offered_models(state: &Value, agent: Option<&AgentSpec>, own: Option<&str>) -> Vec<ModelInfo> {
    let Some(offered) = choice(state, "model") else { return Vec::new() };
    let options = state["configOptions"].as_array().into_iter().flatten();
    let option = options.into_iter().find(|o| o["category"] == "model" || o["id"] == "model");
    let entries: Vec<(&Value, &str, Option<&str>)> = match option {
        Some(option) => {
            let values = option["options"].as_array().into_iter().flatten();
            let named = values.flat_map(|v| match v["options"].as_array() {
                Some(group) => group.iter().map(|entry| (entry, "value", v["name"].as_str())).collect(),
                None => vec![(v, "value", None)],
            });
            named.collect()
        }
        None => state["models"]["availableModels"].as_array().into_iter().flatten().map(|v| (v, "modelId", None)).collect(),
    };
    let efforts = choice(state, "thought_level");
    let models = entries.into_iter().filter_map(|(entry, key, group)| {
        let id = entry[key].as_str()?;
        let (mut label, house) = split_house(id, entry["name"].as_str().unwrap_or(id));
        let free = agent.is_some_and(|agent| agent.is_free_model(id));
        if let Some(name) = label.strip_suffix(" Free").filter(|name| free && !name.is_empty()) {
            label = name.trim_end().to_string();
        }
        let of_current = efforts.as_ref().filter(|_| offered.current.as_deref() == Some(id));
        Some(ModelInfo {
            id: id.to_string(),
            label,
            default: own == Some(id),
            hidden: false,
            group: group.map(str::to_string).or(house),
            free,
            efforts: of_current.map(|e| e.ids.iter().filter(|e| is_effort(e)).cloned().collect()).unwrap_or_default(),
            default_effort: None,
        })
    });
    with_groups(models.collect())
}

/// The models of an agent started only to tell them; `None`: it lets nobody choose. It opens a session in `cwd`, for its list
/// comes with one; the agent and its children end with the answer, or when nobody waits for it any more.
pub(crate) async fn models_of_new(
    deps: &dyn ChatDeps,
    descriptor: &ProviderDescriptor,
    provider: &ProviderId,
    binary: PathBuf,
    base_env: Vec<(String, String)>,
    env: Vec<(String, String)>,
    cwd: &Path,
) -> Result<Option<Vec<ModelInfo>>, ChatError> {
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
    let home = deps.account_home(provider);
    let start =
        AgentStart { provider, binary: &spec.binary, root: cwd, base_env: &spec.base_env, env: &spec.env, home: home.as_deref() };
    let host = AcpHost::spawn(start, deps).await?;
    let sink: Arc<dyn EventSink> = Arc::new(Unheard);
    // Somebody looks at the picker: a missing sign-in is told at once.
    let Opened { route, id, state, .. } = host.open_for(&spec, &sink, &[], &[]).await?;
    let state = with_options(state, &route);
    let models = choice(&state, "model").map(|Choice { current: own, .. }| {
        let mut models = offered_models(&state, descriptor.agent.as_ref(), own.as_deref());
        note_own_efforts(&mut models, &effort_in(&state).into_iter().collect());
        models
    });
    if host.initialize["agentCapabilities"]["sessionCapabilities"]["close"].is_object() {
        let _ = host.call("session/close", json!({ "sessionId": id }), CLOSE_TIMEOUT).await;
    }
    host.leave(&route, &id);
    Ok(models)
}

/// The model in use and the effort it has now.
fn effort_in(state: &Value) -> Option<(String, String)> {
    let model = choice(state, "model")?.current?;
    Some((model, choice(state, "thought_level")?.current.filter(|effort| is_effort(effort))?))
}

/// `own`: the efforts that models have by themselves.
fn note_own_efforts(models: &mut [ModelInfo], own: &HashMap<String, String>) {
    for model in models {
        model.default_effort = own.get(&model.id).cloned();
    }
}

/// `state` with the options the agent told by itself since.
fn with_options(mut state: Value, route: &Route) -> Value {
    if let Some(options) = route.options.lock().take() {
        state["configOptions"] = options;
    }
    state
}

struct Session {
    host: Arc<AcpHost>,
    route: Arc<Route>,
    id: String,
    cwd: PathBuf,
    /// What the session offers: the answer that opened it, with what the agent told since.
    state: Value,
    /// The model the agent took by itself.
    own_model: Option<String>,
    /// The effort of the model in use is its own.
    has_own_effort: bool,
    /// The efforts that models have by themselves, by model.
    own_efforts: HashMap<String, String>,
    /// Why the agent did not take the last effort.
    refused_effort: Option<String>,
    /// The actor has not seen the models as they are now.
    has_news: bool,
    /// The instructions, sent with the first message that is no command ([`is_command`]): ACP has no field for them.
    preface: Option<String>,
}

impl Session {
    /// What the session offers now for `what`.
    fn choice(&mut self, what: &str) -> Option<Choice> {
        self.refresh();
        choice(&self.state, what)
    }

    fn refresh(&mut self) {
        if let Some(options) = self.route.options.lock().take() {
            self.state["configOptions"] = options;
            self.has_news = true;
        }
    }

    /// Picks `id` of `choice`; the agent answers with its options after the change: another model has other efforts.
    async fn pick(&mut self, choice: Choice, id: &str) -> Result<(), ChatError> {
        if choice.current.as_deref() == Some(id) {
            return Ok(());
        }
        let mut params = choice.params;
        let is_option = !params["configId"].is_null();
        params["sessionId"] = json!(self.id);
        params[choice.key] = json!(id);
        let mut answer = self.host.control(choice.method, params).await?;
        self.refresh();
        if answer["configOptions"].is_array() {
            self.state["configOptions"] = answer["configOptions"].take();
        } else if !is_option {
            let (group, current) = if choice.key == "modeId" { ("modes", "currentModeId") } else { ("models", "currentModelId") };
            self.state[group][current] = json!(id);
        }
        self.has_news = true;
        Ok(())
    }

    /// Keeps the effort the model in use has now, unless somebody chose it.
    fn learn_own_effort(&mut self) {
        self.refresh();
        if self.has_own_effort {
            self.own_efforts.extend(effort_in(&self.state));
        }
    }

    /// Takes `effort` for the model in use, without one the effort that model has by itself; `saved` knows it from the list of the
    /// provider. A refused one leaves the model as chosen.
    async fn think(&mut self, effort: Option<String>, saved: impl FnOnce(&str) -> Option<String>) {
        self.refused_effort = None;
        self.learn_own_effort();
        // The one chosen before may still be there.
        let was_own = self.has_own_effort;
        self.has_own_effort &= effort.is_none();
        let effort = match effort {
            Some(effort) => effort,
            None if was_own => return,
            None => {
                let Some(model) = self.choice("model").and_then(|c| c.current) else { return };
                let Some(own) = self.own_efforts.get(&model).cloned().or_else(|| saved(&model)) else { return };
                own
            }
        };
        let effort = effort.as_str();
        let refused = match self.choice("thought_level") {
            Some(choice) if choice.ids.iter().any(|id| id == effort) => self.pick(choice, effort).await.err().map(|e| e.message),
            _ => Some("the model does not take it".into()),
        };
        self.refused_effort = refused.map(|why| format!("{effort}: {why}"));
    }

    /// The models as they are now; empty when nothing changed since the last call.
    fn take_models(&mut self, agent: Option<&AgentSpec>) -> Vec<ModelInfo> {
        self.learn_own_effort();
        if !std::mem::take(&mut self.has_news) {
            return Vec::new();
        }
        let mut models = offered_models(&self.state, agent, self.own_model.as_deref());
        note_own_efforts(&mut models, &self.own_efforts);
        models
    }

    /// Cancels the running prompt; false when none runs. Checked under the lock [`Route::prompt_ended`] takes: a cancel
    /// that comes too late must not silence the next turn.
    fn cancel(&self) -> bool {
        let mut state = self.route.state.lock();
        if !*self.route.prompting.borrow() {
            return false;
        }
        state.cancelled = true;
        // Before the answers to the open requests: an agent that reads those first ends its turn as a completed one. Fails
        // only when the connection is gone.
        let _ = self.host.cx.send_notification(schema::CancelNotification::new(self.id.clone()));
        self.route.drop_requests(&mut state);
        true
    }
}

/// One thread's session on an [`AcpHost`].
pub struct AcpAdapter {
    ctx: AdapterContext,
    session: Option<Session>,
    /// The diagnostics of the session that ended.
    last_diagnostics: String,
}

impl AcpAdapter {
    pub fn new(ctx: &AdapterContext) -> AcpAdapter {
        AcpAdapter { ctx: ctx.clone(), session: None, last_diagnostics: String::new() }
    }

    fn session(&self) -> Result<&Session, ChatError> {
        self.session.as_ref().ok_or_else(|| ChatError::new(ChatErrorCode::ProcessExited, "no agent session"))
    }

    fn session_mut(&mut self) -> Result<&mut Session, ChatError> {
        self.session.as_mut().ok_or_else(|| ChatError::new(ChatErrorCode::ProcessExited, "no agent session"))
    }

    async fn open(&mut self, spec: SessionSpec, sink: Arc<dyn EventSink>) -> Result<SessionStarted, ChatError> {
        let home = self.ctx.deps.account_home(&spec.provider);
        let key = HostKey {
            provider: spec.provider.as_str().to_string(),
            home: home.clone(),
            root: Some(spec.project_root.clone()),
            env_hash: env_hash(&spec.env),
            thread: (!flavor_for(spec.provider.as_str()).own_mcp_servers).then(|| spec.thread.clone()),
        };
        let start = AgentStart {
            provider: &spec.provider,
            binary: &spec.binary,
            root: &spec.project_root,
            base_env: &spec.base_env,
            env: &spec.env,
            home: home.as_deref(),
        };
        let host = self.ctx.pools.acp.get(key, AcpHost::spawn(start, &*self.ctx.deps)).await?;
        let dirs = ChatDirs::in_data_dir(&self.ctx.data_dir);
        let bridge_file = || write_bridge_file(&dirs, &spec.thread, &spec.mcp.url, &spec.mcp.token);
        let (mcp, left_out) = mcp_servers_for(&host.initialize["agentCapabilities"], &spec.mcp, bridge_file)
            .map_err(|e| ChatError::new(ChatErrorCode::Failed, format!("the MCP servers of the session: {e}")))?;
        let rechecks = flavor_for(spec.provider.as_str()).auth_recheck;
        let Opened { route, id, state, resumed } = host.open_for(&spec, &sink, &mcp, rechecks).await?;
        if !left_out.is_empty() {
            let provider = self.ctx.deps.descriptor(&spec.provider).map(|d| d.display_name);
            let provider = provider.unwrap_or_else(|| spec.provider.as_str().into());
            let notice = |name| ThreadEvent::Notice {
                level: NoticeLevel::Warning,
                key: notices::MCP_SERVER_HTTP.into(),
                params: BTreeMap::from([("name".into(), name), ("provider".into(), provider.clone())]),
            };
            route.emit(left_out.into_iter().map(notice).collect());
        }
        if spec.resume.is_some() && !resumed {
            let event = ThreadEvent::Notice {
                level: NoticeLevel::Warning,
                key: notices::SESSION_EXPIRED.into(),
                params: BTreeMap::new(),
            };
            route.emit(vec![event]);
        }
        // A session that got only commands does not have them yet.
        let preface = spec.instructions.filter(|_| !resumed || only_commands(&dirs, &spec.thread));
        let session = self.session.insert(Session {
            host,
            route,
            id,
            cwd: spec.cwd,
            state,
            own_model: None,
            has_own_effort: !resumed,
            own_efforts: HashMap::new(),
            refused_effort: None,
            has_news: true,
            preface,
        });

        if let Some(choice) = session.choice("mode")
            && let Some(mode) = mode_for(spec.permission, &choice.ids).map(str::to_string)
        {
            session.pick(choice, &mode).await?;
        }
        let models = session.choice("model");
        let mut model = models.as_ref().and_then(|c| c.current.clone());
        if !resumed {
            session.own_model.clone_from(&model);
        }
        if let (Some(choice), Some(wanted)) = (models, spec.model) {
            // Without an account the agent offers its free models only.
            let has_only_free = !choice.ids.is_empty() && choice.ids.iter().all(|id| session.route.is_free_model(id));
            session.pick(choice, &wanted).await.map_err(|e| {
                let needs_account = has_only_free && !session.route.is_free_model(&wanted) && e.code == ChatErrorCode::Failed;
                if needs_account { ChatError { code: ChatErrorCode::SignedOut, ..e } } else { e }
            })?;
            model = Some(wanted);
        }
        if spec.effort.is_some() || spec.effort_due {
            let deps = self.ctx.deps.clone();
            session.think(spec.effort, |model| own_effort(&*deps, &spec.provider, model)).await;
        }
        let caps = self.caps();
        let session = self.session()?;
        let provider_session_id = session.id.clone();
        let mut state = session.route.state.lock();
        state.mapper.set_model(model.as_deref().unwrap_or_default());
        // What the history said about it reached nobody.
        if let Some(context) = state.mapper.context().filter(|_| resumed) {
            session.route.emit(vec![ThreadEvent::Context { context: Some(context) }]);
        }
        let told = Told { id: provider_session_id.clone(), cwd: session.cwd.to_string_lossy().into_owned(), caps };
        state.told = Some(told);
        // The commands may have come since `caps` was made.
        session.route.tell_caps(&mut state);
        drop(state);
        Ok(SessionStarted { provider_session_id, model, caps })
    }

    /// The agent sums up in a turn that its own command starts.
    async fn sum_up(&self) -> Result<(), ChatError> {
        let session = self.session()?;
        let mut commands = session.route.commands.subscribe();
        let named = commands.wait_for(|commands| *commands != Commands::Unknown);
        let command = match tokio::time::timeout(COMMANDS_WAIT, named).await {
            Ok(Ok(commands)) => *commands,
            _ => Commands::Unknown,
        };
        let Commands::Known(Some(command)) = command else {
            return Err(ChatError::new(ChatErrorCode::Refused, "the agent has no command that makes the conversation shorter"));
        };
        let prompt = vec![schema::ContentBlock::Text(schema::TextContent::new(format!("/{command}")))];
        let request = message("session/prompt", schema::PromptRequest::new(session.id.clone(), prompt))?;
        session.route.prompt(&session.host.cx, request)
    }

    /// Leaves the session: no more events, open requests answered, a running prompt cancelled. The process ends with its
    /// last session.
    fn detach(&mut self) {
        self.last_diagnostics = self.diagnostics();
        let Some(session) = self.session.take() else { return };
        session.host.leave(&session.route, &session.id);
        session.cancel();
    }
}

/// `path` as a `file:` URI.
fn file_uri(path: &Path) -> String {
    let path = path.to_string_lossy().replace('\\', "/");
    let mut uri = String::from(match path.as_bytes() {
        [b'/', b'/', ..] => "file:",
        [b'/', ..] => "file://",
        _ => "file:///",
    });
    for b in path.bytes() {
        match b {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' | b'/' | b':' => uri.push(char::from(b)),
            _ => uri.push_str(&format!("%{b:02X}")),
        }
    }
    uri
}

/// An attachment as a content block: a picture as its data when the agent takes pictures, else a link to the file of the user.
/// A picture that has no such file is refused: a link to our copy would be of no use, and tell where the data of unimux lies.
fn attachment_block(attachment: &Attachment, cwd: &Path, images: bool) -> Result<schema::ContentBlock, ChatError> {
    let path = cwd.join(&attachment.path);
    if attachment.kind == AttachmentKind::Image {
        match read_picture(attachment, cwd) {
            Ok(picture) if images => {
                return Ok(schema::ContentBlock::Image(schema::ImageContent::new(picture.base64, picture.mime)));
            }
            Err(refused) if attachment.needs_eyes() => return Err(refused),
            Ok(_) if attachment.needs_eyes() => {
                return Err(ChatError::new(ChatErrorCode::Refused, "the agent takes no pictures").with_key(NO_PICTURES));
            }
            _ => {}
        }
    }
    let name = path.file_name().map_or_else(|| attachment.path.clone(), |n| n.to_string_lossy().into_owned());
    Ok(schema::ContentBlock::ResourceLink(schema::ResourceLink::new(name, file_uri(&path))))
}

impl ProviderAdapter for AcpAdapter {
    fn caps(&self) -> AdapterCaps {
        let offers = |what: &str| self.session.as_ref().is_some_and(|s| choice(&s.state, what).is_some());
        let flavor = self.session.as_ref().map(|s| s.route.flavor);
        AdapterCaps {
            // The protocol has one prompt at a time: a message waits in the queue of the thread.
            steer: false,
            interrupt: true,
            resume: self.session.as_ref().is_none_or(|s| s.host.capability("/loadSession")),
            fork: false,
            models: offers("model"),
            approvals: true,
            usage: flavor.is_some_and(|f| f.usage != UsageSource::None),
            limits: flavor.is_some_and(|f| f.ext_limits.is_some()),
            set_mode: offers("mode"),
            images: self.session.as_ref().map(|s| s.host.capability(TAKES_IMAGES)),
            compact: self.session.as_ref().and_then(|s| s.route.commands.borrow().can_compact()),
            // Nobody can promise that such a question changes nothing.
            side: Some(false),
        }
    }

    fn start(&mut self, spec: SessionSpec, events: Arc<dyn EventSink>) -> BoxFuture<'_, Result<SessionStarted, ChatError>> {
        Box::pin(self.open(spec, events))
    }

    fn send(&mut self, input: UserInput, _mode: SendMode) -> BoxFuture<'_, Result<(), ChatError>> {
        Box::pin(async move {
            let session = self.session()?;
            let images = session.host.capability(TAKES_IMAGES);
            let (attachments, cwd) = (input.attachments.clone(), session.cwd.clone());
            // Reads the attached pictures.
            let blocks = move || attachments.iter().map(|a| attachment_block(a, &cwd, images)).collect::<Result<Vec<_>, _>>();
            let blocks = tokio::task::spawn_blocking(blocks).await;
            let blocks = blocks.map_err(|e| ChatError::new(ChatErrorCode::Failed, e.to_string()))??;
            // The agent finds a command only at the start of the prompt.
            let preface = self.session.as_mut().filter(|_| !is_command(&input.text)).and_then(|s| s.preface.take());
            let session = self.session()?;
            let texts = preface.into_iter().chain(Some(input.text.clone())).filter(|t| !t.trim().is_empty());
            let mut prompt: Vec<_> = texts.map(|t| schema::ContentBlock::Text(schema::TextContent::new(t))).collect();
            prompt.extend(blocks);
            let request = message("session/prompt", schema::PromptRequest::new(session.id.clone(), prompt))?;
            session.route.prompt(&session.host.cx, request)
        })
    }

    fn interrupt(&mut self) -> BoxFuture<'static, Result<(), ChatError>> {
        let asked = self.session().map(|session| (session.route.prompting.subscribe(), session.cancel()));
        Box::pin(async move {
            let (mut prompting, is_prompting) = asked?;
            if !is_prompting {
                return Ok(());
            }
            // The turn ends with the prompt's own answer; an agent that ignores the cancel loses its session.
            match tokio::time::timeout(CANCEL_GRACE, prompting.wait_for(|on| !on)).await {
                Ok(_) => Ok(()),
                Err(_) => Err(no_reply("session/cancel")),
            }
        })
    }

    fn compact(&mut self) -> BoxFuture<'_, Result<(), ChatError>> {
        Box::pin(self.sum_up())
    }

    fn respond(&mut self, request: RequestId, decision: ApprovalDecision) -> BoxFuture<'_, Result<(), ChatError>> {
        Box::pin(async move {
            self.session()?.route.answer(&request, decision.option_id);
            Ok(())
        })
    }

    /// In place when the agent offers `model`; else a restart, which reports an unknown one.
    fn set_model(&mut self, wanted: ModelChoice) -> BoxFuture<'_, Result<bool, ChatError>> {
        Box::pin(async move {
            let deps = self.ctx.deps.clone();
            let session = self.session_mut()?;
            let (Some(choice), Some(model)) = (session.choice("model"), wanted.model) else { return Ok(false) };
            if !choice.ids.contains(&model) {
                return Ok(false);
            }
            // Not every agent tells of a change it made by itself, so the call is always made.
            session.pick(Choice { current: None, ..choice }, &model).await?;
            let provider = session.route.provider.clone();
            session.think(wanted.effort, |model| own_effort(&*deps, &provider, model)).await;
            session.route.state.lock().mapper.set_model(&model);
            Ok(true)
        })
    }

    /// In place when the agent has a mode for `level`; else a restart, which opens the session in the agent's own mode.
    fn set_permission(&mut self, level: PermissionLevel) -> BoxFuture<'_, Result<bool, ChatError>> {
        Box::pin(async move {
            let session = self.session_mut()?;
            let Some(choice) = session.choice("mode") else { return Ok(false) };
            let Some(mode) = mode_for(level, &choice.ids).map(str::to_string) else { return Ok(false) };
            // As in `set_model`: always called.
            session.pick(Choice { current: None, ..choice }, &mode).await?;
            Ok(true)
        })
    }

    fn take_models(&mut self) -> Vec<ModelInfo> {
        let Some(session) = self.session.as_mut() else { return Vec::new() };
        let descriptor = self.ctx.deps.descriptor(&session.route.provider);
        session.take_models(descriptor.as_ref().and_then(|d| d.agent.as_ref()))
    }

    fn stop(&mut self) -> BoxFuture<'_, ()> {
        self.detach();
        Box::pin(ready(()))
    }

    fn diagnostics(&self) -> String {
        let Some(session) = &self.session else { return self.last_diagnostics.clone() };
        let shared = &session.host.shared;
        let mut lines = Vec::new();
        if let Some(child) = &session.host.child {
            lines.push(format!("command: {}", child.command));
            lines.push(format!("pid: {}", child.handle.pid()));
        }
        lines.push(format!("agent: {}", session.host.initialize["agentInfo"]));
        if let Some(refused) = &session.refused_effort {
            lines.push(format!("refused effort: {refused}"));
        }
        lines.push(format!("sessions in this process: {}", shared.routes.lock().len()));
        let (long, other) = (shared.long_lines.load(Ordering::Relaxed), shared.other_lines.load(Ordering::Relaxed));
        lines.push(format!("lines skipped: {long} too long, {other} not JSON"));
        lines.push(format!("not shown: {:?}", session.route.state.lock().mapper.counts()));
        lines.push(format!("without a session: {:?}", shared.counts.lock()));
        if let Some(child) = &session.host.child {
            lines.push(format!("stderr:\n{}", child.handle.stderr_tail()));
        }
        lines.join("\n")
    }

    fn pid(&self) -> Option<u32> {
        self.session.as_ref()?.host.child.as_ref().map(|child| child.handle.pid())
    }

    fn footprint(&self) -> usize {
        let Some(Session { host, route, .. }) = &self.session else { return 0 };
        let stderr = host.child.as_ref().map_or(0, |c| c.handle.buffered_bytes());
        stderr + host.shared.line_bytes.load(Ordering::Relaxed) + route.buffered_bytes()
    }
}

impl Drop for AcpAdapter {
    fn drop(&mut self) {
        self.detach();
    }
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncBufReadExt, BufReader, DuplexStream, duplex};

    use super::*;
    use crate::content::Note;
    use crate::content::tests::{Seen, encoded, png};

    /// A connection to an agent that answers `initialize` with `lines` (`$id` is the request's id) and stays open.
    async fn shake(lines: &'static [&'static str]) -> (Result<AcpHost, ChatError>, DuplexStream) {
        let (ours_in, theirs_out) = duplex(1 << 16);
        let (theirs_in, ours_out) = duplex(1 << 16);
        let agent = tokio::spawn(async move {
            let mut reader = BufReader::new(theirs_in);
            let mut line = String::new();
            reader.read_line(&mut line).await.unwrap();
            let request: Value = serde_json::from_str(&line).unwrap();
            assert_eq!(request["params"]["protocolVersion"], 1);
            assert_eq!(request["params"]["clientCapabilities"]["fs"], json!({ "readTextFile": true, "writeTextFile": true }));
            assert_eq!(request["params"]["clientInfo"]["name"], "unimux");
            let mut out = theirs_out;
            for l in lines {
                out.write_all(l.replace("$id", &request["id"].to_string()).as_bytes()).await.unwrap();
                out.write_all(b"\n").await.unwrap();
            }
            // It goes on reading, or our next message would end the connection.
            tokio::spawn(async move { tokio::io::copy(&mut reader, &mut tokio::io::sink()).await });
            out
        });
        let host = AcpHost::connect(ours_in, ours_out).await;
        (host, agent.await.unwrap())
    }

    #[tokio::test]
    async fn another_protocol_version_is_refused() {
        let (host, _agent) =
            shake(&[r#"{"jsonrpc":"2.0","id":$id,"result":{"protocolVersion":2,"agentCapabilities":{}}}"#]).await;
        assert_eq!(host.err().unwrap().code, ChatErrorCode::VersionBlocked);
    }

    #[tokio::test]
    async fn a_banner_is_skipped_and_the_end_of_stdout_closes_the_host() {
        let (host, agent) = shake(&[
            "Welcome!",
            "{broken",
            r#"{"jsonrpc":"2.0","id":$id,"result":{"protocolVersion":1,"agentCapabilities":{"loadSession":true}}}"#,
        ])
        .await;
        let host = host.unwrap();
        assert!(host.capability("/loadSession") && !host.capability("/promptCapabilities/image"));
        assert_eq!(host.shared.other_lines.load(Ordering::Relaxed), 2);
        drop(agent);
        tokio::time::timeout(Duration::from_secs(5), async {
            while !host.shared.closed.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(host.control("session/set_mode", json!({})).await.unwrap_err().code, ChatErrorCode::ProcessExited);
    }

    fn kimi() -> SessionSpec {
        SessionSpec {
            thread: ThreadId("t".into()),
            provider: ProviderId::new("kimi").unwrap(),
            binary: "kimi".into(),
            cwd: std::env::temp_dir(),
            project_root: std::env::temp_dir(),
            extra_roots: Vec::new(),
            skill_files: Vec::new(),
            model: None,
            effort: None,
            effort_due: false,
            permission: PermissionLevel::Ask,
            is_level_new: false,
            resume: Some("s".into()),
            fork: false,
            instructions: None,
            mcp: Default::default(),
            base_env: Vec::new(),
            env: Vec::new(),
            agents_json: None,
            strict_mcp: false,
        }
    }

    #[test]
    fn a_session_reads_the_files_of_its_skills_and_does_not_write_them() {
        let (project, skill) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let file = skill.path().join("SKILL.md");
        std::fs::write(&file, "Do.\n").unwrap();
        let (tx, _events) = tokio::sync::mpsc::unbounded_channel();
        let spec = SessionSpec { cwd: project.path().into(), skill_files: vec![file.clone()], ..kimi() };
        let route = Route::new(&spec, Arc::new(Sink(tx)), Arc::default(), false);
        let request = |method: &str| route.file_request(method, &json!({ "sessionId": "s", "path": file, "content": "x" }));
        assert_eq!(request("fs/read_text_file").unwrap(), json!({ "content": "Do.\n" }));
        assert_eq!(request("fs/write_text_file").unwrap_err().code, -32602);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "Do.\n");
    }

    #[tokio::test]
    async fn a_start_that_is_stopped_leaves_the_session_it_was_opening() {
        let (host, _agent) =
            shake(&[r#"{"jsonrpc":"2.0","id":$id,"result":{"protocolVersion":1,"agentCapabilities":{"loadSession":true}}}"#])
                .await;
        let host = host.unwrap();
        let spec = kimi();
        let (tx, _events) = tokio::sync::mpsc::unbounded_channel();
        let route = Route::new(&spec, Arc::new(Sink(tx)), Arc::default(), true);
        // The agent never answers.
        let opening = host.open(&route, Some("s"), &spec.cwd, &[]);
        assert!(tokio::time::timeout(Duration::from_millis(50), opening).await.is_err());
        assert!(host.shared.routes.lock().is_empty() && !route.state.lock().live);
    }

    struct Sink(tokio::sync::mpsc::UnboundedSender<ThreadEvent>);

    impl EventSink for Sink {
        fn emit(&self, _: &ThreadId, event: ThreadEvent) {
            let _ = self.0.send(event);
        }
    }

    #[tokio::test]
    async fn a_permission_request_after_a_late_interrupt_reaches_the_user() {
        let (host, mut agent) =
            shake(&[r#"{"jsonrpc":"2.0","id":$id,"result":{"protocolVersion":1,"agentCapabilities":{}}}"#]).await;
        let host = Arc::new(host.unwrap());
        let dir = tempfile::tempdir().unwrap();
        let (tx, mut events) = tokio::sync::mpsc::unbounded_channel();
        let route = Arc::new(Route {
            thread: ThreadId("t".into()),
            provider: ProviderId::new("opencode").unwrap(),
            flavor: flavor_for("opencode"),
            sink: Arc::new(Sink(tx)),
            gate: FsGate::new(vec![dir.path().to_path_buf()]),
            long_lines: Arc::default(),
            state: Mutex::new(RouteState {
                mapper: AcpMapper::new(),
                told: None,
                live: true,
                replaying: false,
                cancelled: false,
                pending: HashMap::new(),
                next_request: 0,
            }),
            options: Mutex::default(),
            prompting: watch::channel(false).0,
            commands: watch::channel(Commands::Unknown).0,
        });
        host.shared.routes.lock().insert("s".into(), route.clone());
        let session = Session {
            host,
            route: route.clone(),
            id: "s".into(),
            cwd: dir.path().to_path_buf(),
            state: Value::Null,
            own_model: None,
            has_own_effort: true,
            own_efforts: HashMap::new(),
            refused_effort: None,
            has_news: false,
            preface: None,
        };
        let cx = &session.host.cx;
        let prompt = || {
            let text = schema::ContentBlock::Text(schema::TextContent::new("x"));
            let request = message("session/prompt", schema::PromptRequest::new("s", vec![text])).unwrap();
            route.prompt(cx, request)
        };
        let ended = || Ok(json!({ "stopReason": "end_turn" }));
        // The prompt ends just before the cancel gets to it.
        prompt().unwrap();
        assert_eq!(prompt().unwrap_err().code, ChatErrorCode::Busy);
        route.prompt_ended(cx, ended());
        assert!(!session.cancel());
        assert!(matches!(events.recv().await, Some(ThreadEvent::TurnEnded { status: TurnStatus::Completed, .. })));

        prompt().unwrap();
        let ask = json!({ "jsonrpc": "2.0", "id": 1, "method": "session/request_permission", "params": {
            "sessionId": "s", "toolCall": { "toolCallId": "c", "title": "ls", "kind": "execute" },
            "options": [{ "optionId": "o", "name": "Allow", "kind": "allow_once" }] } });
        agent.write_all(format!("{ask}\n").as_bytes()).await.unwrap();
        let mut next = async || tokio::time::timeout(Duration::from_secs(5), events.recv()).await.unwrap().unwrap();
        assert!(matches!(next().await, ThreadEvent::ItemStarted { .. }));
        assert!(matches!(next().await, ThreadEvent::Approval { .. }));
        // One in time cancels, and the prompt after it starts afresh.
        assert!(session.cancel() && route.state.lock().cancelled && route.state.lock().pending.is_empty());
        route.prompt_ended(cx, ended());
        while !matches!(next().await, ThreadEvent::TurnEnded { .. }) {}
        prompt().unwrap();
        assert!(!route.state.lock().cancelled);
        route.prompt_ended(cx, ended());
        assert!(matches!(events.recv().await, Some(ThreadEvent::TurnEnded { status: TurnStatus::Completed, .. })));
        // Text that comes between two turns is no start of the next answer.
        let text = |text: &str| json!({ "update": { "sessionUpdate": "agent_message_chunk", "content": { "text": text } } });
        route.on_notification("session/update", &text("late"));
        prompt().unwrap();
        assert!(matches!(events.recv().await, Some(ThreadEvent::ItemStarted { .. })));
        assert!(matches!(events.recv().await, Some(ThreadEvent::TextDelta { .. })));
        route.on_notification("session/update", &text("next"));
        assert!(matches!(events.recv().await, Some(ThreadEvent::ItemStarted { .. })));
    }

    #[test]
    fn the_pictures_of_a_call_go_out_with_it() {
        let dir = tempfile::tempdir().unwrap();
        let opencode = SessionSpec { provider: ProviderId::new("opencode").unwrap(), cwd: dir.path().into(), ..kimi() };
        let seen = Seen::new();
        let lost = Arc::new(AtomicU64::new(0));
        let route = Route::new(&opencode, seen.clone(), lost.clone(), false);
        let call = |route: &Route, id: &str, status: &str| {
            let image = json!({ "type": "image", "data": encoded(&png()), "mimeType": "image/png" });
            let content = if status == "completed" { json!([{ "type": "content", "content": image }]) } else { json!([]) };
            let update =
                json!({ "sessionUpdate": "tool_call", "toolCallId": id, "title": "shot", "status": status, "content": content });
            route.on_notification("session/update", &json!({ "sessionId": "s", "update": update }));
        };
        route.state.lock().mapper.begin_turn();
        call(&route, "a", "completed");
        call(&route, "b", "in_progress");
        lost.store(1, Ordering::Relaxed);
        route.crashed();
        assert_eq!(seen.completed(), [(1, Vec::new()), (0, vec![Note::NotReceived])]);

        // The threads of a project share the process of this agent: the line may have been one of another thread.
        let shared = SessionSpec { cwd: dir.path().into(), ..kimi() };
        let lost = Arc::new(AtomicU64::new(0));
        let [a, b] = [Seen::new(), Seen::new()].map(|seen| (Route::new(&shared, seen.clone(), lost.clone(), false), seen));
        for (route, _) in [&a, &b] {
            route.state.lock().mapper.begin_turn();
            call(route, "c", "in_progress");
        }
        lost.store(1, Ordering::Relaxed);
        for (route, seen) in [a, b] {
            route.crashed();
            assert_eq!(seen.completed(), [(0, Vec::new())]);
        }
    }

    #[test]
    fn config_options_win_over_the_older_lists() {
        let state = json!({
            "modes": { "currentModeId": "ask", "availableModes": [{ "id": "ask" }, { "id": "auto" }] },
            "configOptions": [{ "id": "m", "category": "model", "currentValue": "a",
                "options": [{ "value": "a" }, { "group": "g", "options": [{ "value": "b" }] }] }],
        });
        let model = choice(&state, "model").unwrap();
        assert_eq!(
            (model.ids.join(","), model.current.as_deref(), model.method),
            ("a,b".into(), Some("a"), "session/set_config_option")
        );
        let mode = choice(&state, "mode").unwrap();
        assert_eq!((mode.ids.join(","), mode.method, mode.key), ("ask,auto".into(), "session/set_mode", "modeId"));
        assert!(choice(&json!({}), "model").is_none());

        // No model to pick is a missing sign-in for the agents that say it that way; no list says nothing.
        let empty = json!({ "models": { "availableModels": [] } });
        assert!(no_sign_in(&flavor_for("gemini"), &empty) && !no_sign_in(&flavor_for("qwen"), &empty));
        assert!(!no_sign_in(&flavor_for("gemini"), &state) && !no_sign_in(&flavor_for("gemini"), &json!({})));
    }

    #[test]
    fn paths_become_file_uris() {
        assert_eq!(file_uri(Path::new("C:\\a b\\ż.txt")), "file:///C:/a%20b/%C5%BC.txt");
        assert_eq!(file_uri(Path::new("/p/x#1")), "file:///p/x%231");
        assert_eq!(file_uri(Path::new("\\\\srv\\share\\a")), "file://srv/share/a");
    }

    #[test]
    fn images_are_sent_as_data_and_the_rest_as_links() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.png"), b"\x89PNG\r\n\x1a\n").unwrap();
        let image =
            Attachment { kind: AttachmentKind::Image, path: "a.png".into(), mime: None, media: None, small: None, copy: None };
        let block = |images| attachment_block(&image, dir.path(), images).unwrap();
        let sent = serde_json::to_value(block(true)).unwrap();
        assert_eq!(sent, json!({ "type": "image", "data": "iVBORw0KGgo=", "mimeType": "image/png" }));
        let link = serde_json::to_value(block(false)).unwrap();
        assert_eq!((&link["type"], &link["name"]), (&json!("resource_link"), &json!("a.png")));
    }

    #[test]
    fn a_missing_file_is_not_a_lost_session() {
        let code = |data: Value| OpenError::of(&Error::new(NOT_FOUND, "Resource not found").data(data), Some("s-1")).code;
        assert_eq!(code(json!({ "sessionId": "s-1" })), i64::from(NOT_FOUND));
        assert_eq!(code(Value::Null), i64::from(NOT_FOUND));
        assert_eq!(code(json!({ "uri": "s-1" })), i64::from(NOT_FOUND));
        assert_eq!(code(json!({ "uri": "file:///p/a" })), 0);
    }
}
