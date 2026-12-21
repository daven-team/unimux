//! The chat service (contract 4.5): the thread index, one actor per live thread (`actor.rs`), the approval broker and the
//! wire coalescer behind one API. Commands for a thread go to its actor over an `mpsc` channel, so every change of one
//! thread happens in order on one task; the service itself only creates threads, reads the store and routes.
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Weak};

use futures::future::BoxFuture;
use parking_lot::Mutex;
use tokio::sync::oneshot;
use unimux_core::usage::UsageSink;
use unimux_mcp::catalog::McpClientKind;
use unimux_providers::blocklist::BlockEntry;
use unimux_providers::{ProviderDescriptor, ProviderId};

use crate::actor::{self, ActorHandle, Cmd};
use crate::adapter::{ApprovalDecision, ChatError, ChatErrorCode, McpGrant, PermissionLevel, SendMode, UserInput};
use crate::approvals::ApprovalBroker;
use crate::caps::SessionOwner;
use crate::event::{ApprovalOutcome, LimitWindow, QueuedMessage, TitleSource, TurnOrigin};
use crate::factory::{AdapterFactory, DefaultAdapters};
use crate::hosts::HostPools;
use crate::ids::{RequestId, ThreadId};
use crate::settings::AgentModeSettings;
use crate::store::{ChatDirs, ThreadIndex, read_page, recover_open_turns};
use crate::thread::{
    AgentLaunchSpec, ChatThread, StartThreadRequest, ThreadFilter, ThreadPage, ThreadSpawn, ThreadStatus, ThreadWorktree,
};
use crate::wire::{Coalescer, WireSink};

/// Events per `read` page.
pub const PAGE_EVENTS: usize = 200;

/// What the chat service needs from the app (`unimux-app/src/chat_wiring.rs` implements it; `testing::FakeDeps` in tests).
pub trait ChatDeps: Send + Sync {
    fn provider_binary(&self, provider: &ProviderId) -> Option<PathBuf>;
    fn provider_version(&self, provider: &ProviderId) -> Option<String>;
    /// The complete provider env (registry env with auto update off and quirks, prefs env, vault secrets); never logged.
    fn spawn_env(&self, provider: &ProviderId) -> Vec<(String, String)>;
    /// `CLAUDE_CONFIG_DIR` / `CODEX_HOME` of the main account.
    fn account_home(&self, provider: &ProviderId) -> Option<PathBuf>;
    fn issue_mcp(&self, thread: &ThreadId, client: McpClientKind) -> McpGrant;
    fn revoke_mcp(&self, thread: &ThreadId);
    /// 09 fills it; 05 ships `builtin:<providerId>` only.
    fn agent_spec(&self, agent_ref: &str, project_id: &str) -> Option<AgentLaunchSpec>;
    fn usage_sink(&self) -> Option<Arc<dyn UsageSink>>;
    fn session_ownership(&self) -> Arc<dyn SessionClaims>;
    fn settings(&self) -> AgentModeSettings;
    fn now_ms(&self) -> i64;
    fn descriptor(&self, provider: &ProviderId) -> Option<ProviderDescriptor>;
    fn blocklist(&self) -> Vec<BlockEntry>;
    fn project_root(&self, project_id: &str) -> Option<PathBuf>;
    /// Creates a git worktree of `root` named `name`: its path and branch.
    fn create_worktree(&self, root: &Path, name: &str) -> BoxFuture<'static, Result<(PathBuf, String), String>>;
    fn auto_continue_after_login_change(&self) -> bool;
}

/// Who holds which provider session id: a session runs in one terminal cell or one thread, never both.
pub trait SessionClaims: Send + Sync {
    /// `Err(owner)` when another owner holds `session_id`; claiming again by the same owner succeeds.
    fn claim(&self, session_id: &str, owner: SessionOwner) -> Result<(), SessionOwner>;
    /// Releases `session_id` when `owner` holds it.
    fn release(&self, session_id: &str, owner: &SessionOwner);
}

