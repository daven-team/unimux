//! The chat service (contract 4.5): the thread index, one actor per live thread (`actor.rs`), the approval broker and the
//! wire coalescer behind one API. Commands for a thread go to its actor over an `mpsc` channel, so every change of one
//! thread happens in order on one task; the service itself only creates threads, reads the store and routes.
//!
//! Limits (`policy.rs`): before a session starts the actor reserves a slot under `maxLiveSessions` (stopping the least
//! recently used idle session, or refusing with `CapReached`); a 1 min sweep, running only while a session lives, stops
//! sessions idle for `idleStopMinutes`. Account swaps, the stop of agent-started threads and the app exit go to the actors
//! as commands. How many threads an agent may have open and when idle ones are archived: `thread_rules.rs`.
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Weak};
use std::time::Duration;

use futures::FutureExt;
use futures::future::BoxFuture;
use parking_lot::Mutex;
use serde_json::Value;
use tokio::sync::{Notify, mpsc, oneshot};
use tokio::time::{Instant, MissedTickBehavior};
use unimux_core::i18n::translate;
use unimux_core::usage::{UsageObservation, UsageSink};
use unimux_mcp::catalog::McpClientKind;
use unimux_providers::blocklist::BlockEntry;
use unimux_providers::{AgentTransport, ProviderDescriptor, ProviderId, is_effort};

use crate::actor::{self, ActorHandle, Before, Cmd, Kept, StopWhy, TailSnapshot, ToolVerdict};
use crate::adapter::{ApprovalDecision, ChatError, ChatErrorCode, McpGrant, PermissionLevel, SendMode, UserInput};
use crate::approvals::{AppAnswer, ApprovalBroker, ApprovalNews, OpenApproval};
use crate::aside::Asides;
use crate::attention::is_for_the_user;
use crate::caps::{LiveCounts, SessionOwner};
use crate::claude::approval as tool_approval;
use crate::consents::{Consent, ConsentStore};
use crate::doing::{Doing, Steps};
use crate::event::{
    Answer, ApprovalOutcome, ApprovalQuestion, ChatItem, ChatMedia, ContextUse, FailKind, ItemBody, LimitWindow, NoticeLevel,
    QueuedMessage, ThreadEvent, TitleSource, TurnOrigin,
};
use crate::factory::{AdapterContext, AdapterFactory, DefaultAdapters};
use crate::files::book::FileBook;
use crate::handoff::{
    AdoptRequest, BranchPlan, PendingBranch, TerminalHandoff, branch_plan, branch_point, hand_over_allowed, handoff_packet,
};
use crate::hosts::HostPools;
use crate::ids::{ItemId, RequestId, ThreadId, TurnId};
use crate::mains::main_chat_in;
use crate::media::{MediaOwner, MediaPlace, MediaStore, Roots, ShowFolders, ShowPlace};
use crate::models::{ModelBook, ModelsListener, ModelsOf, SavedModels, Start};
use crate::notices;
use crate::orchestration::{AutomationOrigin, HandOut, SendDecision, SendInterceptor, ThreadObserver, Withdrawal};
use crate::policy::{self, CapPick, IDLE_SWEEP_EVERY, LiveSessions, LiveState, PolicyState};
use crate::redact::{mask, redact};
use crate::resume::AccountWindows;
use crate::said;
use crate::settings::AgentModeSettings;
use crate::store::messages::drop_unfinished;
use crate::store::queue::{SavedQueue, WaitingMessage, recover_queues};
use crate::store::{
    ChatDirs, IndexDamage, ThreadIndex, cleanup_orphans, is_live, names_files, open_questions, read_page, read_tail,
    recover_open_turns,
};
use crate::talk::{Talk, message_id};
use crate::thread::{
    AgentLaunchSpec, AppAsk, ChatThread, DueWorktree, LastMessage, ModelChoice, ModelInfo, ModelList, PersistedEvent,
    StartPlace as Place, StartThreadRequest, ThreadFilter, ThreadPage, ThreadSpawn, ThreadStatus, WhenFull, WorktreeRef,
};
use crate::thread_rules::{
    MAX_OPEN_AGENT_STARTED, MAX_OPEN_PER_AGENT, ThreadFacts, archive_due, check_open_limit, is_scheduled, makes_room,
    title_from_message,
};
use crate::trust::{FolderPlace, FolderTrust, UntrustedFolder};
use crate::typed;
use crate::wire::{Coalescer, WireSink};

mod files;
mod marks;
mod removal;
pub mod requests;
mod threads;
mod waiting;

pub use removal::RemovalHold;

/// Events per `read` page.
pub const PAGE_EVENTS: usize = 200;
/// Notices kept per thread for `diagnostics`.
pub const DIAG_NOTICES: usize = 10;
/// Env values shorter than this are flags and switches, not secrets: `diagnostics` does not mask them.
pub(crate) const MIN_SECRET_CHARS: usize = 6;
/// How long `shutdown` waits for the actors to stop their sessions after the grace. Grace (2 s in the app), this wait and the
/// last write of the index together stay inside the 3 s the app's quit gives the chat.
const SHUTDOWN_STOP_WAIT: Duration = Duration::from_millis(800);
/// How often the threads not used for `archiveAfterDays` are archived while the app runs.
const ARCHIVE_EVERY: Duration = Duration::from_secs(24 * 60 * 60);
/// The first look at the pictures and files of the chats waits this long, so that it does not slow the start down.
const MEDIA_SWEEP_AFTER: Duration = Duration::from_secs(2 * 60);

const NO_WORKTREES: &str = "worktrees are not available";

/// What the worktree of a thread is called.
fn worktree_name(thread: &ThreadId) -> String {
    format!("chat-{}", thread.0.get(..8).unwrap_or(&thread.0))
}

/// What became of a worktree that nobody needs any more.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorktreeRemoval {
    Removed,
    /// Removed, but a program still holds its folder.
    FolderStays,
    /// It has uncommitted files or commits the project lacks.
    KeptUnsafe,
    /// It has files git ignores that no build makes again, or other worktrees or repositories.
    KeptContents,
    /// A terminal cell works in it.
    KeptInUse,
}

/// Hears where a worktree will be.
pub type WorktreeChosen = Box<dyn FnOnce(&WorktreeRef) + Send>;

/// Why a session may not start: `message` for the diagnostics, `key` (a message key) with `params` for the user.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refusal {
    pub message: String,
    pub key: &'static str,
    pub params: Vec<(&'static str, String)>,
}

/// What the chat service needs from the app (`unimux-app/src/chat_wiring.rs` implements it; `testing::FakeDeps` in tests).
pub trait ChatDeps: Send + Sync {
    fn provider_binary(&self, provider: &ProviderId) -> Option<PathBuf>;
    fn provider_version(&self, provider: &ProviderId) -> Option<String>;
    /// What a provider process gets below [`Self::spawn_env`] to find what it finds in a terminal: the PATH and the like, no
    /// secrets. Waits (some seconds at most) for a search for the provider's program that still runs, so it comes before
    /// [`Self::provider_binary`].
    fn program_vars(&self, _provider: &ProviderId) -> BoxFuture<'static, Vec<(String, String)>> {
        async { Vec::new() }.boxed()
    }
    /// Whether a missing [`Self::provider_binary`] only means that nobody knows yet: the search runs or gave no answer.
    fn program_unknown(&self, _provider: &ProviderId) -> bool {
        false
    }
    /// Whether a missing [`Self::provider_binary`] is a command that only a shell can start: an alias, a function or a path
    /// relative to its folder.
    fn program_only_in_a_cell(&self, _provider: &ProviderId) -> bool {
        false
    }
    /// Whether the program takes another form with another version and was too slow to tell its own: a session on a guess might
    /// give the messages to another model.
    fn version_is_late(&self, _provider: &ProviderId) -> bool {
        false
    }
    /// The complete provider env (registry env with auto update off and quirks, prefs env, vault secrets); never logged.
    fn spawn_env(&self, provider: &ProviderId) -> Vec<(String, String)>;
    /// [`Self::spawn_env`] for a session that starts now: the app tells the user which saved secrets it starts without. Model
    /// lists and sign-in checks take the silent one.
    fn session_env(&self, provider: &ProviderId) -> Vec<(String, String)> {
        self.spawn_env(provider)
    }
    /// Arguments the provider's process needs besides its own (the gateway of Codex). They stand on a command line, which every
    /// program of the user can read: nothing the user keeps as a secret is among them.
    fn extra_args(&self, _provider: &ProviderId) -> Vec<String> {
        Vec::new()
    }
    /// `CLAUDE_CONFIG_DIR` / `CODEX_HOME` of the main account.
    fn account_home(&self, provider: &ProviderId) -> Option<PathBuf>;
    fn issue_mcp(&self, thread: &ThreadId, client: McpClientKind) -> McpGrant;
    /// The grant of a session of a thread that `automation` started (`None`: the user or an agent did).
    fn issue_mcp_for(&self, thread: &ThreadId, client: McpClientKind, _automation: Option<&AutomationOrigin>) -> McpGrant {
        self.issue_mcp(thread, client)
    }
    fn revoke_mcp(&self, thread: &ThreadId);
    /// The user's own MCP servers for a session of `agent_ref` in the project (`user_mcp::to_grant_json`, so with the values
    /// of their secrets); they join the servers of its grant.
    fn mcp_servers_for(&self, _project_id: &str, _agent_ref: &str, _client: McpClientKind) -> Vec<serde_json::Value> {
        Vec::new()
    }
    /// How the agent starts; `None` for one that does not exist or is broken.
    fn agent_spec(&self, agent_ref: &str, project_id: &str) -> Option<AgentLaunchSpec>;
    /// What unimux itself tells the agent about the chat it is in, before the instructions of the agent. `mcp` is the grant of
    /// the session that starts. A branch and a routine get their own, so it is no part of [`Self::agent_spec`].
    fn app_layer(&self, _thread: &ChatThread, _mcp: &McpGrant) -> Option<String> {
        None
    }
    /// The usage ledger, `None` while it is off. Called from the thread actors, so the sink must not block.
    fn usage_sink(&self) -> Option<Arc<dyn UsageSink>>;
    /// The price of `o` in USD from the price table, for usage without a reported cost.
    fn estimate_cost(&self, _o: &UsageObservation) -> Option<f64> {
        None
    }
    /// Who is signed in to `provider`, as text that tells one account from the next.
    fn account_id(&self, _provider: &ProviderId) -> Option<String> {
        None
    }
    /// 1.3.1: a session of `thread` is about to start: the account of its group takes over first. `Err`: it may not start now.
    fn take_account(&self, _thread: &ChatThread) -> BoxFuture<'static, Result<(), Refusal>> {
        futures::future::ready(Ok(())).boxed()
    }
    /// The models `provider` told last with this [`ModelsOf::account`].
    fn saved_models(&self, _provider: &ProviderId, _account: &str) -> Option<SavedModels> {
        None
    }
    /// `asked_at`: [`SavedModels::asked_at`].
    fn save_models(&self, _provider: &ProviderId, _of: &ModelsOf, _asked_at: Option<i64>, _models: &[ModelInfo]) {}
    /// The settings files of `provider` that count in every project and may name its model.
    fn user_settings(&self, _provider: &ProviderId) -> Vec<PathBuf> {
        Vec::new()
    }
    /// The list of `provider` is read again before it is believed: another account may be signed in.
    fn forget_models(&self, _provider: &ProviderId) {}
    /// The limit windows of the main account of `provider`; `None` when the app does not read them.
    fn account_windows(&self, _provider: &ProviderId) -> Option<AccountWindows> {
        None
    }
    fn session_ownership(&self) -> Arc<dyn SessionClaims>;
    fn settings(&self) -> AgentModeSettings;
    /// The user lets this agent go on by itself once a limit is over (`settings.agentMode.agents`).
    fn resumes_by_itself(&self, _agent_ref: &str) -> bool {
        false
    }
    fn now_ms(&self) -> i64;
    fn descriptor(&self, provider: &ProviderId) -> Option<ProviderDescriptor>;
    fn blocklist(&self) -> Vec<BlockEntry>;
    fn project_root(&self, project_id: &str) -> Option<PathBuf>;
    /// The folders in which sessions may start.
    fn folder_trust(&self) -> Arc<FolderTrust>;
    /// Creates a git worktree of `project_root` named `name`. `chosen` hears its place before Git makes anything there.
    fn create_worktree(
        &self,
        _project_root: &Path,
        _name: &str,
        _chosen: WorktreeChosen,
    ) -> BoxFuture<'static, Result<WorktreeRef, String>> {
        async { Err(NO_WORKTREES.to_string()) }.boxed()
    }
    /// Removes a worktree and its branch, never through a link in it and only when no work is lost.
    fn remove_worktree(&self, _project_root: &Path, _wt: &WorktreeRef) -> BoxFuture<'static, Result<WorktreeRemoval, String>> {
        async { Err(NO_WORKTREES.to_string()) }.boxed()
    }
    /// [`Self::remove_worktree`] for one that [`Self::create_worktree`] never gave back: nobody worked in it, so also files that
    /// Git does not know any more go.
    fn remove_unfinished_worktree(
        &self,
        project_root: &Path,
        wt: &WorktreeRef,
    ) -> BoxFuture<'static, Result<WorktreeRemoval, String>> {
        self.remove_worktree(project_root, wt)
    }
    /// Whether something in the worktree is nowhere else. `true` also when nobody can say.
    fn worktree_has_work(&self, _project_root: &Path, _wt: &WorktreeRef) -> BoxFuture<'static, bool> {
        async { true }.boxed()
    }
    /// The config folder of Claude Code for a process with `env`. `None`: not known, so nothing is looked for there.
    fn claude_home(&self, env: &[(String, String)]) -> Option<PathBuf> {
        crate::claude::session::named_home(env)
    }
    /// Whether a terminal cell has this session of a provider, or had it and may go on with it.
    fn is_session_of_a_cell(&self, _session_id: &str) -> bool {
        false
    }
    /// Whether the folder of a worktree is none any more: deleted by hand, or left by a removal that stopped halfway.
    fn is_worktree_lost(&self, _project_root: &Path, wt: &WorktreeRef) -> BoxFuture<'static, bool> {
        let lost = !Path::new(&wt.path).join(".git").exists();
        async move { lost }.boxed()
    }
    fn auto_continue_after_login_change(&self) -> bool;
    /// A text of the message tables in the user's language (for titles; notices are translated where they are shown).
    fn tr(&self, key: &str, params: &[(&str, &str)]) -> String {
        translate("pl", key, params)
    }
}

/// Why the sessions of a provider restart. Of two reasons that come during one turn the greater one counts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum RestartWhy {
    /// Its program was installed, updated or turned off.
    Program,
    /// The user signed in or out, or changed a key or the environment.
    SignIn,
    /// The main account was swapped: a turn that ended on a limit goes on by itself when the setting allows.
    Account,
}

/// Who holds which provider session id: a session runs in terminal cells or in one thread, never both.
pub trait SessionClaims: Send + Sync {
    /// `Err(owner)` when another owner holds `session_id`; claiming again by the same owner succeeds. Cells may share one.
    fn claim(&self, session_id: &str, owner: SessionOwner) -> Result<(), SessionOwner>;
    /// Releases `session_id` when `owner` holds it.
    fn release(&self, session_id: &str, owner: &SessionOwner);
}

/// Called with the threads that changed and the ids of removed threads.
pub type ThreadsListener = Arc<dyn Fn(&[ChatThread], &[String]) + Send + Sync>;
/// Called with the newest limit windows of a provider.
pub type LimitsListener = Arc<dyn Fn(&ProviderId, &[LimitWindow]) + Send + Sync>;
/// Called with the threads that windows with the focus show now.
pub type WatchListener = Arc<dyn Fn(&HashSet<ThreadId>) + Send + Sync>;

