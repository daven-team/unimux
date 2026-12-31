//! 1.3.0 (plan 05, AG-1.10): the chat service of Agent mode in the app. [`ensure_chat`] makes `unimux_chat::ChatService` on
//! first use (the callers check the `agentMode` switch first: while it is off no service, actor, timer or process exists)
//! with [`AppChatDeps`]: binaries, versions and environments from the provider service, settings and projects from the
//! state, MCP tokens from the app's MCP server, worktrees from the git engine and the session owners the cells share.
//!
//! [`register_acp_sign_in`] lets the providers page sign in to the agents that only do it through ACP.
//!
//! [`account_changed`] is what the accounts call after a swap of the main account; the quit stops the sessions through a
//! wind-down step.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Weak};
use std::time::Duration;

use futures::FutureExt;
use futures::future::BoxFuture;
use serde_json::Value;
use tokio::runtime::{Handle, RuntimeFlavor};
use unimux_accounts::codex::{codex_identity_key, parse_codex_auth};
use unimux_accounts::identity::{identity_key, read_live_claude_identity};
use unimux_agents::hooks::fallback::claude_settings_files;
use unimux_agents::launch::user_mcp::to_grant_json;
use unimux_chat::acp::signin;
use unimux_chat::claude::approval::not_running;
use unimux_chat::claude::session::config_home;
use unimux_chat::{
    AccountWindows, AgentLaunchSpec, AgentModeSettings, AutomationOrigin, ChatDeps, ChatService, ChatThread, Doing, FolderTrust,
    McpGrant, ModelInfo, ModelsOf, Refusal, SavedModels, SessionClaims, TRUST_FILE, ThreadId, ThreadObserver, TrustPlaces,
    TurnEnd, WorktreeChosen, WorktreeRef, WorktreeRemoval,
};
use unimux_core::features::FeatureId;
use unimux_core::i18n::translate;
use unimux_core::usage::{UsageObservation, UsageSink};
use unimux_git::Worktree;
use unimux_mcp::approval::{ApprovalBridge, thread_key};
use unimux_mcp::catalog::{McpClientKind, TokenPurpose};
use unimux_mcp::unasked::{OwnCall, Pass};
use unimux_providers::blocklist::BlockEntry;
use unimux_providers::{AgentTransport, ProviderDescriptor, ProviderId};

use crate::app_layer::{self, Facts};
use crate::cells::ownership::SessionOwnership;
use crate::chat_attention::wire_chat_attention;
use crate::chat_usage::{self, ChatUsageSink, EarlyUsage};
use crate::context::AppContext;
use crate::hooks::PLATFORM;
use crate::ledger_wiring::cli_homes;
use crate::lifecycle::wind_down::phase;
use crate::mcp_app::{AppBridge, own_question, vouch};
use crate::providers::signin::AcpSignIn;
use crate::providers::{ProviderService, own_descriptors, set_env};

/// At the quit a working turn gets this long to end.
const SHUTDOWN_GRACE: Duration = Duration::from_secs(2);
/// The budget of the quit's chat step: the grace, then the stop of the sessions and the last writes.
const SHUTDOWN_BUDGET: Duration = Duration::from_secs(3);

/// Tells a fake provider which provider it stands in for.
const FAKE_PROVIDER_ENV: &str = "UNIMUX_FAKE_PROVIDER";
/// What a fake provider reads besides its id, passed on from the app's environment.
const FAKE_ENV: [&str; 3] = ["UNIMUX_FAKE_SCENARIO", "UNIMUX_FAKE_SCENARIO_FILE", "UNIMUX_FAKE_LOG"];

/// The chat service of this run, made on the first call. The caller checks `ctx.features.on(FeatureId::AgentMode)` first.
/// Reads the thread index and tidies the chat folder, so not on the main thread.
pub fn ensure_chat(ctx: &Arc<AppContext>) -> Arc<ChatService> {
    ensure_made(ctx, || ChatService::new(Arc::new(AppChatDeps::new(ctx)), ctx.data_dir.clone()))
}

