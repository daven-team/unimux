//! Test doubles for the chat service: `FakeDeps` (settable binary, version, blocklist, settings, project roots, spawn env,
//! clock and in-memory session claims) and `ScriptedFactory` / `ScriptedAdapter`, which play turn scripts and keep a
//! shared call log (`start`, `start:resume=<id>`, `start:fork=<id>`, `send:<mode>:<text>`, `interrupt`, `respond:<option>`,
//! `set_model:<model>[/<effort>]`, `stop`). Built for this crate's tests and, with the `testing` feature, for dependent crates.
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicUsize, Ordering};
use std::time::Duration;

use futures::future::BoxFuture;
use parking_lot::Mutex;
use serde_json::json;
use tokio::sync::{mpsc, watch};
use tokio::task::JoinHandle;
use unimux_core::usage::{UsageObservation, UsageSink};
use unimux_mcp::catalog::McpClientKind;
use unimux_providers::blocklist::BlockEntry;
use unimux_providers::flavor::codex_env_overrides;
use unimux_providers::{AgentTransport, ProviderDescriptor, ProviderId};

use crate::adapter::{
    AdapterCaps, ApprovalDecision, Attachment, ChatError, EventSink, McpGrant, ProviderAdapter, SendMode, SessionSpec,
    SessionStarted, UserInput,
};
use crate::caps::SessionOwner;
use crate::content::Found;
use crate::event::{
    ApprovalKind, ApprovalOption, ApprovalRequest, ChatItem, ContextUse, ItemBody, OptionKind, SessionEndReason, ThreadEvent,
    TurnStatus,
};
use crate::factory::{AdapterContext, AdapterFactory};
use crate::ids::{ItemId, RequestId, ThreadId, TurnId};
use crate::models::{ModelsOf, SavedModels};
use crate::orchestration::AutomationOrigin;
use crate::service::{ChatDeps, Refusal, SessionClaims, WorktreeChosen, WorktreeRemoval};
use crate::settings::AgentModeSettings;
use crate::thread::{AgentLaunchSpec, ChatThread, ModelChoice, ModelInfo, WorktreeRef};
use crate::trust::FolderTrust;

/// Session claims in memory.
#[derive(Debug, Default)]
pub struct MemoryClaims {
    owners: Mutex<HashMap<String, SessionOwner>>,
}

impl MemoryClaims {
    pub fn owner_of(&self, session_id: &str) -> Option<SessionOwner> {
        self.owners.lock().get(session_id).cloned()
    }
}

impl SessionClaims for MemoryClaims {
    fn claim(&self, session_id: &str, owner: SessionOwner) -> Result<(), SessionOwner> {
        let mut owners = self.owners.lock();
        match owners.get(session_id) {
            Some(holder) if *holder != owner => Err(holder.clone()),
            _ => {
                owners.insert(session_id.to_string(), owner);
                Ok(())
            }
        }
    }

    fn release(&self, session_id: &str, owner: &SessionOwner) {
        let mut owners = self.owners.lock();
        if owners.get(session_id) == Some(owner) {
            owners.remove(session_id);
        }
    }
}

/// A stdio server `gh` of the user's own with the secret `GH_TOKEN` = `s3cr3t` (an item of `McpGrant::servers`).
pub fn user_server() -> serde_json::Value {
    let def = json!({
        "id": "s1", "name": "gh", "transport": "stdio", "command": "npx", "args": ["-y", "gh-mcp"],
        "env": [{ "name": "LOG", "value": "1" }], "secretEnv": ["GH_TOKEN"], "enabled": true, "scope": {},
    });
    json!({ "def": def, "secretValues": [{ "name": "GH_TOKEN", "value": "s3cr3t" }] })
}

/// Makes the MCP grant of a thread.
pub type McpIssuer = Box<dyn Fn(&ThreadId) -> McpGrant + Send>;

/// `ChatDeps` with settable answers. The clock follows tokio time (paused in tests) from a fixed base.
pub struct FakeDeps {
    binary: Mutex<Option<PathBuf>>,
    version: Mutex<Option<String>>,
    blocklist: Mutex<Vec<BlockEntry>>,
    min_versions: Mutex<HashMap<String, String>>,
    settings: Mutex<AgentModeSettings>,
    roots: Mutex<HashMap<String, PathBuf>>,
    env: Mutex<Vec<(String, String)>>,
    vars: Mutex<Vec<(String, String)>>,
    /// The search for the program runs.
    search: watch::Sender<bool>,
    /// The answer of `program_only_in_a_cell`.
    only_in_a_cell: AtomicBool,
    /// The answer of `resumes_by_itself`.
    by_itself: AtomicBool,
    /// The answer of `version_is_late`.
    version_late: AtomicBool,
    /// How many sessions asked for `session_env`.
    session_envs: AtomicUsize,
    /// The variables of `env` the user keeps as secrets.
    secret_env: Mutex<Vec<String>>,
    homes: Mutex<HashMap<String, PathBuf>>,
    /// Who is signed in.
    account: Mutex<Option<String>>,
    /// The lists of models by provider and account.
    models: Mutex<HashMap<(String, String), SavedModels>>,
    auto_continue: AtomicBool,
    base_ms: i64,
    offset_ms: AtomicI64,
    started: tokio::time::Instant,
    pub claims: Arc<MemoryClaims>,
    mcp: Mutex<Option<McpIssuer>>,
    usage_sink: Option<Arc<dyn UsageSink>>,
    estimate: Mutex<Option<f64>>,
    agents: Mutex<Vec<AgentLaunchSpec>>,
    unlisted: Mutex<Vec<String>>,
    trust: Arc<FolderTrust>,
    user_servers: Mutex<Vec<serde_json::Value>>,
    /// What `remove_worktree` answers.
    removal: Mutex<Result<WorktreeRemoval, String>>,
    /// The worktrees with work that is nowhere else.
    pub with_work: Mutex<Vec<String>>,
    /// The sessions of terminal cells.
    pub cell_sessions: Mutex<Vec<String>>,
    /// How long git takes for it.
    removal_delay: Mutex<Duration>,
    /// How long git takes to make one.
    creation_delay: Mutex<Duration>,
    /// Why git makes none; it leaves the folder.
    creation_error: Mutex<Option<String>>,
    /// The worktrees git has begun to make.
    pub creations: Mutex<Vec<String>>,
    /// The worktrees it was asked to remove.
    pub removals: Mutex<Vec<String>>,
    /// Those of `removals` that it never finished.
    pub unfinished_removals: Mutex<Vec<String>>,
    /// The answer of `app_layer`.
    layer: Option<String>,
    /// Why no session may start now ([`ChatDeps::take_account`]), and the groups that were asked for.
    pub no_account: Mutex<Option<Refusal>>,
    pub groups: Mutex<Vec<Option<String>>>,
    /// Threads whose MCP token was revoked.
    pub revoked: Mutex<Vec<String>>,
    /// The automation behind every session that got an MCP grant, in order.
    pub granted_for: Mutex<Vec<Option<AutomationOrigin>>>,
}