/// State shared by the service and its actors.
pub(crate) struct Shared {
    me: Weak<Shared>,
    pub deps: Arc<dyn ChatDeps>,
    pub data_dir: PathBuf,
    pub dirs: ChatDirs,
    pub media: Arc<MediaStore>,
    /// The page Files.
    pub files: Arc<FileBook>,
    pub factory: Arc<dyn AdapterFactory>,
    pub pools: Arc<HostPools>,
    pub index: ThreadIndex,
    pub broker: Arc<ApprovalBroker>,
    pub consents: ConsentStore,
    pub wire: Arc<Coalescer>,
    pub actors: Mutex<HashMap<ThreadId, ActorHandle>>,
    next_actor: AtomicU64,
    /// The threads whose level the user chose since their last session started (`SessionSpec::is_level_new`).
    pub new_levels: Mutex<HashSet<ThreadId>>,
    pub asides: Asides,
    /// Held while a file of marks is read, changed and written.
    pub marks: Mutex<()>,
    /// How full each conversation is in the windows of the models it does not run with now, as told since its last turn began.
    contexts: Mutex<HashMap<ThreadId, HashMap<Option<String>, ContextUse>>>,
    /// The threads `start` is still making: they count as open.
    starting: Mutex<Vec<Starting>>,
    next_place: AtomicU64,
    /// Held while Git makes or removes the worktree of a thread.
    git_works: Mutex<HashMap<ThreadId, Arc<tokio::sync::Mutex<()>>>>,
    /// The folders of the worktrees git is removing: no thread is brought back into one. Taken after `starting`.
    removing: Mutex<HashSet<String>>,
    /// Window label -> the thread it shows.
    visible: Mutex<HashMap<String, ThreadId>>,
    /// The windows with the focus, by label.
    focused: Mutex<HashSet<String>>,
    /// Told when the threads that [`ChatService::watched`] answers may be others.
    watch_listeners: Mutex<Vec<WatchListener>>,
    /// Window label -> the threads with a text of the user that is not sent. Empty until a window has told, so nothing is
    /// archived by itself before.
    drafts: Mutex<HashMap<String, HashSet<ThreadId>>>,
    limits: Mutex<BTreeMap<String, Vec<LimitWindow>>>,
    /// When (ms) the sessions of a provider told [`Shared::limits`] last.
    limits_at: Mutex<HashMap<String, i64>>,
    limit_listeners: Mutex<Vec<LimitsListener>>,
    interceptor: Mutex<Option<Arc<dyn SendInterceptor>>>,
    observers: Mutex<Vec<Arc<dyn ThreadObserver>>>,
    /// The live sessions (cap, idle sweep, account swaps, `live_counts`).
    pub live: Mutex<LiveSessions>,
    /// Signalled whenever a live session changes state (`shutdown` waits on it).
    live_changed: Arc<Notify>,
    /// A task looks for free sessions for the threads that wait for one (`service/waiting.rs`).
    looks_for_places: Mutex<bool>,
    /// Crash counts and automatic `continue` times per thread.
    pub policy: Mutex<PolicyState>,
    /// What `diagnostics` shows per thread (kept beyond the thread's actor, so a crash's stderr tail stays).
    diag: Mutex<HashMap<ThreadId, DiagState>>,
    /// `shutdown` began: no session starts any more.
    pub shutting_down: AtomicBool,
    pub models: ModelBook,
    /// Whether somebody looks at the clock for [`ChatThread::resume_at`].
    pub watches_resumes: Mutex<bool>,
    /// The level of the thread that a message of another agent was let through for, by the id of the message. The queue on disk
    /// has it too.
    pub agreed: Mutex<HashMap<String, PermissionLevel>>,
    /// What agents did for each word of the user.
    pub(crate) requests: Mutex<requests::Requests>,
    /// The turn that runs in each thread.
    pub turns: Mutex<HashMap<ThreadId, TurnId>>,
    /// The open steps of each running turn.
    pub(crate) steps: Mutex<HashMap<ThreadId, Steps>>,
    /// What is being removed for good.
    pub(crate) leaving: Mutex<removal::Leaving>,
    /// An answer to another agent may be ready to go back ([`ChatService::answers_due`]).
    pub answers_changed: Arc<Notify>,
}

/// A thread that `start` is making, or an archived one that gets a new worktree.
struct Starting {
    /// Of its [`StartPlace`]: a thread may be brought back again while Git still works for the last time.
    place: u64,
    id: ThreadId,
    agent_ref: String,
    by_agent: bool,
    /// See [`is_scheduled`].
    scheduled: bool,
    project_id: String,
    /// The chat whose agent starts it.
    by: Option<ThreadId>,
    /// The user stopped it meanwhile, or all agents: it must not start.
    stopped: bool,
    /// Its title and who starts it, when [`ChatService::starting`] tells about it.
    shown: Option<(String, Option<AutomationOrigin>)>,
}

/// A thread that is still being made or brought back: Git makes its worktree, or its first message is on the way to it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartingThread {
    pub id: ThreadId,
    pub project_id: String,
    /// Empty when neither the thread nor its first message gives one.
    pub title: String,
    pub automation: Option<AutomationOrigin>,
}

/// A folder in `Shared::removing`; dropping it takes the folder out.
struct Removing<'a> {
    shared: &'a Shared,
    path: String,
}

impl Drop for Removing<'_> {
    fn drop(&mut self) {
        self.shared.removing.lock().remove(&self.path);
    }
}

/// The place a thread takes in `Shared::starting`; dropping it gives the place back.
struct StartPlace<'a> {
    shared: &'a Shared,
    place: u64,
    id: ThreadId,
    /// What went to the archive for it.
    made_room: MadeRoom,
}

/// The threads that went to the archive so that another one has room, with the time of their last use.
type MadeRoom = Vec<(ThreadId, i64)>;

impl StartPlace<'_> {
    /// [`ChatService::starting`] tells about the thread from now on.
    fn show(&self, title: String, automation: Option<AutomationOrigin>) {
        let shown = (title, automation);
        self.shared.starting.lock().iter_mut().filter(|s| s.place == self.place).for_each(|s| s.shown = Some(shown.clone()));
    }

    /// The agent of `by` starts the thread, so it goes with the agents of that chat.
    fn belongs_to(&self, by: Option<ThreadId>) {
        self.shared.starting.lock().iter_mut().filter(|s| s.place == self.place).for_each(|s| s.by = by.clone());
    }

    /// `Err` once the user stopped all agents or removed the project.
    fn check(&self) -> Result<(), ChatError> {
        let place = self.shared.starting.lock().iter().find(|s| s.place == self.place).map(|s| (s.stopped, s.project_id.clone()));
        match place {
            Some((true, _)) => Err(ChatError::new(ChatErrorCode::Refused, "the user stopped all agents before this one started")),
            Some((_, project)) if self.shared.deps.project_root(&project).is_none() => Err(project_removed()),
            _ => Ok(()),
        }
    }
}

/// What a new thread runs: the choice of the request, else that of the agent when its file is for `provider`, else the user's
/// default for the provider. An effort belongs to the model it was chosen with, so a named model brings its own or none.
fn chosen_model(
    deps: &dyn ChatDeps,
    req: &StartThreadRequest,
    spec: Option<&AgentLaunchSpec>,
    provider: &ProviderId,
) -> ModelChoice {
    let effort = req.effort.clone().filter(|e| is_effort(e));
    if req.model.is_some() {
        return ModelChoice { model: req.model.clone(), effort };
    }
    let own = |spec: &AgentLaunchSpec| ModelChoice { model: spec.model.clone(), effort: spec.effort.clone() };
    let choice = match spec.filter(|spec| spec.provider == *provider) {
        Some(spec) => own(spec),
        None => deps.agent_spec(&format!("builtin:{}", provider.as_str()), &req.project_id).map(|s| own(&s)).unwrap_or_default(),
    };
    ModelChoice { effort: effort.or(choice.effort), ..choice }
}

/// Gives `thread` the worktree Git made for it.
fn work_in(thread: &mut ChatThread, made: &WorktreeRef) {
    thread.cwd.clone_from(&made.path);
    thread.worktree = Some(made.clone());
    thread.worktree_due = None;
}

/// The answer to whatever would start an agent of a project that is gone: no list shows its threads any more.
pub(crate) fn project_removed() -> ChatError {
    ChatError::new(ChatErrorCode::Refused, notices::PROJECT_REMOVED).with_key(notices::PROJECT_REMOVED)
}

impl Drop for StartPlace<'_> {
    fn drop(&mut self) {
        self.shared.starting.lock().retain(|s| s.place != self.place);
        // Nothing came of it.
        if self.shared.index.get(&self.id).is_none_or(|t| t.archived) {
            self.shared.give_room_back(std::mem::take(&mut self.made_room));
        }
    }
}

/// The diagnostics of one thread besides what the index holds.
#[derive(Debug, Clone, Default)]
pub(crate) struct DiagState {
    pub transport: Option<AgentTransport>,
    pub binary: Option<PathBuf>,
    pub version: Option<String>,
    /// The last `DIAG_NOTICES` notices (key and params).
    pub notices: VecDeque<String>,
    /// The adapter's `diagnostics()` at its last snapshot (start, turn end, stop, exit).
    pub adapter: String,
    /// Adapter events the actor dropped (from a stopped session or of a kind the actor owns).
    pub dropped: u64,
    /// Env values and the MCP token of the last session: masked in the text.
    pub secrets: Vec<String>,
}

impl Shared {
    /// Sends `cmd` to the actor of `thread`, starting one when none runs. `UnknownThread` when the index has no such thread.
    pub fn dispatch(&self, thread: &ThreadId, cmd: Cmd) -> Result<(), ChatError> {
        if matches!(
            cmd,
            Cmd::Send { .. } | Cmd::SendQueued { .. } | Cmd::HoldForPlace { .. } | Cmd::GoOn { .. } | Cmd::AnswerQuestion { .. }
        ) {
            self.check_stays(thread)?;
        }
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

    /// The user allowed something for good: the threads that wait for the same answer have it, but `from`, which looked itself.
    pub fn consents_changed(&self, from: &ThreadId) {
        for (thread, actor) in self.actors.lock().iter() {
            if thread != from {
                let _ = actor.tx.send(Cmd::ConsentGiven);
            }
        }
    }

    /// Takes the place of the thread `id` under the open limits of `agent_ref`. Held at least until the index has the
    /// thread.
    fn take_place(
        &self,
        id: &ThreadId,
        agent_ref: &str,
        by_agent: bool,
        scheduled: bool,
        project: &str,
    ) -> Result<StartPlace<'_>, ChatError> {
        self.check_agent_stays(agent_ref)?;
        let mut starting = self.starting.lock();
        let made_room = if scheduled { MadeRoom::new() } else { self.make_room(&starting, agent_ref, by_agent)? };
        let (agent_ref, project_id) = (agent_ref.to_string(), project.to_string());
        let place = self.next_place.fetch_add(1, Ordering::Relaxed);
        starting.push(Starting {
            place,
            id: id.clone(),
            agent_ref,
            by_agent,
            scheduled,
            project_id,
            by: None,
            stopped: false,
            shown: None,
        });
        Ok(StartPlace { shared: self, place, id: id.clone(), made_room })
    }

    /// See [`ChatService::media_place`].
    pub(crate) fn media_place(&self, thread: &ChatThread) -> MediaPlace {
        let base = PathBuf::from(&thread.cwd);
        let worktree = thread.worktree.as_ref().map(|wt| PathBuf::from(&wt.path));
        // The project comes last: its files are shown under its own path (`Roots::path_for_user`).
        let roots = [Some(base.clone()), worktree, self.deps.project_root(&thread.project_id)];
        MediaPlace { base, roots: Roots::new(roots.into_iter().flatten()).never(&self.data_dir) }
    }

    /// See [`ChatService::show_place`].
    pub(crate) fn show_place(&self, thread: &ChatThread) -> ShowPlace {
        let deps = &self.deps;
        let env = deps.spawn_env(&thread.provider);
        let var = |name: &str| {
            let own = env.iter().rfind(|(known, _)| known.eq_ignore_ascii_case(name)).map(|(_, value)| PathBuf::from(value));
            own.filter(|value| !value.as_os_str().is_empty())
        };
        let mut temp: Vec<PathBuf> = ["TEMP", "TMP", "TMPDIR"].into_iter().filter_map(var).collect();
        temp.push(std::env::temp_dir());
        if cfg!(unix) {
            temp.push("/tmp".into());
        }
        let home_of = |provider: &str, name: &str| {
            let of_account = || ProviderId::new(provider).and_then(|provider| deps.account_home(&provider));
            var(name).or_else(of_account)
        };
        let codex = home_of(ProviderId::CODEX, "CODEX_HOME").unwrap_or_else(unimux_core::home::codex_dir);
        let claude = home_of(ProviderId::CLAUDE, "CLAUDE_CONFIG_DIR").unwrap_or_else(unimux_core::home::claude_dir);
        let home = unimux_core::home::home_dir();
        let worktree = thread.worktree.as_ref().map(|wt| PathBuf::from(&wt.path));
        ShowPlace::new(ShowFolders {
            base: PathBuf::from(&thread.cwd),
            work: worktree.into_iter().chain(deps.project_root(&thread.project_id)).collect(),
            temp,
            generated: Some(codex.join("generated_images")),
            secret: vec![codex, claude, home.join(".codex"), home.join(".claude"), home.join(".config").join("gcloud")],
            home,
            data: self.data_dir.clone(),
        })
    }

    /// The start of `thread` was stopped: what Git still makes for it keeps nobody waiting.
    pub fn hide_start(&self, thread: &ThreadId) {
        self.starting.lock().iter_mut().filter(|s| s.id == *thread).for_each(|s| s.shown = None);
    }

    /// Waits until Git does nothing for the worktree of `thread`, and keeps others from it.
    async fn git_of(&self, thread: &ThreadId) -> tokio::sync::OwnedMutexGuard<()> {
        let work = {
            let mut works = self.git_works.lock();
            works.retain(|_, work| Arc::strong_count(work) > 1);
            works.entry(thread.clone()).or_default().clone()
        };
        work.lock_owned().await
    }

    /// Makes the worktree `thread` waits for ([`ChatThread::worktree_due`]), if it does. Git goes on when the caller stops
    /// waiting: the thread has the worktree for its next start then.
    pub async fn make_due_worktree(self: &Arc<Self>, thread: &ThreadId) -> Result<(), ChatError> {
        // Without waiting for the Git of others: of two messages that brought the thread back the first one goes on first.
        if self.index.get(thread).is_some_and(|t| t.worktree_due.is_none()) {
            return Ok(());
        }
        let (shared, id) = (self.clone(), thread.clone());
        let made = tokio::spawn(async move {
            let _git = shared.git_of(&id).await;
            let index = &shared.index;
            let take =
                |made: &WorktreeRef| index.update(&id, |t| work_in(t, made)).map(|_| ()).ok_or_else(|| unknown_thread(&id));
            shared.make_worktree(&id, take).await
        });
        made.await.map_err(|e| ChatError::new(ChatErrorCode::Failed, e.to_string()))?
    }

    /// [`Shared::make_due_worktree`] with [`Shared::git_of`] held. The index knows the place before Git works there, so a
    /// quit leaves no folder or branch that no thread knows. Once Git is done `take` gives it to the thread ([`work_in`]) with
    /// all else that changes then; it goes again when `take` refuses.
    async fn make_worktree(
        &self,
        id: &ThreadId,
        take: impl FnOnce(&WorktreeRef) -> Result<(), ChatError>,
    ) -> Result<(), ChatError> {
        let thread = self.index.get(id).ok_or_else(|| unknown_thread(id))?;
        let Some(due) = thread.worktree_due else { return Ok(()) };
        let root = self.deps.project_root(&thread.project_id).ok_or_else(project_removed)?;
        // Git runs hooks of the project, and the user may have taken the trust back since the thread was made.
        self.check_folder(&thread.provider, &thread.project_id, &root)?;
        if let Some(left) = due.chosen {
            // Of a run of unimux that ended before Git did, or of a creation that failed.
            self.remove_unfinished(id, &root, left).await;
        }
        let note = |chosen: Option<WorktreeRef>| move |t: &mut ChatThread| t.worktree_due = Some(DueWorktree { chosen });
        self.index.update(id, note(None));
        let (shared, of) = (self.me.clone(), id.clone());
        let chosen: WorktreeChosen = Box::new(move |worktree| {
            if let Some(shared) = shared.upgrade() {
                shared.index.update(&of, note(Some(worktree.clone())));
                let _ = shared.index.flush();
            }
        });
        let made = self.deps.create_worktree(&root, &worktree_name(id), chosen).await;
        let result = match made {
            Ok(made) => {
                let taken = take(&made);
                if taken.is_err() {
                    // The thread gets it only when it stays: else the user would be asked about it while it is removed here.
                    let removed = self.deps.remove_worktree(&root, &made).await;
                    let is_gone = matches!(removed, Ok(WorktreeRemoval::Removed | WorktreeRemoval::FolderStays));
                    self.index.update(id, |t| if is_gone { t.worktree_due = None } else { work_in(t, &made) });
                    self.tell_removal(id, made.path, removed);
                }
                taken
            }
            Err(e) => {
                // A hook of the project may fail after Git made the folder. One that cannot be removed now, or whose folder
                // stays, is tried again.
                let left = self.index.get(id).and_then(|t| t.worktree_due).and_then(|due| due.chosen);
                if let Some(left) = left
                    && self.deps.remove_unfinished_worktree(&root, &left).await == Ok(WorktreeRemoval::Removed)
                {
                    self.index.update(id, note(None));
                }
                Err(ChatError::new(ChatErrorCode::Failed, e))
            }
        };
        self.index.schedule_save();
        result
    }

    /// Brings an archived thread back that works in a git worktree of its own: it gets a new one when the old one went with the
    /// archiving. It stays archived, without a worktree, when nobody waits for it any more once Git is done.
    pub async fn bring_back_in_worktree(self: &Arc<Self>, thread: &ThreadId) -> Result<(), ChatError> {
        let (shared, id) = (self.clone(), thread.clone());
        let (tx, back) = oneshot::channel();
        tokio::spawn(async move {
            let _git = shared.git_of(&id).await;
            let result = shared.bring_back(&id, || !tx.is_closed()).await;
            let _ = tx.send(result);
        });
        back.await.map_err(|_| ChatError::new(ChatErrorCode::Failed, "the thread was not brought back"))?
    }

