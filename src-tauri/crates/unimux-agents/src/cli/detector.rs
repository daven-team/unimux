//! Port of src/main/cliDetect.ts: finds the Claude Code / Codex binaries without relying on the PATH the app was launched with
//! (known install folders, then the registry-refreshed PATH on Windows, then the user's own shell). All I/O goes through
//! [`CliDeps`], so the whole decision logic is tested with fakes (detector_tests.rs, the cases of test/cli-detect.test.ts).
//!
//! Every detection, probe and registry read runs as its own tokio task shared by all callers (like a JS promise): a caller
//! that stops waiting (`wait_ms`) does not stop the detection, and its result still lands in the cache.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::future::Future;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use futures::FutureExt;
use futures::future::{BoxFuture, Shared};
use parking_lot::Mutex;

use unimux_providers::custom::OPENCODE_1_PACKAGE;
use unimux_providers::{ProviderDescriptor, ProviderId, expand_placeholders, registry};

use super::known::KnownVersions;
use super::status::*;

pub const FOUND_TTL_MS: i64 = 10 * 60_000;
pub const MISSING_TTL_MS: i64 = 30_000;
pub const EXEC_TIMEOUT_MS: u64 = 5000;
/// The same for a `--version` that decides how the program is started ([`follows_version`]).
pub const FORM_TIMEOUT_MS: u64 = 15_000;
/// A login shell that failed so often in a row, and never gave a PATH, is taken for one that gives none.
const LOGIN_TRIES: u32 = 3;
/// The registry PATH changes only when something is installed: re-read after a minute, on a window focus, on "check again"
/// and after an install; a failed read is retried on the next spawn.
pub const REGISTRY_TTL_MS: i64 = 60_000;
const NODE_VERSIONS_TRIED: usize = 8;
const WINDOWS_PROBE_TIMEOUT_MS: u64 = 8000;
/// `versionFor`'s default wait.
pub const VERSION_FOR_WAIT_MS: u64 = 2000;
/// Detections of providers other than Claude and Codex running at once (each may start a `--version` run).
pub const MAX_PARALLEL_PROBES: usize = 3;

/// One program run (`exec(file, args, {timeout, env, verbatim})`).
#[derive(Debug, Clone, PartialEq)]
pub struct ExecRequest {
    pub file: String,
    pub args: Vec<String>,
    pub timeout_ms: u64,
    pub env: Env,
    /// Windows: the arguments joined by spaces and passed untouched (`cmd.exe /d /s /c "..."`).
    pub verbatim: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ExecResult {
    pub ok: bool,
    pub stdout: String,
    pub timed_out: bool,
}

/// The I/O of the detector (`CliDetectorDeps`).
pub trait CliDeps: Send + Sync + 'static {
    fn os(&self) -> Os;
    fn home(&self) -> String;
    fn env(&self) -> Env;
    fn now(&self) -> i64;
    fn is_file(&self, path: String) -> BoxFuture<'static, bool>;
    /// Directory entries; empty when it cannot be read.
    fn read_dir(&self, path: String) -> BoxFuture<'static, Vec<String>>;
    fn read_file(&self, path: String) -> BoxFuture<'static, Option<String>>;
    /// Changes when the file at `path` is replaced: where it really is, its size and time. None when it cannot be read, or when
    /// it only starts what a version manager has chosen.
    fn file_stamp(&self, path: String) -> BoxFuture<'static, Option<String>>;
    /// Where the last known versions are kept over a restart; None: nowhere.
    fn versions_file(&self) -> Option<PathBuf>;
    /// Never fails: a program that cannot start is `ok: false`.
    fn exec(&self, request: ExecRequest) -> BoxFuture<'static, ExecResult>;
    /// The registry is read at all (Windows, not `MC_CLI_NO_REGISTRY`).
    fn has_registry(&self) -> bool;
    /// Raw Machine / User PATH; None when unreadable. The only registry access.
    fn read_windows_path(&self) -> BoxFuture<'static, Option<RegistryPath>>;
    /// The shell kind cells run (settings.shell).
    fn shell(&self) -> Option<String>;
    /// Test hook (dev-overrides builds): a PowerShell script dot-sourced instead of the user's profile; `none`: no
    /// PowerShell is asked.
    fn probe_profile(&self) -> Option<String>;
    /// Resolves once the main window was painted (or gave up waiting): providers other than Claude and Codex are never
    /// detected before it.
    fn first_paint(&self) -> BoxFuture<'static, ()>;
}

#[derive(Debug, Clone, Default)]
struct ProbeResult {
    ok: bool,
    reason: Option<CliReason>,
    path: Vec<String>,
    found: BTreeMap<CliId, String>,
    aliased: BTreeSet<CliId>,
    vars: Env,
}

/// What the user's login shell gives the programs it starts (macOS: an app opened from Finder or the Dock has none of it).
#[derive(Debug, Default)]
struct LoginShell {
    path: Vec<String>,
    vars: Env,
}

impl ProbeResult {
    fn failed(reason: CliReason) -> Self {
        Self { ok: false, reason: Some(reason), ..Default::default() }
    }
}

type Task<T> = Shared<BoxFuture<'static, T>>;

/// Starts `fut` now (a JS promise runs whether awaited or not) and shares its result; a panic gives `fallback`.
fn eager<T, F>(fut: F, fallback: T) -> Task<T>
where
    T: Clone + Send + Sync + 'static,
    F: Future<Output = T> + Send + 'static,
{
    let handle = tokio::spawn(fut);
    async move { handle.await.unwrap_or(fallback) }.boxed().shared()
}

/// Runs that are on their way, by what they ask: whoever asks the same meanwhile gets the answer of that one.
struct Joined<T>(Mutex<HashMap<String, Task<T>>>);

impl<T: Clone + Send + Sync + 'static> Joined<T> {
    fn new() -> Self {
        Self(Mutex::new(HashMap::new()))
    }

    fn join(&self, key: String, run: impl Future<Output = T> + Send + 'static, fallback: T) -> Task<T> {
        let mut runs = self.0.lock();
        runs.retain(|_, task| task.peek().is_none());
        runs.entry(key).or_insert_with(|| eager(run, fallback)).clone()
    }

    /// Whoever asks from now on starts a run of its own.
    fn clear(&self) {
        self.0.lock().clear();
    }
}

type Listener = Arc<dyn Fn(&CliStatusMap) + Send + Sync>;
/// The registry PATH entries (None = unreadable).
type RegistryTask = Task<Option<Vec<String>>>;

#[derive(Default)]
struct Inner {
    cache: CliStatusMap,
    /// Last status handed to listeners; survives a recheck so an unchanged result is not announced again.
    announced: CliStatusMap,
    /// Provider id -> (run id, task). Only the run registered here may store its result, so removing an entry discards a
    /// detection that still runs, and only that one.
    inflight: HashMap<String, (u64, Task<CliStatus>)>,
    next_id: u64,
    listeners: Vec<(u64, Listener)>,
    probe: Option<(i64, Task<ProbeResult>)>,
    /// (asked at, answer) of the last login shell that ended; an empty answer when it failed.
    login: Option<(i64, Arc<LoginShell>)>,
    /// The next program waits for a new answer of the login shell; `login` is only what it gets when that one fails.
    login_old: bool,
    /// The login shells in a row that failed.
    login_failures: u32,
    /// (read at, id, task) of the registry PATH read.
    registry: Option<(i64, u64, RegistryTask)>,
    win_probe: Option<(i64, Task<ProbeResult>)>,
    path_versions: HashMap<String, (Option<String>, i64)>,
}

