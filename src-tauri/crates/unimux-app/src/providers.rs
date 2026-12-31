//! 1.3.0 providers on the app side: [`ProviderService`] is what the rest of the app asks about a provider (its descriptor,
//! environment, binary, version, secrets, models and the version blocklist). It also keeps the CLI detector's settings (which
//! providers may be probed, the binaries the user set, the user's own commands) in step with the state.
//!
//! - [`view`]: the rows of `providers:list`;
//! - [`diagnostics`]: the redacted text of `providers:diagnostics`;
//! - [`models`]: the last model lists the CLIs reported (`<data>/providers/models.json`);
//! - [`blocklist_store`], [`fetch`]: the online copy of the version blocklist;
//! - [`versions`]: the newest published versions (`<data>/providers/versions.json`);
//! - [`signin`]: sign-in and sign-out of a provider, and who is known to be signed in (`<data>/providers/signins.json`);
//! - [`updates`]: how a provider is updated, and the queue of "update all".

pub mod blocklist_store;
pub mod diagnostics;
pub mod fetch;
pub mod models;
pub mod signin;
pub mod updates;
pub mod versions;
pub mod view;

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::sync::{Arc, Weak};
use std::time::Duration;

use futures::FutureExt;
use futures::future::BoxFuture;
use parking_lot::Mutex;
use serde::Serialize;
use serde_json::{Value, json};
use unimux_agents::cli::detector::{FORM_TIMEOUT_MS, follows_version};
use unimux_agents::cli::status::{CliReason, CliState, CliStatus, CliStatusMap, InstallMethod, Os};
use unimux_agents::cli::{CLI_WAIT_MS, CliDetector, GetOptions};
use unimux_agents::install::manager::StartError;
use unimux_agents::install::{InstallKind, InstallManager, Started};
use unimux_chat::RestartWhy;
use unimux_core::features::FeatureId;
use unimux_core::i18n::translate;
use unimux_oscrypt::SafeStorage;
use unimux_providers::blocklist::{self, BlockEntry};
use unimux_providers::status::{AgentGate, ProviderStatusKind};
use unimux_providers::{ProviderDescriptor, ProviderId, SignInMethod, UpdatesBy, custom, flavor, registry};
use unimux_state::StateController;

use crate::cells::Cells;
use crate::commands::agents::install::install_manager;
use crate::context::AppContext;
use crate::vault::SecretVault;

use blocklist_store::BlocklistStore;
use models::ModelStore;
use signin::SignIns;
use updates::Updates;
use versions::{LatestVersion, VersionStore};
use view::ProviderView;

// ── the settings of one provider ─────────────────────────────────────────────

/// `settings.providers[id]` of the state (a plain object), if any.
pub fn prefs_of<'a>(state: &'a Value, id: &str) -> Option<&'a Value> {
    state.get("settings")?.get("providers")?.get(id).filter(|p| p.is_object())
}

/// The items of `settings.customProviders` or `settings.endpoints`.
fn own_items<'a>(state: &'a Value, list: &str) -> &'a [Value] {
    state.get("settings").and_then(|s| s.get(list)).and_then(Value::as_array).map_or(&[], Vec::as_slice)
}

/// The descriptors of the user's custom providers, then of the endpoints, in the order of the settings.
pub fn own_descriptors(state: &Value) -> Vec<ProviderDescriptor> {
    let customs = own_items(state, "customProviders").iter().filter_map(custom::descriptor_for_custom);
    customs.chain(own_items(state, "endpoints").iter().filter_map(custom::descriptor_for_endpoint)).collect()
}

/// The descriptor of a provider id: a registry row, a `custom-*` item of `settings.customProviders` or an `endpoint-*` item
/// of `settings.endpoints`. None when the id is in neither.
pub fn descriptor_of(state: &Value, id: &str) -> Option<ProviderDescriptor> {
    descriptor_for(state, id, None)
}

/// [`descriptor_of`] as it holds for the installed `version` of the program: OpenCode 1 takes other arguments and another
/// config than OpenCode 2. Whatever starts the program or asks for its newest version needs this one.
pub fn descriptor_for(state: &Value, id: &str, version: Option<&str>) -> Option<ProviderDescriptor> {
    if id == "opencode" {
        return custom::opencode_for(version);
    }
    if let Some(d) = registry().get(id) {
        return Some(d.clone());
    }
    let item = |list: &str| own_items(state, list).iter().find(|c| c.get("id").and_then(Value::as_str) == Some(id));
    if id.starts_with("custom-") {
        custom::descriptor_for_custom(item("customProviders")?)
    } else if id.starts_with("endpoint-") {
        custom::descriptor_for_endpoint_on(item("endpoints")?, version)
    } else {
        None
    }
}

/// The descriptor of a provider the user may install: Claude and Codex always, the others only while the `providers` feature
/// is on and they are enabled.
pub fn installable(state: &Value, id: &str, providers_on: bool) -> Option<ProviderDescriptor> {
    let d = descriptor_of(state, id)?;
    (is_claude_or_codex(id) || (providers_on && view::provider_enabled(&d, prefs_of(state, id), false))).then_some(d)
}

/// Whether unimux updates the provider's CLI (TS `updatesByOf`): the user's `updatesBy`, else the registry default.
pub fn updates_by_unimux(state: &Value, d: &ProviderDescriptor) -> bool {
    match prefs_of(state, &d.id).and_then(|p| p.get("updatesBy")).and_then(Value::as_str) {
        Some("unimux") => true,
        Some("cli") => false,
        _ => d.updates_by_default == UpdatesBy::Unimux,
    }
}