    async fn bring_back(&self, id: &ThreadId, is_waited_for: impl Fn() -> bool) -> Result<(), ChatError> {
        let stopped = || ChatError::new(ChatErrorCode::Refused, notices::STOPPED_BEFORE_START).with_key(notices::STOPPED);
        if !is_waited_for() {
            return Err(stopped());
        }
        self.forget_lost_worktree(id).await;
        let known = self.index.get(id).ok_or_else(|| unknown_thread(id))?;
        if !known.archived || known.worktree.is_some() {
            return self.reopen(id, None);
        }
        // Before git works for nothing; `reopen` asks again. The quit, an update and the removal of the project know of it.
        let scheduled = is_scheduled(known.automation.as_ref());
        let place = self.take_place(id, &known.agent_ref, false, scheduled, &known.project_id)?;
        let root = self.deps.project_root(&known.project_id).ok_or_else(project_removed)?;
        place.show(known.title, known.automation);
        self.index.update(id, |t| {
            t.worktree_due.get_or_insert_default();
        });
        let take = |made: &WorktreeRef| {
            if !is_waited_for() {
                return Err(stopped());
            }
            place.check()?;
            self.reopen(id, Some(made))
        };
        let back = self.make_worktree(id, take).await;
        if back.is_err() {
            // The project may be gone by now.
            self.drop_due_worktree(id, &root).await;
        }
        back
    }

    /// Refuses a thread in whose folder Git is deleting.
    fn check_not_removed(&self, thread: &ChatThread) -> Result<(), ChatError> {
        match &thread.worktree {
            Some(worktree) if self.removing.lock().contains(&worktree.path) => {
                Err(ChatError::new(ChatErrorCode::Busy, "the worktree of the thread is being removed"))
            }
            _ => Ok(()),
        }
    }

    /// Brings an archived thread back when its agent may have one more open. `made`: its new worktree, which comes with the same
    /// change: the chat of an archived thread offers to remove the worktree it has.
    fn reopen(&self, thread: &ThreadId, made: Option<&WorktreeRef>) -> Result<(), ChatError> {
        // Held over the change: threads brought back at the same time count each other.
        let starting = self.starting.lock();
        let known = self.index.get(thread).ok_or_else(|| unknown_thread(thread))?;
        self.check_stays(thread)?;
        self.check_not_removed(&known)?;
        if known.archived && !is_scheduled(known.automation.as_ref()) {
            self.make_room(&starting, &known.agent_ref, false)?;
        }
        let now = self.deps.now_ms();
        self.index.update(thread, |t| {
            if let Some(made) = made {
                work_in(t, made);
            }
            t.archived = false;
            t.worktree_waits = false;
            t.updated_at = now;
        });
        self.index.schedule_save();
        Ok(())
    }

    /// [`Shared::check_open`], after the oldest finished thread of the agent went to the archive when that is what it takes.
    /// Refused when every one of them has something to keep, before a window told what the user has written, and when the user
    /// wants nothing archived by itself (`archiveAfterDays` is 0). Whatever is refused archives nothing.
    fn make_room(&self, starting: &[Starting], agent_ref: &str, by_agent: bool) -> Result<MadeRoom, ChatError> {
        let mut made = MadeRoom::new();
        loop {
            let Err(full) = self.check_open(starting, agent_ref, by_agent) else { return Ok(made) };
            let may_archive = full.code == ChatErrorCode::CapReached
                && self.deps.settings().archive_after_days > 0
                && !self.drafts.lock().is_empty();
            let threads = if may_archive { self.index.all() } else { Vec::new() };
            let facts = self.facts_of(&threads);
            let oldest = makes_room(&facts, agent_ref, |id| self.is_kept(id));
            match oldest.and_then(|id| threads.iter().find(|t| t.id.0 == id)) {
                Some(oldest) if self.archive_unused(oldest) => made.push((oldest.id.clone(), oldest.updated_at)),
                _ => {
                    self.give_room_back(made);
                    return Err(full);
                }
            }
        }
    }

    /// Brings the threads of [`Shared::make_room`] back, unless somebody did something with them since.
    fn give_room_back(&self, made: MadeRoom) {
        for (id, used_at) in made {
            self.index.update(&id, |t| t.archived &= t.updated_at != used_at);
            self.index.schedule_save();
        }
    }

    /// Whether `agent_ref` may have one more open thread besides the ones of the index and `starting`.
    fn check_open(&self, starting: &[Starting], agent_ref: &str, by_agent: bool) -> Result<(), ChatError> {
        let threads = self.index.all();
        let mut facts: Vec<ThreadFacts> = threads.iter().map(ThreadFacts::from).collect();
        let indexed: HashSet<&str> = facts.iter().map(|f| f.id).collect();
        facts.extend(starting.iter().filter(|s| !indexed.contains(s.id.0.as_str())).map(|s| ThreadFacts {
            id: &s.id.0,
            agent_ref: &s.agent_ref,
            archived: false,
            started_by_agent: s.by_agent,
            scheduled: s.scheduled,
            updated_at_ms: 0,
            said_at_ms: 0,
            busy: true,
            waits: false,
            has_worktree: false,
            in_group: false,
            title_source: TitleSource::Auto,
        }));
        check_open_limit(&facts, agent_ref, by_agent).map_err(|code| match code {
            ChatErrorCode::CapReached => ChatError::new(code, format!("the agent already has {MAX_OPEN_PER_AGENT} open threads"))
                .with_key(notices::OPEN_THREADS),
            _ => ChatError::new(code, format!("the agent already has {MAX_OPEN_AGENT_STARTED} open threads that agents started")),
        })
    }

    /// `env` (of the deps) for a process of `provider`, with the home of its main account.
    pub fn provider_env(
        &self,
        mut env: Vec<(String, String)>,
        provider: &ProviderId,
        descriptor: Option<&ProviderDescriptor>,
    ) -> Vec<(String, String)> {
        if let Some(name) = descriptor.and_then(|d| d.account_home_env.clone())
            && let Some(home) = self.deps.account_home(provider)
        {
            env.retain(|(k, _)| *k != name);
            env.push((name, home.to_string_lossy().into_owned()));
        }
        env
    }

    /// Whether a session of `provider` may start in `cwd`. Everything that starts one asks this first.
    pub fn check_folder(&self, provider: &ProviderId, project_id: &str, cwd: &Path) -> Result<(), ChatError> {
        let Some(folder) = self.untrusted_folder(provider, project_id, cwd) else { return Ok(()) };
        let folder = UntrustedFolder::of(&folder);
        let (code, key) = match folder {
            Some(_) => (ChatErrorCode::FolderUntrusted, notices::FOLDER_UNTRUSTED),
            None => (ChatErrorCode::Refused, notices::FOLDER_UNREADABLE),
        };
        Err(ChatError { folder, ..ChatError::new(code, self.deps.tr(key, &[])).with_key(key) })
    }

    /// [`Shared::check_folder`] for a message to `thread`, before the thread is brought back. While Git still removes its
    /// worktree the folder may be gone already, and the worktree of an archived thread may be lost
    /// ([`Shared::forget_lost_worktree`]): the thread goes on in the project's folder, or in a new worktree made from it.
    pub async fn check_folder_of(&self, thread: &ChatThread) -> Result<(), ChatError> {
        let (known, is_going) = {
            // The index gets the new folder before the old one leaves `removing`.
            let removing = self.removing.lock();
            let known = self.index.get(&thread.id).unwrap_or_else(|| thread.clone());
            let is_going = known.worktree.as_ref().is_some_and(|worktree| removing.contains(&worktree.path));
            (known, is_going)
        };
        let cwd = match (&known.worktree, self.deps.project_root(&known.project_id)) {
            (Some(worktree), Some(root)) if is_going || (known.archived && self.deps.is_worktree_lost(&root, worktree).await) => {
                root
            }
            _ => PathBuf::from(&known.cwd),
        };
        self.check_folder(&thread.provider, &thread.project_id, &cwd)
    }

    fn untrusted_folder(&self, provider: &ProviderId, project_id: &str, cwd: &Path) -> Option<PathBuf> {
        let transport = self.deps.descriptor(provider).and_then(|d| d.agent).map(|a| a.transport);
        let root = self.deps.project_root(project_id);
        // One process of an ACP agent serves all threads of the project, so it runs in the project's folder.
        self.deps.folder_trust().missing(cwd, root.as_deref(), transport == Some(AgentTransport::Acp))
    }

