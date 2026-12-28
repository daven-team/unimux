//! One `codex app-server` process and the threads it serves.
//!
//! The sessions hold the host, the pool only knows it weakly: with its last session the host closes the process's stdin,
//! gives it [`EXIT_GRACE`] to end by itself and kills what is left of its tree. A process that ends on its own ends every
//! session on it.

use std::collections::{BTreeSet, HashMap};
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use futures::FutureExt;
use futures::future::{BoxFuture, Shared};
use parking_lot::Mutex;
use serde_json::{Value, json};
use tokio::sync::{OnceCell, mpsc, oneshot};
use unimux_exec::{ChildHandle, PipedOptions, spawn_piped};
use unimux_providers::flavor::{AgentLaunch, agent_argv, codex_env_overrides, codex_gateway_config};
use unimux_providers::{ProviderDescriptor, is_effort};

use super::map::{CodexMapper, decision_result};
use super::session::Session;
use crate::adapter::{ApprovalDecision, ChatError, ChatErrorCode, SessionSpec, piped_start};
use crate::hosts::env_hash;
use crate::jsonrpc::{Incoming, RpcError, RpcPeer};
use crate::redact::redact;
use crate::service::MIN_SECRET_CHARS;
use crate::thread::ModelInfo;

/// How long the process may take to end once its stdin is closed.
const EXIT_GRACE: Duration = Duration::from_secs(2);
/// How long the last lines of stderr may take after stdout ended.
const STDERR_WAIT: Duration = Duration::from_millis(50);
const CALL_TIMEOUT: Duration = Duration::from_secs(30);
/// Pages of `model/list` read at most.
const MODEL_PAGES: usize = 10;
/// How much of stderr an error message carries, from its end.
const ERROR_TAIL_CHARS: usize = 400;

pub struct CodexHost {
    argv: Vec<String>,
    /// [`env_hash`] of the env it runs with.
    pub(super) env_hash: u64,
    peer: Arc<RpcPeer>,
    routes: Arc<Routes>,
    child: Arc<Mutex<ChildHandle>>,
    /// The handshake. The callers of [`CodexHost::ready`] share it: one that gives up leaves it to the others.
    ready: Shared<BoxFuture<'static, Result<(), RpcError>>>,
    models: Arc<OnceCell<Vec<ModelInfo>>>,
    has_sandbox: AtomicBool,
    /// Dropped with the host, which tells its task.
    _alive: oneshot::Sender<()>,
}

impl CodexHost {
    /// Starts the process for the binary and the env of `spec` with `args` ([`crate::ChatDeps::extra_args`]); must run inside a
    /// tokio runtime. `cwd` is its own folder, every thread names the one it works in.
    pub(super) fn spawn(
        descriptor: &ProviderDescriptor,
        spec: &SessionSpec,
        args: &[String],
        cwd: &Path,
    ) -> Result<Arc<CodexHost>, ChatError> {
        let failed = |message: String| ChatError::new(ChatErrorCode::Failed, message);
        let launch = AgentLaunch { cwd: &spec.cwd, model: None, resume: None, extra: args };
        let argv = agent_argv(descriptor, &launch).ok_or_else(|| failed("Codex has no Agent mode".into()))?;
        let (program, extra_env) = piped_start(&spec.binary, &argv[1..], &spec.base_env, &spec.env)
            .ok_or_else(|| failed(format!("{} cannot be started with its arguments", spec.binary.display())))?;
        let options = PipedOptions { cwd: cwd.is_dir().then(|| cwd.to_path_buf()), extra_env, ..PipedOptions::default() };
        let (stdin, stdout, child) = spawn_piped(&program, &options).map_err(|e| failed(e.to_string()))?.split();
        let (peer, incoming) = RpcPeer::start(stdin, stdout);
        let (alive, gone) = oneshot::channel();
        let (routes, child) = (Arc::new(Routes::default()), Arc::new(Mutex::new(child)));
        let task = HostTask { peer: Arc::downgrade(&peer), routes: routes.clone(), child: child.clone() };
        tokio::spawn(task.run(incoming, gone));
        let ready = handshake(peer.clone()).boxed().shared();
        Ok(Arc::new(CodexHost {
            argv,
            env_hash: env_hash(&spec.env),
            peer,
            routes,
            child,
            ready,
            models: Arc::default(),
            has_sandbox: AtomicBool::default(),
            _alive: alive,
        }))
    }

    /// Waits for the handshake, which the first caller begins.
    pub(super) async fn ready(&self) -> Result<(), RpcError> {
        self.ready.clone().await
    }