/// The providers whose newest version is looked up: Claude and Codex when they were found, the others while the `providers`
/// feature is on, all of them only while enabled.
fn looked_up(state: &Value, statuses: &CliStatusMap, providers_on: bool) -> Vec<String> {
    let own = own_descriptors(state);
    let wanted = |d: &&ProviderDescriptor| {
        let found = statuses.get(&d.id).is_some_and(|s| s.state == CliState::Found);
        (if is_claude_or_codex(&d.id) { found } else { providers_on }) && view::provider_enabled(d, prefs_of(state, &d.id), found)
    };
    registry().providers.iter().chain(&own).filter(wanted).map(|d| d.id.clone()).collect()
}

/// The registry row of the program `id` runs (its blocklist entries and versions hold): an endpoint runs OpenCode.
fn program_id(id: &str) -> &str {
    if id.starts_with("endpoint-") { "opencode" } else { id }
}

// ── the environment of a cell ────────────────────────────────────────────────

/// Sets one variable: it replaces an entry of the same name (Windows ignores the case of names).
pub fn set_env(env: &mut Vec<(String, String)>, name: String, value: String) {
    env.retain(|(k, _)| if cfg!(windows) { !k.eq_ignore_ascii_case(&name) } else { *k != name });
    env.push((name, value));
}

/// What a provider's process gets on top of the cell's environment, later entries win: `flavor::spawn_env` (each value
/// through `expand`; one that expands to nothing is left out), the `env` list of its settings, then its secrets. Never
/// logged.
pub fn compose_spawn_env(
    d: &ProviderDescriptor,
    prefs: Option<&Value>,
    vault_env: Vec<(String, String)>,
    updates_by_unimux: bool,
    expand: &dyn Fn(&str) -> String,
) -> Vec<(String, String)> {
    let mut env = Vec::new();
    for (name, raw) in flavor::spawn_env(d, updates_by_unimux) {
        let value = expand(&raw);
        if !value.is_empty() || raw.is_empty() {
            set_env(&mut env, name, value);
        }
    }
    for item in prefs.and_then(|p| p.get("env")).and_then(Value::as_array).into_iter().flatten() {
        if let (Some(name), Some(value)) = (item.get("name").and_then(Value::as_str), item.get("value").and_then(Value::as_str)) {
            set_env(&mut env, name.to_string(), value.to_string());
        }
    }
    for (name, value) in vault_env {
        set_env(&mut env, name, value);
    }
    env
}

/// 1.3.1: the user wants the open Claude conversations to go on with another account ("sessions": "continue" of the account
/// switch). Claude Code 2.1.339+ asks in each session otherwise, and this is its own switch for that; a policy of an
/// organisation is not touched by it.
fn open_sessions_env(state: &Value, id: &str) -> Option<(&'static str, &'static str)> {
    let wants = state.pointer("/settings/accountSwitch/sessions").and_then(Value::as_str) == Some("continue");
    (id == ProviderId::CLAUDE && wants).then_some(("CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG", "1"))
}

/// `%NAME%` and `~` of a registry value from the app's own environment; empty when a variable is missing.
fn expand_from_process(raw: &str) -> String {
    let home = unimux_core::home::home_dir();
    unimux_providers::expand_placeholders(raw, &home.to_string_lossy(), &|var| std::env::var(var).ok()).unwrap_or_default()
}

/// CLI mode still starts a blocked version, with a warning: the entry that blocks it. None for an unknown version.
pub fn cli_block_warning(provider: &str, version: Option<&str>, entries: &[BlockEntry]) -> Option<BlockEntry> {
    blocklist::blocked(entries, program_id(provider), version?).cloned()
}

// ── the settings of the detector ─────────────────────────────────────────────

/// What the detector needs of the settings.
#[derive(Debug, Clone, Default, PartialEq)]
struct Detection {
    /// The providers other than Claude and Codex that may be probed.
    enabled: BTreeSet<String>,
    /// Provider id -> the binary the user set.
    overrides: BTreeMap<String, String>,
    /// The descriptors of the enabled custom providers and endpoints.
    customs: BTreeMap<String, ProviderDescriptor>,
}

impl Detection {
    /// Registry providers count only when the user turned them on; custom providers and endpoints unless turned off; none of
    /// them while the `providers` feature is off. An endpoint without its own binary path uses OpenCode's.
    fn of(state: &Value, providers_on: bool) -> Self {
        let mut out = Self::default();
        let prefs = state.get("settings").and_then(|s| s.get("providers")).and_then(Value::as_object);
        for (id, pref) in prefs.into_iter().flatten() {
            if let Some(path) = pref.get("binaryPath").and_then(Value::as_str) {
                out.overrides.insert(id.clone(), path.to_string());
            }
            let builtin = ProviderId::new(id).is_some_and(|p| p.is_builtin()) && !is_claude_or_codex(id);
            if providers_on && builtin && pref.get("enabled").and_then(Value::as_bool) == Some(true) {
                out.enabled.insert(id.clone());
            }
        }
        if !providers_on {
            return out;
        }
        for d in own_descriptors(state) {
            if !view::provider_enabled(&d, prefs_of(state, &d.id), false) {
                continue;
            }
            if d.id.starts_with("endpoint-")
                && !out.overrides.contains_key(&d.id)
                && let Some(path) = out.overrides.get("opencode").cloned()
            {
                out.overrides.insert(d.id.clone(), path);
            }
            out.enabled.insert(d.id.clone());
            out.customs.insert(d.id.clone(), d);
        }
        out
    }