    /// What the rules know about `threads`. A session that still winds down writes to its thread, so it is busy.
    fn facts_of<'a>(&self, threads: &'a [ChatThread]) -> Vec<ThreadFacts<'a>> {
        let live = self.live.lock();
        let facts = |t: &'a ChatThread| {
            let facts = ThreadFacts::from(t);
            ThreadFacts { busy: facts.busy || live.entries.contains_key(&t.id), ..facts }
        };
        threads.iter().map(facts).collect()
    }

    /// Whether a window shows the thread `id` or has a text for it that is not sent.
    fn is_kept(&self, id: &str) -> bool {
        let id = ThreadId(id.to_string());
        self.is_visible(&id) || self.drafts.lock().values().any(|drafts| drafts.contains(&id))
    }

    /// Archives the threads not used for `archiveAfterDays`; they keep the time of their last use. Nothing before a window has
    /// told in which ones the user has written something.
    fn archive_idle(&self) {
        if self.drafts.lock().is_empty() {
            return;
        }
        let threads = self.index.all();
        let (now, days) = (self.deps.now_ms(), self.deps.settings().archive_after_days);
        let facts = self.facts_of(&threads);
        let due: HashSet<&str> = archive_due(&facts, now, days, |id| self.is_kept(id)).into_iter().collect();
        let due = threads.iter().filter(|t| due.contains(t.id.0.as_str()));
        let archived = due.filter(|t| self.archive_unused(t));
        let worktrees = archived.filter(|t| t.worktree.is_some() || t.worktree_due.is_some()).map(|t| t.id.clone()).collect();
        self.remove_worktrees(worktrees);
    }

    /// Archives `thread` unless it was used since it was read. Its worktree stays for [`Shared::remove_worktrees`].
    fn archive_unused(&self, thread: &ChatThread) -> bool {
        // A message that came just now keeps its thread open.
        let unused = |t: &ChatThread| t.updated_at == thread.updated_at && !is_live(t.status);
        let mut archived = false;
        self.index.update(&thread.id, |t| {
            archived = unused(t);
            t.archived |= archived;
        });
        if archived {
            self.forget_session(&thread.id);
            self.index.schedule_save();
        }
        archived
    }

    /// [`Shared::remove_worktree`] of each, in the background.
    fn remove_worktrees(&self, worktrees: Vec<ThreadId>) {
        if let Some(shared) = self.me.upgrade().filter(|_| !worktrees.is_empty()) {
            tokio::spawn(async move {
                for thread in worktrees {
                    shared.remove_worktree(&thread).await;
                }
            });
        }
    }

    /// Removes the worktree of an archived thread, unless an open thread works in it too. One that stays is named in a notice.
    async fn remove_worktree(&self, id: &ThreadId) {
        let _git = self.git_of(id).await;
        let Some(thread) = self.index.get(id).filter(|t| t.archived) else { return };
        // A branch of the thread may have been lost with a damaged index, and works in the same folder. Nobody worked in a
        // worktree that is still due.
        if let Some(worktree) = thread.worktree.filter(|_| !self.index.is_sound()) {
            if !thread.worktree_waits {
                self.index.update(id, |t| t.worktree_waits = true);
                self.index.schedule_save();
                let (key, params) = (notices::WORKTREE_LATER, BTreeMap::from([("path".to_string(), worktree.path)]));
                let _ = self.dispatch(id, Cmd::Notice { level: NoticeLevel::Warning, key: key.into(), params });
            }
            return;
        }
        let Some(root) = self.deps.project_root(&thread.project_id) else { return };
        self.drop_worktree(id, &root).await;
        if thread.worktree_waits {
            self.index.update(id, |t| t.worktree_waits = false);
            self.index.schedule_save();
        }
    }

    /// Lets an archived thread wait for no worktree any more, with [`Shared::git_of`] held; `root`: the folder of the project.
    async fn drop_due_worktree(&self, id: &ThreadId, root: &Path) {
        // One that Git did not finish and that stays is tried again before the next one is made; it never becomes the worktree
        // of the thread, whose agent would work among half of the files.
        if let Some(due) = self.index.get(id).filter(|t| t.archived).and_then(|t| t.worktree_due) {
            let is_gone = match due.chosen {
                Some(left) => self.remove_unfinished(id, root, left).await,
                None => true,
            };
            if is_gone {
                self.index.update(id, |t| t.worktree_due = None);
                self.index.schedule_save();
            }
        }
    }

    /// [`Shared::remove_worktree`] with [`Shared::git_of`] held; `root`: the folder of the project.
    async fn drop_worktree(&self, id: &ThreadId, root: &Path) {
        self.drop_due_worktree(id, root).await;
        let Some(thread) = self.index.get(id).filter(|t| t.archived) else { return };
        let Some(worktree) = thread.worktree else { return };
        // A branch of a thread shares its folder.
        let in_use = |t: &ChatThread| !t.archived && t.cwd == thread.cwd;
        {
            let _starting = self.starting.lock();
            if self.index.all().iter().any(in_use) || !self.removing.lock().insert(worktree.path.clone()) {
                return;
            }
        }
        let _removing = Removing { shared: self, path: worktree.path.clone() };
        let removed = self.deps.remove_worktree(root, &worktree).await;
        if let Ok(WorktreeRemoval::Removed | WorktreeRemoval::FolderStays) = removed {
            // A thread that is brought back goes on in the project's folder.
            for t in self.index.all().iter().filter(|t| t.worktree.as_ref() == Some(&worktree)) {
                self.index.update(&t.id, |t| {
                    t.worktree = None;
                    t.cwd = root.to_string_lossy().into_owned();
                });
            }
            self.index.schedule_save();
        }
        self.tell_removal(id, worktree.path, removed);
    }

    /// Removes a worktree that Git did not finish for the thread: nobody worked in it. Whether it is gone; the thread names one
    /// that stays.
    async fn remove_unfinished(&self, id: &ThreadId, root: &Path, left: WorktreeRef) -> bool {
        let removed = self.deps.remove_unfinished_worktree(root, &left).await;
        if let Ok(WorktreeRemoval::Removed | WorktreeRemoval::FolderStays) = removed {
            self.tell_removal(id, left.path, removed);
            return true;
        }
        let (key, params) = (notices::WORKTREE_UNFINISHED, BTreeMap::from([("path".to_string(), left.path)]));
        let _ = self.dispatch(id, Cmd::Notice { level: NoticeLevel::Warning, key: key.into(), params });
        false
    }

    /// Says in the thread why the worktree at `path` is still there.
    fn tell_removal(&self, id: &ThreadId, path: String, removed: Result<WorktreeRemoval, String>) {
        let path = BTreeMap::from([("path".to_string(), path)]);
        let (key, params) = match removed {
            Ok(WorktreeRemoval::Removed) => return,
            Ok(WorktreeRemoval::FolderStays) => (notices::WORKTREE_FOLDER, path),
            Ok(WorktreeRemoval::KeptUnsafe) => (notices::WORKTREE_KEPT, path),
            Ok(WorktreeRemoval::KeptContents) => (notices::WORKTREE_CONTENTS, path),
            Ok(WorktreeRemoval::KeptInUse) => (notices::WORKTREE_IN_USE, BTreeMap::new()),
            Err(error) => (notices::WORKTREE_FAILED, BTreeMap::from([("error".to_string(), error)])),
        };
        let _ = self.dispatch(id, Cmd::Notice { level: NoticeLevel::Warning, key: key.into(), params });
    }

    /// Lets an archived thread forget a worktree that is none any more ([`ChatDeps::is_worktree_lost`]): brought back it would
    /// work in what is left of it.
    async fn forget_lost_worktree(&self, id: &ThreadId) {
        let Some(thread) = self.index.get(id).filter(|t| t.archived) else { return };
        let (Some(worktree), Some(root)) = (thread.worktree, self.deps.project_root(&thread.project_id)) else { return };
        // One that is being removed right now makes `reopen` refuse.
        let is_going = || self.removing.lock().contains(&worktree.path);
        if is_going() || !self.deps.is_worktree_lost(&root, &worktree).await || is_going() {
            return;
        }
        self.index.update(id, |t| {
            if t.archived && t.worktree.as_ref() == Some(&worktree) {
                t.worktree = None;
                t.cwd = root.to_string_lossy().into_owned();
            }
        });
        self.index.schedule_save();
    }

    /// Lets an archived thread that goes on in the project's folder forget the worktree a quit cut short.
    async fn forget_due_worktree(&self, id: &ThreadId) {
        let Some(thread) = self.index.get(id).filter(|t| t.archived) else { return };
        let (Some(due), Some(root)) = (thread.worktree_due, self.deps.project_root(&thread.project_id)) else { return };
        if let Some(left) = due.chosen {
            self.remove_unfinished(id, &root, left).await;
        }
        self.index.update(id, |t| t.worktree_due = None);
        self.index.schedule_save();
    }

    /// Gives up the provider session of `thread`, also one it took from a terminal and never started.
    pub fn release_session(&self, thread: &ThreadId) {
        if let Some(session) = self.index.get(thread).and_then(|t| t.provider_session_id) {
            self.deps.session_ownership().release(&session, &SessionOwner::Thread(thread.0.clone()));
        }
    }

    /// Drops what an archived thread needs no more: its `mcp`, `prompts` and `bridge` files, its MCP token, its diagnostics,
    /// its crash counts and its hold on the provider session.
    fn forget_session(&self, thread: &ThreadId) {
        for file in [self.dirs.mcp(thread), self.dirs.prompt(thread), self.dirs.bridge(thread)] {
            let _ = std::fs::remove_file(file);
        }
        self.release_session(thread);
        self.deps.revoke_mcp(thread);
        self.asides.forget(thread);
        self.forget_contexts(thread);
        self.diag.lock().remove(thread);
        self.policy.lock().forget(thread);
    }

    /// How full the conversation of `thread` is, `None` when nobody knows any more. No use of the thread: it keeps its place in
    /// the lists.
    pub fn set_context(&self, thread: &ThreadId, context: Option<ContextUse>) {
        if context.is_none() {
            self.forget_contexts(thread);
        }
        self.show_context(thread, context);
    }

    /// The same, told by a session that still runs with `model`, while the user has chosen another one.
    pub fn keep_context(&self, thread: &ThreadId, model: Option<String>, context: ContextUse) {
        self.contexts.lock().entry(thread.clone()).or_default().insert(model, context);
    }

    /// The conversation goes on: what the other models said of it is over.
    pub fn forget_contexts(&self, thread: &ThreadId) {
        self.contexts.lock().remove(thread);
    }

    /// The user chose the model `to` after `from`: each has a window of its own.
    fn switch_context(&self, thread: &ThreadId, from: Option<String>, to: &Option<String>) {
        let now = self.index.get(thread).and_then(|t| t.context);
        let known = {
            let mut contexts = self.contexts.lock();
            let known = contexts.entry(thread.clone()).or_default();
            known.extend(now.map(|now| (from, now)));
            known.get(to).copied()
        };
        self.show_context(thread, known);
    }

    fn show_context(&self, thread: &ThreadId, context: Option<ContextUse>) {
        if self.index.get(thread).is_none_or(|t| t.context == context) {
            return;
        }
        self.index.update(thread, |t| t.context = context);
        self.index.schedule_save();
        self.wire.push(thread, ThreadEvent::Context { context }, None);
    }

    /// The threads that the windows with the focus show.
    fn watched(&self) -> HashSet<ThreadId> {
        let visible = self.visible.lock();
        self.focused.lock().iter().filter_map(|label| visible.get(label).cloned()).collect()
    }

    /// Whether the user has `thread` in front of them: only then they see what comes in it.
    pub fn is_watched(&self, thread: &ThreadId) -> bool {
        self.watched().contains(thread)
    }

    /// Runs `change` of what the windows show or which one has the focus, and tells the listeners when the user has other
    /// threads in front of them then.
    fn watching(&self, change: impl FnOnce()) {
        let before = self.watched();
        change();
        let now = self.watched();
        if now == before {
            return;
        }
        let listeners = self.watch_listeners.lock().clone();
        for listener in listeners {
            listener(&now);
        }
    }

    /// The user knows that a request of `thread` ran out.
    pub fn forget_missed(&self, thread: &ThreadId) {
        if self.index.get(thread).is_some_and(|t| t.missed.is_some()) {
            self.index.update(thread, |t| t.missed = None);
            self.index.schedule_save();
        }
    }

    /// The user sees what is new in `thread`: its answers, why it failed and what nobody answered. What they marked unread
    /// themselves stays so until they open it (`is_opened`): it was in front of them as they did.
    fn note_seen(&self, thread: &ThreadId, is_opened: bool) {
        let is_kept = |t: &ChatThread| t.unread_from.is_some() && !is_opened;
        let is_new = |t: ChatThread| t.unread > 0 && !is_kept(&t) || t.unseen_failure.is_some() || t.missed.is_some();
        if self.index.get(thread).is_some_and(is_new) {
            self.index.update(thread, |t| {
                if !is_kept(t) {
                    (t.unread, t.unread_from) = (0, None);
                }
                (t.unseen_failure, t.missed) = (None, None);
            });
            self.index.schedule_save();
        }
    }

    /// Whether any window shows `thread`.
    pub fn is_visible(&self, thread: &ThreadId) -> bool {
        self.visible.lock().values().any(|t| t == thread)
    }

    /// Reserves a live session slot for `thread` before its session starts. At `maxLiveSessions` the least recently used
    /// idle session is asked to stop; when every slot is busy the start is refused (`CapReached`, the error's message is
    /// the limit).
    pub fn reserve(&self, thread: &ThreadId, provider: &ProviderId, project_id: &str) -> Result<(), ChatError> {
        let max = self.deps.settings().max_live_sessions.max(1);
        let victim = {
            let mut live = self.live.lock();
            let victim = match live.pick(thread, max as usize) {
                CapPick::Room => None,
                CapPick::Stop(victim) => Some(victim),
                CapPick::Full => return Err(ChatError::new(ChatErrorCode::CapReached, max.to_string())),
            };
            live.insert(thread, provider.clone(), project_id.to_string());
            if !live.sweeping {
                live.sweeping = true;
                tokio::spawn(sweep(self.me.clone()));
            }
            victim
        };
        self.has_place(thread);
        self.live_changed.notify_waiters();
        if let Some(victim) = victim {
            let _ = self.dispatch(&victim, Cmd::Stop { why: StopWhy::Cap });
        }
        Ok(())
    }

    /// The live session limit when every slot is busy, so that `thread` could not start now.
    pub fn is_full(&self, thread: &ThreadId) -> Option<String> {
        let max = self.deps.settings().max_live_sessions.max(1);
        self.live.lock().is_full(thread, max as usize).then(|| max.to_string())
    }

    /// See [`SendInterceptor::may_begin`]; what the user or the thread itself sends always may.
    pub fn may_begin(&self, thread: &ThreadId, origin: TurnOrigin, text: &str) -> bool {
        let interceptor = self.interceptor.lock().clone().filter(|_| origin == TurnOrigin::Conductor);
        interceptor.is_none_or(|interceptor| interceptor.may_begin(thread, origin, text))
    }

    /// See [`SendInterceptor::hand_out`]; `None` outside a channel.
    pub fn hand_out(&self, thread: &ThreadId, input: &UserInput) -> Option<HandOut> {
        let (interceptor, thread) = self.asked_about(thread)?;
        interceptor.hand_out(&thread, input)
    }

    /// `before` of a start for a message of the user, with what the interceptor does first.
    fn prepared(&self, thread: &ThreadId, before: Option<Before>) -> Option<Before> {
        let work = self.asked_about(thread).and_then(|(interceptor, thread)| interceptor.prepare(&thread));
        let Some(work) = work else { return before };
        let both = async move {
            if let Some(before) = before {
                before.await?;
            }
            work.await;
            Ok(())
        };
        Some(both.boxed())
    }

    /// The interceptor for a thread of a channel.
    fn asked_about(&self, thread: &ThreadId) -> Option<(Arc<dyn SendInterceptor>, ChatThread)> {
        let thread = self.index.get(thread).filter(|t| t.channel_id.is_some())?;
        Some((self.interceptor.lock().clone()?, thread))
    }

    /// The state of `thread`'s session (`None`: no session any more).
    pub fn set_live_state(&self, thread: &ThreadId, state: Option<LiveState>) {
        self.live.lock().set_state(thread, state);
        self.live_changed.notify_waiters();
    }

    /// The process of `thread`'s session, once it started.
    pub fn set_live_pid(&self, thread: &ThreadId, pid: Option<u32>) {
        if let Some(entry) = self.live.lock().entries.get_mut(thread) {
            entry.pid = pid;
        }
    }

    /// `thread` got a message (least recently used order of the cap).
    pub fn touch(&self, thread: &ThreadId) {
        self.live.lock().touch(thread);
    }

    /// `thread` was asked to stop but is busy again: it counts against the cap again.
    pub fn keep_live(&self, thread: &ThreadId) {
        if let Some(entry) = self.live.lock().entries.get_mut(thread) {
            entry.stopping = false;
        }
    }

    pub fn diag(&self, thread: &ThreadId, change: impl FnOnce(&mut DiagState)) {
        change(self.diag.lock().entry(thread.clone()).or_default());
    }

    pub fn set_limits(&self, provider: &ProviderId, windows: &[LimitWindow]) {
        self.limits.lock().insert(provider.as_str().to_string(), windows.to_vec());
        self.limits_at.lock().insert(provider.as_str().to_string(), self.deps.now_ms());
        self.tell_limits(provider, windows);
    }

    /// What the sessions of `provider` told about its limits, and when (ms).
    pub fn limits_heard(&self, provider: &ProviderId) -> (Vec<LimitWindow>, i64) {
        let windows = self.limits.lock().get(provider.as_str()).cloned().unwrap_or_default();
        (windows, self.limits_at.lock().get(provider.as_str()).copied().unwrap_or(0))
    }

    fn tell_limits(&self, provider: &ProviderId, windows: &[LimitWindow]) {
        let listeners = self.limit_listeners.lock().clone();
        for listener in listeners {
            listener(provider, windows);
        }
    }

    /// Tells every observer, in the order they came. No lock is held: an observer may use the service.
    pub fn notify(&self, tell: impl Fn(&dyn ThreadObserver)) {
        let observers = self.observers.lock().clone();
        for observer in observers {
            tell(&*observer);
        }
    }
}

/// The idle sweep: every minute, while a session lives, asks the sessions idle for `idleStopMinutes` to stop. The chat in front
/// of the user is in use ([`LiveSessions::idle_due`]): its next message would wait for a new start of the program.
async fn sweep(shared: Weak<Shared>) {
    let mut tick = tokio::time::interval_at(Instant::now() + IDLE_SWEEP_EVERY, IDLE_SWEEP_EVERY);
    tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        tick.tick().await;
        let Some(shared) = shared.upgrade() else { return };
        let minutes = shared.deps.settings().idle_stop_minutes.max(1);
        let watched = shared.watched();
        let due = {
            let mut live = shared.live.lock();
            if live.entries.is_empty() {
                live.sweeping = false;
                return;
            }
            live.idle_due(Instant::now(), Duration::from_secs(u64::from(minutes) * 60), &watched)
        };
        for thread in due {
            let _ = shared.dispatch(&thread, Cmd::Stop { why: StopWhy::Idle { minutes } });
        }
    }
}

/// Archives idle threads every `ARCHIVE_EVERY` while the service lives.
async fn archive_daily(shared: Weak<Shared>) {
    loop {
        tokio::time::sleep(ARCHIVE_EVERY).await;
        let Some(shared) = shared.upgrade() else { return };
        shared.archive_idle();
    }
}

/// How many logs [`note_old_messages`] reads one after the other before it makes room for others.
const OLD_LOGS_AT_ONCE: usize = 4;

/// Notes the last message of the threads of earlier builds, once: the newest first, a few logs at a time. The threads keep
/// their time and their place, and what was said meanwhile wins.
async fn note_old_messages(shared: Weak<Shared>) {
    let old: Vec<ChatThread> = match shared.upgrade() {
        Some(shared) => shared.index.all().into_iter().filter(|t| t.last_message.is_none()).collect(),
        None => return,
    };
    let (open, archived): (Vec<_>, Vec<_>) = old.into_iter().partition(|t| !t.archived);
    let old: Vec<ChatThread> = open.into_iter().chain(archived).collect();
    for some in old.chunks(OLD_LOGS_AT_ONCE) {
        let Some(shared) = shared.upgrade().filter(|shared| !shared.shutting_down.load(Ordering::SeqCst)) else { return };
        let (some, dirs) = (some.to_vec(), shared.dirs.clone());
        let read = move || {
            let tail = |t: &ChatThread| {
                let is_theirs = t.spawn.is_none() && t.automation.is_none() && t.channel_id.is_none();
                said::tail_of(&dirs, &t.id, is_theirs).unwrap_or_default()
            };
            some.into_iter().map(|t| (tail(&t), t.id)).collect::<Vec<_>>()
        };
        for (tail, id) in tokio::task::spawn_blocking(read).await.unwrap_or_default() {
            if tail.last.is_none() && !tail.user_wrote {
                continue;
            }
            shared.index.update(&id, |t| {
                t.user_wrote |= tail.user_wrote;
                t.last_message = t.last_message.take().or(tail.last);
            });
            shared.index.schedule_save();
        }
        drop(shared);
        tokio::task::yield_now().await;
    }
}

/// Clears up the pictures and files of the chats once the start is over, and then every day.
async fn sweep_media(media: Weak<MediaStore>) {
    let mut wait = MEDIA_SWEEP_AFTER;
    loop {
        tokio::time::sleep(wait).await;
        wait = ARCHIVE_EVERY;
        let Some(media) = media.upgrade() else { return };
        let _ = tokio::task::spawn_blocking(move || media.sweep()).await;
    }
}

/// The decision for a call of the `approval` tool; `None` without a live session.
async fn answer_tool(shared: Arc<Shared>, thread: ThreadId, input: Value) -> Option<Value> {
    if !shared.live.lock().entries.contains_key(&thread) {
        return None;
    }
    let cwd = PathBuf::from(shared.index.get(&thread)?.cwd);
    // The diff of an edit reads the file.
    let read = move || (tool_approval::request_for_tool(&input, &cwd), input);
    let (request, input) = tokio::task::spawn_blocking(read).await.ok()?;
    let tool = input["tool_name"].as_str().unwrap_or_default().to_string();
    let (reply, verdict) = oneshot::channel();
    shared.dispatch(&thread, Cmd::ToolApproval { tool, request: request.clone(), reply }).ok()?;
    drop(shared);
    match verdict.await.ok()? {
        ToolVerdict::Allowed => Some(tool_approval::allow(&input["input"])),
        ToolVerdict::Asked(waiting, offer) => {
            let mut decision = waiting.decision().await?;
            if let Some(offer) = offer {
                decision.option_id = offer.answer(decision.option_id);
            }
            Some(tool_approval::tool_result(&input["input"], &request, &decision))
        }
    }
}

/// Runs a read of the store off the async workers.
async fn read_store<T: Send + 'static>(read: impl FnOnce() -> std::io::Result<T> + Send + 'static) -> Result<T, ChatError> {
    let failed = |e: String| ChatError::new(ChatErrorCode::Failed, e);
    tokio::task::spawn_blocking(read).await.map_err(|e| failed(e.to_string()))?.map_err(|e| failed(e.to_string()))
}

/// Puts what still holds but was last said before the page in front of it.
fn fold_standing(events: &mut Vec<PersistedEvent>, standing: Vec<ThreadEvent>) {
    let Some((seq, at)) = events.first().map(|e| (e.seq, e.at)) else { return };
    for event in standing {
        if !events.iter().any(|e| e.event.type_name() == event.type_name()) {
            events.insert(0, PersistedEvent { seq, at, event });
        }
    }
}

/// The message whose session starts comes last: a page holds what was said before it.
fn fold_starting(events: &mut Vec<PersistedEvent>, starting: Option<WaitingMessage>, next_seq: u64) {
    let last = |WaitingMessage { message, origin, .. }| PersistedEvent {
        seq: next_seq,
        at: message.created_at,
        event: ThreadEvent::Starting { message: Some(message), origin },
    };
    events.extend(starting.map(last));
}

/// Puts the text so far into the `itemStarted` of every running item. An item that started before the page goes first.
fn fold_running(events: &mut Vec<PersistedEvent>, running: Vec<ChatItem>, next_seq: u64) {
    for item in running.into_iter().rev() {
        let started = |e: &PersistedEvent| matches!(&e.event, ThreadEvent::ItemStarted { item: i } if i.id == item.id);
        match events.iter().rposition(started) {
            Some(at) => events[at].event = ThreadEvent::ItemStarted { item },
            None => {
                let seq = events.first().map_or(next_seq, |e| e.seq);
                events.insert(0, PersistedEvent { seq, at: item.started_at, event: ThreadEvent::ItemStarted { item } });
            }
        }
    }
}

fn count_questions(items: &[ChatItem]) -> usize {
    items.iter().filter(|item| matches!(item.body, ItemBody::Question { .. })).count()
}

/// How many questions `events` leave open.
fn count_open(events: &[PersistedEvent]) -> usize {
    let mut open = HashSet::new();
    for PersistedEvent { event, .. } in events {
        match event {
            ThreadEvent::ItemStarted { item } if matches!(item.body, ItemBody::Question { .. }) => {
                open.insert(&item.id);
            }
            ThreadEvent::ItemCompleted { item } => {
                open.remove(&item.id);
            }
            _ => {}
        }
    }
    open.len()
}