    /// The gateway in `env` for the config of a thread; empty when the command line of the process has it already.
    pub(super) fn gateway_config(&self, env: &[(String, String)]) -> Vec<(String, String)> {
        let args = codex_env_overrides(env);
        let given = !args.is_empty() && self.argv.windows(args.len()).any(|part| part == args);
        if given { Vec::new() } else { codex_gateway_config(env) }
    }

    pub(super) async fn call(&self, method: &str, params: Value) -> Result<Value, RpcError> {
        self.peer.call(method, params, Some(CALL_TIMEOUT)).await
    }

    pub(super) fn peer(&self) -> &Arc<RpcPeer> {
        &self.peer
    }

    /// Whether a session can start here. A thread this process has loaded once cannot be resumed on it: the server keeps it
    /// loaded for a while after its client left and would go on with its old config, so with the revoked MCP token.
    ///
    /// ASSUMED, no recording yet: that a resume of a loaded thread ignores its new `config`. It costs a second process for
    /// the same `(CODEX_HOME, env hash)` while other threads keep the first one alive; if the real server applies the
    /// config, drop the `resume` check and there is always one.
    pub(super) fn takes(&self, resume: Option<&str>) -> bool {
        !self.peer.closed() && !resume.is_some_and(|id| self.routes.inner.lock().loaded.contains(id))
    }

    /// Sends what the server says about the thread `id` to `session`.
    pub(super) fn attach(&self, id: &str, session: &Arc<Session>) -> Result<(), RpcError> {
        let mut routes = self.routes.inner.lock();
        if routes.closed {
            return Err(RpcError::new(RpcError::CLOSED, "the process has ended"));
        }
        routes.loaded.insert(id.to_string());
        routes.sessions.insert(id.to_string(), session.clone());
        Ok(())
    }

    pub(super) fn detach(&self, id: &str) {
        let mut routes = self.routes.inner.lock();
        routes.sessions.remove(id);
        routes.parents.retain(|_, parent| parent != id);
    }

    /// Whether Codex can hold its commands in a sandbox. macOS and Linux always have one; that of Windows has to be set up.
    ///
    /// VERIFIED with 0.174.0, without a sign-in: `windowsSandbox/readiness` answers `ready`, `notConfigured` or
    /// `updateRequired`; not configured, `thread/start` makes `read-only` of `workspace-write`, not when an update is due. A
    /// server that does not know the call counts as one without.
    pub(super) async fn has_sandbox(&self) -> bool {
        if !cfg!(windows) || self.has_sandbox.load(Ordering::Relaxed) {
            return true;
        }
        // Only the good answer is kept: the user may set it up at any time.
        let is_ready = self.call("windowsSandbox/readiness", Value::Null).await.is_ok_and(|answer| answer["status"] == "ready");
        self.has_sandbox.store(is_ready, Ordering::Relaxed);
        is_ready
    }

    /// The models of the account; empty when the server does not tell.
    pub fn models(&self) -> impl Future<Output = Vec<ModelInfo>> + Send + 'static {
        let (ready, peer, models) = (self.ready.clone(), self.peer.clone(), self.models.clone());
        let read = async move || {
            ready.await?;
            let (mut models, mut cursor) = (Vec::new(), Value::Null);
            for _ in 0..MODEL_PAGES {
                let page = peer.call("model/list", json!({ "cursor": cursor }), Some(CALL_TIMEOUT)).await?;
                models.extend(page["data"].as_array().into_iter().flatten().filter_map(model_info));
                cursor = page["nextCursor"].clone();
                if cursor.is_null() {
                    break;
                }
            }
            Ok::<_, RpcError>(models)
        };
        async move { models.get_or_try_init(read).await.cloned().unwrap_or_default() }
    }

    /// `error` of a call for the user; of an ended process with the end of its stderr, without the secrets of `spec`.
    pub(super) async fn error(&self, error: RpcError, spec: &SessionSpec) -> ChatError {
        if error.code != RpcError::CLOSED {
            return ChatError::new(ChatErrorCode::Failed, error.message);
        }
        tokio::time::sleep(STDERR_WAIT).await;
        let mut secrets: Vec<String> =
            spec.env.iter().map(|(_, v)| v.clone()).filter(|v| v.chars().count() >= MIN_SECRET_CHARS).collect();
        secrets.push(spec.mcp.token.clone());
        let stderr = redact(self.child.lock().stderr_tail().trim(), &secrets);
        let skip = stderr.chars().count().saturating_sub(ERROR_TAIL_CHARS);
        let tail: String = stderr.chars().skip(skip).collect();
        let message = ["codex app-server ended", &tail].into_iter().filter(|p| !p.is_empty()).collect::<Vec<_>>().join(": ");
        ChatError::new(ChatErrorCode::ProcessExited, message)
    }

    pub(super) fn pid(&self) -> u32 {
        self.child.lock().pid()
    }

    /// The bytes of its pipe buffers.
    pub(super) fn buffered_bytes(&self) -> usize {
        self.peer.buffered_bytes() + self.child.lock().buffered_bytes()
    }

    /// The command line, what no thread took and the end of stderr.
    pub(super) fn diagnostics(&self) -> String {
        let routes = self.routes.inner.lock();
        let child = self.child.lock();
        format!(
            "argv: {}\npid: {}\nthreads on this process: {}\ninvalid lines: {}\nunrouted messages: {}\nstderr:\n{}\n",
            self.argv.join(" "),
            child.pid(),
            routes.sessions.len(),
            self.peer.unknown_count(),
            routes.unrouted,
            child.stderr_tail(),
        )
    }
}