    /// The providers whose earlier result no longer counts: newly enabled, another binary or another command. Claude and
    /// Codex are always probed, so only another binary matters for them.
    fn to_probe(&self, was: &Self) -> Vec<ProviderId> {
        let changed = |id: &str| self.overrides.get(id) != was.overrides.get(id) || self.customs.get(id) != was.customs.get(id);
        let always = ["claude", "codex"].into_iter().filter(|id| changed(id));
        let enabled = self.enabled.iter().map(String::as_str).filter(|id| !was.enabled.contains(*id) || changed(id));
        always.chain(enabled).filter_map(ProviderId::new).collect()
    }
}

/// Whether the program of an endpoint was only too slow to tell its version: the next start may know it. For the answer of
/// `get_for_start` too, when the wait was over before the check: the cache then still has the version of before.
pub(crate) fn is_version_late(s: &CliStatus) -> bool {
    follows_version(s.cli.as_str()) && s.version.is_none() && s.reason == Some(CliReason::Timeout)
}

fn is_claude_or_codex(id: &str) -> bool {
    matches!(id, "claude" | "codex")
}

/// Whether the settings [`Detection`] reads are the same in both states (most state changes touch none of them).
fn same_provider_settings(a: &Value, b: &Value) -> bool {
    let (a, b) = (a.get("settings"), b.get("settings"));
    ["providers", "customProviders", "endpoints"].into_iter().all(|key| a.and_then(|s| s.get(key)) == b.and_then(|s| s.get(key)))
}

// ── the service ──────────────────────────────────────────────────────────────

/// What "update all" did: the providers it queued, and those it left out because sessions hold their program.
#[derive(Debug, Default, PartialEq, Serialize)]
pub struct UpdateAll {
    pub queued: Vec<String>,
    pub skipped: Vec<String>,
}

/// Polish message keys of [`ProviderService::spawn_env_telling`].
const SECRET_UNREADABLE: &str = "{name}: nie można odczytać sekretu {variable}. Wpisz go ponownie w ustawieniach dostawcy.";
const SECRETS_UNREADABLE: &str = "{name}: nie można odczytać sekretów: {variables}. Wpisz je ponownie w ustawieniach dostawcy.";
const SECRETS_LOCKED: &str = "{name}: unimux nie ma dostępu do magazynu kluczy systemu, więc agent działa bez zapisanych sekretów. Uruchom unimux ponownie i zezwól na dostęp.";

/// Polish message keys of [`ProviderService::tell_unknown_version`] and [`ProviderService::tell_guess_of_thread`].
const VERSION_UNKNOWN: &str = "{name}: nie udało się sprawdzić wersji OpenCode, więc unimux uruchamia go jak wersję 2. Jeśli masz wersję 1, uruchom agenta ponownie.";
const VERSION_HIDDEN: &str = "{name}: unimux nie może sprawdzić wersji OpenCode, więc uruchamia go jak wersję 2. Jeśli masz wersję 1, podaj pełną ścieżkę do programu w ustawieniach dostawcy.";
const VERSION_UNKNOWN_IN_THREAD: &str = "{name}: nie udało się sprawdzić wersji OpenCode, więc unimux uruchamia go jak wersję 2. Jeśli masz wersję 1, wiadomości mogą trafiać do jej domyślnego modelu. Sprawdź w terminalu, czy działa polecenie opencode --version, i uruchom unimux ponownie.";

/// Why nobody knows which OpenCode an endpoint starts in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UnknownVersion {
    /// Another start may know it.
    NotRead,
    /// Another start would know no more: an alias, or a program the search does not find.
    Hidden,
}

/// An update waits this long at most for the idle agents that hold its program.
const RESTART_WAIT: Duration = Duration::from_secs(5);

pub struct ProviderService {
    /// For the chat service, which something else makes later or never.
    ctx: Weak<AppContext>,
    state: Arc<StateController>,
    cells: Arc<Cells>,
    detector: Arc<CliDetector>,
    vault: Arc<SecretVault>,
    blocklist: Arc<BlocklistStore>,
    models: ModelStore,
    versions: VersionStore,
    updates: Mutex<Updates>,
    sign_ins: SignIns,
    events: Arc<unimux_ipc::Events>,
    /// Resolves once the main window was shown: no version lookup before that.
    first_paint: Arc<dyn Fn() -> BoxFuture<'static, ()> + Send + Sync>,
    /// The `providers` feature: Claude and Codex never depend on it.
    providers_on: bool,
    /// The endpoints whose program never tells its version: the user heard it once in this run.
    hidden_told: Mutex<BTreeSet<String>>,
    /// The endpoints with threads that started without a known version.
    guessed: Mutex<BTreeSet<String>>,
    /// The endpoints whose last start of a thread did not wait for the end of the check.
    late: Arc<Mutex<BTreeSet<String>>>,
}

impl ProviderService {
    /// The service of this app context, made on the first call. That starts no probe and opens no key.
    pub fn get(ctx: &Arc<AppContext>) -> Arc<ProviderService> {
        ctx.providers.get_or_init(|| Self::new(ctx)).clone()
    }

    fn new(ctx: &Arc<AppContext>) -> Arc<Self> {
        Self::with_storage(ctx, ctx.safe_storage.clone())
    }