/// Options of [`CliDetector::get`].
#[derive(Debug, Clone, Copy, Default)]
pub struct GetOptions {
    /// A slower detection answers `unknown` / `timeout` instead of making the caller wait (0 = wait for it).
    pub wait_ms: u64,
    pub force: bool,
}

pub struct CliDetector {
    deps: Arc<dyn CliDeps>,
    inner: Mutex<Inner>,
    /// Provider id -> `settings.providers[id].binaryPath` (1.3.0).
    overrides: Mutex<BTreeMap<String, String>>,
    /// The descriptors of the user's custom providers and endpoints (1.3.0), by id: the registry does not know them.
    customs: Mutex<BTreeMap<String, ProviderDescriptor>>,
    /// Providers other than Claude and Codex that may be detected; None = never configured (no gate).
    enabled: Mutex<Option<BTreeSet<String>>>,
    /// At most [`MAX_PARALLEL_PROBES`] provider detections at once.
    probes: tokio::sync::Semaphore,
    known: KnownVersions,
    /// The endpoints share the `--version` run of their program.
    version_runs: Joined<ExecResult>,
    /// The questions to the user's shell where one program is.
    shell_asks: Joined<Result<String, CliReason>>,
}

impl CliDetector {
    pub fn new(deps: Arc<dyn CliDeps>) -> Arc<Self> {
        Arc::new(Self {
            known: KnownVersions::new(deps.versions_file()),
            deps,
            inner: Mutex::new(Inner::default()),
            overrides: Mutex::new(BTreeMap::new()),
            customs: Mutex::new(BTreeMap::new()),
            enabled: Mutex::new(None),
            probes: tokio::sync::Semaphore::new(MAX_PARALLEL_PROBES),
            version_runs: Joined::new(),
            shell_asks: Joined::new(),
        })
    }

    fn os(&self) -> Os {
        self.deps.os()
    }

    /// Cached status, stale or not; None = never checked.
    pub fn peek(&self, cli: CliId) -> Option<CliStatus> {
        self.peek_provider(cli.as_str())
    }

    /// [`Self::peek`] for any provider id.
    pub fn peek_provider(&self, id: &str) -> Option<CliStatus> {
        self.inner.lock().cache.get(id).cloned()
    }

    /// The binary paths the user set per provider (`settings.providers[id].binaryPath`); every id whose path changed is
    /// detected again on its next `get`.
    pub fn set_binary_overrides(&self, overrides: BTreeMap<String, String>) {
        let overrides: BTreeMap<String, String> =
            overrides.into_iter().map(|(k, v)| (k, v.trim().to_string())).filter(|(_, v)| !v.is_empty()).collect();
        let changed: Vec<String> = {
            let mut current = self.overrides.lock();
            let ids: BTreeSet<&String> = current.keys().chain(overrides.keys()).collect();
            let changed = ids.into_iter().filter(|id| current.get(*id) != overrides.get(*id)).cloned().collect();
            *current = overrides;
            changed
        };
        self.drop_results(&changed);
    }

    /// The descriptors of the user's custom providers and endpoints; every id whose descriptor changed is detected again on
    /// its next `get`.
    pub fn set_custom_descriptors(&self, customs: BTreeMap<String, ProviderDescriptor>) {
        let changed: Vec<String> = {
            let mut current = self.customs.lock();
            let ids: BTreeSet<&String> = current.keys().chain(customs.keys()).collect();
            let changed = ids.into_iter().filter(|id| current.get(*id) != customs.get(*id)).cloned().collect();
            *current = customs;
            changed
        };
        self.drop_results(&changed);
    }

    /// Forgets the results of `ids`; a detection that still runs with the old settings does not land in the cache. The next
    /// result is announced even when it equals the last one: a list read in between showed no status for these ids.
    fn drop_results(&self, ids: &[String]) {
        if ids.is_empty() {
            return;
        }
        let mut g = self.inner.lock();
        for id in ids {
            g.cache.remove(id);
            g.announced.remove(id);
            g.inflight.remove(id);
        }
    }

    /// Whether `id` is one of the descriptors given to [`Self::set_custom_descriptors`].
    pub fn knows_custom(&self, id: &str) -> bool {
        self.customs.lock().contains_key(id)
    }

    /// The registry row of a provider, else the descriptor the user's settings made for it.
    fn descriptor(&self, id: &str) -> Option<ProviderDescriptor> {
        registry().get(id).cloned().or_else(|| self.customs.lock().get(id).cloned())
    }

    /// The providers other than Claude and Codex the user turned on. Once called, every other id answers `unknown` /
    /// `disabled` without a file check or a program run, and a provider that was turned off leaves the cache.
    pub fn set_enabled_providers(&self, ids: BTreeSet<String>) {
        let dropped: Vec<String> = {
            let mut enabled = self.enabled.lock();
            if enabled.as_ref() == Some(&ids) {
                return;
            }
            let g = self.inner.lock();
            let dropped = g
                .cache
                .keys()
                .chain(g.inflight.keys())
                .filter(|id| !ids.contains(*id) && !is_claude_or_codex(id))
                .cloned()
                .collect();
            *enabled = Some(ids);
            dropped
        };
        if dropped.is_empty() {
            return;
        }
        let mut g = self.inner.lock();
        for id in &dropped {
            g.cache.remove(id);
            g.announced.remove(id);
            g.inflight.remove(id);
        }
    }

    /// Claude and Codex are never gated; the others only once [`Self::set_enabled_providers`] was called.
    pub fn is_disabled(&self, id: &str) -> bool {
        !is_claude_or_codex(id) && self.enabled.lock().as_ref().is_some_and(|set| !set.contains(id))
    }

    /// The enabled providers other than Claude and Codex (empty while no set was given).
    fn enabled_providers(&self) -> Vec<ProviderId> {
        let enabled = self.enabled.lock();
        enabled.iter().flatten().filter(|id| !is_claude_or_codex(id)).filter_map(|id| ProviderId::new(id)).collect()
    }

    pub fn snapshot(&self) -> CliStatusMap {
        self.inner.lock().cache.clone()
    }

    /// Called with the whole map after every announced change; the returned id removes it ([`Self::off_change`]).
    pub fn on_change(&self, listener: impl Fn(&CliStatusMap) + Send + Sync + 'static) -> u64 {
        let mut g = self.inner.lock();
        g.next_id += 1;
        let id = g.next_id;
        g.listeners.push((id, Arc::new(listener)));
        id
    }

    pub fn off_change(&self, id: u64) {
        self.inner.lock().listeners.retain(|(i, _)| *i != id);
    }

    /// Status with caching: `found` 10 min (a stale one is returned at once and re-verified in the background),
    /// `missing` / `unknown` 30 s, concurrent calls share one detection.
    pub async fn get(self: &Arc<Self>, cli: CliId, options: GetOptions) -> CliStatus {
        self.get_provider(&cli.into(), options).await
    }

    /// [`Self::get`] for any provider: Claude and Codex take the 1.2.8 chain, the others follow their registry descriptor
    /// (an override first, then known folders, PATH and the shell unless the binary is a trap, then the fixed fallbacks).
    pub async fn get_provider(self: &Arc<Self>, id: &ProviderId, options: GetOptions) -> CliStatus {
        if self.is_disabled(id.as_str()) {
            return CliStatus::new(id.clone(), CliState::Unknown, Some(CliReason::Disabled), self.deps.now());
        }
        if !options.force {
            let cached = self.peek_provider(id.as_str());
            if let Some(cached) = cached {
                let age = self.deps.now() - cached.checked_at;
                if cached.state == CliState::Found {
                    if age > FOUND_TTL_MS {
                        drop(self.refresh(id));
                    }
                    return cached;
                }
                if age <= MISSING_TTL_MS {
                    return cached;
                }
            }
        }
        let run = self.refresh(id);
        if options.wait_ms == 0 {
            return run.await;
        }
        tokio::select! {
            status = run => status,
            _ = tokio::time::sleep(Duration::from_millis(options.wait_ms)) => {
                CliStatus::new(id.clone(), CliState::Unknown, Some(CliReason::Timeout), self.deps.now())
            }
        }
    }