impl Default for FakeDeps {
    fn default() -> Self {
        FakeDeps {
            binary: Mutex::new(Some(PathBuf::from("fake-provider"))),
            version: Mutex::new(Some("2.0.0".into())),
            blocklist: Mutex::new(Vec::new()),
            min_versions: Mutex::new(HashMap::new()),
            // A user who chose to be asked: most tests are about what is asked.
            settings: Mutex::new(AgentModeSettings {
                default_permission: crate::adapter::PermissionLevel::Ask,
                ..Default::default()
            }),
            roots: Mutex::new(HashMap::from([("p1".to_string(), std::env::temp_dir())])),
            env: Mutex::new(Vec::new()),
            vars: Mutex::new(Vec::new()),
            search: watch::Sender::new(false),
            only_in_a_cell: AtomicBool::new(false),
            by_itself: AtomicBool::new(false),
            version_late: AtomicBool::new(false),
            session_envs: AtomicUsize::new(0),
            secret_env: Mutex::default(),
            homes: Mutex::new(HashMap::new()),
            account: Mutex::default(),
            models: Mutex::default(),
            auto_continue: AtomicBool::new(true),
            base_ms: 1_700_000_000_000,
            offset_ms: AtomicI64::new(0),
            started: tokio::time::Instant::now(),
            claims: Arc::new(MemoryClaims::default()),
            mcp: Mutex::new(None),
            usage_sink: None,
            estimate: Mutex::new(None),
            agents: Mutex::new(Vec::new()),
            unlisted: Mutex::default(),
            trust: Arc::new(FolderTrust::of_everything()),
            user_servers: Mutex::default(),
            removal: Mutex::new(Ok(WorktreeRemoval::Removed)),
            with_work: Mutex::default(),
            cell_sessions: Mutex::default(),
            removal_delay: Mutex::default(),
            creation_delay: Mutex::default(),
            creation_error: Mutex::default(),
            creations: Mutex::default(),
            removals: Mutex::default(),
            unfinished_removals: Mutex::default(),
            layer: None,
            no_account: Mutex::default(),
            groups: Mutex::default(),
            revoked: Mutex::new(Vec::new()),
            granted_for: Mutex::new(Vec::new()),
        }
    }
}

impl FakeDeps {
    pub fn without_binary(self) -> Self {
        *self.binary.lock() = None;
        self
    }

    pub fn with_binary(self, path: impl Into<PathBuf>) -> Self {
        *self.binary.lock() = Some(path.into());
        self
    }

    /// No binary, and only a shell of the user can start the command.
    pub fn with_alias(self) -> Self {
        self.only_in_a_cell.store(true, Ordering::Relaxed);
        self.without_binary()
    }

    /// The user lets every agent go on by itself after a limit.
    pub fn let_resume(&self, may: bool) {
        self.by_itself.store(may, Ordering::Relaxed);
    }

    /// Another account is signed in, with nobody told.
    pub fn set_account(&self, account: &str) {
        *self.account.lock() = Some(account.into());
    }

    /// The app starts again: what it kept of the models was told in an earlier run.
    pub fn restart_models(&self) {
        self.models.lock().values_mut().for_each(|saved| saved.is_of_this_run = false);
    }

    pub fn set_version(&self, version: &str) {
        *self.version.lock() = Some(version.into());
    }

    pub fn set_version_late(&self, late: bool) {
        self.version_late.store(late, Ordering::Relaxed);
    }

    pub fn with_version(self, version: &str) -> Self {
        *self.version.lock() = Some(version.to_string());
        self
    }

    /// Blocks `versions` (a blocklist range) of `provider`.
    pub fn blocking(self, provider: &str, versions: &str) -> Self {
        self.blocklist.lock().push(BlockEntry {
            provider: provider.into(),
            versions: versions.into(),
            reason: "broken in tests".into(),
            since: "2026-12-21".into(),
        });
        self
    }

    /// Sets `agent.minVersion` of `provider`'s descriptor.
    pub fn with_min_version(self, provider: &str, min: &str) -> Self {
        self.min_versions.lock().insert(provider.into(), min.into());
        self
    }

    pub fn with_settings(self, change: impl FnOnce(&mut AgentModeSettings)) -> Self {
        change(&mut self.settings.lock());
        self
    }

    pub fn with_project_root(self, project_id: &str, root: impl Into<PathBuf>) -> Self {
        self.roots.lock().insert(project_id.into(), root.into());
        self
    }

    /// The user removes the project.
    pub fn remove_project(&self, project_id: &str) {
        self.roots.lock().remove(project_id);
    }

    pub fn with_env(self, name: &str, value: &str) -> Self {
        self.env.lock().push((name.into(), value.into()));
        self
    }

    pub fn with_account_home(self, provider: &str, home: impl Into<PathBuf>) -> Self {
        self.homes.lock().insert(provider.into(), home.into());
        self
    }

    pub fn set_account_home(&self, provider: &str, home: impl Into<PathBuf>) {
        self.homes.lock().insert(provider.into(), home.into());
    }

    pub fn with_auto_continue(self, on: bool) -> Self {
        self.auto_continue.store(on, Ordering::Relaxed);
        self
    }

    /// An agent of the catalog, next to the built-in ones.
    pub fn with_agent(self, spec: AgentLaunchSpec) -> Self {
        self.agents.lock().push(spec);
        self
    }

    /// The catalog does not have `agent_ref`, as the built-in agent of a provider that is turned off.
    pub fn without_agent(self, agent_ref: &str) -> Self {
        self.unlisted.lock().push(agent_ref.into());
        self
    }

    /// Folders are trusted as `trust` says instead of all of them.
    pub fn with_folder_trust(self, trust: Arc<FolderTrust>) -> Self {
        FakeDeps { trust, ..self }
    }

    /// Grants of a real MCP server instead of the made up ones.
    pub fn with_mcp(self, issue: impl Fn(&ThreadId) -> McpGrant + Send + 'static) -> Self {
        *self.mcp.lock() = Some(Box::new(issue));
        self
    }

    pub fn with_app_layer(mut self, text: &str) -> Self {
        self.layer = Some(text.to_string());
        self
    }

    pub fn with_usage_sink(self, sink: Arc<dyn UsageSink>) -> Self {
        FakeDeps { usage_sink: Some(sink), ..self }
    }

    /// What `estimate_cost` answers for every usage.
    pub fn set_estimate(&self, usd: Option<f64>) {
        *self.estimate.lock() = usd;
    }