/// The server takes `initialize` once: a second one is an error, also while the first has no answer yet.
async fn handshake(peer: Arc<RpcPeer>) -> Result<(), RpcError> {
    let client = json!({ "name": "unimux", "version": env!("CARGO_PKG_VERSION") });
    peer.call("initialize", json!({ "clientInfo": client }), Some(CALL_TIMEOUT)).await?;
    peer.notify("initialized", Value::Null);
    Ok(())
}

fn model_info(model: &Value) -> Option<ModelInfo> {
    // `model` is the name `turn/start` takes, `id` that of the list entry.
    let id = model["model"].as_str().or(model["id"].as_str())?.to_string();
    let efforts = model["supportedReasoningEfforts"].as_array().into_iter().flatten();
    let efforts = efforts.filter_map(|e| e["reasoningEffort"].as_str()).filter(|e| is_effort(e)).map(str::to_string).collect();
    let default_effort = model["defaultReasoningEffort"].as_str().filter(|e| is_effort(e)).map(str::to_string);
    Some(ModelInfo {
        label: model["displayName"].as_str().unwrap_or(&id).to_string(),
        default: model["isDefault"] == true,
        hidden: model["hidden"] == true,
        id,
        efforts,
        default_effort,
        ..ModelInfo::default()
    })
}

/// Which session a message of the server belongs to.
#[derive(Default)]
struct Routes {
    inner: Mutex<RouteMap>,
}

#[derive(Default)]
struct RouteMap {
    /// By the server's thread id.
    sessions: HashMap<String, Arc<Session>>,
    /// The threads of subagents, with the thread that started each.
    parents: HashMap<String, String>,
    /// Every thread the process has loaded.
    loaded: BTreeSet<String>,
    unrouted: u64,
    /// The process has ended.
    closed: bool,
}

impl RouteMap {
    /// The session of a thread, for a subagent's thread the one it works for.
    fn session_for<'a>(&'a self, mut id: &'a str) -> Option<Arc<Session>> {
        // A chain cannot be longer than the threads it goes through.
        for _ in 0..=self.parents.len() {
            if let Some(session) = self.sessions.get(id) {
                return Some(session.clone());
            }
            id = self.parents.get(id)?;
        }
        None
    }
}

impl Routes {
    fn notification(&self, method: &str, params: &Value) {
        let thread = params["threadId"].as_str().or(params["thread"]["id"].as_str());
        let targets: Vec<Arc<Session>> = {
            let mut routes = self.inner.lock();
            match (method, thread) {
                ("thread/started", Some(id)) => {
                    if let Some(parent) = params["thread"]["parentThreadId"].as_str() {
                        routes.parents.insert(id.to_string(), parent.to_string());
                    }
                }
                ("thread/closed", Some(id)) => {
                    routes.loaded.remove(id);
                    return;
                }
                _ => {}
            }
            match thread {
                // About the account or the server.
                None => routes.sessions.values().cloned().collect(),
                Some(id) if method == "serverRequest/resolved" => routes.session_for(id).into_iter().collect(),
                // What a subagent does in its own thread is not shown; its row comes from the items of the parent.
                Some(id) => {
                    let session = routes.sessions.get(id).cloned();
                    routes.unrouted += u64::from(session.is_none());
                    session.into_iter().collect()
                }
            }
        };
        for session in targets {
            session.notification(method, params);
        }
    }

    /// Puts a request of the server to the user; the answer when nobody can be asked.
    fn request(&self, id: &Value, method: &str, params: &Value) -> Option<Result<Value, RpcError>> {
        let session = params["threadId"].as_str().and_then(|thread| self.inner.lock().session_for(thread));
        match session {
            Some(session) if session.ask(id, method, params) => None,
            _ => Some(refusal(method, params)),
        }
    }