    /// [`Self::get_provider`] for a start. The arguments and the config of an endpoint follow the version of OpenCode, and a
    /// wrong form is ignored without a word: its program is asked for its version every time, the user may have replaced it,
    /// and a slow one gets [`FORM_TIMEOUT_MS`] on top of `wait_ms`. A search that ended without an answer is made again too.
    pub async fn get_for_start(self: &Arc<Self>, id: &ProviderId, wait_ms: u64) -> CliStatus {
        let fits = follows_version(id.as_str());
        let last = self.peek_provider(id.as_str()).filter(|_| fits);
        let is_unknown = last.as_ref().is_some_and(|s| {
            s.state == CliState::Unknown && !matches!(s.reason, Some(CliReason::ShellAlias | CliReason::Disabled))
        });
        if is_unknown {
            let mut g = self.inner.lock();
            if g.probe.as_ref().and_then(|(_, probe)| probe.peek()).is_some_and(|probe| !probe.ok) {
                g.probe = None;
            }
        }
        let force = is_unknown || last.is_some_and(|s| s.state == CliState::Found);
        let wait_ms = if fits && wait_ms > 0 { wait_ms + FORM_TIMEOUT_MS } else { wait_ms };
        self.get_provider(id, GetOptions { wait_ms, force }).await
    }

    /// Forgets cached results (and the shell / registry snapshots); the next `get` detects again. None = Claude and Codex.
    pub fn invalidate(&self, cli: Option<CliId>) {
        let ids: Vec<&str> = match cli {
            Some(c) => vec![c.as_str()],
            None => CliId::ALL.iter().map(|c| c.as_str()).collect(),
        };
        self.forget(&ids);
    }

    /// [`Self::invalidate`] for any provider id; None = every cached provider.
    pub fn invalidate_provider(&self, id: Option<&str>) {
        match id {
            Some(id) => self.forget(&[id]),
            None => {
                let ids: Vec<String> = {
                    let g = self.inner.lock();
                    g.cache.keys().chain(g.inflight.keys()).cloned().collect()
                };
                self.forget(&ids.iter().map(String::as_str).collect::<Vec<_>>());
            }
        }
    }

    fn forget(&self, ids: &[&str]) {
        self.version_runs.clear();
        self.shell_asks.clear();
        let mut g = self.inner.lock();
        g.probe = None;
        g.login_old = true;
        g.login_failures = 0;
        g.win_probe = None;
        g.registry = None;
        for id in ids {
            g.cache.remove(*id);
            g.inflight.remove(*id);
        }
    }

    /// Explicit "check again": invalidates and detects the given CLI (or both).
    pub async fn recheck(self: &Arc<Self>, cli: Option<CliId>) -> CliStatusMap {
        self.recheck_provider(cli.map(ProviderId::from).as_ref()).await
    }

    /// [`Self::recheck`] for any provider id; None = Claude and Codex (like 1.2.8).
    pub async fn recheck_provider(self: &Arc<Self>, id: Option<&ProviderId>) -> CliStatusMap {
        let ids: Vec<ProviderId> = match id {
            Some(id) => vec![id.clone()],
            None => CliId::ALL.into_iter().map(ProviderId::from).collect(),
        };
        self.forget(&ids.iter().map(ProviderId::as_str).collect::<Vec<_>>());
        futures::future::join_all(ids.iter().map(|id| self.get_provider(id, GetOptions { wait_ms: 0, force: true }))).await;
        self.snapshot()
    }

    /// Startup scan: Claude and Codex first (like 1.2.8), then the enabled providers (after the first paint, three at a
    /// time). Never fails.
    pub async fn refresh_all(self: &Arc<Self>) -> CliStatusMap {
        self.recheck(None).await;
        self.refresh_enabled().await;
        self.snapshot()
    }

    /// The second half of [`Self::refresh_all`]: the enabled providers other than Claude and Codex.
    pub async fn refresh_enabled(self: &Arc<Self>) {
        let providers = self.enabled_providers();
        // `force` without a `forget`: the shell probe and registry PATH the scan of Claude and Codex just read are reused.
        futures::future::join_all(providers.iter().map(|id| self.get_provider(id, GetOptions { wait_ms: 0, force: true }))).await;
    }

    /// The next spawn reads the registry PATH again (window focus: the user may come back from an installer).
    pub fn invalidate_registry(&self) {
        self.inner.lock().registry = None;
    }

    /// Environment for a spawned process: on Windows the PATH is refreshed from the registry, and the folder of the detected
    /// CLI goes in front when the PATH lacks it.
    pub async fn apply_env(self: &Arc<Self>, env: Env, cli: Option<CliId>) -> Env {
        self.apply_env_for(env, cli.map(ProviderId::from).as_ref()).await
    }

    /// [`Self::apply_env`] for any provider: the found binary's folder goes first on the PATH.
    pub async fn apply_env_for(self: &Arc<Self>, env: Env, id: Option<&ProviderId>) -> Env {
        let os = self.os();
        let mut entries = split_path(get_env(&env, "PATH", os), os);
        if os.is_windows()
            && let Some(registry) = self.registry_entries().await
        {
            entries = merge_paths(&entries, &registry, os);
        }
        let status = id.and_then(|c| self.peek_provider(c.as_str()));
        if let Some(path) = status.as_ref().filter(|s| s.state == CliState::Found).and_then(|s| s.path.as_deref()) {
            entries = prepend_dir(&entries, &dirname(os, path), os);
        }
        if entries.is_empty() { env } else { with_path(&env, &join_path(&entries, os), os) }
    }

    /// [`Self::apply_env_for`] for a program that no shell of the user starts (Agent mode, scripts, a CLI's own commands): with
    /// [`Self::program_vars`] on top.
    pub async fn program_env(self: &Arc<Self>, env: Env, id: Option<&ProviderId>) -> Env {
        let os = self.os();
        self.program_vars(id).await.into_iter().fold(env, |mut env, (name, value)| {
            if name == "PATH" {
                return with_path(&env, &value, os);
            }
            if get_env(&env, &name, os).is_none() {
                env.push((name, value));
            }
            env
        })
    }

    /// [`Self::program_env`] for a script, whose consent names the program that the PATH finds. `false`: the login shell has
    /// only failed so far, so its part of the PATH is missing and the program may be another one than usual. Then the next
    /// call waits for one more try of it, [`LOGIN_TRIES`] in all.
    pub async fn script_env(self: &Arc<Self>, env: Env) -> (Env, bool) {
        if self.login_is_late() {
            self.shell_probe(&clean_env(&self.deps.env())).await;
        }
        let late = self.login_is_late();
        let env = self.program_env(env, None).await;
        (env, !late && !self.login_is_late())
    }

    fn login_is_late(&self) -> bool {
        let g = self.inner.lock();
        (1..LOGIN_TRIES).contains(&g.login_failures) && g.login.as_ref().is_none_or(|(_, login)| login.path.is_empty())
    }