    fn with_storage(ctx: &Arc<AppContext>, storage: Arc<SafeStorage>) -> Arc<Self> {
        let dir = ctx.data_dir.join("providers");
        let fetch: Arc<dyn fetch::JsonFetch> = Arc::new(fetch::NetFetch::default());
        let detector = crate::commands::agents::cli_detector(ctx);
        let found = detector.clone();
        let installed = move |id: &str| found.peek_provider(id)?.version;
        let service = Arc::new(Self {
            ctx: Arc::downgrade(ctx),
            state: ctx.state.clone(),
            cells: ctx.cells.clone(),
            detector,
            vault: Arc::new(SecretVault::open(dir.join("vault.json"), storage)),
            blocklist: Arc::new(BlocklistStore::new(dir.clone(), fetch.clone(), blocklist_store::blocklist_url(&ctx.overrides))),
            models: ModelStore::new(dir.clone()),
            versions: VersionStore::new(dir.clone(), fetch, ctx.overrides.provider_versions_file.clone())
                .with_installed(installed),
            updates: Mutex::default(),
            sign_ins: SignIns::new(&dir),
            events: ctx.events.clone(),
            first_paint: crate::commands::agents::first_paint(ctx),
            providers_on: ctx.features.on(FeatureId::Providers),
            hidden_told: Mutex::default(),
            guessed: Mutex::default(),
            late: Arc::default(),
        });
        service.apply(Detection::of(&ctx.state.get(), service.providers_on));
        let weak = Arc::downgrade(&service);
        service.detector.on_change(move |statuses| {
            if let Some(service) = weak.upgrade() {
                service.guesses_end(statuses);
            }
        });
        let weak = Arc::downgrade(&service);
        ctx.state.on_change(move |change| {
            if let Some(service) = weak.upgrade() {
                service.state_changed(change.previous, &change.snapshot.state);
            }
        });
        service
    }

    fn apply(&self, d: Detection) {
        self.detector.set_custom_descriptors(d.customs);
        self.detector.set_binary_overrides(d.overrides);
        self.detector.set_enabled_providers(d.enabled);
    }

    /// The detector follows the settings; a provider that was just turned on (or got another binary) is probed at once, so
    /// its row does not stay at "connecting".
    fn state_changed(&self, previous: &Value, next: &Value) {
        if same_provider_settings(previous, next) {
            return;
        }
        self.sessions_follow(previous, next);
        // A new command under the id of a removed one has a sign-in of its own.
        self.sign_ins.forget(|id| descriptor_of(previous, id).is_some() && descriptor_of(next, id).is_none());
        let (was, now) = (Detection::of(previous, self.providers_on), Detection::of(next, self.providers_on));
        if was == now {
            return;
        }
        let probe = now.to_probe(&was);
        self.apply(now);
        for id in probe {
            let detector = self.detector.clone();
            tauri::async_runtime::spawn(async move {
                detector.get_provider(&id, GetOptions::default()).await;
            });
        }
    }

    /// Agents in Agent mode do not go on with settings the user changed: another environment or gateway, or a provider that is
    /// turned off or gone.
    fn sessions_follow(&self, previous: &Value, next: &Value) {
        let Some(chat) = self.ctx.upgrade().and_then(|ctx| ctx.chat.get().cloned()) else { return };
        let started_with = |state: &Value, id: &str| {
            let d = descriptor_of(state, id)?;
            let prefs = prefs_of(state, id);
            let env = compose_spawn_env(&d, prefs, Vec::new(), updates_by_unimux(state, &d), &|raw| raw.to_string());
            view::provider_enabled(&d, prefs, true).then_some((d, env))
        };
        let own = own_descriptors(previous);
        for id in registry().ids().chain(own.iter().map(|d| d.id.as_str())) {
            let (was, now) = (started_with(previous, id), started_with(next, id));
            if was.is_some()
                && was != now
                && let Some(provider) = ProviderId::new(id)
            {
                let why = if now.is_some() { RestartWhy::SignIn } else { RestartWhy::Program };
                drop(chat.restart_sessions(&provider, why));
            }
        }
    }