/// Called with the threads that changed and the ids of removed threads.
pub type ThreadsListener = Arc<dyn Fn(&[ChatThread], &[String]) + Send + Sync>;
/// Called with the newest limit windows of a provider.
pub type LimitsListener = Arc<dyn Fn(&ProviderId, &[LimitWindow]) + Send + Sync>;

/// State shared by the service and its actors.
pub(crate) struct Shared {
    me: Weak<Shared>,
    pub deps: Arc<dyn ChatDeps>,
    pub data_dir: PathBuf,
    pub dirs: ChatDirs,
    pub factory: Arc<dyn AdapterFactory>,
    pub pools: Arc<HostPools>,
    pub index: ThreadIndex,
    pub broker: Arc<ApprovalBroker>,
    pub wire: Arc<Coalescer>,
    pub actors: Mutex<HashMap<ThreadId, ActorHandle>>,
    next_actor: AtomicU64,
    /// Window label -> the thread it shows.
    visible: Mutex<HashMap<String, ThreadId>>,
    limits: Mutex<BTreeMap<String, Vec<LimitWindow>>>,
    limit_listeners: Mutex<Vec<LimitsListener>>,
}

impl Shared {
    /// Sends `cmd` to the actor of `thread`, starting one when none runs. `UnknownThread` when the index has no such thread.
    pub fn dispatch(&self, thread: &ThreadId, cmd: Cmd) -> Result<(), ChatError> {
        let mut actors = self.actors.lock();
        let cmd = match actors.get(thread) {
            Some(handle) => match handle.tx.send(cmd) {
                Ok(()) => return Ok(()),
                Err(tokio::sync::mpsc::error::SendError(cmd)) => {
                    actors.remove(thread);
                    cmd
                }
            },
            None => cmd,
        };
        if self.index.get(thread).is_none() {
            return Err(unknown_thread(thread));
        }
        let shared = self.me.upgrade().ok_or_else(|| ChatError::new(ChatErrorCode::Failed, "the chat service is gone"))?;
        let handle = actor::spawn(shared, thread.clone(), self.next_actor.fetch_add(1, Ordering::Relaxed));
        let _ = handle.tx.send(cmd);
        actors.insert(thread.clone(), handle);
        Ok(())
    }

    /// Whether any window shows `thread`.
    pub fn is_visible(&self, thread: &ThreadId) -> bool {
        self.visible.lock().values().any(|t| t == thread)
    }

    pub fn set_limits(&self, provider: &ProviderId, windows: &[LimitWindow]) {
        self.limits.lock().insert(provider.as_str().to_string(), windows.to_vec());
        let listeners = self.limit_listeners.lock().clone();
        for listener in listeners {
            listener(provider, windows);
        }
    }
}

pub(crate) fn unknown_thread(thread: &ThreadId) -> ChatError {
    ChatError::new(ChatErrorCode::UnknownThread, format!("unknown thread {thread}"))
}

/// The chat service of the app (one per app, created lazily behind the `agentMode` switch).
pub struct ChatService {
    shared: Arc<Shared>,
}

impl ChatService {
    /// The service with the adapters of this build.
    pub fn new(deps: Arc<dyn ChatDeps>, data_dir: PathBuf) -> Arc<ChatService> {
        ChatService::with_factory(deps, data_dir, Arc::new(DefaultAdapters))
    }