    /// Sets a variable of every process that starts from now on.
    pub fn set_env(&self, name: &str, value: &str) {
        let mut env = self.env.lock();
        env.retain(|(known, _)| known != name);
        env.push((name.into(), value.into()));
    }

    /// As [`FakeDeps::set_env`], for a variable the user keeps as a secret.
    pub fn set_secret_env(&self, name: &str, value: &str) {
        self.set_env(name, value);
        self.secret_env.lock().push(name.into());
    }

    /// The user's own MCP servers of every session that starts from now on.
    pub fn set_user_servers(&self, servers: Vec<serde_json::Value>) {
        *self.user_servers.lock() = servers;
    }

    /// Sets a variable of [`ChatDeps::program_vars`].
    pub fn with_program_var(self, name: &str, value: &str) -> Self {
        self.vars.lock().push((name.into(), value.into()));
        self
    }

    /// Whether the search for the program still runs: `program_vars` waits for its end, and a missing program is unknown.
    pub fn set_searching(&self, on: bool) {
        self.search.send_replace(on);
    }

    /// The program of every session that starts from now on.
    pub fn set_binary(&self, path: Option<&str>) {
        *self.binary.lock() = path.map(PathBuf::from);
    }

    /// Moves the clock forward without moving tokio time.
    pub fn advance_clock(&self, ms: i64) {
        self.offset_ms.fetch_add(ms, Ordering::Relaxed);
    }

    pub fn set_removal(&self, answer: Result<WorktreeRemoval, String>) {
        *self.removal.lock() = answer;
    }

    /// How many sessions started with the environment that tells about unreadable secrets.
    pub fn session_envs(&self) -> usize {
        self.session_envs.load(Ordering::Relaxed)
    }

    pub fn delay_removal(&self, delay: Duration) {
        *self.removal_delay.lock() = delay;
    }

    /// How long git takes to make a worktree from now on.
    pub fn delay_creation(&self, delay: Duration) {
        *self.creation_delay.lock() = delay;
    }

    /// Git fails to finish a worktree with `error` from now on (`None`: it does not).
    pub fn fail_creation(&self, error: Option<&str>) {
        *self.creation_error.lock() = error.map(str::to_string);
    }

    pub fn set_settings(&self, settings: AgentModeSettings) {
        *self.settings.lock() = settings;
    }
}

impl ChatDeps for FakeDeps {
    fn app_layer(&self, _thread: &ChatThread, _mcp: &McpGrant) -> Option<String> {
        self.layer.clone()
    }