fn ensure_made(ctx: &Arc<AppContext>, make: impl FnOnce() -> Arc<ChatService>) -> Arc<ChatService> {
    let mut is_new = false;
    let mut left = None;
    let chat = ctx
        .chat
        .get_or_init(|| {
            is_new = true;
            let chat = make();
            crate::orchestration::conductor::Conductor::install(ctx, &chat);
            chat.observe(crate::routines::RunObserver::new(ctx));
            chat.observe(crate::mcp_app::pause::TurnObserver::new(ctx));
            chat.observe(Arc::new(DeskSigns(ctx.desk.clone())));
            if let Some(attended) = crate::attended::of(ctx) {
                attended.follow_chats(&chat);
            }
            left = Some(crate::removal::hold_left(ctx, &chat));
            chat.startup_sweep();
            crate::saved_data::tell_threads(ctx, chat.index_damage());
            register_shutdown(ctx, &chat);
            crate::commands::chat::connect(ctx, &chat);
            if let Some(os) = ctx.os.get() {
                wire_chat_attention(&chat, &os.taskbar);
            }
            // A chat the user has in front of them asks for nobody on the desktop.
            let desk = ctx.desk.clone();
            chat.on_watched(Arc::new(move |_| desk.app_changed()));
            chat
        })
        .clone();
    // Closes what the last run left open, and starts nobody: the service is also made by a window that only looks. The
    // conductor hears only of changes, and its tasks are changed through `ctx.chat`, which is set only now.
    if let Some(conductor) = ctx.conductor.get().filter(|_| is_new).cloned() {
        tokio::spawn(async move { conductor.tasks_changed().await });
    }
    if let Some(left) = left {
        crate::removal::finish_left(ctx, &chat, left);
    }
    if is_new {
        follow_agent_prefs(ctx, &chat);
        crate::orchestration::talk::install(ctx, &chat);
        // Its chats of the last run are there now, and nothing about them changes.
        ctx.desk.app_changed();
    }
    chat
}

/// The signs on the desktop say what an agent does. A step of a turn changes nothing else about its chat, so no event tells of it.
/// The desktop looks at most every 100 ms, and the island holds every sign for a moment.
struct DeskSigns(Arc<crate::desk::DeskService>);

impl ThreadObserver for DeskSigns {
    fn turn_ended(&self, _: &TurnEnd) {}
    fn doing_changed(&self, _: &ThreadId, _: Option<Doing>) {
        self.0.app_changed();
    }
}

/// What the user takes back for an agent ends at once, and not only when its time comes.
fn follow_agent_prefs(ctx: &AppContext, chat: &Arc<ChatService>) {
    fn prefs(state: &Value) -> Option<&Value> {
        state.pointer("/settings/agentMode/agents")
    }
    let weak = Arc::downgrade(chat);
    ctx.state.on_change(move |change| {
        if let Some(chat) = weak.upgrade().filter(|_| prefs(change.previous) != prefs(&change.snapshot.state)) {
            chat.agent_prefs_changed();
        }
    });
}

/// The quit's chat step.
fn register_shutdown(ctx: &AppContext, chat: &Arc<ChatService>) {
    let chat = chat.clone();
    ctx.lifecycle.wind_down.register(phase::STOP_SERVICES, "chat shutdown", SHUTDOWN_BUDGET, move || async move {
        chat.shutdown(SHUTDOWN_GRACE).await;
    });
}

/// The chat service when something already made it.
pub fn chat_if_running(ctx: &AppContext) -> Option<Arc<ChatService>> {
    ctx.chat.get().cloned()
}

/// The folders in which Agent mode may start agents. Reads files, so not on the main thread.
pub fn folder_trust(ctx: &AppContext) -> Arc<FolderTrust> {
    let open = || {
        let home = if cfg!(test) { ctx.data_dir.join("test-home") } else { unimux_core::home::home_dir() };
        let of_env = |provider| if cfg!(test) { None } else { account_home_in(provider, &process_env) };
        let places = TrustPlaces {
            claude_json: of_env("claude").unwrap_or_else(|| home.clone()).join(".claude.json"),
            codex_config: of_env("codex").unwrap_or_else(|| home.join(".codex")).join("config.toml"),
            home,
        };
        Arc::new(FolderTrust::open(ctx.data_dir.join(TRUST_FILE), places))
    };
    ctx.folder_trust.get_or_init(open).clone()
}

/// The main account of `provider` changed: its live sessions go on with the new one. Nothing without a running service.
pub fn account_changed(ctx: &AppContext, provider: &str) {
    if let (Some(chat), Some(provider)) = (chat_if_running(ctx), ProviderId::new(provider)) {
        chat.account_changed(&provider);
    }
}