    /// The variables a program needs on top of the app's own environment to find what it finds in a cell. The PATH has, in this
    /// order, the folder of the CLI of `id` when no other entry is it, the user's login shell (macOS), the app's PATH, the
    /// registry (Windows) and the usual folders of command line tools. The login shell runs once: later calls get its last
    /// answer, and an old one is read again in the background.
    pub async fn program_vars(self: &Arc<Self>, id: Option<&ProviderId>) -> Env {
        let os = self.os();
        let env = clean_env(&self.deps.env());
        let login = self.login_shell(&env).await;
        let own = merge_paths(&login.path, &self.path_entries(&env).await.0, os);
        let mut entries = merge_paths(&own, &self.known_dirs(&env).await, os);
        // A relative one would depend on the folder of the program.
        entries.retain(|dir| is_absolute(os, dir));
        let status = id.and_then(|id| self.peek_provider(id.as_str())).filter(|s| s.state == CliState::Found);
        if let Some(path) = status.and_then(|s| s.path) {
            entries = prepend_dir(&entries, &dirname(os, &path), os);
        }
        let mut vars = vec![("PATH".to_string(), join_path(&entries, os))];
        vars.extend(login.vars.iter().filter(|(name, _)| get_env(&env, name, os).is_none()).cloned());
        vars
    }

    async fn login_shell(self: &Arc<Self>, env: &Env) -> Arc<LoginShell> {
        if self.os().is_windows() {
            return Arc::default();
        }
        let known = {
            let g = self.inner.lock();
            g.login.clone().filter(|_| !g.login_old)
        };
        match known {
            Some((at, login)) => {
                let ttl = if login.path.is_empty() { MISSING_TTL_MS } else { FOUND_TTL_MS };
                if self.deps.now() - at > ttl {
                    drop(self.shell_probe(env));
                }
                login
            }
            None => {
                self.shell_probe(env).await;
                self.inner.lock().login.clone().map(|(_, login)| login).unwrap_or_default()
            }
        }
    }