    fn take_account(&self, thread: &ChatThread) -> BoxFuture<'static, Result<(), Refusal>> {
        self.groups.lock().push(thread.account_group.clone());
        let refusal = self.no_account.lock().clone();
        Box::pin(async move { refusal.map_or(Ok(()), Err) })
    }

    fn resumes_by_itself(&self, _agent_ref: &str) -> bool {
        self.by_itself.load(Ordering::Relaxed)
    }

    fn provider_binary(&self, _provider: &ProviderId) -> Option<PathBuf> {
        self.binary.lock().clone()
    }

    fn provider_version(&self, _provider: &ProviderId) -> Option<String> {
        self.version.lock().clone()
    }

    /// As the app: waits for the search, some seconds at most.
    fn program_vars(&self, _provider: &ProviderId) -> BoxFuture<'static, Vec<(String, String)>> {
        let (vars, mut search) = (self.vars.lock().clone(), self.search.subscribe());
        Box::pin(async move {
            let _ = tokio::time::timeout(Duration::from_secs(7), search.wait_for(|on| !on)).await;
            vars
        })
    }

    fn program_unknown(&self, _provider: &ProviderId) -> bool {
        *self.search.borrow()
    }

    fn program_only_in_a_cell(&self, _provider: &ProviderId) -> bool {
        self.only_in_a_cell.load(Ordering::Relaxed)
    }

    fn version_is_late(&self, _provider: &ProviderId) -> bool {
        self.version_late.load(Ordering::Relaxed)
    }

    fn spawn_env(&self, _provider: &ProviderId) -> Vec<(String, String)> {
        self.env.lock().clone()
    }

    fn session_env(&self, provider: &ProviderId) -> Vec<(String, String)> {
        self.session_envs.fetch_add(1, Ordering::Relaxed);
        self.spawn_env(provider)
    }

    fn extra_args(&self, provider: &ProviderId) -> Vec<String> {
        let mut env = self.env.lock().clone();
        env.retain(|(name, _)| !self.secret_env.lock().contains(name));
        if provider.as_str() == ProviderId::CODEX { codex_env_overrides(&env) } else { Vec::new() }
    }

    fn account_home(&self, provider: &ProviderId) -> Option<PathBuf> {
        self.homes.lock().get(provider.as_str()).cloned()
    }

    fn issue_mcp(&self, thread: &ThreadId, _client: McpClientKind) -> McpGrant {
        if let Some(issue) = self.mcp.lock().as_ref() {
            return issue(thread);
        }
        McpGrant { url: "http://127.0.0.1:1/mcp".into(), token: format!("token-{thread}"), servers: Vec::new() }
    }

    fn issue_mcp_for(&self, thread: &ThreadId, client: McpClientKind, automation: Option<&AutomationOrigin>) -> McpGrant {
        self.granted_for.lock().push(automation.cloned());
        self.issue_mcp(thread, client)
    }

    fn mcp_servers_for(&self, _project_id: &str, _agent_ref: &str, _client: McpClientKind) -> Vec<serde_json::Value> {
        self.user_servers.lock().clone()
    }

    fn revoke_mcp(&self, thread: &ThreadId) {
        self.revoked.lock().push(thread.0.clone());
    }

    fn agent_spec(&self, agent_ref: &str, _project_id: &str) -> Option<AgentLaunchSpec> {
        if self.unlisted.lock().iter().any(|a| a == agent_ref) {
            return None;
        }
        if let Some(spec) = self.agents.lock().iter().find(|a| a.agent_ref == agent_ref) {
            return Some(spec.clone());
        }
        let provider = ProviderId::new(agent_ref.strip_prefix("builtin:")?)?;
        Some(AgentLaunchSpec {
            agent_ref: agent_ref.to_string(),
            provider,
            model: None,
            effort: None,
            permission: self.settings.lock().default_permission,
            is_default_permission: false,
            instructions: String::new(),
            skills: Vec::new(),
            skills_block: None,
            skill_files: Vec::new(),
            mcp_servers: Vec::new(),
            agents_json: None,
            subagents_without_skills: Vec::new(),
            strict_mcp: false,
        })
    }

    fn usage_sink(&self) -> Option<Arc<dyn UsageSink>> {
        self.usage_sink.clone()
    }

    fn estimate_cost(&self, _o: &UsageObservation) -> Option<f64> {
        *self.estimate.lock()
    }

    fn account_id(&self, _provider: &ProviderId) -> Option<String> {
        self.account.lock().clone()
    }

    fn saved_models(&self, provider: &ProviderId, account: &str) -> Option<SavedModels> {
        self.models.lock().get(&(provider.as_str().into(), account.into())).cloned()
    }

    fn save_models(&self, provider: &ProviderId, of: &ModelsOf, asked_at: Option<i64>, models: &[ModelInfo]) {
        let (version, at) = (of.version.clone(), self.now_ms());
        let saved = SavedModels { version, at, asked_at, is_of_this_run: true, models: models.to_vec() };
        self.models.lock().insert((provider.as_str().into(), of.account.clone()), saved);
    }

    fn forget_models(&self, provider: &ProviderId) {
        // As the app: the list of an account with a name waits for it.
        if self.account.lock().is_none() {
            self.models.lock().retain(|(of, _), _| of != provider.as_str());
        }
    }

    fn user_settings(&self, provider: &ProviderId) -> Vec<PathBuf> {
        self.account_home(provider).map(|home| home.join("settings.json")).into_iter().collect()
    }

    fn session_ownership(&self) -> Arc<dyn SessionClaims> {
        self.claims.clone()
    }

    fn settings(&self) -> AgentModeSettings {
        self.settings.lock().clone()
    }

    fn now_ms(&self) -> i64 {
        let elapsed = i64::try_from(self.started.elapsed().as_millis()).unwrap_or(i64::MAX / 2);
        self.base_ms + self.offset_ms.load(Ordering::Relaxed) + elapsed
    }

    fn descriptor(&self, provider: &ProviderId) -> Option<ProviderDescriptor> {
        let mut d = unimux_providers::registry().get(provider.as_str()).cloned()?;
        if let Some(min) = self.min_versions.lock().get(provider.as_str())
            && let Some(agent) = d.agent.as_mut()
        {
            agent.min_version = Some(min.clone());
        }
        Some(d)
    }

    fn blocklist(&self) -> Vec<BlockEntry> {
        self.blocklist.lock().clone()
    }

    fn project_root(&self, project_id: &str) -> Option<PathBuf> {
        self.roots.lock().get(project_id).cloned()
    }

    fn folder_trust(&self) -> Arc<FolderTrust> {
        self.trust.clone()
    }

    fn create_worktree(
        &self,
        root: &Path,
        name: &str,
        chosen: WorktreeChosen,
    ) -> BoxFuture<'static, Result<WorktreeRef, String>> {
        let path = root.join(".worktrees").join(name).to_string_lossy().into_owned();
        let branch = format!("unimux/{name}");
        self.creations.lock().push(path.clone());
        let (error, delay) = (self.creation_error.lock().clone(), *self.creation_delay.lock());
        Box::pin(async move {
            let worktree = WorktreeRef { path, branch };
            chosen(&worktree);
            // Git takes a while: other work goes on.
            tokio::task::yield_now().await;
            tokio::time::sleep(delay).await;
            error.map_or(Ok(worktree), Err)
        })
    }

    fn remove_worktree(&self, _project_root: &Path, wt: &WorktreeRef) -> BoxFuture<'static, Result<WorktreeRemoval, String>> {
        self.removals.lock().push(wt.path.clone());
        let (answer, delay) = (self.removal.lock().clone(), *self.removal_delay.lock());
        Box::pin(async move {
            tokio::time::sleep(delay).await;
            answer
        })
    }

    fn worktree_has_work(&self, _project_root: &Path, wt: &WorktreeRef) -> BoxFuture<'static, bool> {
        let has_work = self.with_work.lock().contains(&wt.path);
        Box::pin(async move { has_work })
    }

    fn is_session_of_a_cell(&self, session_id: &str) -> bool {
        self.cell_sessions.lock().iter().any(|id| id == session_id)
    }

    fn remove_unfinished_worktree(
        &self,
        project_root: &Path,
        wt: &WorktreeRef,
    ) -> BoxFuture<'static, Result<WorktreeRemoval, String>> {
        self.unfinished_removals.lock().push(wt.path.clone());
        self.remove_worktree(project_root, wt)
    }

    fn auto_continue_after_login_change(&self) -> bool {
        self.auto_continue.load(Ordering::Relaxed)
    }
}

/// How long after a failed send [`ScriptStep::DieOnSend`] reports the end of the process.
const DEATH_REPORT_DELAY: Duration = Duration::from_millis(50);

/// One step of a scripted turn.
#[derive(Debug, Clone)]
pub enum ScriptStep {
    /// Emits an event as the provider would (`local:` ids and empty turn ids allowed).
    Emit(ThreadEvent),
    /// The same with pictures.
    EmitWith(ThreadEvent, Found),
    /// Asks for approval and waits for the answer.
    Approval(ApprovalRequest),
    /// Waits for `ScriptedFactory::release_hold`, then ends the turn with the given status.
    Hold,
    /// The provider process exits (`sessionEnded { crashed }`).
    Crash,
    /// As the first step: the process dies while it takes the message. The send fails, so does every later one, and
    /// `sessionEnded { crashed }` follows [`DEATH_REPORT_DELAY`] later.
    DieOnSend,
    EndTurn(TurnStatus),
}

struct ScriptShared {
    caps: Mutex<AdapterCaps>,
    /// The process every session tells.
    pid: Mutex<Option<u32>>,
    calls: Mutex<Vec<String>>,
    turns: Mutex<VecDeque<Vec<ScriptStep>>>,
    /// What the next summary does; none is refused.
    summaries: Mutex<VecDeque<Vec<ScriptStep>>>,
    context: Mutex<Option<Option<ContextUse>>>,
    /// The side questions get no answer.
    asides_wait: AtomicBool,
    /// Where the session that started last tells its events.
    last: Mutex<Option<(ThreadId, Arc<dyn EventSink>)>>,
    hold_tx: mpsc::UnboundedSender<TurnStatus>,
    hold_rx: tokio::sync::Mutex<mpsc::UnboundedReceiver<TurnStatus>>,
    set_model_result: AtomicBool,
    /// What the next adapter that is asked says its program lists.
    models: Mutex<Vec<ModelInfo>>,
    forks_fail: AtomicBool,
    /// Why the next start fails.
    start_failure: Mutex<Option<String>>,
    /// The process dies while it takes the next steered message.
    steer_kills: AtomicBool,
    /// A steered message waits in the adapter for the end of the turn.
    steer_defers: AtomicBool,
    start_delay: Mutex<Duration>,
    stop_delay: Mutex<Duration>,
    session_ids: Mutex<VecDeque<String>>,
    specs: Mutex<Vec<SessionSpec>>,
    inputs: Mutex<Vec<UserInput>>,
    diagnostics: Mutex<String>,
    footprint: AtomicUsize,
}