/// Gives the provider service its ACP sign-in; the caller checks the `agentMode` switch first.
pub fn register_acp_sign_in(ctx: &Arc<AppContext>) {
    ProviderService::get(ctx).set_acp_sign_in(Arc::new(AcpSignInHook { ctx: Arc::downgrade(ctx) }));
}

/// Signs in through an agent process of its own: the chat service is not needed (and not made) for it.
struct AcpSignInHook {
    ctx: Weak<AppContext>,
}

impl AcpSignIn for AcpSignInHook {
    fn authenticate(
        &self,
        provider: &ProviderId,
        method_id: &str,
        on_phase: Box<dyn Fn(&str) + Send + Sync>,
    ) -> BoxFuture<'static, Result<(), String>> {
        let (ctx, provider, method) = (self.ctx.clone(), provider.clone(), method_id.to_string());
        async move {
            let ctx = ctx.upgrade().ok_or("the app is closing")?;
            let (deps, cwd) = (AppChatDeps::new(&ctx), ctx.data_dir.clone());
            drop(ctx);
            let waiting = move || on_phase("browserOpened");
            signin::authenticate(&deps, &provider, &cwd, &method, waiting).await.map_err(|e| e.message)
        }
        .boxed()
    }

    fn check(&self, provider: &ProviderId) -> BoxFuture<'static, Option<bool>> {
        let (ctx, provider) = (self.ctx.clone(), provider.clone());
        async move {
            let ctx = ctx.upgrade()?;
            let (deps, cwd) = (AppChatDeps::new(&ctx), ctx.data_dir.clone());
            drop(ctx);
            signin::is_signed_in(&deps, &provider, &cwd).await
        }
        .boxed()
    }
}

/// The program `name` in the folder of `cli`, the CLI the detector found (Mistral installs `vibe-acp` next to `vibe`), or
/// in the folder its link points to.
fn agent_binary(cli: &Path, name: &str) -> Option<PathBuf> {
    let beside = |cli: &Path| {
        let file = cli.with_file_name(match cli.extension() {
            Some(ext) => format!("{name}.{}", ext.to_string_lossy()),
            None => name.to_string(),
        });
        file.is_file().then_some(file)
    };
    beside(cli).or_else(|| beside(&std::fs::read_link(cli).map(|to| cli.with_file_name(to)).ok()?))
}

/// The fake provider binary in `dir` (`MC_FAKE_PROVIDERS`) that speaks `transport`.
pub fn fake_binary(dir: &Path, provider: &str, transport: AgentTransport) -> PathBuf {
    let name = match (provider, transport) {
        ("claude", _) | (_, AgentTransport::ClaudeStreamJson) => "fake-claude",
        ("codex", _) | (_, AgentTransport::CodexAppServer) => "fake-codex-app-server",
        (_, AgentTransport::Acp) => "fake-acp",
        (_, AgentTransport::PiRpc) => "fake-pi",
    };
    dir.join(format!("{name}{}", std::env::consts::EXE_SUFFIX))
}

/// What a fake provider gets on top of its environment; `app_env` reads the app's own.
fn add_fake_env(env: &mut Vec<(String, String)>, provider: &str, app_env: &dyn Fn(&str) -> Option<String>) {
    set_env(env, FAKE_PROVIDER_ENV.to_string(), provider.to_string());
    for name in FAKE_ENV {
        if let Some(value) = app_env(name) {
            set_env(env, name.to_string(), value);
        }
    }
}

/// The CLI home of the live login when the app's environment names one (else the CLI uses its own default).
fn account_home_in(provider: &str, app_env: &dyn Fn(&str) -> Option<String>) -> Option<PathBuf> {
    let var = match provider {
        "claude" => "CLAUDE_CONFIG_DIR",
        "codex" => "CODEX_HOME",
        _ => return None,
    };
    app_env(var).map(|v| v.trim().to_string()).filter(|v| !v.is_empty()).map(PathBuf::from)
}

/// The blocklist with OpenCode's entries repeated for every endpoint of the settings: an endpoint runs OpenCode, and the chat
/// service looks a version up under the thread's own provider id.
fn with_endpoint_blocks(mut entries: Vec<BlockEntry>, state: &Value) -> Vec<BlockEntry> {
    let opencode: Vec<BlockEntry> = entries.iter().filter(|e| e.provider == "opencode").cloned().collect();
    if !opencode.is_empty() {
        for endpoint in own_descriptors(state).into_iter().filter(|d| d.id.starts_with("endpoint-")) {
            entries.extend(opencode.iter().map(|e| BlockEntry { provider: endpoint.id.clone(), ..e.clone() }));
        }
    }
    entries
}