    /// The service with `factory` making the adapters. Loads `<data_dir>/chat/threads.json` and closes the turns a hard
    /// stop left open.
    pub fn with_factory(deps: Arc<dyn ChatDeps>, data_dir: PathBuf, factory: Arc<dyn AdapterFactory>) -> Arc<ChatService> {
        let dirs = ChatDirs::in_data_dir(&data_dir);
        let index = ThreadIndex::load(&dirs);
        recover_open_turns(&dirs, &index, deps.now_ms());
        let shared = Arc::new_cyclic(|me: &Weak<Shared>| {
            let weak = me.clone();
            let broker = ApprovalBroker::new(Arc::new(move |thread: &ThreadId, id: &RequestId, outcome: &ApprovalOutcome| {
                if let Some(shared) = weak.upgrade() {
                    let _ = shared.dispatch(thread, Cmd::ApprovalDone { id: id.clone(), outcome: outcome.clone() });
                }
            }));
            Shared {
                me: me.clone(),
                deps,
                data_dir,
                dirs,
                factory,
                pools: Arc::new(HostPools::new()),
                index,
                broker,
                wire: Coalescer::new(),
                actors: Mutex::new(HashMap::new()),
                next_actor: AtomicU64::new(1),
                visible: Mutex::new(HashMap::new()),
                limits: Mutex::new(BTreeMap::new()),
                limit_listeners: Mutex::new(Vec::new()),
            }
        });
        Arc::new(ChatService { shared })
    }

    /// Creates a thread (status `idle`, no process). With `initial_message` the first turn starts at once.
    pub async fn start(&self, req: StartThreadRequest) -> Result<ChatThread, ChatError> {
        let deps = &self.shared.deps;
        let refused = |m: &str| ChatError::new(ChatErrorCode::Refused, m);
        let agent_ref = req
            .agent_ref
            .clone()
            .or_else(|| req.provider.as_ref().map(|p| format!("builtin:{}", p.as_str())))
            .ok_or_else(|| refused("a thread needs an agent or a provider"))?;
        let spec = deps.agent_spec(&agent_ref, &req.project_id);
        let provider =
            req.provider.clone().or_else(|| spec.as_ref().map(|s| s.provider.clone())).ok_or_else(|| refused("unknown agent"))?;
        let permission =
            req.permission.or(spec.as_ref().map(|s| s.permission)).unwrap_or_else(|| deps.settings().default_permission);
        let model = req.model.clone().or_else(|| spec.as_ref().and_then(|s| s.model.clone()));
        let root = req
            .cwd
            .as_ref()
            .map(PathBuf::from)
            .or_else(|| deps.project_root(&req.project_id))
            .ok_or_else(|| refused("unknown project"))?;
        let id = ThreadId::new();
        let (cwd, worktree) = if req.worktree {
            let name = format!("chat-{}", &id.0[..8]);
            let (path, branch) =
                deps.create_worktree(&root, &name).await.map_err(|e| ChatError::new(ChatErrorCode::Failed, e))?;
            let worktree = ThreadWorktree { path: path.to_string_lossy().into_owned(), branch };
            (path, Some(worktree))
        } else {
            (root, None)
        };
        let now = deps.now_ms();
        let spawn = (req.origin == Some(TurnOrigin::Agent)).then(|| {
            let parent_depth = req
                .parent_thread_id
                .as_ref()
                .and_then(|p| self.shared.index.get(&ThreadId(p.clone())))
                .and_then(|p| p.spawn.map(|s| s.depth))
                .unwrap_or(0);
            ThreadSpawn { by_thread_id: req.parent_thread_id.clone(), by_cell_id: None, depth: parent_depth + 1, at: now }
        });
        let (title, title_source) = match req.title.as_ref().map(|t| t.trim()).filter(|t| !t.is_empty()) {
            Some(title) => (title.to_string(), TitleSource::User),
            None => (String::new(), TitleSource::Auto),
        };
        let thread = ChatThread {
            id: id.clone(),
            agent_ref,
            project_id: req.project_id.clone(),
            cwd: cwd.to_string_lossy().into_owned(),
            worktree,
            title,
            title_source,
            provider,
            model,
            provider_session_id: None,
            permission,
            status: ThreadStatus::Idle,
            created_at: now,
            updated_at: now,
            archived: false,
            parent_thread_id: req.parent_thread_id.clone(),
            branch_from_item_id: None,
            channel_id: req.channel_id.clone(),
            spawn,
            unread: 0,
            needs_you: false,
            cost_usd: None,
            tokens: None,
        };
        self.shared.index.upsert(thread.clone());
        self.shared.index.schedule_save();
        if let Some(message) = req.initial_message {
            self.send_as(&id, message, SendMode::Queue, req.origin.unwrap_or(TurnOrigin::User)).await?;
            return self.shared.index.get(&id).ok_or_else(|| unknown_thread(&id));
        }
        Ok(thread)
    }