impl ScriptShared {
    fn log(&self, call: String) {
        self.calls.lock().push(call);
    }
}

/// Makes `ScriptedAdapter`s that share one call log and one list of turn scripts.
pub struct ScriptedFactory {
    shared: Arc<ScriptShared>,
}

impl ScriptedFactory {
    pub fn new(caps: AdapterCaps) -> Arc<ScriptedFactory> {
        let (hold_tx, hold_rx) = mpsc::unbounded_channel();
        Arc::new(ScriptedFactory {
            shared: Arc::new(ScriptShared {
                caps: Mutex::new(caps),
                pid: Mutex::new(None),
                calls: Mutex::new(Vec::new()),
                turns: Mutex::new(VecDeque::new()),
                summaries: Mutex::default(),
                context: Mutex::default(),
                asides_wait: AtomicBool::new(false),
                last: Mutex::default(),
                hold_tx,
                hold_rx: tokio::sync::Mutex::new(hold_rx),
                set_model_result: AtomicBool::new(true),
                models: Mutex::default(),
                forks_fail: AtomicBool::new(false),
                start_failure: Mutex::default(),
                steer_kills: AtomicBool::new(false),
                steer_defers: AtomicBool::new(false),
                start_delay: Mutex::new(Duration::ZERO),
                stop_delay: Mutex::new(Duration::ZERO),
                session_ids: Mutex::new(VecDeque::new()),
                specs: Mutex::new(Vec::new()),
                inputs: Mutex::default(),
                diagnostics: Mutex::new(String::new()),
                footprint: AtomicUsize::new(0),
            }),
        })
    }

    /// The script of the next turn (a turn without one completes at once).
    pub fn push_turn(&self, steps: Vec<ScriptStep>) {
        self.shared.turns.lock().push_back(steps);
    }

    /// The next `compact` is taken and does this; one without steps is refused.
    pub fn push_summary(&self, steps: Vec<ScriptStep>) {
        self.shared.summaries.lock().push_back(steps);
    }

    /// The next `take_context` answers this.
    pub fn tell_context(&self, context: Option<ContextUse>) {
        *self.shared.context.lock() = Some(context);
    }

    /// Whether side questions stay without an answer until somebody stops them.
    pub fn hold_asides(&self, on: bool) {
        self.shared.asides_wait.store(on, Ordering::Relaxed);
    }

    /// The session that started last tells this, outside of any script.
    pub fn emit(&self, event: ThreadEvent) {
        let (thread, sink) = self.shared.last.lock().clone().expect("a session");
        sink.emit(&thread, event);
    }

    /// Whether every turn of [`Self::push_turn`] has begun. Sessions take them in the order they come, so a test with more
    /// than one thread waits for it before the next message.
    pub fn turns_taken(&self) -> bool {
        self.shared.turns.lock().is_empty()
    }

    /// Ends the turn waiting in `Hold` (or the next one to reach it) with `status`.
    pub fn release_hold(&self, status: TurnStatus) {
        let _ = self.shared.hold_tx.send(status);
    }

    /// What `set_model` answers (`false`: the model needs a restart with resume).
    pub fn set_model_result(&self, ok: bool) {
        self.shared.set_model_result.store(ok, Ordering::Relaxed);
    }

    /// The program tells these models once.
    pub fn tell_models(&self, models: Vec<ModelInfo>) {
        *self.shared.models.lock() = models;
    }

    /// The next start fails, because of `why`.
    pub fn fail_start(&self, why: &str) {
        *self.shared.start_failure.lock() = Some(why.to_string());
    }

    /// Every start that forks a session fails.
    pub fn fail_forks(&self) {
        self.shared.forks_fail.store(true, Ordering::Relaxed);
    }

    /// The process dies while it takes the next steered message; it reports that like [`ScriptStep::DieOnSend`].
    pub fn die_on_steer(&self) {
        self.shared.steer_kills.store(true, Ordering::Relaxed);
    }

    /// Messages steered into a running turn stay with the adapter, which gives them back when the turn ends.
    pub fn defer_steers(&self) {
        self.shared.steer_defers.store(true, Ordering::Relaxed);
    }

    /// How long `start` takes.
    pub fn delay_start(&self, delay: Duration) {
        *self.shared.start_delay.lock() = delay;
    }

    /// The process that every session started from now on tells.
    pub fn set_pid(&self, pid: Option<u32>) {
        *self.shared.pid.lock() = pid;
    }

    /// How long every turn takes to end after an interrupt.
    pub fn delay_stop(&self, delay: Duration) {
        *self.shared.stop_delay.lock() = delay;
    }

    /// The provider session id of the next new or forked (not resumed) session; a random uuid otherwise.
    pub fn set_session_id(&self, id: &str) {
        self.shared.session_ids.lock().push_back(id.to_string());
    }

    /// What every adapter's `diagnostics()` answers.
    pub fn set_diagnostics(&self, text: &str) {
        *self.shared.diagnostics.lock() = text.to_string();
    }

    /// What every adapter's `footprint()` answers.
    pub fn set_footprint(&self, bytes: usize) {
        self.shared.footprint.store(bytes, Ordering::Relaxed);
    }

    pub fn set_caps(&self, caps: AdapterCaps) {
        *self.shared.caps.lock() = caps;
    }

    pub fn calls(&self) -> Vec<String> {
        self.shared.calls.lock().clone()
    }

    /// What every `send` got, in order.
    pub fn inputs(&self) -> Vec<UserInput> {
        self.shared.inputs.lock().clone()
    }

    /// The specs every `start` got, in order.
    pub fn specs(&self) -> Vec<SessionSpec> {
        self.shared.specs.lock().clone()
    }
}

impl AdapterFactory for ScriptedFactory {
    fn create(&self, _transport: AgentTransport, _ctx: &AdapterContext) -> Result<Box<dyn ProviderAdapter>, ChatError> {
        let (respond_tx, respond_rx) = mpsc::unbounded_channel();
        Ok(Box::new(ScriptedAdapter {
            shared: self.shared.clone(),
            thread: None,
            sink: None,
            task: None,
            dead: false,
            unsent: Vec::new(),
            respond_tx,
            respond_rx: Arc::new(tokio::sync::Mutex::new(respond_rx)),
        }))
    }
}