    fn exited(&self) {
        let sessions = {
            let mut routes = self.inner.lock();
            routes.closed = true;
            std::mem::take(&mut routes.sessions)
        };
        for session in sessions.into_values() {
            session.process_ended();
        }
    }
}

/// `deny` for a question to the user, an error for a method we do not serve.
fn refusal(method: &str, params: &Value) -> Result<Value, RpcError> {
    let request = CodexMapper::new().approval_for(method, params);
    let denied = ApprovalDecision { option_id: "deny".into(), ..Default::default() };
    request
        .map(|request| decision_result(method, &request, &denied))
        .ok_or_else(|| RpcError::new(RpcError::METHOD_NOT_FOUND, format!("unimux does not serve {method}")))
}

/// Reads the server's messages until the process ends or is no longer needed.
struct HostTask {
    /// Weak: the writer has to close with the host.
    peer: std::sync::Weak<RpcPeer>,
    routes: Arc<Routes>,
    child: Arc<Mutex<ChildHandle>>,
}

impl HostTask {
    async fn run(self, mut incoming: mpsc::UnboundedReceiver<Incoming>, mut gone: oneshot::Receiver<()>) {
        tokio::select! {
            () = self.serve(&mut incoming) => tokio::time::sleep(STDERR_WAIT).await,
            _ = &mut gone => {
                let _ = tokio::time::timeout(EXIT_GRACE, self.serve(&mut incoming)).await;
            }
        }
        self.child.lock().kill_tree();
        self.routes.exited();
    }

    async fn serve(&self, incoming: &mut mpsc::UnboundedReceiver<Incoming>) {
        while let Some(message) = incoming.recv().await {
            match message {
                Incoming::Notification { method, params } => self.routes.notification(&method, &params),
                Incoming::Request { id, method, params } => {
                    if let Some(answer) = self.routes.request(&id, &method, &params)
                        && let Some(peer) = self.peer.upgrade()
                    {
                        peer.respond(id, answer);
                    }
                }
                Incoming::Closed => return,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::adapter::EventSink;
    use crate::event::ThreadEvent;
    use crate::ids::ThreadId;

    #[derive(Default)]
    struct Recorder(Mutex<Vec<ThreadEvent>>);

    impl EventSink for Recorder {
        fn emit(&self, _: &ThreadId, event: ThreadEvent) {
            self.0.lock().push(event);
        }
    }

    fn routes_with(id: &str) -> (Routes, Arc<Recorder>) {
        let (routes, sink) = (Routes::default(), Arc::new(Recorder::default()));
        let session = Arc::new(Session::new(ThreadId("t".into()), sink.clone(), CodexMapper::new()));
        routes.inner.lock().sessions.insert(id.into(), session);
        (routes, sink)
    }

    const COMMAND: &str = "item/commandExecution/requestApproval";

    #[test]
    fn a_subagent_asks_through_the_thread_it_works_for() {
        let (routes, sink) = routes_with("root");
        for (child, parent) in [("a", "root"), ("b", "a")] {
            routes.notification("thread/started", &json!({ "thread": { "id": child, "parentThreadId": parent } }));
        }
        routes.notification("item/agentMessage/delta", &json!({ "threadId": "b", "itemId": "i", "delta": "not shown" }));
        assert_eq!(routes.request(&json!(1), COMMAND, &json!({ "threadId": "b", "command": "ls" })), None);
        let events = sink.0.lock();
        assert!(matches!(&events[..], [ThreadEvent::Approval { request }] if request.summary == "ls"));
    }

    #[test]
    fn a_request_nobody_can_answer_is_refused() {
        let (routes, sink) = routes_with("root");
        let refused = routes.request(&json!(1), COMMAND, &json!({ "threadId": "gone", "command": "ls" }));
        assert_eq!(refused, Some(Ok(json!({ "decision": "decline" }))));
        let unknown = routes.request(&json!(2), "attestation/generate", &json!({ "threadId": "root" }));
        assert_eq!(unknown.unwrap().unwrap_err().code, RpcError::METHOD_NOT_FOUND);
        assert!(sink.0.lock().is_empty());
    }

    #[test]
    fn a_ring_of_parents_ends() {
        let (routes, _) = routes_with("root");
        for (child, parent) in [("a", "b"), ("b", "a")] {
            routes.notification("thread/started", &json!({ "thread": { "id": child, "parentThreadId": parent } }));
        }
        assert!(routes.inner.lock().session_for("a").is_none());
    }
}