    /// Sends a user message: starts (or resumes) the session when none lives, else queues it behind the running turn or
    /// steers it into the turn.
    pub async fn send(&self, thread: &ThreadId, input: UserInput, mode: SendMode) -> Result<(), ChatError> {
        self.send_as(thread, input, mode, TurnOrigin::User).await
    }

    /// `send` with the origin of the turn it starts (routines, workflows, agents).
    pub async fn send_as(
        &self,
        thread: &ThreadId,
        input: UserInput,
        mode: SendMode,
        origin: TurnOrigin,
    ) -> Result<(), ChatError> {
        self.ask(thread, |reply| Cmd::Send { input, mode, origin, reply }).await?
    }

    /// Replaces the queue of `thread`.
    pub async fn set_queue(&self, thread: &ThreadId, items: Vec<QueuedMessage>) -> Result<(), ChatError> {
        self.ask(thread, |reply| Cmd::SetQueue { items, reply }).await?
    }

    pub async fn interrupt(&self, thread: &ThreadId) -> Result<(), ChatError> {
        self.ask(thread, |reply| Cmd::Interrupt { reply }).await?
    }

    /// The user's answer to an approval request.
    pub async fn respond(&self, request: &RequestId, decision: ApprovalDecision) -> Result<(), ChatError> {
        if !self.shared.broker.answer(request, decision) {
            return Err(ChatError::new(ChatErrorCode::UnknownThread, format!("no open approval request {request}")));
        }
        Ok(())
    }

    /// Denies the pending approvals (`closed`) and stops the session.
    pub async fn close(&self, thread: &ThreadId) -> Result<(), ChatError> {
        self.ask(thread, |reply| Cmd::Close { reply }).await
    }

    /// The model of the next turn (a session that cannot switch restarts with resume).
    pub async fn set_model(&self, thread: &ThreadId, model: Option<String>) -> Result<(), ChatError> {
        self.update_index(thread, |t| t.model = model.clone())?;
        self.ask(thread, |reply| Cmd::SetModel { model, reply }).await?
    }

    /// The permission level of the next turn (a live session restarts with resume).
    pub async fn set_permission(&self, thread: &ThreadId, level: PermissionLevel) -> Result<(), ChatError> {
        self.update_index(thread, |t| t.permission = level)?;
        self.ask(thread, |reply| Cmd::SetPermission { level, reply }).await?
    }

    pub fn list(&self, filter: &ThreadFilter) -> Vec<ChatThread> {
        self.shared.index.list(filter)
    }

    /// A page of persisted events, newest last; `cursor` reads the next older page.
    pub async fn read(&self, thread: &ThreadId, cursor: Option<String>) -> Result<ThreadPage, ChatError> {
        if self.shared.index.get(thread).is_none() {
            return Err(unknown_thread(thread));
        }
        // A live actor writes what it buffered first, so the page holds every event delivered so far.
        let tx = self.shared.actors.lock().get(thread).map(|h| h.tx.clone());
        if let Some(tx) = tx {
            let (reply, done) = oneshot::channel();
            if tx.send(Cmd::Flush { reply }).is_ok() {
                let _ = done.await;
            }
        }
        let dirs = self.shared.dirs.clone();
        let id = thread.clone();
        tokio::task::spawn_blocking(move || read_page(&dirs, &id, cursor.as_deref(), PAGE_EVENTS))
            .await
            .map_err(|e| ChatError::new(ChatErrorCode::Failed, e.to_string()))?
            .map_err(|e| ChatError::new(ChatErrorCode::Failed, e.to_string()))
    }