/// Whom the MCP token of `thread` is issued to.
fn token_purpose(thread: &ThreadId, automation: Option<&AutomationOrigin>) -> TokenPurpose {
    match automation {
        Some(AutomationOrigin::Routine { routine_id, run_id }) => {
            TokenPurpose::Routine { routine_id: routine_id.clone(), run_id: run_id.clone() }
        }
        Some(AutomationOrigin::Workflow { run_id, step_id }) => {
            TokenPurpose::WorkflowStep { run_id: run_id.clone(), step_id: step_id.clone() }
        }
        Some(AutomationOrigin::Conductor { .. }) | None => TokenPurpose::Thread { thread_id: thread.0.clone() },
    }
}

fn process_env(name: &str) -> Option<String> {
    std::env::var(name).ok()
}

/// Runs work that may block (the OS key store behind the provider secrets, agent files) without holding up the async runtime.
pub(crate) fn blocking<T>(f: impl FnOnce() -> T) -> T {
    match Handle::try_current() {
        Ok(rt) if rt.runtime_flavor() == RuntimeFlavor::MultiThread => tokio::task::block_in_place(f),
        _ => f(),
    }
}

/// The `approval` MCP tool's way to the chat service. Holds the context weakly: the MCP server is a static.
pub struct ChatApprovalBridge {
    ctx: Weak<AppContext>,
    /// Knows which calls of the app tools ask themselves.
    tools: Weak<AppBridge>,
}

impl ChatApprovalBridge {
    pub fn new(ctx: &Arc<AppContext>, tools: &Arc<AppBridge>) -> Arc<ChatApprovalBridge> {
        Arc::new(ChatApprovalBridge { ctx: Arc::downgrade(ctx), tools: Arc::downgrade(tools) })
    }

    /// The running chat service; none is made for a call.
    fn chat(&self) -> Option<Arc<ChatService>> {
        let ctx = self.ctx.upgrade()?;
        ctx.features.on(FeatureId::AgentMode).then(|| chat_if_running(&ctx))?
    }
}

impl ApprovalBridge for ChatApprovalBridge {
    fn listed_for(&self, thread_id: &str) -> bool {
        self.chat().is_some_and(|chat| chat.uses_approval_tool(&ThreadId(thread_id.to_string())))
    }

    fn request(&self, thread_id: &str, input: Value) -> BoxFuture<'static, Value> {
        match self.chat() {
            Some(chat) => chat.approval_from_tool(&ThreadId(thread_id.to_string()), input),
            None => async { not_running() }.boxed(),
        }
    }

    fn vouches(&self, thread_id: &str, call: OwnCall) -> BoxFuture<'static, bool> {
        let thread = self.chat().and_then(|chat| chat.thread(&ThreadId(thread_id.to_string())));
        let (Some(ctx), Some(thread), tools) = (self.ctx.upgrade(), thread, self.tools.upgrade()) else {
            return async { false }.boxed();
        };
        async move {
            let (id, own) = (thread.id.0.clone(), call.clone());
            // It reads the agent files.
            let vouched = tokio::task::spawn_blocking(move || vouch::vouches(&ctx, &thread, &own)).await.unwrap_or(false);
            if !matches!(call.pass, Pass::AsksItself | Pass::MayAsk) {
                return vouched;
            }
            let Some(tools) = tools else { return false };
            if vouched && own_question::is_free(&tools, &id, &call).await {
                return true;
            }
            let asks = vouched && own_question::is_sure(&tools, &id, call.clone()).await;
            let promised = asks && tools.promise_question(&id, &call);
            if !promised {
                tools.forget_late_promises(&id, &call);
            }
            promised
        }
        .boxed()
    }
}

/// What the chat service needs from the app. Holds the context weakly: the context owns the service.
pub struct AppChatDeps {
    ctx: Weak<AppContext>,
    ownership: Arc<SessionOwnership>,
    early_usage: Arc<EarlyUsage>,
}

/// The ledger as the sink of the chat service, once it runs.
fn running_ledger(ctx: &AppContext) -> Option<Arc<dyn UsageSink>> {
    let ledger = ctx.ledger.get()?.clone();
    let chat = ctx.chat.get().map_or_else(Weak::new, Arc::downgrade);
    let (claude, codex) = cli_homes(ctx);
    let homes = Arc::new(move |provider: &str| match provider {
        "claude" => Some(claude.clone()),
        "codex" => Some(codex.clone()),
        _ => None,
    });
    Some(Arc::new(ChatUsageSink::new(ledger, chat, homes)))
}