/// An adapter that plays the factory's turn scripts.
pub struct ScriptedAdapter {
    shared: Arc<ScriptShared>,
    thread: Option<ThreadId>,
    sink: Option<Arc<dyn EventSink>>,
    task: Option<JoinHandle<()>>,
    /// The process died on a send.
    dead: bool,
    /// See [`ScriptedFactory::defer_steers`].
    unsent: Vec<UserInput>,
    respond_tx: mpsc::UnboundedSender<(RequestId, ApprovalDecision)>,
    respond_rx: Arc<tokio::sync::Mutex<mpsc::UnboundedReceiver<(RequestId, ApprovalDecision)>>>,
}

impl ScriptedAdapter {
    fn abort(&mut self) {
        if let Some(task) = self.task.take() {
            task.abort();
        }
    }
}

fn turn_ended(status: TurnStatus) -> ThreadEvent {
    ThreadEvent::TurnEnded { turn_id: TurnId(String::new()), status, duration_ms: 0 }
}

async fn play(
    steps: Vec<ScriptStep>,
    thread: ThreadId,
    sink: Arc<dyn EventSink>,
    shared: Arc<ScriptShared>,
    respond_rx: Arc<tokio::sync::Mutex<mpsc::UnboundedReceiver<(RequestId, ApprovalDecision)>>>,
) {
    for step in steps {
        match step {
            ScriptStep::Emit(event) => sink.emit(&thread, event),
            ScriptStep::EmitWith(event, found) => sink.emit_with(&thread, event, found),
            ScriptStep::Approval(request) => {
                sink.emit(&thread, ThreadEvent::Approval { request });
                let _ = respond_rx.lock().await.recv().await;
            }
            ScriptStep::Hold => {
                let status = shared.hold_rx.lock().await.recv().await.unwrap_or(TurnStatus::Completed);
                sink.emit(&thread, turn_ended(status));
                return;
            }
            ScriptStep::Crash | ScriptStep::DieOnSend => {
                sink.emit(&thread, ThreadEvent::SessionEnded { reason: SessionEndReason::Crashed });
                return;
            }
            ScriptStep::EndTurn(status) => {
                sink.emit(&thread, turn_ended(status));
                return;
            }
        }
        tokio::task::yield_now().await;
    }
}

impl ProviderAdapter for ScriptedAdapter {
    fn caps(&self) -> AdapterCaps {
        *self.shared.caps.lock()
    }

    fn pid(&self) -> Option<u32> {
        *self.shared.pid.lock()
    }

    fn start(&mut self, spec: SessionSpec, events: Arc<dyn EventSink>) -> BoxFuture<'_, Result<SessionStarted, ChatError>> {
        Box::pin(async move {
            match &spec.resume {
                Some(id) if spec.fork => self.shared.log(format!("start:fork={id}")),
                Some(id) => self.shared.log(format!("start:resume={id}")),
                None => self.shared.log("start".into()),
            }
            let delay = *self.shared.start_delay.lock();
            if !delay.is_zero() {
                tokio::time::sleep(delay).await;
            }
            if let Some(why) = self.shared.start_failure.lock().take() {
                return Err(ChatError::new(crate::adapter::ChatErrorCode::Failed, why));
            }
            if spec.fork && self.shared.forks_fail.load(Ordering::Relaxed) {
                return Err(ChatError::new(crate::adapter::ChatErrorCode::Failed, "no such session"));
            }
            let provider_session_id = match &spec.resume {
                Some(id) if !spec.fork => id.clone(),
                _ => self.shared.session_ids.lock().pop_front().unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
            };
            self.thread = Some(spec.thread.clone());
            *self.shared.last.lock() = Some((spec.thread.clone(), events.clone()));
            self.sink = Some(events);
            let model = spec.model.clone();
            self.shared.specs.lock().push(spec);
            Ok(SessionStarted { provider_session_id, model, caps: self.caps() })
        })
    }

    fn send(&mut self, input: UserInput, mode: SendMode) -> BoxFuture<'_, Result<(), ChatError>> {
        Box::pin(async move {
            let mode_name = match mode {
                SendMode::Queue => "queue",
                SendMode::Steer => "steer",
            };
            self.shared.log(format!("send:{mode_name}:{}", input.text));
            self.shared.inputs.lock().push(input.clone());
            let died = || Err(ChatError::new(crate::adapter::ChatErrorCode::ProcessExited, "the process has ended"));
            if self.dead {
                return died();
            }
            let dies = mode == SendMode::Steer && self.shared.steer_kills.swap(false, Ordering::Relaxed);
            if !dies && mode == SendMode::Steer && self.task.as_ref().is_some_and(|t| !t.is_finished()) {
                if self.shared.steer_defers.load(Ordering::Relaxed) {
                    self.unsent.push(input);
                }
                return Ok(());
            }
            let steps = match dies {
                true => vec![ScriptStep::DieOnSend],
                false => {
                    let next = self.shared.turns.lock().pop_front();
                    next.unwrap_or_else(|| vec![ScriptStep::EndTurn(TurnStatus::Completed)])
                }
            };
            let (Some(thread), Some(sink)) = (self.thread.clone(), self.sink.clone()) else {
                return Err(ChatError::new(crate::adapter::ChatErrorCode::Failed, "not started"));
            };
            self.abort();
            if matches!(steps.first(), Some(ScriptStep::DieOnSend)) {
                self.dead = true;
                self.task = Some(tokio::spawn(async move {
                    tokio::time::sleep(DEATH_REPORT_DELAY).await;
                    sink.emit(&thread, ThreadEvent::SessionEnded { reason: SessionEndReason::Crashed });
                }));
                return died();
            }
            self.task = Some(tokio::spawn(play(steps, thread, sink, self.shared.clone(), self.respond_rx.clone())));
            Ok(())
        })
    }

    fn take_unsent(&mut self, _is_gone: bool) -> Vec<UserInput> {
        std::mem::take(&mut self.unsent)
    }

    fn unsent(&self) -> usize {
        self.unsent.len()
    }

    fn interrupt(&mut self) -> BoxFuture<'static, Result<(), ChatError>> {
        self.shared.log("interrupt".into());
        self.abort();
        let delay = *self.shared.stop_delay.lock();
        let (thread, sink) = (self.thread.clone(), self.sink.clone());
        Box::pin(async move {
            if !delay.is_zero() {
                tokio::time::sleep(delay).await;
            }
            if let (Some(thread), Some(sink)) = (thread, sink) {
                sink.emit(&thread, turn_ended(TurnStatus::Interrupted));
            }
            Ok(())
        })
    }

    fn respond(&mut self, _request: RequestId, decision: ApprovalDecision) -> BoxFuture<'_, Result<(), ChatError>> {
        Box::pin(async move {
            self.shared.log(format!("respond:{}", decision.option_id));
            let _ = self.respond_tx.send((_request, decision));
            Ok(())
        })
    }

    fn set_model(&mut self, choice: ModelChoice) -> BoxFuture<'_, Result<bool, ChatError>> {
        Box::pin(async move {
            let model = choice.model.as_deref().unwrap_or("default");
            let effort = choice.effort.map(|e| format!("/{e}")).unwrap_or_default();
            self.shared.log(format!("set_model:{model}{effort}"));
            Ok(self.shared.set_model_result.load(Ordering::Relaxed))
        })
    }

    fn take_models(&mut self) -> Vec<ModelInfo> {
        std::mem::take(&mut self.shared.models.lock())
    }

    fn compact(&mut self) -> BoxFuture<'_, Result<(), ChatError>> {
        self.shared.log("compact".into());
        let steps = self.shared.summaries.lock().pop_front();
        let started = self.thread.clone().zip(self.sink.clone());
        let taken = match (steps, started) {
            (Some(steps), Some((thread, sink))) => {
                self.abort();
                self.task = Some(tokio::spawn(play(steps, thread, sink, self.shared.clone(), self.respond_rx.clone())));
                Ok(())
            }
            _ => Err(ChatError::new(crate::adapter::ChatErrorCode::Failed, "no summary now")),
        };
        Box::pin(std::future::ready(taken))
    }

    fn take_context(&mut self) -> Option<Option<ContextUse>> {
        self.shared.context.lock().take()
    }

    /// Answers with the question and how many it had before it.
    fn ask_aside(&mut self, question: String, before: Vec<(String, String)>) -> BoxFuture<'static, Result<String, ChatError>> {
        self.shared.log(format!("aside:{question}"));
        let waits = self.shared.asides_wait.load(Ordering::Relaxed);
        Box::pin(async move {
            if waits {
                std::future::pending::<()>().await;
            }
            Ok(format!("{question} after {}", before.len()))
        })
    }

    fn stop_aside(&mut self) {
        self.shared.log("stop_aside".into());
    }

    fn stop(&mut self) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            self.shared.log("stop".into());
            self.abort();
        })
    }

    fn diagnostics(&self) -> String {
        self.shared.diagnostics.lock().clone()
    }

    fn footprint(&self) -> usize {
        self.shared.footprint.load(Ordering::Relaxed)
    }
}