    /// [`unimux_chat::ChatService::restart_sessions`] of the providers; nothing without a running chat service.
    pub fn restart_sessions(&self, providers: &[ProviderId], why: RestartWhy) -> BoxFuture<'static, ()> {
        let chat = self.ctx.upgrade().and_then(|ctx| ctx.chat.get().cloned());
        let all: Vec<_> = chat.iter().flat_map(|chat| providers.iter().map(|p| chat.restart_sessions(p, why))).collect();
        futures::future::join_all(all).map(|_| ()).boxed()
    }

    /// The sign-in of the provider or a key of it changed: agents that run do not go on with the old one.
    pub fn sign_in_changed(&self, id: &str) {
        if let Some(provider) = ProviderId::new(id) {
            drop(self.restart_sessions(&[provider], RestartWhy::SignIn));
        }
    }

    /// The variables an agent of `id` needs below [`Self::spawn_env`] (`CliDetector::program_vars`), once the detection of
    /// its CLI has ended or taken too long.
    pub fn program_vars(&self, id: &ProviderId) -> BoxFuture<'static, Vec<(String, String)>> {
        let (detector, late, id) = (self.detector.clone(), self.late.clone(), id.clone());
        async move {
            if is_version_late(&detector.get_for_start(&id, CLI_WAIT_MS).await) {
                late.lock().insert(id.as_str().to_string());
            } else {
                late.lock().remove(id.as_str());
            }
            let vars = detector.program_vars(Some(&id));
            tokio::time::timeout(Duration::from_millis(CLI_WAIT_MS), vars).await.unwrap_or_default()
        }
        .boxed()
    }

    /// `CliDetector::only_in_a_cell`.
    pub fn program_only_in_a_cell(&self, id: &ProviderId) -> bool {
        self.detector.only_in_a_cell(id.as_str())
    }

    /// Whether the detection has not told yet if the CLI is there (a provider that is turned off is not looked for).
    pub fn program_unknown(&self, id: &ProviderId) -> bool {
        !self.detector.is_disabled(id.as_str())
            && !self.program_only_in_a_cell(id)
            && self
                .detector
                .peek_provider(id.as_str())
                .is_none_or(|s| s.state == CliState::Unknown && s.reason != Some(CliReason::Disabled))
    }

    /// The registry row, or the descriptor of one of the user's custom providers and endpoints, for the version found.
    pub fn descriptor(&self, id: &str) -> Option<ProviderDescriptor> {
        descriptor_for(&self.state.get(), id, self.status(id).and_then(|s| s.version).as_deref())
    }

    /// What the provider's process gets on top of a cell's environment ([`compose_spawn_env`]). Decrypts the provider's
    /// secrets (DPAPI / Keychain): call it off the async threads, and never log the answer.
    pub fn spawn_env(&self, id: &ProviderId) -> Vec<(String, String)> {
        self.env_with(id, self.vault.env_for(id.as_str()))
    }

    /// [`Self::spawn_env`] for a thread or the `cell` that starts now: the user hears in one notice which secrets it starts
    /// without. `d`: the descriptor that start already uses; a version found since then does not change its form.
    pub fn spawn_env_telling(
        &self,
        ctx: &AppContext,
        id: &ProviderId,
        cell: Option<&str>,
        d: Option<ProviderDescriptor>,
    ) -> Vec<(String, String)> {
        let Some(d) = d.or_else(|| self.descriptor(id.as_str())) else { return Vec::new() };
        let secrets = self.vault.secrets_of(id.as_str()).unwrap_or_default();
        crate::vault::tell(ctx, cell, &self.vault, false);
        if !secrets.unreadable.is_empty() {
            let names = secrets.unreadable.join(", ");
            let (key, variable) = match secrets.unreadable.len() {
                _ if secrets.is_locked => (SECRETS_LOCKED, None),
                1 => (SECRET_UNREADABLE, Some(("variable", names.as_str()))),
                _ => (SECRETS_UNREADABLE, Some(("variables", names.as_str()))),
            };
            let params: Vec<_> = [("name", d.display_name.as_str())].into_iter().chain(variable).collect();
            ctx.cell_notice(cell, &translate(&crate::lifecycle::language(ctx), key, &params));
        }
        self.env_for(&d, id, secrets.values)
    }

    /// Whether the descriptor of `id` is a guess now, because nobody knows which OpenCode the endpoint runs in.
    pub fn unknown_version(&self, id: &str) -> Option<UnknownVersion> {
        let status = self.detector.peek_provider(id);
        if !follows_version(id) || status.as_ref().is_some_and(|s| s.version.is_some()) {
            return None;
        }
        // Missing: the user starts it anyway.
        let is_missing = status.is_some_and(|s| s.state == CliState::Missing);
        let is_hidden = is_missing || self.detector.only_in_a_cell(id);
        Some(if is_hidden { UnknownVersion::Hidden } else { UnknownVersion::NotRead })
    }

    /// The user hears that the `cell` started with the descriptor `d` on a guess.
    pub fn tell_unknown_version(&self, ctx: &AppContext, d: &ProviderDescriptor, cell: &str, why: UnknownVersion) {
        if why == UnknownVersion::Hidden && !self.hidden_told.lock().insert(d.id.clone()) {
            return;
        }
        let key = if why == UnknownVersion::Hidden { VERSION_HIDDEN } else { VERSION_UNKNOWN };
        ctx.cell_notice(Some(cell), &translate(&crate::lifecycle::language(ctx), key, &[("name", &d.display_name)]));
    }

    /// The same for a thread, whose messages OpenCode 1 would give to another model without a word.
    pub fn tell_guess_of_thread(&self, ctx: &AppContext, d: &ProviderDescriptor) {
        if self.unknown_version(&d.id).is_none() {
            return;
        }
        self.guessed.lock().insert(d.id.clone());
        let params = [("name", d.display_name.as_str())];
        ctx.cell_notice(None, &translate(&crate::lifecycle::language(ctx), VERSION_UNKNOWN_IN_THREAD, &params));
    }

    /// Threads that started on a wrong guess start anew with their next message, now that the version is known.
    fn guesses_end(&self, statuses: &CliStatusMap) {
        let version = |id: &str| statuses.get(id).and_then(|s| s.version.as_deref());
        let known: Vec<String> = {
            let mut guessed = self.guessed.lock();
            let known = guessed.iter().filter(|id| version(id).is_some()).cloned().collect();
            guessed.retain(|id| version(id).is_none());
            known
        };
        if known.is_empty() {
            return;
        }
        let state = self.state.get();
        let is_wrong = |id: &String| descriptor_for(&state, id, version(id)) != descriptor_of(&state, id);
        let wrong: Vec<ProviderId> = known.iter().filter(|id| is_wrong(id)).filter_map(|id| ProviderId::new(id)).collect();
        drop(self.restart_sessions(&wrong, RestartWhy::Program));
    }

    /// [`is_version_late`] of the last detection, or of what the last start of a thread heard ([`Self::program_vars`]).
    pub fn version_is_late(&self, id: &ProviderId) -> bool {
        self.late.lock().contains(id.as_str()) || self.status(id.as_str()).is_some_and(|s| is_version_late(&s))
    }

    fn env_with(&self, id: &ProviderId, secrets: Vec<(String, String)>) -> Vec<(String, String)> {
        self.descriptor(id.as_str()).map_or_else(Vec::new, |d| self.env_for(&d, id, secrets))
    }

    fn env_for(&self, d: &ProviderDescriptor, id: &ProviderId, secrets: Vec<(String, String)>) -> Vec<(String, String)> {
        let state = self.state.get();
        let updates = updates_by_unimux(&state, d);
        let mut env = compose_spawn_env(d, prefs_of(&state, id.as_str()), secrets, updates, &expand_from_process);
        // What the user set for the provider stays.
        if let Some((name, value)) = open_sessions_env(&state, id.as_str())
            && !env.iter().any(|(known, _)| known.eq_ignore_ascii_case(name))
        {
            env.push((name.into(), value.into()));
        }
        env
    }

    /// Arguments the provider's CLI line needs besides its own: the gateway overrides of Codex, else none. They stand on a
    /// command line, so they come from the plain settings only: a base URL kept as a secret gives none.
    pub fn extra_args(&self, id: &ProviderId) -> Vec<String> {
        if id.as_str() != ProviderId::CODEX
            || self.vault.names(id.as_str()).iter().any(|n| n.eq_ignore_ascii_case("OPENAI_BASE_URL"))
        {
            return Vec::new();
        }
        flavor::codex_env_overrides(&self.env_with(id, Vec::new()))
    }

    fn status(&self, id: &str) -> Option<CliStatus> {
        self.detector.peek_provider(id).filter(|s| s.state == CliState::Found)
    }

    /// The binary the last detection found.
    pub fn binary_path(&self, id: &ProviderId) -> Option<PathBuf> {
        self.status(id.as_str())?.path.map(PathBuf::from)
    }

    /// The version of the binary the last detection found.
    pub fn version(&self, id: &ProviderId) -> Option<String> {
        self.status(id.as_str())?.version
    }

    /// The last models the CLI of each provider reported.
    pub fn models(&self) -> &ModelStore {
        &self.models
    }

    /// The secrets of the providers (`<data>/providers/vault.json`).
    pub fn vault(&self) -> Arc<SecretVault> {
        self.vault.clone()
    }

    /// The blocked versions: the list shipped with the app and its cached online copy.
    pub fn blocklist(&self) -> Vec<BlockEntry> {
        self.blocklist.entries()
    }

    /// Looks for a newer online blocklist in the background (the store asks at most every 6 hours); nothing while the
    /// `providers` feature is off.
    pub fn refresh_blocklist(&self) {
        if !self.providers_on {
            return;
        }
        let store = self.blocklist.clone();
        tauri::async_runtime::spawn(async move { store.refresh(unimux_core::time::now_ms()).await });
    }

    /// The newest published versions known now, of one provider or of all that are looked up. The versions older than 6
    /// hours are looked up in the background; `providers:versions` tells when one changed.
    pub fn latest(self: &Arc<Self>, id: Option<&str>) -> BTreeMap<String, LatestVersion> {
        let ids = self.looked_up_now(id);
        let known = self.versions.cached(&ids);
        if !ids.is_empty() {
            let me = self.clone();
            tauri::async_runtime::spawn(async move { me.look_up(&ids, false).await });
        }
        known
    }

    /// The check of the user: like [`Self::latest`], but all asked for are looked up and the answer waits for it. One that
    /// could not be looked up keeps its last value with the old `checked_at`.
    pub async fn check_latest(&self, id: Option<&str>) -> BTreeMap<String, LatestVersion> {
        self.look_up(&self.looked_up_now(id), true).await
    }

    fn looked_up_now(&self, id: Option<&str>) -> Vec<String> {
        let mut ids = looked_up(&self.state.get(), &self.detector.snapshot(), self.providers_on);
        ids.retain(|i| id.is_none_or(|id| id == i.as_str()));
        ids
    }

    async fn look_up(&self, ids: &[String], force: bool) -> BTreeMap<String, LatestVersion> {
        (self.first_paint)().await;
        // Which package OpenCode comes from depends on the version found.
        let wait_ms = CLI_WAIT_MS + FORM_TIMEOUT_MS;
        for id in ids.iter().filter(|id| program_id(id) == "opencode").filter_map(|id| ProviderId::new(id)) {
            self.detector.get_provider(&id, GetOptions { wait_ms, force: false }).await;
        }
        let before = self.versions.versions();
        let found = self.versions.latest(ids, force, unimux_core::time::now_ms()).await;
        if self.versions.versions() != before {
            self.events.send("providers:versions", vec![json!(self.versions.cached(&self.looked_up_now(None)))]);
        }
        found
    }

    /// Updates the provider in the install terminal, only ever on the user's click: with the vendor's own update command,
    /// else by installing again.
    pub async fn update(&self, id: &str) -> Result<Started, StartError> {
        let manager = install_manager().ok_or(StartError::Unavailable)?;
        let (method, kind) = self.update_step(&manager, id).await?;
        if let Some(provider) = ProviderId::new(id) {
            // The process of an idle agent holds the program as well; its next message starts a new one.
            let mut all = self.program_siblings(&provider);
            all.push(provider);
            let _ = tokio::time::timeout(RESTART_WAIT, self.restart_sessions(&all, RestartWhy::Program)).await;
        }
        manager.start_kind(&json!({ "cli": id, "method": method.as_str() }), kind).await
    }

    /// How the provider would be updated now; `Running` while sessions of any provider
    /// that runs the same program hold the file the update replaces.
    async fn update_step(&self, manager: &Arc<InstallManager>, id: &str) -> Result<(InstallMethod, InstallKind), StartError> {
        let state = self.state.get();
        let d = installable(&state, id, self.providers_on).ok_or(StartError::Unavailable)?;
        let found = self.status(id).ok_or(StartError::Unavailable)?;
        let binary = found.path.unwrap_or_default();
        let method = if d.update.command.is_some() {
            InstallMethod::Script
        } else if d.update.reinstall {
            updates::update_method(&manager.runnable_methods(&d).await, &binary).ok_or(StartError::Unavailable)?
        } else {
            return Err(StartError::Unavailable);
        };
        let running = updates::program_sessions(id, &self.running(&state), &self.detector.snapshot());
        if updates::must_stop_sessions(Os::current(), &binary, method, running) {
            return Err(StartError::Running);
        }
        Ok((method, InstallKind::Update { from: found.version }))
    }

    /// Every other provider that runs the program of `id`: an install or an update changed it for them too.
    pub fn program_siblings(&self, id: &ProviderId) -> Vec<ProviderId> {
        let statuses = self.detector.snapshot();
        let others =
            statuses.keys().filter(|other| *other != id.as_str() && updates::same_program(&statuses, id.as_str(), other));
        others.filter_map(|other| ProviderId::new(other)).collect()
    }

    /// Queues the update of every program with an enabled provider that has one, in the order of the page (OpenCode and its
    /// endpoints count once). They run one at a time; one that cannot be updated now is left out. `providers:updateSkipped`
    /// tells when a queued one could not start after all.
    pub async fn update_all(self: &Arc<Self>) -> UpdateAll {
        let mut out = UpdateAll::default();
        let Some(manager) = install_manager() else { return out };
        let outdated =
            |v: &ProviderView| matches!(v.status, ProviderStatusKind::UpdateAvailable | ProviderStatusKind::UpdateRequired);
        // It reads the vault: off the async threads.
        let me = self.clone();
        let Ok(views) = tauri::async_runtime::spawn_blocking(move || me.views(&|_| Vec::new())).await else { return out };
        let ids = views.into_iter().filter(outdated).map(|v| v.id).collect();
        for id in updates::one_per_program(ids, &self.detector.snapshot()) {
            match self.update_step(&manager, &id).await {
                Ok(_) => out.queued.push(id),
                Err(StartError::Running) => out.skipped.push(id),
                Err(_) => {}
            }
        }
        if self.updates.lock().add(&out.queued) {
            let me = self.clone();
            tauri::async_runtime::spawn(async move {
                let start = |id: String| {
                    let me = me.clone();
                    async move { me.update(&id).await.map(|_| ()) }.boxed()
                };
                let idle = || {
                    let manager = manager.clone();
                    async move { manager.wait_idle().await }.boxed()
                };
                let skipped = |id: &str, e: StartError| {
                    me.events.send("providers:updateSkipped", vec![json!({ "id": id, "error": e.as_str() })]);
                };
                updates::run_queue(&me.updates, start, idle, skipped).await;
            });
        }
        out
    }

    /// Nothing of "update all" starts any more (the page that shows it is gone, or the app quits).
    pub fn stop_updates(&self) {
        self.updates.lock().clear();
    }

    /// The enabled providers with an Agent mode, one built-in agent each: the registry's in its order, then the user's own.
    pub fn agent_providers(&self) -> Vec<ProviderDescriptor> {
        let mut providers = self.enabled_providers(&self.state.get(), view::counts_as_detected);
        providers.retain(|d| d.agent.is_some());
        providers
    }

    /// The providers the user turned on in `state`, and those on by default whose CLI was found: a CLI that was not checked
    /// yet is not among them.
    pub fn providers_in_use(&self, state: &Value) -> Vec<ProviderDescriptor> {
        self.enabled_providers(state, |status| status.is_some_and(|s| s.state == CliState::Found))
    }

    /// The registry's enabled providers in its order, then the user's own; `detected` decides about those without a setting.
    fn enabled_providers(&self, state: &Value, detected: fn(Option<&CliStatus>) -> bool) -> Vec<ProviderDescriptor> {
        let statuses = self.detector.snapshot();
        let shipped = registry().providers.iter().filter(|d| self.providers_on || is_claude_or_codex(&d.id)).cloned();
        let own = if self.providers_on { own_descriptors(state) } else { Vec::new() };
        let enabled = |d: &ProviderDescriptor| view::provider_enabled(d, prefs_of(state, &d.id), detected(statuses.get(&d.id)));
        shipped.chain(own).filter(enabled).collect()
    }

    /// Whether Agent mode may start the installed version of the provider.
    #[allow(dead_code, reason = "plan 05: chat:start")]
    pub fn agent_gate(&self, id: &ProviderId) -> AgentGate {
        match self.descriptor(id.as_str()) {
            Some(d) => view::gate_of(&d, self.version(id).as_deref(), &self.blocklist()),
            None => AgentGate::NoAgentMode,
        }
    }

    /// The live cells per provider (cells whose profile runs it; not the SSH ones) and its agents in Agent mode that work now.
    fn running(&self, state: &Value) -> BTreeMap<String, usize> {
        use unimux_agents::hooks::route::{cell_cli, find_cell};
        let chat = self.ctx.upgrade().and_then(|ctx| ctx.chat.get().cloned());
        let mut running = chat.map(|chat| chat.busy_sessions()).unwrap_or_default();
        for id in self.cells.alive() {
            let Some(cell) = find_cell(state, &id).filter(|c| !unimux_state::normalize::js::truthy(c.get("ssh"))) else {
                continue;
            };
            if let Some(cli) = cell_cli(state, cell).filter(|cli| *cli != "shell") {
                *running.entry(cli.to_string()).or_insert(0) += 1;
            }
        }
        running
    }

    /// Who is known to be signed in (or out): Claude and Codex from their accounts, the others from their last sign-in,
    /// sign-out or status check (a sign-in also from before a restart), or because a secret one of their API key methods reads
    /// (an endpoint: its key) is stored. Claude also by a key or a cloud account of the user. An absent id is not known.
    fn signed_in(&self, state: &Value) -> BTreeMap<String, bool> {
        let mut out = self.sign_ins.known();
        if let Some(hub) = crate::commands::accounts::usage::existing() {
            out.extend(hub.signed_in());
        }
        // In one call: it may read the file.
        let stored = self.vault.all_names();
        let names_of = |id: &str| stored.get(id).map(Vec::as_slice).unwrap_or_default();
        if claude_needs_no_login(names_of("claude"), prefs_of(state, "claude"), &|name| std::env::var(name).ok()) {
            out.insert("claude".to_string(), true);
        }
        for d in registry().providers.iter().filter(|d| !is_claude_or_codex(&d.id)) {
            if !key_names(d, names_of(&d.id)).is_empty() {
                out.insert(d.id.clone(), true);
            }
        }
        for endpoint in own_items(state, "endpoints") {
            let Some(id) = endpoint.get("id").and_then(Value::as_str) else { continue };
            let names = names_of(id);
            let mut wanted =
                endpoint.get("secretEnv").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).peekable();
            if wanted.peek().is_some() && wanted.all(|w| names.iter().any(|n| n == w)) {
                out.insert(id.to_string(), true);
            }
        }
        out
    }

    /// The secrets in the vault that the provider's API key methods read.
    fn stored_keys(&self, d: &ProviderDescriptor) -> Vec<String> {
        key_names(d, &self.vault.names(&d.id))
    }

    /// The rows of `providers:list`; `install_options` answers the install methods of a provider.
    pub fn views(&self, install_options: &dyn Fn(&str) -> Vec<Value>) -> Vec<ProviderView> {
        let state = self.state.get();
        let (statuses, running) = (self.detector.snapshot(), self.running(&state));
        let mut views = view::build_views(&view::ViewInputs {
            state: &state,
            statuses: &statuses,
            blocklist: &self.blocklist(),
            signed_in: &self.signed_in(&state),
            running: &running,
            providers_on: self.providers_on,
            install_options,
            latest: &self.versions.versions(),
            signing_in: &self.sign_ins.providers(),
        });
        for view in &mut views {
            let sessions = updates::program_sessions(&view.id, &running, &statuses);
            view.program_sessions = (sessions > view.running_sessions).then_some(sessions);
        }
        views
    }

    /// The text of `providers:diagnostics`, None for an id that is no provider of the settings or the registry.
    pub fn diagnostics(&self, id: &str, os: &str) -> Option<String> {
        let state = self.state.get();
        let d = descriptor_of(&state, id)?;
        let status = self.detector.peek_provider(id);
        let version = status.as_ref().and_then(|s| s.version.as_deref());
        let blocked = cli_block_warning(id, version, &self.blocklist());
        let prefs = prefs_of(&state, id);
        let home = unimux_core::home::home_dir().to_string_lossy().into_owned();
        Some(diagnostics::diagnostics_text(&diagnostics::DiagInputs {
            app_version: unimux_core::VERSION,
            os,
            provider: id,
            home: &home,
            binary: status.as_ref().and_then(|s| s.path.as_deref()),
            status: status.as_ref(),
            version,
            latest: self.versions.versions().get(id).map(String::as_str),
            blocked: blocked.as_ref(),
            enabled: view::provider_enabled(&d, prefs, view::counts_as_detected(status.as_ref())),
            updates_by: if updates_by_unimux(&state, &d) { "unimux" } else { "cli" },
            prefs,
            vault_names: &self.vault.names(id),
            // Nothing keeps the last output of an install or a sign-in yet.
            log_tail: &[],
        }))
    }
}