impl AppChatDeps {
    pub fn new(ctx: &Arc<AppContext>) -> Self {
        let (gate, late) = (Arc::downgrade(ctx), Arc::downgrade(ctx));
        let started = move || -> BoxFuture<'static, ()> {
            gate.upgrade().map_or_else(|| Box::pin(async {}) as BoxFuture<'static, ()>, |ctx| Box::pin(ctx.ledger_started.wait()))
        };
        let early_usage = Arc::new(EarlyUsage::new(Box::new(started), Box::new(move || running_ledger(&*late.upgrade()?))));
        Self { ctx: Arc::downgrade(ctx), ownership: ctx.ownership.clone(), early_usage }
    }

    /// `read` on the state; None once the app context is gone.
    fn read_state<T>(&self, read: impl FnOnce(&Value) -> Option<T>) -> Option<T> {
        read(&self.ctx.upgrade()?.state.get())
    }

    fn env_of(
        &self,
        provider: &ProviderId,
        read: impl FnOnce(&ProviderService, &AppContext) -> Vec<(String, String)>,
    ) -> Vec<(String, String)> {
        let Some(ctx) = self.ctx.upgrade() else { return Vec::new() };
        let mut env = blocking(|| read(&ProviderService::get(&ctx), &ctx));
        if ctx.overrides.fake_providers.is_some() {
            add_fake_env(&mut env, provider.as_str(), &process_env);
        }
        env
    }

    fn read_settings<T>(&self, read: impl FnOnce(Option<&Value>) -> T) -> T {
        let ctx = self.ctx.upgrade();
        let state = ctx.map(|c| c.state.get());
        read(state.as_ref().and_then(|s| s.get("settings")))
    }
}

impl ChatDeps for AppChatDeps {
    fn provider_binary(&self, provider: &ProviderId) -> Option<PathBuf> {
        let ctx = self.ctx.upgrade()?;
        if let Some(dir) = &ctx.overrides.fake_providers {
            let transport = self.descriptor(provider)?.agent?.transport;
            return Some(fake_binary(dir, provider.as_str(), transport));
        }
        let cli = ProviderService::get(&ctx).binary_path(provider)?;
        match self.descriptor(provider).and_then(|d| d.agent_binary) {
            Some(name) => agent_binary(&cli, &name),
            None => Some(cli),
        }
    }