    /// Version of the binary a cell started with `env` really runs (the first one on its PATH may be an older install than the
    /// detected one). None when unknown or slower than `wait_ms`. A command the user's shell resolves itself keeps the detected
    /// version.
    pub async fn version_for(self: &Arc<Self>, cli: CliId, env: &Env, wait_ms: u64) -> Option<String> {
        let os = self.os();
        let detected = self.peek(cli);
        if let Some(d) = &detected
            && d.state == CliState::Found
            && d.source == Some(CliSource::Shell)
        {
            return d.version.clone();
        }
        let names = executable_names(cli, os, get_env(env, "PATHEXT", os));
        let mut first: Option<String> = None;
        'dirs: for dir in split_path(get_env(env, "PATH", os), os) {
            for name in &names {
                let full = join(os, &[&dir, name]);
                if self.deps.is_file(full.clone()).await {
                    first = Some(full);
                    break 'dirs;
                }
            }
        }
        let same = |a: &str, b: &str| if os.is_windows() { a.to_lowercase() == b.to_lowercase() } else { a == b };
        let detected_version = detected.as_ref().and_then(|d| d.version.clone());
        let Some(first) = first else { return detected_version };
        if let Some(dp) = detected.as_ref().and_then(|d| d.path.as_deref())
            && same(&dirname(os, &first), &dirname(os, dp))
        {
            return detected_version;
        }
        if let Some((version, at)) = self.inner.lock().path_versions.get(&first).cloned()
            && self.deps.now() - at <= FOUND_TTL_MS
        {
            return version;
        }
        let me = self.clone();
        let path = first.clone();
        let run = eager(
            async move {
                let status = me.verify(cli.into(), path.clone(), CliSource::Path, &[]).await;
                let now = me.deps.now();
                me.inner.lock().path_versions.insert(path, (status.version.clone(), now));
                status.version
            },
            None,
        );
        tokio::select! {
            v = run => v,
            _ = tokio::time::sleep(Duration::from_millis(wait_ms)) => None,
        }
    }

    fn refresh(self: &Arc<Self>, provider: &ProviderId) -> Task<CliStatus> {
        let key = provider.as_str().to_string();
        let mut g = self.inner.lock();
        if let Some((_, task)) = g.inflight.get(&key) {
            return task.clone();
        }
        g.next_id += 1;
        let id = g.next_id;
        let me = self.clone();
        let provider = provider.clone();
        let fallback = CliStatus::new(provider.clone(), CliState::Unknown, Some(CliReason::ProbeFailed), self.deps.now());
        let task = eager(
            async move {
                let status = me.detect_any(&provider).await;
                me.store(id, status.clone());
                status
            },
            fallback,
        );
        g.inflight.insert(key, (id, task.clone()));
        task
    }

    /// Ends the detection `run`: its result lands in the cache and is announced when it changed.
    fn store(&self, run: u64, status: CliStatus) {
        let key = status.cli.as_str().to_string();
        // Read before `inner` is locked (`set_enabled_providers` takes the locks in this order).
        let disabled = self.is_disabled(&key);
        let notify = {
            let mut g = self.inner.lock();
            // A recheck or a settings change that came meanwhile owns the cache; this older result only goes to its own callers.
            if g.inflight.get(&key).is_none_or(|(id, _)| *id != run) {
                return;
            }
            g.inflight.remove(&key);
            // A provider turned off while it was being detected stays out of the map.
            if disabled {
                return;
            }
            let previous = g.announced.get(&key).cloned();
            g.cache.insert(key.clone(), status.clone());
            g.announced.insert(key, status.clone());
            if previous.is_none() || !same_status(previous.as_ref(), Some(&status)) {
                Some((g.cache.clone(), g.listeners.iter().map(|(_, l)| l.clone()).collect::<Vec<_>>()))
            } else {
                None
            }
        };
        if let Some((map, listeners)) = notify {
            for l in listeners {
                l(&map);
            }
        }
    }

    async fn in_dir(&self, dir: &str, names: &[String]) -> Option<String> {
        for name in names {
            let full = join(self.os(), &[dir, name]);
            if self.deps.is_file(full.clone()).await {
                return Some(full);
            }
        }
        None
    }

    async fn detect(self: &Arc<Self>, cli: CliId) -> CliStatus {
        let os = self.os();
        let env = self.deps.env();
        let names = executable_names(cli, os, get_env(&env, "PATHEXT", os));

        for dir in self.known_dirs(&env).await {
            if let Some(hit) = self.in_dir(&dir, &names).await {
                return self.verify(cli.into(), hit, CliSource::Known, &[]).await;
            }
        }

        let (entries, complete) = self.path_entries(&env).await;
        for dir in &entries {
            if let Some(hit) = self.in_dir(dir, &names).await {
                return self.verify(cli.into(), hit, CliSource::Path, &[]).await;
            }
        }

        let mut probe_reason: Option<CliReason> = None;
        if !os.is_windows() {
            let probe = self.shell_probe(&env).await;
            if probe.ok {
                if let Some(direct) = probe.found.get(&cli)
                    && self.deps.is_file(direct.clone()).await
                {
                    return self.verify(cli.into(), direct.clone(), CliSource::Shell, &[]).await;
                }
                for dir in &probe.path {
                    if let Some(hit) = self.in_dir(dir, &names).await {
                        return self.verify(cli.into(), hit, CliSource::Shell, &[]).await;
                    }
                }
                // An alias or function is not a file, but a cell (login shell) can run it: never a "missing" verdict.
                if probe.aliased.contains(&cli) {
                    probe_reason = Some(CliReason::ShellAlias);
                }
            } else {
                probe_reason = Some(probe.reason.unwrap_or(CliReason::ProbeFailed));
            }
        } else if self.windows_probe_shell().is_some() {
            // The user's PowerShell (profile loaded, like a cell) may know the command by a PATH the profile builds, or as an alias.
            let probe = self.windows_shell_probe(&env, &entries).await;
            if probe.ok {
                let direct = probe.found.get(&cli).cloned();
                if let Some(direct) = &direct
                    && self.deps.is_file(direct.clone()).await
                {
                    return self.verify(cli.into(), direct.clone(), CliSource::Shell, &[]).await;
                }
                if direct.is_some() || probe.aliased.contains(&cli) {
                    probe_reason = Some(CliReason::ShellAlias);
                }
            } else {
                probe_reason = Some(probe.reason.unwrap_or(CliReason::ProbeFailed));
            }
        }

        let checked_at = self.deps.now();
        // Not finding it is only a verdict when every place was really searched.
        if let Some(reason) = probe_reason {
            return CliStatus::new(cli, CliState::Unknown, Some(reason), checked_at);
        }
        if !complete {
            return CliStatus::new(cli, CliState::Unknown, Some(CliReason::RegistryFailed), checked_at);
        }
        CliStatus::new(cli, CliState::Missing, Some(CliReason::NotOnPath), checked_at)
    }

    /// Whether only a cell can start the command of `id`: an alias or a function of the user's shell, or a path that depends
    /// on the folder. Looking for it again does not change that.
    pub fn only_in_a_cell(&self, id: &str) -> bool {
        let Some(status) = self.peek_provider(id).filter(|s| s.state == CliState::Unknown) else { return false };
        let relative = |d: ProviderDescriptor| d.binary.contains(['/', '\\']) && !is_absolute(self.os(), &d.binary);
        status.reason == Some(CliReason::ShellAlias) || self.descriptor(id).is_some_and(relative)
    }

    /// The binary path the user set for a provider: settings first, then `UNIMUX_<ID>_PATH`.
    fn override_for(&self, id: &ProviderId) -> Option<String> {
        if let Some(path) = self.overrides.lock().get(id.as_str()) {
            return Some(path.clone());
        }
        let env = self.deps.env();
        get_env(&env, &id.path_env_override(), self.os()).map(str::trim).filter(|v| !v.is_empty()).map(str::to_string)
    }

    /// Spec 5.3.3: (1) the override (no further search: the user asked for that file), (2) Claude and Codex unchanged,
    /// (3) the descriptor's own chain.
    async fn detect_any(self: &Arc<Self>, id: &ProviderId) -> CliStatus {
        if CliId::from_provider(id).is_some() {
            return self.detect_now(id).await;
        }
        // Providers other than Claude and Codex: never before the first paint, and only a few at once.
        self.deps.first_paint().await;
        // The endpoints share the runs of their search: waiting for a turn would only add up their time.
        if follows_version(id.as_str()) {
            return self.detect_now(id).await;
        }
        let Ok(_permit) = self.probes.acquire().await else {
            return CliStatus::new(id.clone(), CliState::Unknown, Some(CliReason::ProbeFailed), self.deps.now());
        };
        self.detect_now(id).await
    }

    async fn detect_now(self: &Arc<Self>, id: &ProviderId) -> CliStatus {
        let descriptor = self.descriptor(id.as_str());
        let descriptor = descriptor.as_ref();
        if let Some(path) = self.override_for(id) {
            if !self.deps.is_file(path.clone()).await {
                return CliStatus::new(id.clone(), CliState::Missing, Some(CliReason::OverrideMissing), self.deps.now());
            }
            if descriptor.is_some_and(|d| is_trap(d, &path)) {
                return CliStatus::new(id.clone(), CliState::Missing, Some(CliReason::Trap), self.deps.now());
            }
            let args = descriptor.map(|d| d.version_args.as_slice()).unwrap_or(&[]);
            return self.verify(id.clone(), path, CliSource::Override, args).await;
        }
        if let Some(cli) = CliId::from_provider(id) {
            return self.detect(cli).await;
        }
        match descriptor {
            // A custom command that is a path: that file and nothing else. A relative one (or `~/x`) depends on the cell's
            // folder and shell, so nothing is claimed about it (never blocks a spawn).
            Some(d) if d.binary.contains(['/', '\\']) => {
                if !is_absolute(self.os(), &d.binary) {
                    return CliStatus::new(id.clone(), CliState::Unknown, Some(CliReason::ProbeFailed), self.deps.now());
                }
                if !self.deps.is_file(d.binary.clone()).await {
                    return CliStatus::new(id.clone(), CliState::Missing, Some(CliReason::NotOnPath), self.deps.now());
                }
                self.verify(id.clone(), d.binary.clone(), CliSource::Override, &d.version_args).await
            }
            Some(d) => self.detect_provider(id, d).await,
            // Nothing is known about this id (never blocks a spawn).
            None => CliStatus::new(id.clone(), CliState::Unknown, Some(CliReason::ProbeFailed), self.deps.now()),
        }
    }

    /// A registry provider other than Claude and Codex: known folders, PATH and the user's shell for `binary` (skipped when
    /// the binary itself is a trap), then the fixed fallback folders. A trap found on the way is refused, never run.
    async fn detect_provider(self: &Arc<Self>, id: &ProviderId, d: &ProviderDescriptor) -> CliStatus {
        let os = self.os();
        let env = self.deps.env();
        let names = executable_names_for(&d.binary, os, get_env(&env, "PATHEXT", os));
        let args = d.version_args.as_slice();
        let mut saw_trap = false;
        let mut probe_reason: Option<CliReason> = None;
        let mut complete = true;
        // Where a shell that gives no answer has it, most likely.
        let last = match self.known.found().filter(|path| runs_opencode(d) && !is_trap(d, path)) {
            Some(path) if self.deps.is_file(path.clone()).await => Some(path),
            _ => None,
        };

        if !is_trap(d, &d.binary) {
            for dir in self.known_dirs(&env).await {
                if let Some(hit) = self.in_dir(&dir, &names).await {
                    if is_trap(d, &hit) {
                        saw_trap = true;
                        continue;
                    }
                    return self.verify(id.clone(), hit, CliSource::Known, args).await;
                }
            }

            let (entries, path_complete) = self.path_entries(&env).await;
            complete = path_complete;
            for dir in &entries {
                if let Some(hit) = self.in_dir(dir, &names).await {
                    if is_trap(d, &hit) {
                        saw_trap = true;
                        continue;
                    }
                    return self.verify(id.clone(), hit, CliSource::Path, args).await;
                }
            }

            if !os.is_windows() {
                let probe = self.shell_probe(&env).await;
                // A start that follows the version gives a slow shell more time, unless it knows where to look.
                let is_patient = follows_version(id.as_str()) && last.is_none();
                if probe.ok || is_patient && probe.reason == Some(CliReason::Timeout) {
                    for dir in &probe.path {
                        if let Some(hit) = self.in_dir(dir, &names).await {
                            if is_trap(d, &hit) {
                                saw_trap = true;
                                continue;
                            }
                            return self.verify(id.clone(), hit, CliSource::Shell, args).await;
                        }
                    }
                    let timeout_ms = if is_patient { FORM_TIMEOUT_MS } else { EXEC_TIMEOUT_MS };
                    match self.ask_shell(&env, &entries, &d.binary, timeout_ms).await {
                        Ok(value) => match posix_probe_one_hit(&value) {
                            ProbeOneHit::File(direct) if is_trap(d, &direct) => saw_trap = true,
                            ProbeOneHit::File(direct) => {
                                if self.deps.is_file(direct.clone()).await {
                                    return self.verify(id.clone(), direct, CliSource::Shell, args).await;
                                }
                            }
                            ProbeOneHit::Alias => probe_reason = Some(CliReason::ShellAlias),
                            ProbeOneHit::Unknown => {}
                        },
                        Err(reason) => probe_reason = Some(reason),
                    }
                } else {
                    probe_reason = Some(probe.reason.unwrap_or(CliReason::ProbeFailed));
                }
            } else if self.windows_probe_shell().is_some() {
                match self.ask_shell(&env, &entries, &d.binary, WINDOWS_PROBE_TIMEOUT_MS).await {
                    Ok(value) => match windows_probe_one_hit(&value) {
                        ProbeOneHit::File(direct) if is_trap(d, &direct) => saw_trap = true,
                        ProbeOneHit::File(direct) => {
                            if self.deps.is_file(direct.clone()).await {
                                return self.verify(id.clone(), direct, CliSource::Shell, args).await;
                            }
                            probe_reason = Some(CliReason::ShellAlias);
                        }
                        ProbeOneHit::Alias => probe_reason = Some(CliReason::ShellAlias),
                        ProbeOneHit::Unknown => {}
                    },
                    Err(reason) => probe_reason = Some(reason),
                }
            }
        }

        let is_open = probe_reason.map_or(!complete, |reason| reason != CliReason::ShellAlias);
        if let Some(path) = last.filter(|_| is_open) {
            return self.verify(id.clone(), path, CliSource::Shell, args).await;
        }

        // Fixed install folders: the only place a binary whose name is also a trap is accepted.
        let home = self.deps.home();
        let lookup = |name: &str| get_env(&env, name, os).filter(|v| !v.is_empty()).map(str::to_string);
        let fallbacks = if os.is_windows() { &d.windows_fallbacks } else { &d.mac_fallbacks };
        for dir in fallbacks {
            let Some(dir) = expand_placeholders(dir, &home, &lookup) else { continue };
            if let Some(hit) = self.in_dir(&dir, &names).await {
                return self.verify(id.clone(), hit, CliSource::Fallback, args).await;
            }
        }

        let checked_at = self.deps.now();
        if let Some(reason) = probe_reason {
            return CliStatus::new(id.clone(), CliState::Unknown, Some(reason), checked_at);
        }
        if !complete {
            return CliStatus::new(id.clone(), CliState::Unknown, Some(CliReason::RegistryFailed), checked_at);
        }
        let reason = if saw_trap { CliReason::Trap } else { CliReason::NotOnPath };
        CliStatus::new(id.clone(), CliState::Missing, Some(reason), checked_at)
    }

    /// The providers of the registry whose program lies on this disk: a look into the folders of the search, without a program
    /// or a shell being started, so one that only the user's shell knows is missing here. Also those that are turned off.
    pub async fn on_disk(self: &Arc<Self>) -> Vec<String> {
        let os = self.os();
        let env = self.deps.env();
        let home = self.deps.home();
        let lookup = |name: &str| get_env(&env, name, os).map(str::to_string);
        let mut dirs = self.known_dirs(&env).await;
        dirs.extend(self.path_entries(&env).await.0);
        let mut seen = std::collections::HashSet::new();
        dirs.retain(|dir| seen.insert(dir.clone()));
        let mut found = Vec::new();
        for d in &registry().providers {
            let Some(id) = ProviderId::new(&d.id) else { continue };
            // The user named the file: no other one counts.
            if let Some(path) = self.override_for(&id) {
                if self.deps.is_file(path).await {
                    found.push(d.id.clone());
                }
                continue;
            }
            let names = executable_names_for(&d.binary, os, get_env(&env, "PATHEXT", os));
            // A trap is another program of that name: only the folders of the vendor tell.
            let shared: &[String] = if is_trap(d, &d.binary) { &[] } else { &dirs };
            let own = if os.is_windows() { &d.windows_fallbacks } else { &d.mac_fallbacks };
            let own = own.iter().filter_map(|dir| expand_placeholders(dir, &home, &lookup));
            for dir in shared.iter().cloned().chain(own) {
                if self.in_dir(&dir, &names).await.is_some() {
                    found.push(d.id.clone());
                    break;
                }
            }
        }
        found
    }

    async fn known_dirs(&self, env: &Env) -> Vec<String> {
        let os = self.os();
        let home = self.deps.home();
        let mut dirs = known_cli_dirs(os, env, &home);
        let from_env = |dirs: &mut Vec<String>, name: &str, sub: Option<&str>| {
            if let Some(value) = get_env(env, name, os).filter(|v| !v.is_empty()) {
                dirs.push(match sub {
                    Some(sub) => join(os, &[value, sub]),
                    None => value.to_string(),
                });
            }
        };
        from_env(&mut dirs, "NVM_BIN", None);
        from_env(&mut dirs, "VOLTA_HOME", Some("bin"));
        from_env(&mut dirs, "BUN_INSTALL", Some("bin"));
        from_env(&mut dirs, "PNPM_HOME", None);
        let prefix = get_env(env, "npm_config_prefix", os).or_else(|| get_env(env, "NPM_CONFIG_PREFIX", os));
        if let Some(prefix) = prefix.filter(|p| !p.is_empty()) {
            dirs.push(if os.is_windows() { prefix.to_string() } else { join(os, &[prefix, "bin"]) });
        }
        if let Some(npmrc) = self.deps.read_file(join(os, &[&home, ".npmrc"])).await
            && let Some(dir) = npm_prefix_bin_dir(&npmrc, os, &home)
        {
            dirs.push(dir);
        }
        for (root, suffix) in versioned_cli_dirs(os, &home) {
            let versions = sort_versions_desc(&self.deps.read_dir(root.clone()).await);
            for version in versions.into_iter().take(NODE_VERSIONS_TRIED) {
                let mut parts: Vec<&str> = vec![&root, &version];
                if !suffix.is_empty() {
                    parts.extend(suffix.split('/'));
                }
                dirs.push(join(os, &parts));
            }
        }
        let mut seen = std::collections::HashSet::new();
        dirs.retain(|d| seen.insert(d.clone()));
        dirs
    }

    async fn path_entries(self: &Arc<Self>, env: &Env) -> (Vec<String>, bool) {
        let os = self.os();
        let base = split_path(get_env(env, "PATH", os), os);
        if !os.is_windows() || !self.deps.has_registry() {
            return (base, true);
        }
        let registry = self.registry_entries().await;
        let complete = registry.is_some();
        (merge_paths(&base, &registry.unwrap_or_default(), os), complete)
    }

    async fn registry_entries(self: &Arc<Self>) -> Option<Vec<String>> {
        if !self.deps.has_registry() {
            return None;
        }
        let task = {
            let mut g = self.inner.lock();
            match &g.registry {
                Some((at, _, task)) if self.deps.now() - *at <= REGISTRY_TTL_MS => task.clone(),
                _ => {
                    g.next_id += 1;
                    let id = g.next_id;
                    let me = self.clone();
                    let task = eager(
                        async move {
                            let raw = me.deps.read_windows_path().await;
                            let entries = raw.map(|r| registry_path_entries(&r, &me.deps.env()));
                            if entries.is_none() {
                                let mut g = me.inner.lock();
                                if g.registry.as_ref().is_some_and(|(_, i, _)| *i == id) {
                                    g.registry = None;
                                }
                            }
                            entries
                        },
                        None,
                    );
                    g.registry = Some((self.deps.now(), id, task.clone()));
                    task
                }
            }
        };
        task.await
    }

    /// Cells use PowerShell kinds with their profile; cmd.exe has no profile worth asking, and a harness run asks none.
    fn windows_probe_shell(&self) -> Option<&'static str> {
        if self.deps.probe_profile().as_deref() == Some("none") {
            return None;
        }
        match self.deps.shell().as_deref() {
            Some("cmd") => None,
            Some("pwsh") => Some("pwsh"),
            _ => Some("powershell"),
        }
    }

    fn shell_probe(self: &Arc<Self>, env: &Env) -> Task<ProbeResult> {
        let mut g = self.inner.lock();
        if let Some((at, task)) = &g.probe
            && self.deps.now() - *at <= MISSING_TTL_MS
        {
            return task.clone();
        }
        let me = self.clone();
        let env = env.clone();
        let at = self.deps.now();
        let probe = async move {
            let probe = me.run_probe(env).await;
            let mut g = me.inner.lock();
            g.login_old = false;
            g.login_failures = if probe.ok { 0 } else { g.login_failures.saturating_add(1) };
            // A shell that fails now and then does not take the last good answer away.
            if probe.ok || g.login.as_ref().is_none_or(|(_, last)| last.path.is_empty()) {
                g.login = Some((at, Arc::new(LoginShell { path: probe.path.clone(), vars: probe.vars.clone() })));
            }
            drop(g);
            probe
        };
        let task = eager(probe, ProbeResult::failed(CliReason::ProbeFailed));
        g.probe = Some((at, task.clone()));
        task
    }

    fn windows_shell_probe(self: &Arc<Self>, env: &Env, entries: &[String]) -> Task<ProbeResult> {
        let mut g = self.inner.lock();
        if let Some((at, task)) = &g.win_probe
            && self.deps.now() - *at <= MISSING_TTL_MS
        {
            return task.clone();
        }
        let me = self.clone();
        let env = env.clone();
        let entries = entries.to_vec();
        let task = eager(async move { me.run_windows_probe(env, entries).await }, ProbeResult::failed(CliReason::ProbeFailed));
        g.win_probe = Some((self.deps.now(), task.clone()));
        task
    }

    /// `powershell -Command Get-Command ...` with the profile loaded; stdin closed, time and output capped.
    async fn run_windows_probe(&self, env: Env, entries: Vec<String>) -> ProbeResult {
        let run = self
            .run_powershell(&env, &entries, windows_command_probe_script(), |out| {
                let parsed = parse_windows_command_probe(out);
                parsed.ran.then_some(parsed)
            })
            .await;
        match run {
            Ok(parsed) => ProbeResult { ok: true, found: parsed.found, aliased: parsed.aliased, ..ProbeResult::default() },
            Err(reason) => ProbeResult::failed(reason),
        }
    }

    /// Asks the user's shell for one program; providers that run the same one share the answer.
    fn ask_shell(
        self: &Arc<Self>,
        env: &Env,
        entries: &[String],
        binary: &str,
        timeout_ms: u64,
    ) -> Task<Result<String, CliReason>> {
        let key = format!("{timeout_ms} {binary}");
        let (me, env, entries, binary) = (self.clone(), env.clone(), entries.to_vec(), binary.to_string());
        let ask = async move {
            if me.os().is_windows() {
                me.run_windows_probe_one(&env, &entries, &binary).await
            } else {
                me.run_probe_one(&env, &binary, timeout_ms).await
            }
        };
        self.shell_asks.join(key, ask, Err(CliReason::ProbeFailed))
    }

    /// The one-binary PowerShell probe of a registry provider (`__AJZ_BIN__=<CommandType>|<Source>`).
    async fn run_windows_probe_one(&self, env: &Env, entries: &[String], binary: &str) -> Result<String, CliReason> {
        let Some(script) = windows_command_probe_script_one(binary) else { return Err(CliReason::ProbeFailed) };
        self.run_powershell(env, entries, script, parse_probe_one).await
    }

    /// Runs `script` in the user's PowerShell (pwsh first when cells use it); `parse` returning None means the shell did not
    /// get as far as printing a marker, and the next shell is tried.
    async fn run_powershell<T>(
        &self,
        env: &Env,
        entries: &[String],
        script: String,
        parse: impl Fn(&str) -> Option<T>,
    ) -> Result<T, CliReason> {
        let os = self.os();
        let args: Vec<String> = match self.deps.probe_profile() {
            Some(profile) => vec![
                "-NoLogo".into(),
                "-NoProfile".into(),
                "-NonInteractive".into(),
                "-Command".into(),
                format!(". '{}'; {script}", profile.replace('\'', "''")),
            ],
            None => vec!["-NoLogo".into(), "-NonInteractive".into(), "-Command".into(), script],
        };
        let run_env = with_path(&clean_env(env), &join_path(entries, os), os);
        let files: &[&str] =
            if self.windows_probe_shell() == Some("pwsh") { &["pwsh.exe", "powershell.exe"] } else { &["powershell.exe"] };
        let mut timed_out = false;
        for file in files {
            let result = self
                .deps
                .exec(ExecRequest {
                    file: file.to_string(),
                    args: args.clone(),
                    timeout_ms: WINDOWS_PROBE_TIMEOUT_MS,
                    env: run_env.clone(),
                    verbatim: false,
                })
                .await;
            if let Some(parsed) = parse(&result.stdout) {
                return Ok(parsed);
            }
            timed_out = timed_out || result.timed_out;
        }
        Err(if timed_out { CliReason::Timeout } else { CliReason::ProbeFailed })
    }

    /// The shell cells run does the login probe; `$SHELL` only when that one is not there.
    async fn probe_shell_file(&self, env: &Env) -> String {
        let os = self.os();
        if let Some(configured) = self.deps.shell() {
            let file = posix_shell_file(Some(&configured), os);
            if self.deps.is_file(file.to_string()).await {
                return file.to_string();
            }
        }
        match get_env(env, "SHELL", os).filter(|s| !s.is_empty()) {
            Some(s) => s.to_string(),
            None => if os == Os::Mac { "/bin/zsh" } else { "/bin/bash" }.to_string(),
        }
    }

    /// The login shell prints marker lines (rc files may print anything else); this also harvests the user's real PATH.
    async fn run_probe(&self, env: Env) -> ProbeResult {
        let shell = self.probe_shell_file(&env).await;
        let script = if shell.starts_with('/') { shell_probe_script(&shell) } else { None };
        let Some(script) = script else { return ProbeResult::failed(CliReason::ProbeFailed) };
        let mut run_env = clean_env(&env);
        run_env.push(("Unimux_PROBE".into(), "1".into()));
        let result = self
            .deps
            .exec(ExecRequest {
                file: shell,
                args: vec!["-ilc".into(), script.into()],
                timeout_ms: EXEC_TIMEOUT_MS,
                env: run_env,
                verbatim: false,
            })
            .await;
        let parsed = parse_shell_probe(&result.stdout);
        if parsed.path.is_empty() {
            return ProbeResult::failed(if result.timed_out { CliReason::Timeout } else { CliReason::ProbeFailed });
        }
        let ShellProbe { path, found, aliased, vars } = parsed;
        ProbeResult { ok: true, reason: None, path, found, aliased, vars }
    }

    /// `command -v <binary>` in the login shell (only shells the 1.2.8 probe supports); Err when no marker came back.
    async fn run_probe_one(&self, env: &Env, binary: &str, timeout_ms: u64) -> Result<String, CliReason> {
        let shell = self.probe_shell_file(env).await;
        let supported = shell.starts_with('/') && shell_probe_script(&shell).is_some();
        let Some(script) = shell_probe_script_one(binary).filter(|_| supported) else { return Err(CliReason::ProbeFailed) };
        let mut run_env = clean_env(env);
        run_env.push(("Unimux_PROBE".into(), "1".into()));
        let result = self
            .deps
            .exec(ExecRequest { file: shell, args: vec!["-ilc".into(), script], timeout_ms, env: run_env, verbatim: false })
            .await;
        parse_probe_one(&result.stdout).ok_or(if result.timed_out { CliReason::Timeout } else { CliReason::ProbeFailed })
    }

    /// `<bin> --version` (or the descriptor's `versionArgs`; empty = `--version`); the file existing is what makes it
    /// `found`, the version is a bonus (fail open). An OpenCode too slow to answer has the version it told before.
    async fn verify(self: &Arc<Self>, cli: ProviderId, path: String, source: CliSource, version_args: &[String]) -> CliStatus {
        let os = self.os();
        let base = |reason: Option<CliReason>, version: Option<String>, now: i64| CliStatus {
            cli: cli.clone(),
            state: CliState::Found,
            path: Some(path.clone()),
            version,
            source: Some(source),
            reason,
            checked_at: now,
        };
        let checked_at = self.deps.now();
        let env = clean_env(&self.deps.env());
        // Shims (npm, nvm) start `node` from the PATH, which usually sits next to them.
        let beside = |env: &Env| {
            let entries = prepend_dir(&split_path(get_env(env, "PATH", os), os), &dirname(os, &path), os);
            with_path(env, &join_path(&entries, os), os)
        };
        let exec_env = beside(&env);
        let mut file = path.clone();
        let version_args: Vec<String> =
            if version_args.is_empty() { vec!["--version".to_string()] } else { version_args.to_vec() };
        let mut args = version_args.clone();
        let mut verbatim = false;
        // Windows: through cmd.exe, also for an .exe (CreateProcess of a 300 MB codex.exe takes ~0.8 s; started by cmd.exe that
        // wait is cmd's). An .exe whose path cannot be quoted is run directly.
        let lower = path.to_lowercase();
        let shim = lower.ends_with(".cmd") || lower.ends_with(".bat");
        let quoted = quote_for_cmd(&path);
        if os.is_windows() && (shim || quoted.is_some()) {
            // Inside quotes `& | < > ^` are literal (`C:\Users\R&D` works); only `"`, `%` and line breaks cannot be quoted.
            let Some(quoted) = quoted else { return base(Some(CliReason::VersionFailed), None, checked_at) };
            file = get_env(&env, "ComSpec", os).filter(|c| !c.is_empty()).unwrap_or("cmd.exe").to_string();
            args = vec!["/d".into(), "/s".into(), "/c".into(), format!("\"{quoted} {}\"", version_args.join(" "))];
            verbatim = true;
        }
        let descriptor = self.descriptor(cli.as_str());
        let descriptor = descriptor.as_ref();
        let parse = |result: &ExecResult| match descriptor {
            Some(d) => unimux_providers::version::parse_version(d, &result.stdout),
            None => parse_version(&result.stdout),
        };
        let is_kept = descriptor.is_some_and(runs_opencode);
        if is_kept && source != CliSource::Override {
            self.known.set_found(&path);
        }
        let read_stamp = async || if is_kept { self.deps.file_stamp(path.clone()).await } else { None };
        let mut stamp = read_stamp().await;
        let mut is_again = false;
        let (result, parsed) = loop {
            let known = stamp.as_deref().and_then(|stamp| self.known.get(&path, stamp));
            // Only a version that nobody knows yet is worth a long wait.
            let is_patient = follows_version(cli.as_str()) && known.is_none();
            let timeout_ms = if is_patient { FORM_TIMEOUT_MS } else { EXEC_TIMEOUT_MS };
            let request = ExecRequest { file: file.clone(), args: args.clone(), timeout_ms, env: exec_env.clone(), verbatim };
            let mut result = if follows_version(cli.as_str()) {
                let key = format!("{path}\n{}", stamp.as_deref().unwrap_or_default());
                let (me, request) = (self.clone(), request.clone());
                self.version_runs.join(key, async move { me.deps.exec(request).await }, ExecResult::default()).await
            } else {
                self.deps.exec(request.clone()).await
            };
            let mut parsed = parse(&result);
            if parsed.is_none() && !result.ok && !result.timed_out {
                // `node` may be somewhere else: only the user's shell or a newer PATH knows.
                let env = beside(&self.program_env(env.clone(), None).await);
                if env != request.env {
                    result = self.deps.exec(ExecRequest { env, ..request }).await;
                    parsed = parse(&result);
                }
            }
            let now = read_stamp().await;
            let is_same = now == stamp;
            if !is_same {
                // Replaced while it ran: that was the answer of the old one.
                stamp = now.filter(|_| !is_again);
            }
            if is_same || is_again {
                break (result, parsed);
            }
            is_again = true;
        };
        if let Some(version) = parsed {
            if let Some(stamp) = &stamp {
                self.known.set(&path, stamp, &version);
            }
            return base(None, Some(version), checked_at);
        }
        // An npm `.cmd` shim of a new provider that did not answer: the version of the package it starts.
        if os.is_windows()
            && lower.ends_with(".cmd")
            && CliId::from_provider(&cli).is_none()
            && let Some(version) = self.shim_package_version(&path, descriptor).await
        {
            return base(None, Some(version), checked_at);
        }
        if result.timed_out {
            let last = stamp.and_then(|stamp| self.known.get(&path, &stamp));
            return base(Some(CliReason::Timeout), last, checked_at);
        }
        base(Some(CliReason::VersionFailed), None, checked_at)
    }

    /// `<shim dir>\node_modules\<pkg>\package.json` `version` for a descriptor whose `versionSource` is `npm:<pkg>`; OpenCode
    /// may come from the package of its first release line too.
    async fn shim_package_version(&self, shim: &str, descriptor: Option<&ProviderDescriptor>) -> Option<String> {
        let d = descriptor?;
        let pkg = d.update.version_source.strip_prefix("npm:")?;
        let older = runs_opencode(d).then_some(OPENCODE_1_PACKAGE);
        for pkg in [Some(pkg), older].into_iter().flatten() {
            if let Some(version) = self.package_version(shim, pkg).await {
                return Some(version);
            }
        }
        None
    }

    async fn package_version(&self, shim: &str, pkg: &str) -> Option<String> {
        let os = self.os();
        if pkg.is_empty() || pkg.split('/').any(|part| part.is_empty() || part == "." || part == "..") {
            return None;
        }
        let dir = dirname(os, shim);
        let mut parts: Vec<&str> = vec![&dir, "node_modules"];
        parts.extend(pkg.split('/'));
        parts.push("package.json");
        let text = self.deps.read_file(join(os, &parts)).await?;
        let json: serde_json::Value = serde_json::from_str(&text).ok()?;
        let version = json.get("version")?.as_str()?.trim();
        // Only a real version, never other text of the file.
        (unimux_providers::version::semver_first(version).as_deref() == Some(version)).then(|| version.to_string())
    }
}

/// Whether the arguments and the config of a provider follow the version of its program: an endpoint runs OpenCode 1 or 2.
pub fn follows_version(id: &str) -> bool {
    id.starts_with("endpoint-")
}

fn runs_opencode(d: &ProviderDescriptor) -> bool {
    d.binary == "opencode"
}

fn is_claude_or_codex(id: &str) -> bool {
    CliId::ALL.iter().any(|c| c.as_str() == id)
}

/// `C:\x`, `C:/x`, `\\server\share` on Windows; `/x` elsewhere.
fn is_absolute(os: Os, path: &str) -> bool {
    if !os.is_windows() {
        return path.starts_with('/');
    }
    let b = path.as_bytes();
    path.starts_with("\\\\") || (b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && matches!(b[2], b'\\' | b'/'))
}

/// A path whose file stem (lower-cased, extension removed) is one of the descriptor's `binaryTraps`.
fn is_trap(d: &ProviderDescriptor, path: &str) -> bool {
    let stem = file_stem_lower(path);
    d.binary_traps.iter().any(|t| t.to_lowercase() == stem)
}

#[cfg(test)]
#[path = "detector_tests.rs"]
mod tests;