impl Drop for ScriptedAdapter {
    fn drop(&mut self) {
        self.abort();
    }
}

pub fn pid(id: &str) -> ProviderId {
    ProviderId::new(id).expect("a known provider id")
}

pub fn input(text: &str) -> UserInput {
    UserInput { text: text.to_string(), attachments: Vec::<Attachment>::new() }
}

/// A text delta of the adapter-local item `local:<key>`.
pub fn text_delta_local(key: &str, text: &str) -> ThreadEvent {
    ThreadEvent::TextDelta { item_id: ItemId(format!("local:{key}")), text: text.to_string() }
}

/// A completed agent message of the adapter-local item `local:<key>` (turn id left for the actor).
pub fn agent_message_local(key: &str, text: &str) -> ThreadEvent {
    completed_local(key, ItemBody::AgentMessage { text: text.to_string(), media: Vec::new() })
}

/// A completed command of the adapter-local item `local:<key>` that wrote `output_tail`.
pub fn command_completed_local(key: &str, output_tail: &str) -> ThreadEvent {
    let body = ItemBody::Command {
        command: "ls".into(),
        cwd: "/work".into(),
        exit_code: Some(0),
        output_tail: output_tail.to_string(),
        duration_ms: Some(1),
        is_error: false,
        media: Vec::new(),
    };
    completed_local(key, body)
}

pub(crate) fn completed_local(key: &str, body: ItemBody) -> ThreadEvent {
    let id = ItemId(format!("local:{key}"));
    ThreadEvent::ItemCompleted { item: ChatItem { id, turn_id: TurnId(String::new()), started_at: 0, ended_at: Some(0), body } }
}

/// A command approval with `allow` (once) and `deny` options, under the adapter's own id `adapter-1`.
pub fn command_request() -> ApprovalRequest {
    ApprovalRequest {
        request_id: RequestId("adapter-1".into()),
        kind: ApprovalKind::Command,
        summary: "run ls".into(),
        details: serde_json::json!({ "command": "ls", "cwd": "/work" }),
        options: vec![
            ApprovalOption {
                id: "allow".into(),
                label: "Zezwól raz".into(),
                kind: OptionKind::AllowOnce,
                label_params: Default::default(),
            },
            ApprovalOption {
                id: "deny".into(), label: "Odmów".into(), kind: OptionKind::Deny, label_params: Default::default()
            },
        ],
        questions: None,
        app: None,
    }
}

/// A recording of a provider (`test/fixtures/<folder>/<version or provider>/<name>.jsonl`, the format of
/// `scripts/spike-lib.mjs`) with its golden `<name>.events.json` next to it.
pub struct Fixture {
    pub path: PathBuf,
    text: String,
}

/// Every recording of `folder`, sorted by path.
pub fn fixtures(folder: &str) -> Vec<Fixture> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../test/fixtures").join(folder);
    let entries = |dir: &Path| -> Vec<PathBuf> { std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().path()).collect() };
    let mut files: Vec<PathBuf> = entries(&root).iter().filter(|p| p.is_dir()).flat_map(|p| entries(p)).collect();
    files.retain(|p| p.extension().is_some_and(|e| e == "jsonl"));
    files.sort();
    assert!(!files.is_empty(), "no fixtures in {}", root.display());
    files.into_iter().map(|path| Fixture { text: std::fs::read_to_string(&path).unwrap(), path }).collect()
}

impl Fixture {
    pub fn name(&self) -> String {
        self.path.display().to_string()
    }

    /// The provider's messages, in order.
    pub fn received(&self) -> impl Iterator<Item = serde_json::Value> + '_ {
        let lines = self.text.lines().filter(|l| !l.trim().is_empty()).map(|l| serde_json::from_str(l).unwrap());
        lines.filter(|l: &serde_json::Value| l["dir"] == "recv").map(|mut l| l["msg"].take())
    }

    /// The method and params of the provider's notifications and requests.
    pub fn server_messages(&self) -> impl Iterator<Item = (String, serde_json::Value)> + '_ {
        self.received().filter_map(|m| Some((m["method"].as_str()?.to_string(), m["params"].clone())))
    }

    /// Compares `events` with the golden, or writes it with `UNIMUX_BLESS=1`. The times of items come from the clock, so
    /// they read as 0.
    pub fn assert_or_bless(&self, events: &[ThreadEvent]) {
        let mut actual = serde_json::to_value(events).unwrap();
        for event in actual.as_array_mut().unwrap() {
            for key in ["startedAt", "endedAt", "durationMs"] {
                if let Some(time) = event.pointer_mut(&format!("/item/{key}")).filter(|t| t.is_number()) {
                    *time = 0.into();
                }
            }
        }
        let golden = self.path.with_extension("events.json");
        if std::env::var("UNIMUX_BLESS").is_ok_and(|v| v == "1") {
            std::fs::write(&golden, format!("{}\n", serde_json::to_string_pretty(&actual).unwrap())).unwrap();
            return;
        }
        let text = std::fs::read_to_string(&golden).unwrap_or_else(|e| panic!("{}: {e} (UNIMUX_BLESS=1)", golden.display()));
        let expected: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(actual, expected, "{}", self.name());
    }
}