/// With any of these Claude Code answers without a sign-in: a key or a token of the user, or their cloud account.
const CLAUDE_WITHOUT_LOGIN: [&str; 6] = [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
];

/// Whether what Claude Code gets from the vault (`secrets`: the names), the settings or the environment of the app stands in for
/// a sign-in; a value of the settings counts before that of the environment ([`compose_spawn_env`]).
fn claude_needs_no_login(secrets: &[String], prefs: Option<&Value>, app_env: &dyn Fn(&str) -> Option<String>) -> bool {
    let set = prefs.and_then(|p| p.get("env")).and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    let value_of = |name: &str| {
        let own = set.iter().rev().find(|item| item.get("name").and_then(Value::as_str) == Some(name));
        own.and_then(|item| Some(item.get("value")?.as_str()?.to_string())).or_else(|| app_env(name)).unwrap_or_default()
    };
    CLAUDE_WITHOUT_LOGIN
        .iter()
        .any(|name| secrets.iter().any(|secret| secret == name) || !matches!(value_of(name).trim(), "" | "0" | "false"))
}

/// Those of `names` that the provider's API key methods read.
fn key_names(d: &ProviderDescriptor, names: &[String]) -> Vec<String> {
    let keys = d.sign_in.iter().filter_map(|m| match m {
        SignInMethod::ApiKey { env } if names.contains(env) => Some(env.clone()),
        _ => None,
    });
    keys.collect()
}

#[cfg(test)]
#[path = "providers_tests.rs"]
mod providers_tests;