/// A message of the user for the thread itself.
fn user_message(
    input: UserInput,
    mode: SendMode,
    by_agent: bool,
    before: Option<Before>,
    reply: oneshot::Sender<Result<(), ChatError>>,
) -> Cmd {
    Cmd::Send { input, mode, origin: TurnOrigin::User, again: false, by_agent, before, reply }
}

pub(crate) fn unknown_thread(thread: &ThreadId) -> ChatError {
    ChatError::new(ChatErrorCode::UnknownThread, format!("unknown thread {thread}"))
}

/// The chat service of the app (one per app, created lazily behind the `agentMode` switch).
pub struct ChatService {
    shared: Arc<Shared>,
}

impl ChatService {
    /// The same service once more, for what it does by itself.
    pub(crate) fn over(shared: Arc<Shared>) -> ChatService {
        ChatService { shared }
    }

    pub(crate) fn shared(&self) -> &Arc<Shared> {
        &self.shared
    }

    /// The service with the adapters of this build.
    pub fn new(deps: Arc<dyn ChatDeps>, data_dir: PathBuf) -> Arc<ChatService> {
        ChatService::with_factory(deps, data_dir, Arc::new(DefaultAdapters))
    }

    /// The service with `factory` making the adapters. Loads `<data_dir>/chat/threads.json`, closes the turns a hard stop
    /// left open and brings the queues back.
    pub fn with_factory(deps: Arc<dyn ChatDeps>, data_dir: PathBuf, factory: Arc<dyn AdapterFactory>) -> Arc<ChatService> {
        let dirs = ChatDirs::in_data_dir(&data_dir);
        let index = ThreadIndex::load(&dirs);
        recover_open_turns(&dirs, &index, deps.now_ms());
        recover_queues(&dirs, &index, deps.now_ms());
        crate::mains::settle_mains(&index);
        crate::owing::recover(&index);
        let media = Arc::new(MediaStore::new(&dirs).with_threads(index.clone()));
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
                consents: ConsentStore::open(dirs.consents_json()),
                files: FileBook::new(&dirs, media.clone()),
                media,
                dirs,
                factory,
                pools: Arc::new(HostPools::new()),
                index,
                broker,
                wire: Coalescer::new(),
                actors: Mutex::new(HashMap::new()),
                next_actor: AtomicU64::new(1),
                new_levels: Mutex::default(),
                asides: Asides::default(),
                marks: Mutex::default(),
                contexts: Mutex::default(),
                starting: Mutex::new(Vec::new()),
                next_place: AtomicU64::new(1),
                git_works: Mutex::default(),
                removing: Mutex::default(),
                visible: Mutex::new(HashMap::new()),
                focused: Mutex::default(),
                watch_listeners: Mutex::default(),
                drafts: Mutex::default(),
                limits: Mutex::new(BTreeMap::new()),
                limits_at: Mutex::default(),
                limit_listeners: Mutex::new(Vec::new()),
                interceptor: Mutex::new(None),
                observers: Mutex::new(Vec::new()),
                live: Mutex::new(LiveSessions::default()),
                live_changed: Arc::default(),
                looks_for_places: Mutex::default(),
                policy: Mutex::new(PolicyState::default()),
                diag: Mutex::new(HashMap::new()),
                shutting_down: AtomicBool::new(false),
                models: ModelBook::default(),
                watches_resumes: Mutex::default(),
                agreed: Mutex::default(),
                requests: Mutex::default(),
                turns: Mutex::default(),
                steps: Mutex::default(),
                leaving: Mutex::default(),
                answers_changed: Arc::default(),
            }
        });
        Arc::new(ChatService { shared })
    }

    /// The housekeeping of one app run, before the service is handed out (no thread runs and none is created meanwhile):
    /// removes what a deletion of a message left when unimux ended in it, the `mcp`, `prompts` and `bridge` files of archived and unknown threads, and notes the last message of threads of
    /// earlier builds, in the background. The threads not used for `archiveAfterDays` are archived every day and once a
    /// window told its drafts ([`ChatService::draft_threads`]). When the index is sound ([`ChatService::index_is_sound`]), also the
    /// queues and branch files of unknown ones, and the worktrees that waited for it. The pictures and files of the chats are
    /// swept later, in the background. Needs a tokio runtime.
    pub fn startup_sweep(&self) {
        let index = &self.shared.index;
        let archived = index.all().into_iter().filter(|t| t.archived).map(|t| t.id.0).collect();
        drop_unfinished(&self.shared.dirs);
        cleanup_orphans(&self.shared.dirs, &index.ids(), index.is_sound(), &archived);
        if index.is_sound() {
            let waiting = index.all().into_iter().filter(|t| t.archived && t.worktree_waits);
            self.shared.remove_worktrees(waiting.map(|t| t.id).collect());
        }
        self.shared.take_up_resumes();
        self.shared.look_for_places();
        tokio::spawn(archive_daily(Arc::downgrade(&self.shared)));
        tokio::spawn(note_old_messages(Arc::downgrade(&self.shared)));
        tokio::spawn(sweep_media(Arc::downgrade(&self.shared.media)));
    }

    /// Whether a thread this service does not know is really gone. Every clean-up of what is kept for threads (queues, branch
    /// files, attachments) has to ask first: while it is false, `threads.json` was damaged or gone, now or at an earlier
    /// start, and an unknown thread may be one that was lost with it. See [`ThreadIndex::is_sound`].
    pub fn index_is_sound(&self) -> bool {
        self.shared.index.is_sound()
    }

    /// What of `threads.json` could not be read at this start.
    pub fn index_damage(&self) -> Option<&IndexDamage> {
        self.shared.index.damage()
    }

    /// Whether the user has to trust the folder of the project before an agent of `provider` may start there, as
    /// [`ChatService::start`] would say.
    pub fn check_project(&self, provider: &ProviderId, project_id: &str) -> Result<(), ChatError> {
        let root = self.shared.deps.project_root(project_id);
        root.map_or(Ok(()), |root| self.shared.check_folder(provider, project_id, &root))
    }

    /// Creates a thread (status `idle`, no process) unless the agent has too many open. With `initial_message` the first turn
    /// starts at once; when that is refused nothing of the thread stays, unless it took another message meanwhile. That goes
    /// for the pictures too that were copied for its first message (`media`), however early it was refused.
    pub async fn start(&self, req: StartThreadRequest) -> Result<ChatThread, ChatError> {
        let id = req.thread_id.clone();
        let started = self.start_thread(req).await;
        if started.is_err()
            && let Some(id) = id.filter(|id| self.is_free_id(id))
        {
            let media = self.media();
            let _ = tokio::task::spawn_blocking(move || media.remove_all(&MediaOwner::from(&id))).await;
        }
        started
    }

    async fn start_thread(&self, req: StartThreadRequest) -> Result<ChatThread, ChatError> {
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
        let by_agent = req.origin == Some(TurnOrigin::Agent) || req.spawn.is_some();
        let permission =
            req.permission.or(spec.as_ref().map(|s| s.permission)).unwrap_or_else(|| deps.settings().default_permission);
        let transport = self.transport(&provider);
        if !policy::asks_approval(transport) && by_agent {
            // `caps::decide` refuses the full access such a thread has; a start that went around it ends here.
            return Err(refused("an agent cannot start a thread with full access"));
        }
        if !policy::asks_approval(transport) && agent_ref.starts_with("project:") {
            // The file may come from someone else's commit, so it does not choose a provider that asks nobody.
            return Err(refused("the file of a project cannot give full access").with_key(notices::PROJECT_AGENT_ASKS_NOBODY));
        }
        let permission = policy::permission_for(transport, permission);
        let ModelChoice { model, effort } = chosen_model(deps.as_ref(), &req, spec.as_ref(), &provider);
        let root = req
            .cwd
            .as_ref()
            .map(PathBuf::from)
            .or_else(|| deps.project_root(&req.project_id))
            .ok_or_else(|| refused("unknown project"))?;
        // Refused before anything is made for it. A thread the user only opens is empty and asks with its first message.
        if req.initial_message.is_some() || req.worktree || req.automation.is_some() || by_agent {
            self.shared.check_folder(&provider, &req.project_id, &root)?;
        }
        let id = req.thread_id.clone().unwrap_or_else(ThreadId::new);
        if req.thread_id.is_some() && !self.is_free_id(&id) {
            return Err(refused("the id of the thread is taken or no UUID"));
        }
        let scheduled = is_scheduled(req.automation.as_ref());
        let place = self.shared.take_place(&id, &agent_ref, by_agent, scheduled, &req.project_id)?;
        let title = req.title.as_deref().map(str::trim).filter(|title| !title.is_empty()).map(str::to_string);
        let title = title.or_else(|| req.initial_message.as_ref().map(|message| title_from_message(&message.text)));
        place.show(title.unwrap_or_default(), req.automation.clone());
        place.belongs_to(req.spawn.as_ref().and_then(|by| by.by_thread_id.clone()).map(ThreadId));
        let made_in = req.worktree.then(|| root.clone());
        // A thread started in the worktree of another one shares it, like a branch does.
        let shared = |t: ChatThread| t.worktree.filter(|w| Path::new(&w.path) == root);
        let shares = req.cwd.is_some() && !req.worktree;
        let worktree = if shares { self.shared.index.all().into_iter().find_map(shared) } else { None };
        let now = deps.now_ms();
        let asked_by = req.spawn.clone().map(|s| ThreadSpawn {
            by_thread_id: s.by_thread_id,
            by_cell_id: s.by_cell_id,
            depth: s.depth,
            at: now,
        });
        let spawn = asked_by.or_else(|| {
            if !by_agent {
                return None;
            }
            let parent_depth = req
                .parent_thread_id
                .as_ref()
                .and_then(|p| self.shared.index.get(&ThreadId(p.clone())))
                .and_then(|p| p.spawn.map(|s| s.depth))
                .unwrap_or(0);
            Some(ThreadSpawn { by_thread_id: req.parent_thread_id.clone(), by_cell_id: None, depth: parent_depth + 1, at: now })
        });
        let (title, title_source) = match req.title.as_ref().map(|t| t.trim()).filter(|t| !t.is_empty()) {
            Some(title) => (title.to_string(), TitleSource::User),
            None => (String::new(), TitleSource::Auto),
        };
        let thread = ChatThread {
            id: id.clone(),
            agent_ref,
            project_id: req.project_id.clone(),
            cwd: root.to_string_lossy().into_owned(),
            worktree,
            // Git makes it after the thread is known and has its message: that may take long, and unimux may quit meanwhile.
            worktree_due: req.worktree.then(DueWorktree::default),
            worktree_waits: false,
            title,
            title_source,
            provider,
            model,
            effort,
            effort_due: false,
            account_group: req.account_group.clone(),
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
            automation: req.automation.clone(),
            unread: 0,
            needs_you: false,
            open_questions: 0,
            unseen_failure: None,
            failure: None,
            standstill: None,
            stopped: false,
            cost_usd: None,
            cost_partial: false,
            tokens: None,
            context: None,
            last_message: None,
            asks: None,
            missed: None,
            user_wrote: false,
            resume_at: None,
            resume_by_setting: false,
            talk: Talk { owed: req.owed.clone().into_iter().collect(), ..Talk::default() },
            is_main: false,
            waits_for_place: false,
            unread_from: None,
            adopted: false,
        };
        let mut thread = thread;
        {
            // Two that come at the same time are not both the main chat.
            let _starting = self.shared.starting.lock();
            let is_own = !by_agent && !scheduled && thread.channel_id.is_none();
            let threads = self.shared.index.all();
            thread.is_main =
                is_own && req.place == Place::Main && main_chat_in(&threads, &thread.agent_ref, &thread.project_id).is_none();
            self.shared.index.upsert(thread.clone());
        }
        if let Some(owed) = &req.owed {
            self.shared.met(&id, &owed.to);
        }
        // The first message of another agent was let through for this level.
        if let Some(message) = req.initial_message.as_ref().and_then(|m| message_id(&m.text)).filter(|_| by_agent) {
            self.shared.agreed.lock().insert(message.to_string(), permission);
        }
        if req.worktree {
            let _ = self.shared.index.flush();
        }
        self.shared.index.schedule_save();
        self.warn_without_approvals(&thread)?;
        if let Some(message) = req.initial_message {
            let sent = match (place.check(), req.origin.unwrap_or(TurnOrigin::User)) {
                (Err(stopped), _) => Err(stopped),
                (Ok(()), TurnOrigin::User) if req.when_full == WhenFull::Wait => self.send_or_wait(&id, message).await,
                (Ok(()), TurnOrigin::User) => self.send(&id, message, SendMode::Queue).await,
                (Ok(()), origin) => self.send_as(&id, message, SendMode::Queue, origin).await,
            };
            if let Some(owed) = req.owed.filter(|_| sent.is_ok()) {
                let _ = self.shared.dispatch(&id, Cmd::OwedSent { id: owed.id });
            }
            if let Err(refused) = sent {
                self.undo_start(&thread, made_in.as_deref()).await;
                return Err(refused);
            }
            // From here on its session is live and `stop_agent_started` finds it there.
            if let Err(stopped) = place.check() {
                let _ = self.ask(&id, |reply| Cmd::StopByUser { starting: false, is_told: false, reply }).await;
                if self.shared.index.get(&id).is_some_and(|t| t.worktree_due.is_some()) {
                    // Nothing began, and nobody waits for what Git still makes.
                    self.undo_start(&thread, made_in.as_deref()).await;
                }
                return Err(stopped);
            }
        } else if req.worktree
            && !req.worktree_later
            && let Err(refused) = self.shared.make_due_worktree(&id).await.and_then(|()| place.check())
        {
            self.undo_start(&thread, made_in.as_deref()).await;
            return Err(refused);
        }
        drop(place);
        self.shared.index.get(&id).ok_or_else(|| unknown_thread(&id))
    }

    /// Whether a new thread may have the id `id`, which names its files too. The id of a thread that was lost with a damaged
    /// index is not free: its log and its pictures wait for it.
    fn is_free_id(&self, id: &ThreadId) -> bool {
        let is_starting = || self.shared.starting.lock().iter().any(|s| s.id == *id);
        let is_lost = || !self.index_is_sound() && self.shared.dirs.log(id).exists();
        names_files(&id.0) && self.shared.index.get(id).is_none() && !is_starting() && !is_lost()
    }

    /// Removes a thread whose first message was refused, with what was made for it: nobody worked in it and the caller has
    /// the reason. `made_in`: where its worktree was made for it (`None`: it has none or shares the one of another thread).
    /// Whether it is gone: a thread that took another message meanwhile stays with it.
    async fn undo_start(&self, thread: &ChatThread, made_in: Option<&Path>) -> bool {
        let shared = &self.shared;
        // Git may still make it, for a start that was stopped. Until it is done the index has the thread, so that a quit leaves
        // nothing that no thread knows.
        let _git = match made_in {
            Some(_) => Some(shared.git_of(&thread.id).await),
            None => None,
        };
        let (made, unfinished) = match shared.index.get(&thread.id) {
            Some(known) => (known.worktree, known.worktree_due.and_then(|due| due.chosen)),
            None => (None, None),
        };
        // An actor writes its log before it answers. One that starts again waits for `_git`, and answers all the same.
        if let Ok(false) = self.ask(&thread.id, |reply| Cmd::Discard { reply }).await {
            return false;
        }
        shared.forget_session(&thread.id);
        shared.index.remove(&thread.id);
        shared.index.schedule_save();
        for file in [shared.dirs.log(&thread.id), shared.dirs.queue(&thread.id)] {
            let _ = std::fs::remove_file(file);
        }
        let (media, own) = (shared.media.clone(), MediaOwner::from(&thread.id));
        let _ = tokio::task::spawn_blocking(move || media.remove_all(&own)).await;
        // One that Git still knows and that cannot be removed is in the list of the project's worktrees.
        if let (Some(root), Some(worktree)) = (made_in, &made) {
            let _ = shared.deps.remove_worktree(root, worktree).await;
        } else if let (Some(root), Some(left)) = (made_in, &unfinished) {
            // It could not be removed right away.
            let _ = shared.deps.remove_unfinished_worktree(root, left).await;
        }
        true
    }

    /// Takes back a thread that [`ChatService::start`] has just made without a message, when the first one it is sent is
    /// refused. `worktree`: the start made one for it. Whether it is gone; it stays when it took another message meanwhile.
    pub async fn discard(&self, thread: &ChatThread, worktree: bool) -> bool {
        let made_in = worktree.then(|| self.shared.deps.project_root(&thread.project_id)).flatten();
        self.undo_start(thread, made_in.as_deref()).await
    }

    /// A new thread that goes on from `from_item` of `thread` (`None`: from its end) with the same agent, model, permission
    /// and folder. No process starts before its first message; `handoff.rs` tells how the conversation gets there.
    pub async fn branch(&self, thread: &ThreadId, from_item: Option<ItemId>) -> Result<ChatThread, ChatError> {
        let shared = &self.shared;
        let failed = |e: String| ChatError::new(ChatErrorCode::Failed, e);
        if shared.index.get(thread).is_none() {
            return Err(unknown_thread(thread));
        }
        shared.check_stays(thread)?;
        // An actor writes its log before it answers.
        self.newest_page(thread).await?;
        let parent = shared.index.get(thread).ok_or_else(|| unknown_thread(thread))?;
        let id = ThreadId::new();
        let place = shared.take_place(&id, &parent.agent_ref, false, false, &parent.project_id)?;
        let instructions = shared.deps.agent_spec(&parent.agent_ref, &parent.project_id).map(|s| s.instructions);
        let can_fork = self.can_fork(&parent.provider);
        let (dirs, index, source, branch) = (shared.dirs.clone(), shared.index.clone(), parent.clone(), id.clone());
        let places = shared.clone();
        let prepare = move || {
            let Some(point) = branch_point(&dirs, &index, &source, from_item)? else { return Ok(None) };
            // A parent that is itself a branch without an answer has a session without the conversation.
            let session = source.provider_session_id.clone().filter(|_| PendingBranch::load(&dirs, &source.id).is_none());
            let fork_session = match branch_plan(can_fork, point.is_last) {
                BranchPlan::NativeFork => session,
                BranchPlan::Handoff => None,
            };
            let last = said::last_of(&point.events, true);
            let packet = handoff_packet(&point.events, &instructions.unwrap_or_default(), &places.media_place(&source).roots);
            PendingBranch { fork_session, packet }.save(&dirs, &branch)?;
            Ok::<_, std::io::Error>(Some((point.item, last)))
        };
        let item = tokio::task::spawn_blocking(prepare).await.map_err(|e| failed(e.to_string()))?;
        let item = item.map_err(|e| failed(e.to_string()))?;
        let refused = || ChatError::new(ChatErrorCode::Refused, "the thread has no such message");
        let (item, last_message) = item.ok_or_else(refused)?;
        let now = shared.deps.now_ms();
        let title = match parent.title.as_str() {
            "" => String::new(),
            title => shared.deps.tr(notices::BRANCH_TITLE, &[("title", title)]),
        };
        let thread = ChatThread {
            id,
            title,
            title_source: TitleSource::Auto,
            provider_session_id: None,
            status: ThreadStatus::Idle,
            created_at: now,
            updated_at: now,
            archived: false,
            parent_thread_id: Some(parent.id.0),
            branch_from_item_id: Some(item.0),
            effort_due: false,
            worktree_due: None,
            worktree_waits: false,
            channel_id: None,
            spawn: None,
            automation: None,
            unread: 0,
            needs_you: false,
            open_questions: 0,
            unseen_failure: None,
            failure: None,
            standstill: None,
            stopped: false,
            cost_usd: None,
            cost_partial: false,
            tokens: None,
            context: None,
            // Said long ago, and the branch is new: it stands on top.
            last_message: last_message.map(|last| LastMessage { at: now, ..last }),
            asks: None,
            missed: None,
            user_wrote: false,
            resume_at: None,
            resume_by_setting: false,
            talk: Default::default(),
            is_main: false,
            waits_for_place: false,
            unread_from: None,
            adopted: false,
            ..parent
        };
        shared.index.upsert(thread.clone());
        drop(place);
        shared.index.schedule_save();
        let notice = Cmd::Notice { level: NoticeLevel::Info, key: notices::BRANCH_KEEPS_FILES.into(), params: BTreeMap::new() };
        shared.dispatch(&thread.id, notice)?;
        self.warn_without_approvals(&thread)?;
        Ok(thread)
    }

    /// Stops the session of `thread` and gives it up, so that a terminal cell can resume it. `Busy` while a turn runs or an
    /// approval waits; the thread stays and can take the conversation back once the cell has let go of it.
    pub async fn release_for_terminal(&self, thread: &ThreadId) -> Result<TerminalHandoff, ChatError> {
        self.ask(thread, |reply| Cmd::HandOver { reply }).await?
    }

    /// A thread that goes on with the session of a terminal cell; no process starts before its first message. A thread that
    /// had the conversation before takes it back; the thread that holds the session already is given back as it is.
    /// `OwnedElsewhere` while a cell holds it.
    pub async fn adopt_session(&self, req: AdoptRequest) -> Result<ChatThread, ChatError> {
        let shared = &self.shared;
        let deps = &shared.deps;
        if !hand_over_allowed(req.provider.as_str()) {
            return Err(ChatError::new(ChatErrorCode::Refused, "a thread cannot resume the sessions of this provider"));
        }
        let former = self.former_thread(&req);
        let id = former.clone().unwrap_or_else(ThreadId::new);
        if let Err(holder) = deps.session_ownership().claim(&req.session_id, SessionOwner::Thread(id.0.clone())) {
            let held = match &holder {
                SessionOwner::Thread(holder) => shared.index.get(&ThreadId(holder.clone())),
                SessionOwner::Cell(_) => None,
            };
            return held.ok_or_else(|| actor::owned_elsewhere(&req.session_id, &holder));
        }
        if let Some(former) = former {
            // Used now: an old thread must not be archived right away.
            let now = deps.now_ms();
            let thread = shared.index.update(&former, |t| t.updated_at = now).ok_or_else(|| unknown_thread(&former))?;
            shared.index.schedule_save();
            return Ok(thread);
        }
        // An agent whose file is gone or broken stays the agent of the conversation; one that runs on another provider now cannot.
        let own = req.agent_ref.map(|agent| (deps.agent_spec(&agent, &req.project_id), agent));
        let own = own.filter(|(spec, _)| spec.as_ref().is_none_or(|s| s.provider == req.provider));
        let (spec, agent_ref) = own.unwrap_or_else(|| {
            let agent = format!("builtin:{}", req.provider.as_str());
            (deps.agent_spec(&agent, &req.project_id), agent)
        });
        let permission = spec.as_ref().map_or_else(|| deps.settings().default_permission, |s| s.permission);
        let place = shared.take_place(&id, &agent_ref, false, false, &req.project_id).inspect_err(|_| {
            deps.session_ownership().release(&req.session_id, &SessionOwner::Thread(id.0.clone()));
        })?;
        let now = deps.now_ms();
        let title = req.title.map(|t| t.trim().to_string()).filter(|t| !t.is_empty());
        let thread = ChatThread {
            id: id.clone(),
            effort: spec.as_ref().and_then(|s| s.effort.clone()),
            effort_due: false,
            account_group: None,
            model: spec.and_then(|s| s.model),
            agent_ref,
            project_id: req.project_id,
            cwd: req.cwd.to_string_lossy().into_owned(),
            worktree: None,
            worktree_due: None,
            worktree_waits: false,
            title_source: if title.is_some() { TitleSource::User } else { TitleSource::Auto },
            title: title.unwrap_or_default(),
            permission: policy::permission_for(self.transport(&req.provider), permission),
            provider: req.provider,
            provider_session_id: Some(req.session_id),
            status: ThreadStatus::Idle,
            created_at: now,
            updated_at: now,
            archived: false,
            parent_thread_id: None,
            branch_from_item_id: None,
            channel_id: None,
            spawn: None,
            automation: None,
            unread: 0,
            needs_you: false,
            open_questions: 0,
            unseen_failure: None,
            failure: None,
            standstill: None,
            stopped: false,
            cost_usd: None,
            cost_partial: false,
            tokens: None,
            context: None,
            last_message: None,
            asks: None,
            missed: None,
            user_wrote: false,
            resume_at: None,
            resume_by_setting: false,
            talk: Default::default(),
            is_main: false,
            waits_for_place: false,
            unread_from: None,
            adopted: true,
        };
        shared.index.upsert(thread.clone());
        drop(place);
        shared.index.schedule_save();
        Ok(thread)
    }

    /// The open thread of the project that had the session of `req` before a terminal cell did, the most recent one.
    fn former_thread(&self, req: &AdoptRequest) -> Option<ThreadId> {
        let shared = &self.shared;
        let threads = shared.index.list(&ThreadFilter { project_id: Some(req.project_id.clone()), ..ThreadFilter::default() });
        let had = |t: &ChatThread| t.provider == req.provider && t.provider_session_id.as_ref() == Some(&req.session_id);
        // A branch without an answer would start from its parent again, not from this session.
        threads.into_iter().find(|t| had(t) && PendingBranch::load(&shared.dirs, &t.id).is_none()).map(|t| t.id)
    }

    /// Whether the adapter of `provider` can copy a session.
    fn can_fork(&self, provider: &ProviderId) -> bool {
        let shared = &self.shared;
        let ctx = AdapterContext { data_dir: shared.data_dir.clone(), deps: shared.deps.clone(), pools: shared.pools.clone() };
        let adapter = self.transport(provider).and_then(|transport| shared.factory.create(transport, &ctx).ok());
        adapter.is_some_and(|adapter| adapter.caps().fork)
    }

    /// Says in a new thread that its provider never asks for approval.
    fn warn_without_approvals(&self, thread: &ChatThread) -> Result<(), ChatError> {
        let descriptor = self.shared.deps.descriptor(&thread.provider);
        if policy::asks_approval(descriptor.as_ref().and_then(|d| d.agent.as_ref()).map(|a| a.transport)) {
            return Ok(());
        }
        let name = descriptor.map_or_else(|| thread.provider.as_str().to_string(), |d| d.display_name);
        let params = BTreeMap::from([("provider".to_string(), name)]);
        let notice = Cmd::Notice { level: NoticeLevel::Warning, key: notices::NO_APPROVALS.into(), params };
        self.shared.dispatch(&thread.id, notice)
    }

    /// Sends a user message: starts (or resumes) the session when none lives, else queues it behind the running turn or
    /// steers it into the turn. The interceptor is asked first when the thread belongs to a channel.
    pub async fn send(&self, thread: &ThreadId, input: UserInput, mode: SendMode) -> Result<(), ChatError> {
        if self.waits_with(thread) {
            return self.wait_for_place(thread, input).await;
        }
        self.send_with(thread, input, mode, false, None).await
    }

    /// The same for an agent that sends a text with the word of the user: they agreed to the text, and may be gone when the turn
    /// begins, so it is none of theirs ([`crate::orchestration::ThreadObserver::begins_alone`]). `before`: see
    /// [`ChatService::send_after`].
    pub async fn send_for_agent(
        &self,
        thread: &ThreadId,
        input: UserInput,
        before: Option<BoxFuture<'static, Result<(), ChatError>>>,
    ) -> Result<(), ChatError> {
        self.send_with(thread, input, SendMode::Queue, true, before).await
    }

    /// `send` into an archived thread that `before` brings back, which may take long: Git makes its worktree. The thread has
    /// the message by then, shows that it starts and can be stopped. An error of `before` refuses the message.
    pub async fn send_after(
        &self,
        thread: &ThreadId,
        input: UserInput,
        mode: SendMode,
        before: BoxFuture<'static, Result<(), ChatError>>,
    ) -> Result<(), ChatError> {
        self.send_with(thread, input, mode, false, Some(before)).await
    }

    /// Said before the thread hears of it: what comes after was not known to the user when they wrote.
    fn user_wrote(&self, thread: &ThreadId) {
        self.shared.notify(|observer| observer.user_wrote(thread));
    }

    async fn send_with(
        &self,
        thread: &ThreadId,
        input: UserInput,
        mode: SendMode,
        by_agent: bool,
        before: Option<Before>,
    ) -> Result<(), ChatError> {
        if !by_agent {
            self.user_wrote(thread);
        }
        let own = |input, before| self.ask(thread, move |reply| user_message(input, mode, by_agent, before, reply));
        let interceptor = self.shared.interceptor.lock().clone();
        if let Some(interceptor) = interceptor
            && let Some(mut t) = self.shared.index.get(thread).filter(|t| t.channel_id.is_some())
        {
            // The members the message goes to have nobody to ask.
            self.shared.check_folder_of(&t).await?;
            t.archived &= before.is_none();
            if interceptor.intercept(&t, &input).await != SendDecision::Handled {
                return own(input, self.shared.prepared(thread, before)).await?;
            }
            let kept = match before {
                Some(before) => {
                    self.ask(thread, |reply| Cmd::KeepForOthers { input: input.clone(), before, reply }).await.flatten()
                }
                None => Ok(Kept::Not(async { Ok(()) }.boxed())),
            };
            let back = match kept {
                Ok(Kept::Shown) => Ok(true),
                Ok(Kept::Queued) => {
                    interceptor.refused(&t, &input);
                    return Ok(());
                }
                Ok(Kept::Not(before)) => before.await.map(|()| false),
                Err(refused) => Err(refused),
            };
            let shown = match back {
                Ok(true) => Ok(()),
                Ok(false) => self.ask(thread, |reply| Cmd::Record { input: input.clone(), reply }).await,
                Err(refused) => {
                    interceptor.refused(&t, &input);
                    return Err(refused);
                }
            };
            interceptor.handled(&t, &input).await;
            return shown;
        }
        own(input, before).await?
    }

    /// `send` with the origin of the turn it starts (routines, workflows, agents), past the interceptor.
    pub async fn send_as(
        &self,
        thread: &ThreadId,
        input: UserInput,
        mode: SendMode,
        origin: TurnOrigin,
    ) -> Result<(), ChatError> {
        self.ask(thread, |reply| Cmd::Send { input, mode, origin, again: false, by_agent: false, before: None, reply }).await?
    }

    /// `send_as` for a message that was refused before: the thread already says why it could not start, so it does not say so
    /// each time.
    pub async fn send_again_as(
        &self,
        thread: &ThreadId,
        input: UserInput,
        mode: SendMode,
        origin: TurnOrigin,
    ) -> Result<(), ChatError> {
        self.ask(thread, |reply| Cmd::Send { input, mode, origin, again: true, by_agent: false, before: None, reply }).await?
    }

    /// Replaces the queue of `thread`.
    pub async fn set_queue(&self, thread: &ThreadId, items: Vec<QueuedMessage>) -> Result<(), ChatError> {
        self.ask(thread, |reply| Cmd::SetQueue { items, reply }).await?
    }

    /// Whether messages wait in the queue of `thread`.
    pub async fn has_queued(&self, thread: &ThreadId) -> bool {
        let actor = self.shared.actors.lock().get(thread).map(|actor| actor.tx.clone());
        let Some(actor) = actor else {
            // The queue of an earlier run of unimux waits in its file.
            return SavedQueue::load(&self.shared.dirs, thread).is_some_and(|queue| !queue.items.is_empty());
        };
        let (reply, answer) = oneshot::channel();
        let _ = actor.send(Cmd::Tail { reply });
        let waits = |event: &ThreadEvent| matches!(event, ThreadEvent::QueueChanged { items } if !items.is_empty());
        answer.await.is_ok_and(|tail| tail.standing.iter().any(waits))
    }

    /// The user sends the message `id` of the queue now: into the running turn, or as the next one when it came from an
    /// automation or the provider cannot steer. A thread at rest starts with it. In a channel it goes to the members it is for,
    /// as it would have when it was sent ([`SendInterceptor::hand_out`]).
    pub async fn send_queued(&self, thread: &ThreadId, id: String) -> Result<(), ChatError> {
        self.user_wrote(thread);
        let before = self.shared.prepared(thread, None);
        self.ask(thread, |reply| Cmd::SendQueued { id, before, reply }).await?
    }

    /// `send_queued` in an archived thread that `before` brings back (see [`ChatService::send_after`]).
    pub async fn send_queued_after(
        &self,
        thread: &ThreadId,
        id: String,
        before: BoxFuture<'static, Result<(), ChatError>>,
    ) -> Result<(), ChatError> {
        self.user_wrote(thread);
        let before = self.shared.prepared(thread, Some(before));
        self.ask(thread, |reply| Cmd::SendQueued { id, before, reply }).await?
    }

    /// Takes back the queued messages of `thread` that begin with `start` when the thread is at rest: the next send would
    /// start them, nothing else does. A running or starting turn keeps them.
    pub async fn withdraw(&self, thread: &ThreadId, start: String) -> Result<Withdrawal, ChatError> {
        self.ask(thread, |reply| Cmd::Withdraw { start, reply }).await
    }

    /// Takes back the queued messages of `thread` that begin with `start`, also while a turn runs or the session starts;
    /// whether there was one. One whose turn is starting is not in the queue any more and stays with the agent.
    pub async fn unqueue(&self, thread: &ThreadId, start: String) -> Result<bool, ChatError> {
        self.ask(thread, |reply| Cmd::Unqueue { start, reply }).await
    }

    /// Stops the turn that runs; the queue goes on after it. For the app: a stop of the user is [`ChatService::stop_turn`].
    pub async fn interrupt(&self, thread: &ThreadId) -> Result<(), ChatError> {
        self.shared.notify(|observer| observer.stop_ordered(thread));
        self.ask(thread, |reply| Cmd::Interrupt { by_user: false, reply }).await?
    }

    /// The user stops the turn that runs or the start: what they queued waits until they send one of the messages.
    /// A new one goes out alone.
    pub async fn stop_turn(&self, thread: &ThreadId) -> Result<(), ChatError> {
        self.shared.notify(|observer| observer.stop_ordered(thread));
        self.ask(thread, |reply| Cmd::Interrupt { by_user: true, reply }).await?
    }

    /// The user goes on after `turn`, which failed or was stopped, with `input`: its message again, or a word to continue. It goes
    /// out before the queue, and an open question stays open. Nothing happens when `turn` is no longer the last one: two clicks
    /// are one turn.
    pub async fn go_on(&self, thread: &ThreadId, turn: TurnId, input: UserInput) -> Result<(), ChatError> {
        self.user_wrote(thread);
        let before = self.shared.prepared(thread, None);
        self.ask(thread, |reply| Cmd::GoOn { turn, input, by_itself: false, before, reply }).await?
    }

    /// The same when nobody clicked: the timer of [`crate::resume`].
    pub(crate) async fn go_on_by_itself(&self, thread: &ThreadId, turn: TurnId, input: UserInput) -> Result<(), ChatError> {
        let before = self.shared.prepared(thread, None);
        self.ask(thread, |reply| Cmd::GoOn { turn, input, by_itself: true, before, reply }).await?
    }

    /// `go_on` in an archived thread that `before` brings back (see [`ChatService::send_after`]).
    pub async fn go_on_after(
        &self,
        thread: &ThreadId,
        turn: TurnId,
        input: UserInput,
        before: BoxFuture<'static, Result<(), ChatError>>,
    ) -> Result<(), ChatError> {
        self.user_wrote(thread);
        let before = self.shared.prepared(thread, Some(before));
        self.ask(thread, |reply| Cmd::GoOn { turn, input, by_itself: false, before, reply }).await?
    }

    /// The user edits the queued message `id`: it does not go out meanwhile, nor does what they had queued behind it. `None`: they
    /// are done. Without that word it goes on after some minutes.
    pub async fn hold_queued(&self, thread: &ThreadId, id: Option<String>) -> Result<(), ChatError> {
        self.ask(thread, |reply| Cmd::HoldQueued { id, reply }).await?
    }

    /// The user's answer to an approval request.
    pub async fn respond(&self, request: &RequestId, decision: ApprovalDecision) -> Result<(), ChatError> {
        if !self.shared.broker.answer(request, decision) {
            return Err(ChatError::new(ChatErrorCode::UnknownThread, format!("no open approval request {request}")));
        }
        Ok(())
    }

    /// What the user allowed for good, the newest first.
    pub fn consents(&self) -> Vec<Consent> {
        self.shared.consents.list()
    }

    /// Takes the consent `id` back: agents ask again from now on, also in sessions that run.
    pub async fn remove_consent(&self, id: String) -> Result<(), ChatError> {
        let shared = self.shared.clone();
        read_store(move || shared.consents.remove(&id)).await
    }

    /// Whether `thread` has a live session whose provider asks for permissions through the `approval` MCP tool (Claude).
    pub fn uses_approval_tool(&self, thread: &ThreadId) -> bool {
        let provider = self.shared.live.lock().entries.get(thread).map(|entry| entry.provider.clone());
        let transport = provider.and_then(|p| self.shared.deps.descriptor(&p)).and_then(|d| d.agent).map(|a| a.transport);
        transport == Some(AgentTransport::ClaudeStreamJson)
    }

    /// A call of the `approval` MCP tool with the arguments `input` (`tool_name`, `input`): asks the user and resolves to the
    /// CLI's decision. What the user allowed for good is allowed without asking; without a live session the call is denied.
    /// Dropping the future closes the request.
    pub fn approval_from_tool(&self, thread: &ThreadId, input: Value) -> BoxFuture<'static, Value> {
        let answer = answer_tool(self.shared.clone(), thread.clone(), input);
        async move { answer.await.unwrap_or_else(tool_approval::not_running) }.boxed()
    }

    /// Denies the pending approvals (`closed`) and stops the session.
    pub async fn close(&self, thread: &ThreadId) -> Result<(), ChatError> {
        self.ask(thread, |reply| Cmd::Close { for_good: false, reply }).await
    }

    /// The model of the next turn and its effort (a session that cannot switch restarts with resume). What cannot be an effort
    /// counts as none: the model's own.
    pub async fn set_model(&self, thread: &ThreadId, choice: ModelChoice) -> Result<(), ChatError> {
        let choice = ModelChoice { effort: choice.effort.filter(|e| is_effort(e)), ..choice };
        if let Some(before) = self.shared.index.get(thread).filter(|t| t.model != choice.model) {
            self.shared.switch_context(thread, before.model, &choice.model);
        }
        self.update_index(thread, |t| {
            t.effort_due = choice.effort.is_none() && (t.effort_due || t.effort.is_some());
            (t.model, t.effort) = (choice.model.clone(), choice.effort.clone());
        })?;
        self.ask(thread, |reply| Cmd::SetModel { choice, reply }).await?
    }

    /// The permission level of the next turn (a live session that cannot switch restarts with resume). A provider that asks
    /// for no approvals keeps full access.
    pub async fn set_permission(&self, thread: &ThreadId, level: PermissionLevel) -> Result<(), ChatError> {
        let provider = self.shared.index.get(thread).ok_or_else(|| unknown_thread(thread))?.provider;
        let level = policy::permission_for(self.transport(&provider), level);
        self.update_index(thread, |t| {
            if t.permission != level {
                self.shared.new_levels.lock().insert(thread.clone());
            }
            t.permission = level;
        })?;
        self.ask(thread, |reply| Cmd::SetPermission { level, reply }).await?
    }

    /// 1.3.1: the group of accounts of the thread; it counts from the next message on.
    pub async fn set_account_group(&self, thread: &ThreadId, group: Option<String>) -> Result<(), ChatError> {
        let mut has_changed = false;
        self.update_index(thread, |t| {
            has_changed = t.account_group != group;
            t.account_group = group;
        })?;
        if has_changed && self.is_live(thread) {
            // The next message starts the session anew, on an account of the group.
            self.ask(thread, |reply| Cmd::Restart { why: RestartWhy::Program, reply }).await?;
        }
        Ok(())
    }

    /// `thread` as the index has it, archived ones too.
    pub fn thread(&self, thread: &ThreadId) -> Option<ChatThread> {
        self.shared.index.get(thread)
    }

    /// The pictures and files of the chats. Its calls wait for the disk.
    pub fn media(&self) -> Arc<MediaStore> {
        self.shared.media.clone()
    }

    /// Where the files that `thread` shows may come from: its working folder, its worktree and its project; never the data of
    /// unimux. `None` for an unknown thread. Asks the file system, so not on an async worker.
    pub fn media_place(&self, thread: &ThreadId) -> Option<MediaPlace> {
        self.shared.index.get(thread).map(|thread| self.shared.media_place(&thread))
    }

    /// Which files `thread` may show by itself (`media::find_file`). `None` for an unknown thread. Asks the file system and the
    /// key store, so not on an async worker.
    pub fn show_place(&self, thread: &ThreadId) -> Option<ShowPlace> {
        self.shared.index.get(thread).map(|thread| self.shared.show_place(&thread))
    }

    /// Shows `items`, which the store has for the thread, in the turn that runs, as one entry. What the turn showed already is
    /// not shown again: the answer has the earlier one in its place, in the order of `items`.
    pub async fn show_media(
        &self,
        thread: &ThreadId,
        items: Vec<ChatMedia>,
        caption: Option<String>,
    ) -> Result<Vec<ChatMedia>, ChatError> {
        self.ask(thread, |reply| Cmd::ShowMedia { items, caption, reply }).await?
    }

    /// Leaves `questions` of the agent open in `thread`: nobody waits, and the answer comes as the next message of the user.
    /// Refused while one is open already.
    pub async fn ask_later(&self, thread: &ThreadId, questions: Vec<ApprovalQuestion>) -> Result<(), ChatError> {
        self.ask(thread, |reply| Cmd::AskLater { questions, reply }).await?
    }

    /// The user answers the open question `item` of `thread` ([`Self::ask_later`], or a request that ran out): the agent gets
    /// question and answer as a message of the user. `None` closes the question without one. Refused for a question that is
    /// no longer open.
    pub async fn answer_question(
        &self,
        thread: &ThreadId,
        item: ItemId,
        answers: Option<BTreeMap<String, Answer>>,
    ) -> Result<(), ChatError> {
        if answers.is_some() {
            self.user_wrote(thread);
        }
        // A message to an archived thread brings it back; this one goes to the agent itself, not to the others of a channel.
        let before = answers.is_some().then(|| self.shared.prepared(thread, None)).flatten();
        self.ask(thread, |reply| Cmd::AnswerQuestion { item, answers, before, reply }).await?
    }

    /// Whether the user started the turn that runs in `thread` or wrote into it, and so is there. `false` for a turn of an
    /// automation, also in a thread the user wrote in before, and while no turn runs.
    pub async fn is_user_turn(&self, thread: &ThreadId) -> bool {
        self.ask(thread, |reply| Cmd::IsUserTurn { reply }).await.unwrap_or(false)
    }

    pub fn list(&self, filter: &ThreadFilter) -> Vec<ChatThread> {
        self.shared.index.list(filter)
    }

    /// A page of events, newest last; `cursor` reads the next older page. The newest page (no `cursor`) also holds the turn
    /// that runs now, streamed text included, and says in `wire_seq` which batches of the wire it covers.
    pub async fn read(&self, thread: &ThreadId, cursor: Option<String>) -> Result<ThreadPage, ChatError> {
        if self.shared.index.get(thread).is_none() {
            return Err(unknown_thread(thread));
        }
        let (dirs, id) = (self.shared.dirs.clone(), thread.clone());
        // Before the log is read: one that is settled meanwhile says so at its end.
        let open = self.shared.broker.pending(thread);
        let mut page = match cursor {
            Some(cursor) => read_store(move || read_page(&dirs, &id, Some(&cursor), PAGE_EVENTS)).await?,
            None => self.newest_page(thread).await?,
        };
        typed::restore(&mut page.events, &open);
        // One that came meanwhile.
        typed::restore(&mut page.events, &self.shared.broker.pending(thread));
        Ok(page)
    }

    async fn newest_page(&self, thread: &ThreadId) -> Result<ThreadPage, ChatError> {
        let shared = &self.shared;
        loop {
            let (actor, spawned) = {
                let actors = shared.actors.lock();
                (actors.get(thread).map(|h| (h.id, h.tx.clone())), shared.next_actor.load(Ordering::Relaxed))
            };
            let idle = actor.is_none();
            let tail = match actor {
                Some((id, tx)) => {
                    let (reply, answer) = oneshot::channel();
                    let _ = tx.send(Cmd::Tail { reply });
                    let Ok(tail) = answer.await else {
                        // The actor ended before it got here; one that panicked is still registered.
                        let mut actors = shared.actors.lock();
                        if actors.get(thread).is_some_and(|h| h.id == id) {
                            actors.remove(thread);
                        }
                        continue;
                    };
                    tail
                }
                // Without an actor everything is on disk, but its last events may still wait in the wire.
                None => {
                    let (unflushed, standing, running) = (Vec::new(), Vec::new(), Vec::new());
                    let wire_seq = shared.wire.cut();
                    TailSnapshot {
                        next_seq: u64::MAX,
                        unflushed,
                        standing,
                        running,
                        starting: None,
                        activity: None,
                        compaction: None,
                        wire_seq,
                    }
                }
            };
            let (dirs, id) = (shared.dirs.clone(), thread.clone());
            let indexed = shared.index.get(thread).map_or(0, |t| t.open_questions as usize);
            let known = if idle { indexed } else { count_questions(&tail.running) };
            let on_disk = tail.unflushed.first().map_or(tail.next_seq, |e| e.seq);
            let read = move || {
                let questions = if idle && known > 0 { open_questions(&dirs, &id, known) } else { Vec::new() };
                Ok((read_tail(&dirs, &id, PAGE_EVENTS, on_disk)?, questions))
            };
            let (mut page, questions) = read_store(read).await?;
            if idle && shared.next_actor.load(Ordering::Relaxed) != spawned {
                // An actor started meanwhile, so the page may hold events newer than `wire_seq`.
                continue;
            }
            page.events.extend(tail.unflushed);
            fold_standing(&mut page.events, tail.standing);
            fold_running(&mut page.events, [tail.running, questions].concat(), tail.next_seq);
            fold_starting(&mut page.events, tail.starting, tail.next_seq);
            let begun = |(at, turn_id)| PersistedEvent {
                seq: tail.next_seq,
                at,
                event: ThreadEvent::TurnStarted { turn_id, origin: TurnOrigin::User },
            };
            page.events.extend(tail.compaction.map(begun));
            // After every item: the next one would end it.
            let activity = |(at, activity)| PersistedEvent { seq: tail.next_seq, at, event: ThreadEvent::Activity { activity } };
            page.events.extend(tail.activity.map(activity));
            page.wire_seq = Some(tail.wire_seq);
            let open = count_open(&page.events);
            if open != known {
                let _ = shared.dispatch(thread, Cmd::RecountQuestions { open });
            }
            return Ok(page);
        }
    }

    pub async fn rename(&self, thread: &ThreadId, title: String) -> Result<(), ChatError> {
        self.ask(thread, |reply| Cmd::Rename { title, reply }).await
    }

    /// Archives a thread (closing it, deleting its `mcp`, `prompts` and `bridge` files, revoking its MCP token and removing
    /// its worktree when no work is lost) or brings it back, unless its agent has too many open.
    pub async fn archive(&self, thread: &ThreadId, archived: bool) -> Result<(), ChatError> {
        let known = self.shared.index.get(thread).ok_or_else(|| unknown_thread(thread))?;
        if !archived {
            self.shared.check_not_removed(&known)?;
            let _git = self.shared.git_of(thread).await;
            self.shared.forget_lost_worktree(thread).await;
            self.shared.forget_due_worktree(thread).await;
            return self.shared.reopen(thread, None);
        }
        self.ask(thread, |reply| Cmd::Close { for_good: true, reply }).await?;
        self.shared.forget_session(thread);
        // Brought back it is a thread: its agent may have another main chat by then.
        self.update_index(thread, |t| (t.archived, t.is_main, t.waits_for_place) = (true, false, false))?;
        self.shared.remove_worktree(thread).await;
        Ok(())
    }

    /// `archive(thread, false)` for a thread that works in a git worktree of its own: it gets a new one when the old one went
    /// with the archiving, else it would go on in the project's folder.
    pub async fn bring_back_in_worktree(&self, thread: &ThreadId) -> Result<(), ChatError> {
        self.shared.bring_back_in_worktree(thread).await
    }

    /// Attaches the `chat` port of window `label` (a reload replaces the old sink and shows no thread until `set_visible`).
    pub fn attach_window(&self, label: &str, sink: Arc<dyn WireSink>) {
        self.shared.watching(|| drop(self.shared.visible.lock().remove(label)));
        self.shared.wire.attach(label, sink);
    }

    pub fn detach_window(&self, label: &str) {
        self.shared.watching(|| drop(self.shared.visible.lock().remove(label)));
        self.shared.wire.detach(label);
    }

    /// The thread window `label` shows (`None`: none). Its open streaming text goes first in the window's next batch and
    /// its `unread` count, its unseen failure and what nobody answered in it reset.
    pub fn set_visible(&self, label: &str, thread: Option<ThreadId>) {
        // First, so that nobody is told of a thread that needs the user and is in front of them.
        if let Some(t) = &thread {
            let is_opened = self.shared.visible.lock().get(label) != Some(t);
            self.shared.note_seen(t, is_opened);
        }
        let left = self.shared.visible.lock().get(label).filter(|left| Some(*left) != thread.as_ref()).cloned();
        // What they had in front of them and leave they know about.
        if let Some(left) = left.filter(|_| self.shared.focused.lock().contains(label)) {
            self.shared.forget_missed(&left);
        }
        self.shared.watching(|| {
            let mut visible = self.shared.visible.lock();
            match &thread {
                Some(t) => visible.insert(label.to_string(), t.clone()),
                None => visible.remove(label),
            };
        });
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

    /// Whether window `label` has the focus. The thread it shows is in front of the user then, with all that came meanwhile.
    pub fn set_focus(&self, label: &str, has_focus: bool) {
        let shared = &self.shared;
        shared.watching(|| {
            let mut focused = shared.focused.lock();
            if has_focus {
                focused.insert(label.to_string())
            } else {
                focused.remove(label)
            };
        });
        let shown = shared.visible.lock().get(label).cloned().filter(|_| has_focus);
        if let Some(shown) = shown {
            shared.note_seen(&shown, false);
        }
    }

    /// The threads the user has in front of them: a window with the focus shows them.
    pub fn watched(&self) -> HashSet<ThreadId> {
        self.shared.watched()
    }

    /// Listens to changes of [`Self::watched`].
    pub fn on_watched(&self, f: WatchListener) {
        self.shared.watch_listeners.lock().push(f);
    }

    /// Window `label` says for which threads it has a text that is not sent. It is kept in memory only. The first word of this
    /// run lets the old threads go into the archive.
    pub fn draft_threads(&self, label: &str, threads: Vec<ThreadId>) {
        let is_first = {
            let mut drafts = self.shared.drafts.lock();
            let is_first = drafts.is_empty();
            drafts.insert(label.to_string(), threads.into_iter().collect());
            is_first
        };
        if is_first {
            self.shared.archive_idle();
        }
    }

    /// The user has read all of `threads`. Their place in the list stays, and so does a failure that only the user can clear
    /// (a sign-in, a version): it is no answer to read, and goes when they open the thread.
    pub fn mark_read(&self, threads: &[ThreadId]) {
        let is_read = |kind: &FailKind| !is_for_the_user(*kind);
        let is_new = |t: ChatThread| t.unread > 0 || t.unseen_failure.as_ref().is_some_and(is_read);
        for thread in threads.iter().filter(|t| self.shared.index.get(t).is_some_and(is_new)) {
            self.shared.index.update(thread, |t| {
                (t.unread, t.unread_from) = (0, None);
                t.unseen_failure = t.unseen_failure.filter(|kind| !is_read(kind));
            });
            self.shared.index.schedule_save();
        }
    }

    /// The open requests of all threads, oldest first.
    pub fn pending_all(&self) -> Vec<OpenApproval> {
        self.shared.broker.pending_all()
    }

    /// [`Self::pending_all`] and the news about requests from then on ([`ApprovalBroker::watch`]).
    pub fn watch_approvals(&self) -> (Vec<OpenApproval>, mpsc::UnboundedReceiver<ApprovalNews>) {
        self.shared.broker.watch()
    }

    /// Asks the user in the chat of `thread` for something unimux itself is to do, and waits for the answer: as long as a
    /// permission of the agent waits (`approvalTimeoutMinutes`), or until its turn ends. Whoever stops waiting (drops this)
    /// takes the question back. Refused without a live session: nobody waits for the answer then.
    pub async fn ask_app(&self, thread: &ThreadId, ask: AppAsk) -> Result<AppAnswer, ChatError> {
        let (reply, asked) = oneshot::channel();
        let has_turn = ask.turn_key.is_some();
        self.shared.dispatch(thread, Cmd::AskApp { ask, reply })?;
        let gone = |_| ChatError::new(ChatErrorCode::Refused, "the agent of the thread does not run");
        Ok(AppAnswer::of(asked.await.map_err(gone)?.decision().await, has_turn))
    }

    /// Whether a window shows `thread`.
    pub fn is_visible(&self, thread: &ThreadId) -> bool {
        self.shared.is_visible(thread)
    }

    /// What the agent of `thread` does in the turn that runs; `None` without one, and for a step nobody knows the kind of.
    pub fn doing(&self, thread: &ThreadId) -> Option<Doing> {
        self.shared.steps.lock().get(thread)?.now()
    }

    /// The newest limit windows each provider reported since its main account changed.
    pub fn limits(&self) -> BTreeMap<String, Vec<LimitWindow>> {
        self.shared.limits.lock().clone()
    }

    /// The folder the user is asked about before a message to `place` starts an agent; `None`: nothing stands in its way.
    pub async fn folder_to_trust(&self, place: FolderPlace) -> Option<UntrustedFolder> {
        let checked = match place {
            FolderPlace::Thread { thread_id } => self.shared.check_folder_of(&self.shared.index.get(&thread_id)?).await,
            FolderPlace::Project { project_id, provider } => {
                self.shared.check_folder(&provider, &project_id, &self.shared.deps.project_root(&project_id)?)
            }
        };
        checked.err()?.folder
    }

    /// The models a thread of `provider` can pick: what its program told last, for Claude the names its CLI always takes until it
    /// told more. `may_start`: the user opened the picker, so without a list of today a program starts to tell it.
    pub async fn models(&self, provider: &ProviderId, may_start: bool) -> ModelList {
        self.shared.list_models(provider, if may_start { Start::Asked } else { Start::Never }).await
    }

    /// The same for a chat that has not begun: a program starts at the side when nobody knows its models.
    pub async fn first_models(&self, provider: &ProviderId) -> ModelList {
        self.shared.list_models(provider, Start::IfUnknown).await
    }

    /// The model that the settings of `project_id` name for the sessions of `provider`, before what the user takes elsewhere.
    pub fn model_of_project(&self, provider: &ProviderId, project_id: &str) -> Option<String> {
        let root = self.shared.deps.project_root(project_id).filter(|_| provider.as_str() == "claude")?;
        crate::claude::user_settings::model_of_project(&root)
    }

    /// Listens to the lists of models that change.
    pub fn on_models(&self, f: ModelsListener) {
        self.shared.models.listeners.lock().push(f);
    }

    /// Live sessions of `project_id` and its agent spawns in the last minute and since local midnight (`caps::decide`).
    pub fn live_counts(&self, project_id: &str) -> LiveCounts {
        let live_in_project = self.shared.live.lock().in_project(project_id);
        let (spawns_last_minute, spawns_today) =
            policy::spawn_counts(&self.shared.index.all(), project_id, self.shared.deps.now_ms());
        LiveCounts { live_in_project, spawns_last_minute, spawns_today }
    }

    /// The main account of `provider` changed: idle sessions stop now, working ones after their turn (a turn that ended
    /// on a limit gets an automatic `continue` when the setting allows); the next turn resumes on the new account.
    pub fn account_changed(&self, provider: &ProviderId) {
        drop(self.restart_sessions(provider, RestartWhy::Account));
    }

    /// The sessions of `provider` must not go on with the process they have: idle ones stop now, working ones after their
    /// turn, and the next message resumes them. The answer waits until the idle ones have stopped; nobody has to wait for it.
    pub fn restart_sessions(&self, provider: &ProviderId, why: RestartWhy) -> BoxFuture<'static, ()> {
        // A session that starts from now on must not join a process that still runs with the old account or version.
        self.shared.pools.codex.forget(provider.as_str());
        self.shared.pools.acp.forget(provider.as_str());
        // The windows of the old account; whoever shows them forgets them too.
        if self.shared.limits.lock().remove(provider.as_str()).is_some() {
            self.shared.tell_limits(provider, &[]);
        }
        // Another version tells its own list, and the old one stands until then.
        if why != RestartWhy::Program {
            self.shared.forget_models(provider);
        }
        let threads = self.shared.live.lock().of_provider(provider);
        let stopped = threads.into_iter().filter_map(|thread| {
            let (reply, stopped) = oneshot::channel();
            self.shared.dispatch(&thread, Cmd::Restart { why, reply }).ok().map(|()| stopped)
        });
        futures::future::join_all(stopped.collect::<Vec<_>>()).map(|_| ()).boxed()
    }

    /// The sessions per provider that start or work now. An idle one has a process too, but it holds nobody up: it stops when
    /// it is in the way ([`Self::restart_sessions`]).
    pub fn busy_sessions(&self) -> BTreeMap<String, usize> {
        self.shared.live.lock().busy()
    }

    /// Whether `thread` has a live session, also one between two turns.
    pub fn is_live(&self, thread: &ThreadId) -> bool {
        self.shared.live.lock().entries.contains_key(thread)
    }

    /// The provider processes that run now, each with the threads it serves (in the order of their ids).
    pub fn running_processes(&self) -> BTreeMap<u32, Vec<ThreadId>> {
        let mut of_pid: BTreeMap<u32, Vec<ThreadId>> = BTreeMap::new();
        for (thread, entry) in &self.shared.live.lock().entries {
            if let Some(pid) = entry.pid {
                of_pid.entry(pid).or_default().push(thread.clone());
            }
        }
        for threads in of_pid.values_mut() {
            threads.sort_by(|a, b| a.0.cmp(&b.0));
        }
        of_pid
    }

    /// The threads an agent started that have a live session or look for the program of theirs.
    pub fn agent_started(&self) -> Vec<ChatThread> {
        let live: HashSet<ThreadId> = self.shared.live.lock().entries.keys().cloned().collect();
        let runs = |t: &ChatThread| live.contains(&t.id) || matches!(t.status, ThreadStatus::Starting | ThreadStatus::Resuming);
        self.shared.index.all().into_iter().filter(|t| t.spawn.is_some() && runs(t)).collect()
    }

    /// The threads that are being made and will start, or are brought back while Git makes their worktree.
    pub fn starting(&self) -> Vec<StartingThread> {
        let starting = self.shared.starting.lock();
        let shown = |s: &Starting| {
            let (title, automation) = s.shown.clone().filter(|_| !s.stopped)?;
            Some(StartingThread { id: s.id.clone(), project_id: s.project_id.clone(), title, automation })
        };
        starting.iter().filter_map(shown).collect()
    }

    /// The project of every thread that an agent is starting right now and that `agent_started` does not have yet.
    pub fn agent_starting(&self) -> Vec<String> {
        let known: HashSet<ThreadId> = self.agent_started().into_iter().map(|t| t.id).collect();
        let starting = self.shared.starting.lock();
        starting.iter().filter(|s| s.by_agent && !s.stopped && !known.contains(&s.id)).map(|s| s.project_id.clone()).collect()
    }

    /// The threads of the user that owe an answer to another agent.
    pub fn asked_by_agents(&self) -> Vec<ChatThread> {
        let is_asked = |t: &ChatThread| t.spawn.is_none() && t.talk.owed.iter().any(|o| o.is_open());
        self.shared.index.owing().into_iter().filter(is_asked).collect()
    }

    /// Stops every live thread an agent started (pending approvals denied, turn interrupted, not archived), and the ones that
    /// are only being started: those do not start. In the threads of the user the messages of other agents end, and nobody gets
    /// an answer any more: it would start the next agent. The count.
    pub async fn stop_agent_started(&self) -> usize {
        self.shared.forget_resumes_of_agents();
        let starting = self.agent_starting().len();
        self.shared.starting.lock().iter_mut().filter(|s| s.by_agent).for_each(|s| s.stopped = true);
        let targets = self.agent_started();
        let own: Vec<ThreadId> = {
            let live = self.shared.live.lock();
            live.entries.keys().filter(|id| !targets.iter().any(|t| t.id == **id)).cloned().collect()
        };
        for thread in self.shared.index.owing() {
            self.shared.change_talk(&thread.id, |talk| talk.owed.clear());
        }
        targets.iter().for_each(|t| self.shared.notify(|observer| observer.stop_ordered(&t.id)));
        // Together: while one session takes its time to stop, no other goes on and starts more agents.
        let stops =
            targets.iter().map(|t| self.ask(&t.id, |reply| Cmd::StopByUser { starting: false, is_told: false, reply }).boxed());
        let ends = own.iter().map(|id| self.ask(id, |reply| Cmd::StopForAgents { reply }).boxed());
        let stopped = futures::future::join_all(stops.chain(ends)).await;
        let stopped = stopped.into_iter().filter(|stopped| matches!(stopped, Ok(true))).count();
        starting + stopped
    }

    /// App exit: no new session starts, working turns get up to `grace` to end, then every session stops (an open turn
    /// ends `interrupted`) and the logs and the index are written.
    pub async fn shutdown(&self, grace: Duration) {
        self.shared.shutting_down.store(true, Ordering::SeqCst);
        self.shared.models.quit();
        let deadline = Instant::now() + grace;
        loop {
            let changed = self.shared.live_changed.notified();
            if !self.shared.live.lock().any_busy() {
                break;
            }
            if tokio::time::timeout_at(deadline, changed).await.is_err() {
                break;
            }
        }
        let threads: Vec<ThreadId> = self.shared.actors.lock().keys().cloned().collect();
        let stops = threads.iter().map(|thread| self.ask(thread, |reply| Cmd::Shutdown { reply }));
        let all = futures::future::join(futures::future::join_all(stops), self.shared.models.ended());
        let _ = tokio::time::timeout(SHUTDOWN_STOP_WAIT, all).await;
        let _ = self.shared.index.flush();
    }

    /// What a bug report needs about `thread`: provider, version, binary, transport, session id, status, the last notices,
    /// dropped events and the adapter's own diagnostics (argv, stderr tail), with every env value and the MCP token of
    /// its session masked.
    pub fn diagnostics(&self, thread: &ThreadId) -> Option<String> {
        let t = self.shared.index.get(thread)?;
        let d = self.shared.diag.lock().get(thread).cloned().unwrap_or_default();
        let name = |v: serde_json::Value| v.as_str().map(str::to_string).unwrap_or_default();
        let mut out = String::new();
        let _ = writeln!(out, "provider: {}", t.provider.as_str());
        let _ = writeln!(out, "version: {}", d.version.as_deref().unwrap_or("unknown"));
        let _ = writeln!(out, "binary: {}", d.binary.as_ref().map(|b| b.display().to_string()).unwrap_or_default());
        let transport = d.transport.map(|t| name(serde_json::to_value(t).unwrap_or_default())).unwrap_or_default();
        let _ = writeln!(out, "transport: {transport}");
        let _ = writeln!(out, "session: {}", t.provider_session_id.as_deref().unwrap_or("none"));
        let _ = writeln!(out, "status: {}", name(serde_json::to_value(t.status).unwrap_or_default()));
        let _ = writeln!(out, "dropped adapter events: {}", d.dropped);
        let _ = writeln!(out, "notices:");
        for notice in &d.notices {
            let _ = writeln!(out, "  {notice}");
        }
        let _ = writeln!(out, "adapter:");
        out.push_str(&d.adapter);
        Some(mask(&redact(&out, &d.secrets)))
    }

    /// The bytes held for the session of `thread`, without its provider process: the open item texts, the queue, the open
    /// approvals, the log's write buffer, what waits for the wire and the adapter's own buffers. 0 without an actor.
    #[cfg(any(test, feature = "footprint"))]
    pub async fn session_footprint(&self, thread: &ThreadId) -> usize {
        let (reply, held) = oneshot::channel();
        // Asked when it is wanted: a line the provider is still writing makes no event that would measure it.
        let asked = self.shared.actors.lock().get(thread).is_some_and(|a| a.tx.send(Cmd::Footprint { reply }).is_ok());
        let Some(held) = (if asked { held.await.ok() } else { None }) else { return 0 };
        let approvals: usize = self.shared.broker.pending(thread).iter().map(crate::footprint::serialized).sum();
        held + approvals + self.shared.wire.pending_bytes(thread)
    }

    /// Puts `thread` into the index as an earlier run may have left it (test hook).
    #[cfg(any(test, feature = "testing"))]
    pub fn put_thread(&self, thread: ChatThread) {
        self.shared.index.upsert(thread);
    }

    /// Whether the idle sweep runs (test hook).
    #[cfg(any(test, feature = "testing"))]
    pub fn sweeping(&self) -> bool {
        self.shared.live.lock().sweeping
    }

    /// Listens to index changes (threads changed, ids removed).
    pub fn on_threads(&self, f: ThreadsListener) {
        self.shared.index.on_change(f);
    }

    /// Asks `interceptor` where the user's messages to channel threads go, instead of the one before.
    pub fn set_interceptor(&self, interceptor: Arc<dyn SendInterceptor>) {
        *self.shared.interceptor.lock() = Some(interceptor);
    }

    /// Adds an observer of every thread.
    pub fn observe(&self, observer: Arc<dyn ThreadObserver>) {
        self.shared.observers.lock().push(observer);
    }

    /// Writes a notice into `thread`: `key` is a Polish message key, `params` fill its placeholders.
    pub fn post_notice(&self, thread: &ThreadId, level: NoticeLevel, key: &str, params: BTreeMap<String, String>) {
        let _ = self.shared.dispatch(thread, Cmd::Notice { level, key: key.to_string(), params });
    }

    /// Listens to the limit windows providers report.
    pub fn on_limits(&self, f: LimitsListener) {
        self.shared.limit_listeners.lock().push(f);
    }

    fn transport(&self, provider: &ProviderId) -> Option<AgentTransport> {
        self.shared.deps.descriptor(provider).and_then(|d| d.agent).map(|a| a.transport)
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
    pub(crate) async fn ask<T>(&self, thread: &ThreadId, make: impl FnOnce(oneshot::Sender<T>) -> Cmd) -> Result<T, ChatError> {
        let (reply, answer) = oneshot::channel();
        self.shared.dispatch(thread, make(reply))?;
        answer.await.map_err(|_| ChatError::new(ChatErrorCode::Failed, "the thread actor stopped"))
    }
}

#[cfg(test)]
#[path = "service_tests.rs"]
pub(crate) mod tests;

#[cfg(test)]
#[path = "service_question_tests.rs"]
mod question_tests;

#[cfg(test)]
#[path = "service_next_tests.rs"]
mod next_tests;

#[cfg(test)]
#[path = "service_list_tests.rs"]
mod list_tests;

#[cfg(test)]
#[path = "service_threads_tests.rs"]
mod threads_tests;

#[cfg(test)]
#[path = "service_message_tests.rs"]
mod message_tests;