    pub async fn rename(&self, thread: &ThreadId, title: String) -> Result<(), ChatError> {
        self.ask(thread, |reply| Cmd::Rename { title, reply }).await
    }

    /// Archives a thread (closing it, deleting its `mcp`, `prompts` and `bridge` files and revoking its MCP token) or
    /// brings it back.
    pub async fn archive(&self, thread: &ThreadId, archived: bool) -> Result<(), ChatError> {
        if self.shared.index.get(thread).is_none() {
            return Err(unknown_thread(thread));
        }
        if archived {
            self.close(thread).await?;
            let dirs = &self.shared.dirs;
            for file in [dirs.mcp(thread), dirs.prompt(thread), dirs.bridge(thread)] {
                let _ = std::fs::remove_file(file);
            }
            self.shared.deps.revoke_mcp(thread);
        }
        self.update_index(thread, |t| t.archived = archived)
    }

    /// Attaches the `chat` port of window `label` (a reload replaces the old sink and shows no thread until `set_visible`).
    pub fn attach_window(&self, label: &str, sink: Arc<dyn WireSink>) {
        self.shared.visible.lock().remove(label);
        self.shared.wire.attach(label, sink);
    }

    pub fn detach_window(&self, label: &str) {
        self.shared.visible.lock().remove(label);
        self.shared.wire.detach(label);
    }

    /// The thread window `label` shows (`None`: none). Its open streaming text goes first in the window's next batch and
    /// its `unread` count resets.
    pub fn set_visible(&self, label: &str, thread: Option<ThreadId>) {
        {
            let mut visible = self.shared.visible.lock();
            match &thread {
                Some(t) => visible.insert(label.to_string(), t.clone()),
                None => visible.remove(label),
            };
        }
        if let Some(t) = &thread
            && self.shared.index.get(t).is_some_and(|t| t.unread > 0)
        {
            self.shared.index.update(t, |t| t.unread = 0);
            self.shared.index.schedule_save();
        }
        let open = thread.as_ref().and_then(|t| self.shared.actors.lock().get(t).map(|h| h.open.clone()));
        match open {
            // Under the actor's stream lock, so no delta lands between the catch-up and the switch.
            Some(open) => {
                let open = open.lock();
                self.shared.wire.set_visible(label, thread, open.catch_up());
            }
            None => self.shared.wire.set_visible(label, thread, Vec::new()),
        }
    }

    /// Listens to index changes (threads changed, ids removed).
    pub fn on_threads(&self, f: ThreadsListener) {
        self.shared.index.on_change(f);
    }

    /// Listens to the limit windows providers report.
    pub fn on_limits(&self, f: LimitsListener) {
        self.shared.limit_listeners.lock().push(f);
    }

    fn update_index(&self, thread: &ThreadId, change: impl FnOnce(&mut ChatThread)) -> Result<(), ChatError> {
        let now = self.shared.deps.now_ms();
        self.shared
            .index
            .update(thread, |t| {
                change(t);
                t.updated_at = now;
            })
            .ok_or_else(|| unknown_thread(thread))?;
        self.shared.index.schedule_save();
        Ok(())
    }

    /// Sends a command with a reply channel to the thread's actor and waits for the reply.
    async fn ask<T>(&self, thread: &ThreadId, make: impl FnOnce(oneshot::Sender<T>) -> Cmd) -> Result<T, ChatError> {
        let (reply, answer) = oneshot::channel();
        self.shared.dispatch(thread, make(reply))?;
        answer.await.map_err(|_| ChatError::new(ChatErrorCode::Failed, "the thread actor stopped"))
    }
}

#[cfg(test)]
#[path = "service_tests.rs"]
mod tests;