    fn program_vars(&self, provider: &ProviderId) -> BoxFuture<'static, Vec<(String, String)>> {
        match self.ctx.upgrade().filter(|ctx| ctx.overrides.fake_providers.is_none()) {
            Some(ctx) => ProviderService::get(&ctx).program_vars(provider),
            None => async { Vec::new() }.boxed(),
        }
    }

    fn program_unknown(&self, provider: &ProviderId) -> bool {
        let ctx = self.ctx.upgrade().filter(|ctx| ctx.overrides.fake_providers.is_none());
        ctx.is_some_and(|ctx| ProviderService::get(&ctx).program_unknown(provider))
    }

    fn program_only_in_a_cell(&self, provider: &ProviderId) -> bool {
        self.ctx.upgrade().is_some_and(|ctx| ProviderService::get(&ctx).program_only_in_a_cell(provider))
    }

    fn version_is_late(&self, provider: &ProviderId) -> bool {
        let ctx = self.ctx.upgrade().filter(|ctx| ctx.overrides.fake_providers.is_none());
        ctx.is_some_and(|ctx| ProviderService::get(&ctx).version_is_late(provider))
    }

    fn provider_version(&self, provider: &ProviderId) -> Option<String> {
        let ctx = self.ctx.upgrade()?;
        // The detected version is the installed CLI's; the fake that runs instead passes every version gate.
        if ctx.overrides.fake_providers.is_some() {
            return None;
        }
        ProviderService::get(&ctx).version(provider)
    }

    fn spawn_env(&self, provider: &ProviderId) -> Vec<(String, String)> {
        self.env_of(provider, |service, _| service.spawn_env(provider))
    }

    fn session_env(&self, provider: &ProviderId) -> Vec<(String, String)> {
        self.env_of(provider, |service, ctx| {
            let d = service.descriptor(provider.as_str());
            // A fake provider has no version to read.
            if let Some(d) = d.as_ref().filter(|_| ctx.overrides.fake_providers.is_none()) {
                service.tell_guess_of_thread(ctx, d);
            }
            service.spawn_env_telling(ctx, provider, None, d)
        })
    }

    fn extra_args(&self, provider: &ProviderId) -> Vec<String> {
        let Some(ctx) = self.ctx.upgrade() else { return Vec::new() };
        blocking(|| ProviderService::get(&ctx).extra_args(provider))
    }

    /// Never the folder of whoever runs the tests.
    fn claude_home(&self, env: &[(String, String)]) -> Option<PathBuf> {
        let ctx = self.ctx.upgrade()?;
        Some(if cfg!(test) { crate::catalog_wiring::home_dir(&ctx).join(".claude") } else { config_home(env) })
    }

    fn account_home(&self, provider: &ProviderId) -> Option<PathBuf> {
        account_home_in(provider.as_str(), &process_env)
    }

    /// A fresh token for the thread (its earlier one ends). The URL is empty while the MCP server does not listen.
    fn issue_mcp(&self, thread: &ThreadId, client: McpClientKind) -> McpGrant {
        self.issue_mcp_for(thread, client, None)
    }

    fn issue_mcp_for(&self, thread: &ThreadId, client: McpClientKind, automation: Option<&AutomationOrigin>) -> McpGrant {
        let (url, token) = match crate::commands::mcp::server() {
            Some(server) => {
                let token = server.issue_token_to(&thread_key(&thread.0), client, token_purpose(thread, automation));
                (server.url().unwrap_or_default(), token)
            }
            None => Default::default(),
        };
        McpGrant { url, token, servers: Vec::new() }
    }

    fn revoke_mcp(&self, thread: &ThreadId) {
        if let Some(server) = crate::commands::mcp::server() {
            server.revoke_cell(&thread_key(&thread.0));
        }
        if let Some(tools) = crate::commands::mcp::app_tools() {
            tools.forget_promises(&thread.0);
        }
        if let Some(attended) = self.ctx.upgrade().and_then(|ctx| crate::attended::of(&ctx)) {
            attended.chat_rests(&thread_key(&thread.0));
        }
    }

    fn mcp_servers_for(&self, project_id: &str, agent_ref: &str, client: McpClientKind) -> Vec<Value> {
        let Some(ctx) = self.ctx.upgrade() else { return Vec::new() };
        // The thread itself knows its provider, so it checks the names of the secrets (`user_mcp::split_taken`).
        to_grant_json(&blocking(|| {
            crate::mcp_servers::for_session(&ctx, Some(project_id), Some(agent_ref), None, client, &[], None)
        }))
    }

    /// The agent as the catalog has it, built-in ones included.
    fn agent_spec(&self, agent_ref: &str, project_id: &str) -> Option<AgentLaunchSpec> {
        let ctx = self.ctx.upgrade()?;
        blocking(|| crate::catalog_wiring::launch_spec(&ctx, agent_ref, project_id))
    }

    fn app_layer(&self, thread: &ChatThread, mcp: &McpGrant) -> Option<String> {
        let ctx = self.ctx.upgrade()?;
        let state = ctx.state.get();
        // Pi takes no MCP servers.
        let transport = self.descriptor(&thread.provider)?.agent?.transport;
        let has_tools = transport != AgentTransport::PiRpc && !mcp.url.is_empty();
        Some(app_layer::compose(&Facts {
            name: app_layer::name_of(thread),
            shown: crate::catalog_wiring::shown_name(&ctx, &thread.agent_ref),
            language: app_layer::language_of(&state),
            has_tools,
            is_run: app_layer::is_run(thread),
            // Claude waits for the answer to a tool of its own.
            asks_with_tool: transport != AgentTransport::ClaudeStreamJson,
        }))
    }

    /// The running ledger, or what keeps the usage until the startup starts it after the first paint: the service starts none.
    fn usage_sink(&self) -> Option<Arc<dyn UsageSink>> {
        let ctx = self.ctx.upgrade()?;
        if !ctx.features.on(FeatureId::UsageLedger) {
            return None;
        }
        // Open without a ledger: it could not start.
        let has_started = ctx.ledger_started.is_open();
        running_ledger(&ctx).or_else(|| (!has_started).then(|| self.early_usage.clone() as Arc<dyn UsageSink>))
    }

    fn estimate_cost(&self, o: &UsageObservation) -> Option<f64> {
        chat_usage::estimate_cost(o)
    }

    /// Who is signed in to Claude or Codex, as their own files say. The other programs do not tell.
    fn account_id(&self, provider: &ProviderId) -> Option<String> {
        let ctx = self.ctx.upgrade()?;
        let home = if cfg!(test) { ctx.data_dir.join("test-home") } else { unimux_core::home::home_dir() };
        let own = if cfg!(test) { None } else { account_home_in(provider.as_str(), &process_env) };
        match provider.as_str() {
            "claude" => {
                let own = own.map(|dir| dir.to_string_lossy().into_owned());
                identity_key(&read_live_claude_identity(own.as_deref(), &home).ok()??)
            }
            "codex" => {
                let file = own.unwrap_or_else(|| home.join(".codex")).join("auth.json");
                codex_identity_key(&parse_codex_auth(std::fs::read_to_string(file).ok().as_deref())?.identity)
            }
            _ => None,
        }
    }

    fn take_account(&self, thread: &ChatThread) -> BoxFuture<'static, Result<(), Refusal>> {
        let Some(ctx) = self.ctx.upgrade() else { return futures::future::ready(Ok(())).boxed() };
        // Without groups nothing waits here.
        if ctx.state.get().pointer("/settings/accountSwitch/groups").is_none() {
            return futures::future::ready(Ok(())).boxed();
        }
        crate::account_groups::start_thread(ctx, thread.clone()).boxed()
    }

    fn account_windows(&self, provider: &ProviderId) -> Option<AccountWindows> {
        let hub = crate::commands::accounts::usage::existing()?;
        crate::routines::deps::windows_of(&hub.usage.state(), provider.as_str())
    }

    fn saved_models(&self, provider: &ProviderId, account: &str) -> Option<SavedModels> {
        ProviderService::get(&self.ctx.upgrade()?).models().get(provider.as_str(), account)
    }

    fn save_models(&self, provider: &ProviderId, of: &ModelsOf, asked_at: Option<i64>, models: &[ModelInfo]) {
        if let Some(ctx) = self.ctx.upgrade() {
            ProviderService::get(&ctx).models().store(provider.as_str(), of, models, self.now_ms(), asked_at);
        }
    }

    fn user_settings(&self, provider: &ProviderId) -> Vec<PathBuf> {
        let Some(ctx) = self.ctx.upgrade().filter(|_| provider.as_str() == "claude") else { return Vec::new() };
        if cfg!(test) {
            return vec![ctx.data_dir.join("test-home").join(".claude").join("settings.json")];
        }
        let home = unimux_core::home::home_dir().to_string_lossy().into_owned();
        let names = ["CLAUDE_CONFIG_DIR", "ProgramFiles", "ProgramData"];
        let env: Vec<_> = names.into_iter().filter_map(|name| Some((name.to_string(), process_env(name)?))).collect();
        let mut files = claude_settings_files(PLATFORM, &home, &env, "");
        // The last two are those of a project.
        files.truncate(files.len().saturating_sub(2));
        files.into_iter().map(PathBuf::from).collect()
    }

    /// The list of an account that is known by its name is found again by it.
    fn forget_models(&self, provider: &ProviderId) {
        if self.account_id(provider).is_none()
            && let Some(ctx) = self.ctx.upgrade()
        {
            ProviderService::get(&ctx).models().forget(provider.as_str());
        }
    }

    fn session_ownership(&self) -> Arc<dyn SessionClaims> {
        self.ownership.clone()
    }

    fn settings(&self) -> AgentModeSettings {
        self.read_settings(|s| AgentModeSettings::from_json(s.and_then(|s| s.get("agentMode"))))
    }

    fn now_ms(&self) -> i64 {
        unimux_core::time::now_ms()
    }

    fn descriptor(&self, provider: &ProviderId) -> Option<ProviderDescriptor> {
        ProviderService::get(&self.ctx.upgrade()?).descriptor(provider.as_str())
    }

    fn blocklist(&self) -> Vec<BlockEntry> {
        let Some(ctx) = self.ctx.upgrade() else { return Vec::new() };
        with_endpoint_blocks(ProviderService::get(&ctx).blocklist(), &ctx.state.get())
    }

    fn project_root(&self, project_id: &str) -> Option<PathBuf> {
        self.read_state(|state| {
            let projects = state.get("projects")?.as_array()?;
            let project = projects.iter().find(|p| p.get("id").and_then(Value::as_str) == Some(project_id))?;
            project.get("path")?.as_str().filter(|p| !p.is_empty()).map(PathBuf::from)
        })
    }

    /// Nothing is trusted once the context is gone.
    fn folder_trust(&self) -> Arc<FolderTrust> {
        self.ctx.upgrade().map_or_else(
            || Arc::new(FolderTrust::open(PathBuf::new(), TrustPlaces::default())),
            |ctx| blocking(|| folder_trust(&ctx)),
        )
    }

    fn create_worktree(
        &self,
        root: &Path,
        name: &str,
        chosen: WorktreeChosen,
    ) -> BoxFuture<'static, Result<WorktreeRef, String>> {
        let (ctx, root, name) = (self.ctx.clone(), root.to_string_lossy().into_owned(), name.to_string());
        async move {
            let ctx = ctx.upgrade().ok_or("the app is closing")?;
            let of = |wt: &Worktree| WorktreeRef { path: wt.path.clone(), branch: wt.branch.clone() };
            let git = crate::commands::git::engine(&ctx);
            let worktree = git.create_chosen_worktree(&root, &name, |wt| chosen(&of(wt))).await?;
            Ok(of(&worktree))
        }
        .boxed()
    }

    fn remove_worktree(&self, root: &Path, wt: &WorktreeRef) -> BoxFuture<'static, Result<WorktreeRemoval, String>> {
        let (ctx, root, wt) = (self.ctx.clone(), root.to_string_lossy().into_owned(), wt.clone());
        async move {
            let ctx = ctx.upgrade().ok_or("the app is closing")?;
            crate::orchestration::worktrees::remove(&ctx, &root, wt, false).await
        }
        .boxed()
    }

    fn remove_unfinished_worktree(&self, root: &Path, wt: &WorktreeRef) -> BoxFuture<'static, Result<WorktreeRemoval, String>> {
        let (ctx, root, wt) = (self.ctx.clone(), root.to_string_lossy().into_owned(), wt.clone());
        async move {
            let ctx = ctx.upgrade().ok_or("the app is closing")?;
            crate::orchestration::worktrees::remove(&ctx, &root, wt, true).await
        }
        .boxed()
    }

    fn worktree_has_work(&self, root: &Path, wt: &WorktreeRef) -> BoxFuture<'static, bool> {
        let (ctx, root, wt) = (self.ctx.clone(), root.to_string_lossy().into_owned(), wt.clone());
        async move {
            let Some(ctx) = ctx.upgrade() else { return true };
            crate::orchestration::worktrees::has_work(&ctx, &root, wt).await
        }
        .boxed()
    }

    fn is_session_of_a_cell(&self, session_id: &str) -> bool {
        fn holds(value: &Value, text: &str) -> bool {
            match value {
                Value::String(s) => s == text,
                Value::Array(all) => all.iter().any(|v| holds(v, text)),
                Value::Object(all) => all.values().any(|v| holds(v, text)),
                _ => false,
            }
        }
        // Without the app nobody can say.
        self.ctx
            .upgrade()
            .is_none_or(|ctx| ctx.ownership.is_of_a_cell(session_id) || holds(&ctx.state.get()["projects"], session_id))
    }

    fn is_worktree_lost(&self, root: &Path, wt: &WorktreeRef) -> BoxFuture<'static, bool> {
        let (ctx, root, path) = (self.ctx.clone(), root.to_string_lossy().into_owned(), wt.path.clone());
        async move {
            let Some(ctx) = ctx.upgrade() else { return false };
            crate::commands::git::engine(&ctx).is_lost_worktree(&root, &path).await
        }
        .boxed()
    }

    fn resumes_by_itself(&self, agent_ref: &str) -> bool {
        self.read_settings(|s| s?.pointer("/agentMode/agents")?.get(agent_ref)?.get("onLimit").map(|then| then == "resume"))
            .unwrap_or(false)
    }

    /// The setting of the CLI cells' automatic "continue" (on unless turned off).
    fn auto_continue_after_login_change(&self) -> bool {
        self.read_settings(|s| s.and_then(|s| s.get("resumeAfterLoginChange")) != Some(&Value::Bool(false)))
    }

    fn tr(&self, key: &str, params: &[(&str, &str)]) -> String {
        let language = self.ctx.upgrade().map(|ctx| crate::lifecycle::language(&ctx));
        translate(language.as_deref().unwrap_or("en"), key, params)
    }
}

#[cfg(test)]
#[path = "chat_wiring_tests.rs"]
pub(crate) mod tests;