#[cfg(test)]
pub use harness::*;

#[cfg(test)]
mod harness {
    use std::sync::Arc;
    use std::time::Duration;

    use parking_lot::Mutex;

    use super::{FakeDeps, ScriptStep, ScriptedFactory, command_request, input};
    use crate::adapter::{AdapterCaps, SendMode};
    use crate::event::ThreadEvent;
    use crate::ids::{RequestId, ThreadId};
    use crate::service::ChatService;
    use crate::settings::AgentModeSettings;
    use crate::thread::{ChatThread, ChatWireBatch, StartThreadRequest};
    use crate::wire::WireSink;

    /// Records every batch posted to it.
    #[derive(Default)]
    pub struct Rec(Mutex<Vec<ChatWireBatch>>);

    impl WireSink for Rec {
        fn post(&self, batch: &ChatWireBatch) {
            self.0.lock().push(batch.clone());
        }
    }

    /// A service on a scratch data dir with a scripted factory and the window `main` attached.
    pub struct Harness {
        pub svc: Arc<ChatService>,
        pub factory: Arc<ScriptedFactory>,
        pub deps: Arc<FakeDeps>,
        pub rec: Arc<Rec>,
        pub dir: tempfile::TempDir,
    }

    pub fn harness(caps: AdapterCaps) -> Harness {
        harness_deps(FakeDeps::default(), caps)
    }

    pub fn harness_with(change: impl FnOnce(&mut AgentModeSettings), caps: AdapterCaps) -> Harness {
        harness_deps(FakeDeps::default().with_settings(change), caps)
    }

    pub fn harness_deps(deps: FakeDeps, caps: AdapterCaps) -> Harness {
        let dir = tempfile::tempdir().unwrap();
        let deps = Arc::new(deps.with_project_root("p1", dir.path().join("p1")));
        let factory = ScriptedFactory::new(caps);
        let svc = ChatService::with_factory(deps.clone(), dir.path().to_path_buf(), factory.clone());
        let rec = Arc::new(Rec::default());
        svc.attach_window("main", rec.clone());
        Harness { svc, factory, deps, rec, dir }
    }

    impl Harness {
        /// A new Claude thread of project `p1`, shown in `main`.
        pub async fn started_thread(&self) -> ChatThread {
            let req = StartThreadRequest { project_id: "p1".into(), provider: Some(super::pid("claude")), ..Default::default() };
            let t = self.svc.start(req).await.unwrap();
            self.svc.set_visible("main", Some(t.id.clone()));
            t
        }

        /// A thread whose session `session_id` finished one turn and stays live.
        pub async fn thread_after_one_turn(&self, session_id: &str) -> ChatThread {
            self.factory.set_session_id(session_id);
            let t = self.started_thread().await;
            self.svc.send(&t.id, input("first"), SendMode::Queue).await.unwrap();
            self.settle().await;
            self.thread(&t.id)
        }

        /// A thread whose turn waits for the answer to an approval request.
        pub async fn thread_waiting_for_approval(&self) -> ChatThread {
            self.factory.push_turn(vec![
                ScriptStep::Approval(command_request()),
                ScriptStep::EndTurn(crate::event::TurnStatus::Completed),
            ]);
            let t = self.started_thread().await;
            self.svc.send(&t.id, input("wait"), SendMode::Queue).await.unwrap();
            self.settle().await;
            self.thread(&t.id)
        }

        pub fn thread(&self, id: &ThreadId) -> ChatThread {
            self.svc
                .list(&crate::thread::ThreadFilter { include_archived: true, ..Default::default() })
                .into_iter()
                .find(|t| &t.id == id)
                .expect("the thread exists")
        }

        /// Lets the actors, the scripted turns and the wire run.
        pub async fn settle(&self) {
            self.settle_for(Duration::from_millis(100)).await;
        }

        /// Waits for `ready`, at most 20 s: what reads files off the runtime takes its time on a busy machine.
        pub async fn until(&self, ready: impl Fn(&Self) -> bool) {
            let end = std::time::Instant::now() + Duration::from_secs(20);
            while !ready(self) && std::time::Instant::now() < end {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            self.settle().await;
        }

        pub async fn settle_for(&self, d: Duration) {
            tokio::time::sleep(d).await;
            // Files are read off the runtime: a few turns through the same threads take as long as the machine is busy.
            for _ in 0..8 {
                let _ = tokio::task::spawn_blocking(|| std::fs::read_dir(std::env::temp_dir()).is_ok()).await;
                for _ in 0..10 {
                    tokio::task::yield_now().await;
                }
            }
        }

        /// Every event the window `main` received for `thread`.
        pub fn events(&self, thread: &ThreadId) -> Vec<ThreadEvent> {
            self.rec
                .0
                .lock()
                .iter()
                .flat_map(|b| b.threads.iter())
                .filter(|w| &w.thread_id == thread)
                .flat_map(|w| w.events.iter().cloned())
                .collect()
        }

        /// The distinct item ids of `thread`'s events in the order they first appeared.
        pub fn item_ids(&self, thread: &ThreadId) -> Vec<String> {
            let mut ids: Vec<String> = Vec::new();
            for event in self.events(thread) {
                let id = match &event {
                    ThreadEvent::UserMessage { item_id, .. }
                    | ThreadEvent::TextDelta { item_id, .. }
                    | ThreadEvent::ReasoningDelta { item_id, .. }
                    | ThreadEvent::ItemDelta { item_id, .. } => item_id.0.clone(),
                    ThreadEvent::ItemStarted { item } | ThreadEvent::ItemCompleted { item } => item.id.0.clone(),
                    _ => continue,
                };
                if !ids.contains(&id) {
                    ids.push(id);
                }
            }
            ids
        }

        pub fn calls(&self) -> Vec<String> {
            self.factory.calls()
        }

        /// The id of the newest approval request `thread` showed.
        pub fn pending_request(&self, thread: &ThreadId) -> RequestId {
            self.events(thread)
                .iter()
                .rev()
                .find_map(|e| match e {
                    ThreadEvent::Approval { request } => Some(request.request_id.clone()),
                    _ => None,
                })
                .expect("an approval request")
        }
    }
}
