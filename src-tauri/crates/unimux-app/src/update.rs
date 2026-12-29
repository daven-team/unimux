//! U1: the updater of the app process (port of src/main/updater.ts and the update parts of src/main/index.ts): the
//! coordinator over the Tauri feed, the background checks (8 s after start, then every 30 min), the startup gate before the
//! main window, the window of the status bar button, and the hand-over: lock, the U2 update window started and visible, then
//! the full W6 wind-down (state saved) and the exit; the window runs the installer once this process is gone.
//!
//! macOS (U5): the coordinator runs on the macOS engine (`unimux_update::mac::MacBackend`); the hand-over gets the bundle swap
//! from it, and the update window swaps the bundle instead of running an installer.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager as _};
use tokio_util::sync::CancellationToken;

use unimux_core::VERSION;
use unimux_core::time::now_ms;
use unimux_update::coordinator::{
    Backend, BoxFut, CheckReason, CoordinatorOptions, INSTALL_FAILED, Unsubscribe, UpdateCoordinator, UpdateError,
};
use unimux_update::gate::{
    self, GateDeps, GateEnv, GateHandle, GateOptions, GateResult, GateTimings, GateView, HideFn, UpdateMode, UpdateUiGuard,
    UpdateUiOwner,
};
use unimux_update::legacy;
use unimux_update::mac::{
    MacBackend, MacBackendOptions, MacInstall, MacPreviousOutcome, MacUpdater, MacUpdaterDeps, messages as mac_messages,
};
use unimux_update::net::{NetBackend, NetBackendOptions};
use unimux_update::schedule::{self, CHECK_EVERY, FIRST_CHECK};
use unimux_update::state::{Status, UpdateState};
use unimux_update::window as uw;

use crate::context::AppContext;
use crate::update_gate::{GateTexts, GateWindow};

const UNAVAILABLE: &str = "Aktualizacje są dostępne w zainstalowanej aplikacji.";
/// How long the gate waits for the update window of the update that just finished before anything of this start appears.
const UPDATE_WINDOW_GONE_WAIT: Duration = Duration::from_secs(4);

/// What the update question waits for (1.1.2 `update:busy`): an account swap or login in progress. A2 / A3 register their
/// probes; until then nothing is busy.
pub type BusyProbe = Arc<dyn Fn() -> (bool, bool) + Send + Sync>;

pub struct UpdateService {
    ctx: Weak<AppContext>,
    pub coordinator: Arc<UpdateCoordinator>,
    backend: Arc<NetBackend>,
    /// macOS (U5): the engine behind the coordinator (download, verify, stage next to the app, the bundle swap plan); None
    /// elsewhere, where [`UpdateService::backend`] serves the coordinator.
    mac: Option<Arc<MacBackend>>,
    /// The installed app, or a development feed (MC_UPDATE_FEED with dev-overrides).
    active: bool,
    portable: bool,
    ui: UpdateUiGuard,
    /// True once the update window was started for the installer: the hand-over can no longer be abandoned.
    committed: AtomicBool,
    gate: Mutex<Option<Arc<GateWindow>>>,
    /// The startup gate's hidden window until [`dispose_after_main`] destroys it. Every gate window has the label
    /// `update-gate`: the install window takes this one down first, so its own can be created and the late disposal never
    /// destroys it.
    lingering: Mutex<Option<Arc<GateWindow>>>,
    staged: Mutex<Option<String>>,
    /// One staging of the runtime copy at a time: the pre-stage and a hand-over of this process share the staging folder
    /// (`runtime-<ver>.partial-<pid>`), and the hand-over must not remove the copy the warm-up start still runs from.
    stage_lock: Arc<Mutex<()>>,
    started: AtomicBool,
    busy: Mutex<Vec<BusyProbe>>,
}

/// Builds that never install on their own: electron-builder's portable exe set these (a 1.2.0 portable build would too).
fn portable_build() -> bool {
    ["PORTABLE_EXECUTABLE_DIR", "PORTABLE_EXECUTABLE_FILE"].iter().any(|v| std::env::var(v).is_ok_and(|v| !v.is_empty()))
}

fn language(ctx: &AppContext) -> String {
    crate::lifecycle::language(ctx)
}

impl UpdateService {
    pub fn new(ctx: &Arc<AppContext>) -> Arc<Self> {
        let overrides = &ctx.overrides;
        let active = unimux_core::PACKAGED || overrides.update_feed.is_some();
        let portable = portable_build();
        let crash = ctx.crash.clone();
        let log: Arc<dyn Fn(&str) + Send + Sync> = Arc::new(move |line: &str| crash.warn(line));
        let backend = NetBackend::new(NetBackendOptions {
            client: None,
            dev_feed: overrides.update_feed.clone(),
            public_key: overrides.update_pubkey.clone().unwrap_or_else(|| unimux_update::UPDATER_PUBLIC_KEY.to_string()),
            current_version: VERSION.to_string(),
            download_dir: uw::updater_root().join("pending"),
            manual: None,
            log: log.clone(),
            download_stall: unimux_update::net::DOWNLOAD_STALL,
        });
        // macOS (U5, 1.1.4's macUpdate engine behind the same coordinator): the `darwin-<arch>` entry of latest.json, the
        // signed archive unpacked and staged next to the app, the download page with the reason when the app cannot replace
        // itself.
        let mac = cfg!(target_os = "macos").then(|| {
            let extra = overrides
                .update_feed
                .as_deref()
                .and_then(|f| unimux_net::Url::parse(f).ok())
                .map(|u| vec![u.origin().ascii_serialization()])
                .unwrap_or_default();
            let mut deps = MacUpdaterDeps::for_app(&ctx.data_dir, VERSION, unimux_core::PACKAGED, extra);
            if let Some(key) = &overrides.update_pubkey {
                deps.public_key = key.clone();
            }
            let sink = log.clone();
            deps.log = Some(Arc::new(move |line: &str| sink(&format!("mac update: {line}"))));
            MacBackend::new(
                MacUpdater::new(deps),
                MacBackendOptions { client: None, dev_feed: overrides.update_feed.clone(), log: log.clone() },
            )
        });
        let coordinator_backend: Arc<dyn Backend> = match &mac {
            Some(mac) => mac.clone(),
            None => backend.clone(),
        };
        Arc::new_cyclic(|me: &Weak<UpdateService>| {
            let weak_ctx = Arc::downgrade(ctx);
            let me_emit = me.clone();
            let emit: Arc<dyn Fn(&UpdateState) + Send + Sync> = Arc::new(move |state: &UpdateState| {
                if let Some(ctx) = weak_ctx.upgrade() {
                    ctx.events.send("update:state", vec![serde_json::to_value(state).unwrap_or(Value::Null)]);
                }
                if let Some(me) = me_emit.upgrade() {
                    me.on_state(state);
                }
            });
            let o = CoordinatorOptions {
                backend: coordinator_backend,
                emit,
                portable: Arc::new(move || portable),
                releases_url: unimux_update::RELEASES_URL.to_string(),
                now: Arc::new(|| now_ms() as f64),
                stall: unimux_update::coordinator::STALL,
                lookup_timeout: unimux_update::coordinator::LOOKUP_TIMEOUT,
                log,
                runtime: tauri::async_runtime::handle().inner().clone(),
            };
            Self {
                ctx: Arc::downgrade(ctx),
                coordinator: UpdateCoordinator::new(o),
                backend,
                mac,
                active,
                portable,
                ui: UpdateUiGuard::default(),
                committed: AtomicBool::new(false),
                gate: Mutex::new(None),
                lingering: Mutex::new(None),
                staged: Mutex::new(None),
                stage_lock: Arc::new(Mutex::new(())),
                started: AtomicBool::new(false),
                busy: Mutex::new(Vec::new()),
            }
        })
    }

    fn ctx(&self) -> Option<Arc<AppContext>> {
        self.ctx.upgrade()
    }

    /// The private runtime of the update window is copied and started once as soon as the download is verified (SP6 / U2:
    /// the first start of a new file pays the antivirus scan), not when the user clicks.
    fn on_state(&self, state: &UpdateState) {
        if !cfg!(windows) || self.portable || state.status != Status::Ready {
            return;
        }
        let Some(version) = state.version.clone() else { return };
        {
            let mut staged = self.staged.lock();
            if staged.as_deref() == Some(&version) {
                return;
            }
            *staged = Some(version.clone());
        }
        let crash = self.ctx().map(|c| c.crash.clone());
        let lock = self.stage_lock.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let Ok(exe) = std::env::current_exe() else { return };
            let _staging = lock.lock();
            match uw::prestage(&exe, &uw::updater_root(), &version) {
                Ok(p) => {
                    if let Some(c) = &crash {
                        c.info(&format!("update window staged for {version} ({} ms copy, {:?} ms warm)", p.copy_ms, p.warm_ms));
                    }
                }
                Err(e) => {
                    if let Some(c) = &crash {
                        c.warn(&format!("update window staging failed: {e}"));
                    }
                }
            }
        });
    }

    pub fn gate_window(&self) -> Option<Arc<GateWindow>> {
        self.gate.lock().clone()
    }

    pub fn add_busy_probe(&self, probe: BusyProbe) {
        self.busy.lock().push(probe);
    }

    /// `update:busy`, with what works outside the cells.
    pub fn busy(&self) -> Value {
        let (mut swap, mut login) = (false, false);
        for probe in self.busy.lock().iter() {
            let (s, l) = probe();
            swap |= s;
            login |= l;
        }
        let chat = self.ctx().map(|ctx| crate::agent_work::collect(&ctx)).unwrap_or_default();
        json!({ "swap": swap, "login": login, "chat": chat })
    }

    /// `update:get`.
    pub fn get(&self) -> Value {
        let mut state = serde_json::to_value(self.coordinator.get_state()).unwrap_or_else(|_| json!({}));
        if let Some(obj) = state.as_object_mut() {
            obj.insert("currentVersion".into(), json!(VERSION));
        }
        state
    }

    /// `checkForUpdates`: the shared entry point of manual and scheduled checks.
    pub async fn check_for_updates(&self, reason: CheckReason) {
        if !self.active {
            let mut s = UpdateState::new(Status::Unavailable);
            s.message = Some(UNAVAILABLE.into());
            self.coordinator.set_status(s);
            return;
        }
        let _ = self.coordinator.check(reason).await;
    }

    /// `initUpdater`: the first background check 8 s after the start (skipped when the startup gate just looked), then every
    /// 30 minutes; stopped by the quit.
    pub fn start(self: &Arc<Self>) {
        if self.started.swap(true, Ordering::SeqCst) || !self.active {
            return;
        }
        // macOS: the previous update was rolled back or never took effect (settled at start, before the gate). 1.1.4's
        // previousMacUpdate + recordUpdateFailure: the status bar shows the failure until the next check, and that version is
        // not downloaded again in this run (its update-gate.json record was written at start).
        if self.mac.is_some()
            && let MacPreviousOutcome::Failed { version } = unimux_update::mac::outcome_at_start()
        {
            self.coordinator.block(Some(&version));
            let mut failed = UpdateState::with_version(Status::Error, version);
            failed.message = Some(mac_messages::ROLLED_BACK.to_string());
            self.coordinator.set_status(failed);
        }
        let me = Arc::downgrade(self);
        let timers = tauri::async_runtime::spawn(schedule::background_checks(FIRST_CHECK, CHECK_EVERY, move |first| {
            let me = me.clone();
            async move {
                let Some(svc) = me.upgrade() else { return false };
                // The startup gate has just looked: the first background check is skipped.
                if !first || now_ms() as f64 - svc.coordinator.last_check_at() > 60_000.0 {
                    svc.check_for_updates(CheckReason::Background).await;
                }
                true
            }
        }));
        if let Some(ctx) = self.ctx() {
            let coordinator = self.coordinator.clone();
            ctx.lifecycle.on_exit(move || {
                timers.abort();
                coordinator.dispose();
            });
        }
    }

    /// `canInstallNow`: whether the status bar button may open the update window.
    pub fn can_install_now(&self) -> bool {
        let state = self.coordinator.get_state();
        !self.portable
            && state.portable != Some(true)
            && self.coordinator.installable()
            && matches!(state.status, Status::Available | Status::Downloading | Status::Ready)
    }

    /// The version that is downloaded and may be installed now.
    pub fn downloaded(&self) -> Option<String> {
        let is_there = self.coordinator.get_state().status == Status::Ready && self.can_install_now();
        self.coordinator.current_target().filter(|_| is_there)
    }

    pub fn handover_committed(&self) -> bool {
        self.committed.load(Ordering::SeqCst)
    }

    fn record_failure(&self, version: &str) {
        if let Some(ctx) = self.ctx() {
            gate::write_gate_record(&ctx.data_dir, version, now_ms());
        }
        self.coordinator.block(Some(version));
    }

    /// `handOver`: starts the update window for the installer of the downloaded `version` and quits. `hide` closes the
    /// in-app window once the update window is visible. False: nothing was handed over (the state already says why).
    /// `deadline`: the caller gave up before the window was up, so the hand-over is abandoned (lock released, the download
    /// kept); from the commit on it no longer applies.
    pub async fn hand_over(self: Arc<Self>, version: String, hide: HideFn, deadline: CancellationToken) -> bool {
        let Some(ctx) = self.ctx() else { return false };
        if self.portable || !self.coordinator.lock_handover(Some(&version)) {
            return false;
        }
        self.committed.store(false, Ordering::SeqCst);
        let give_up = |svc: &UpdateService| {
            svc.coordinator.fail_handover(INSTALL_FAILED);
            false
        };
        // macOS (U5): the staged bundle is checked again and `pending.json` written; the update window swaps the bundle. A
        // deadline that already passed abandons the hand-over before anything is touched (1.1.4: install is never called).
        let swap = match &self.mac {
            Some(_) if deadline.is_cancelled() => return give_up(&self),
            Some(mac) => {
                let (engine, wanted) = (mac.clone(), version.clone());
                match tauri::async_runtime::spawn_blocking(move || engine.install(&wanted)).await {
                    Ok(Ok(MacInstall::Ready(plan))) => Some(*plan),
                    Ok(Ok(MacInstall::Refused(reason))) => {
                        // The app can no longer replace itself: the download page with the reason (refusal, not a failure).
                        ctx.crash.warn(&format!("update {version}: install refused ({})", reason.as_str()));
                        self.coordinator.refuse_install(&version, Some(reason.message().to_string()));
                        return false;
                    }
                    Ok(Err(message)) => {
                        self.coordinator.fail_handover(&message);
                        return false;
                    }
                    Err(e) => {
                        ctx.crash.warn(&format!("update {version}: install check failed: {e}"));
                        return give_up(&self);
                    }
                }
            }
            None if cfg!(windows) => None,
            None => return give_up(&self),
        };
        // The window could not be started (or the caller gave up): the macOS marker goes again.
        let undo = |svc: &UpdateService| match &svc.mac {
            Some(mac) => {
                svc.coordinator.fail_handover(mac.abandon_install());
                false
            }
            None => give_up(svc),
        };
        let installer = match &swap {
            // The window runs no installer for a bundle swap.
            Some(_) => std::path::PathBuf::new(),
            None => match self.backend.artifact(&version) {
                Some(installer) => installer,
                None => {
                    ctx.crash.warn(&format!("update {version}: the downloaded installer is gone"));
                    return give_up(&self);
                }
            },
        };
        let Ok(app_exe) = std::env::current_exe() else { return undo(&self) };
        let hand = uw::HandOver {
            installer,
            version: version.clone(),
            from_version: VERSION.to_string(),
            data_dir: ctx.data_dir.clone(),
            updater_root: uw::updater_root(),
            app_exe,
            language: language(&ctx),
            theme: crate::theme::saved(&ctx.state.get()).map(String::from),
            timeout_ms: uw::INSTALL_TIMEOUT_MS,
            env: None,
            webview_dir: None,
            swap,
        };
        let started = Instant::now();
        let lock = self.stage_lock.clone();
        let result = tauri::async_runtime::spawn_blocking(move || {
            let _staging = lock.lock();
            uw::hand_over(&hand)
        })
        .await;
        let handed = match result {
            Ok(Ok(handed)) => handed,
            Ok(Err(e)) => {
                ctx.crash.warn(&format!("update window failed: {e}"));
                return undo(&self);
            }
            Err(e) => {
                ctx.crash.warn(&format!("update window failed: {e}"));
                return undo(&self);
            }
        };
        ctx.crash.info(&format!(
            "update {version}: window pid {} started in {} ms (shown: {:?} ms)",
            handed.pid,
            started.elapsed().as_millis(),
            handed.shown_ms
        ));
        if deadline.is_cancelled() {
            uw::abort_update_window(&ctx.data_dir);
            if let Some(mac) = &self.mac {
                mac.abandon_install();
            }
            return give_up(&self);
        }
        hide();
        // From here the update runs: the window starts the installer once this process is gone.
        self.committed.store(true, Ordering::SeqCst);
        ctx.lifecycle.set_handoff_started();
        // The full wind-down (terminals, the last save, MCP and hooks), then the exit; while the startup gate decides nothing
        // was started, so the exit is immediate.
        let quit = ctx.clone();
        if let Some(app) = ctx.app() {
            let _ = app.run_on_main_thread(move || crate::lifecycle::request_quit(&quit, crate::lifecycle::QuitSource::Request));
        }
        true
    }
}

/// The gate's side effects in the app (index.ts runUpdateGate / openInstallWindow).
struct AppGateDeps {
    svc: Arc<UpdateService>,
    window: Arc<GateWindow>,
    /// The startup gate remembers a failure for the next start; the status bar window shows it in the status bar only.
    remember_failure: bool,
    handed: Arc<Mutex<Option<String>>>,
}

impl GateDeps for AppGateDeps {
    fn check(&self) -> BoxFut<Result<Option<String>, UpdateError>> {
        if !self.svc.active || self.svc.portable {
            return Box::pin(async { Ok(None) });
        }
        self.svc.coordinator.check(CheckReason::Startup)
    }
    fn recheck(&self) -> BoxFut<Result<Option<String>, UpdateError>> {
        if !self.svc.active || self.svc.portable {
            return Box::pin(async { Ok(None) });
        }
        self.svc.coordinator.check(CheckReason::Recheck)
    }
    fn is_downloaded(&self, version: &str) -> bool {
        self.svc.coordinator.is_downloaded(Some(version))
    }
    fn target(&self) -> Option<String> {
        self.svc.coordinator.current_target()
    }
    fn on_target_change(&self, listener: Arc<dyn Fn() + Send + Sync>) -> Option<Unsubscribe> {
        Some(self.svc.coordinator.on_target_change(listener))
    }
    fn download(&self, on_progress: Arc<dyn Fn(f64) + Send + Sync>) -> BoxFut<Result<(), UpdateError>> {
        let off = self.svc.coordinator.on_progress(on_progress);
        let download = self.svc.coordinator.download();
        Box::pin(async move {
            let result = download.await;
            off();
            result
        })
    }
    fn show(&self, view: GateView) {
        self.window.show(&view);
    }
    fn hide(&self) {
        self.window.hide();
    }
    fn handoff(&self, version: String, hide: HideFn, deadline: CancellationToken) -> BoxFut<Result<bool, UpdateError>> {
        *self.handed.lock() = Some(version.clone());
        let svc = self.svc.clone();
        Box::pin(async move { Ok(svc.hand_over(version, hide, deadline).await) })
    }
    fn handoff_committed(&self) -> bool {
        self.svc.handover_committed()
    }
    fn mark_attempt(&self, version: &str) {
        if let Some(ctx) = self.svc.ctx() {
            gate::write_gate_record(&ctx.data_dir, version, now_ms());
        }
    }
    fn record_failure(&self, version: &str) {
        if self.remember_failure {
            self.svc.record_failure(version);
        }
    }
    fn log(&self, line: &str) {
        if let Some(ctx) = self.svc.ctx() {
            ctx.crash.warn(line);
        }
    }
}

fn gate_options(skip_version: Option<String>) -> GateOptions {
    let mut timings = GateTimings::default();
    if cfg!(target_os = "macos") {
        // The macOS archive is about 140 MB: allow more than the default for the whole download.
        timings.download_total = gate::MAC_DOWNLOAD_TOTAL;
    }
    GateOptions { skip_version, timings }
}

/// Whether the startup gate builds its window ahead ([`GateWindow::prepare`]).
const BUILDS_AHEAD: bool = cfg!(windows);

fn startup_options(skip_version: Option<String>) -> GateOptions {
    let mut options = gate_options(skip_version);
    if BUILDS_AHEAD {
        options.timings.show_after = gate::SHOW_AFTER_AHEAD;
    }
    options
}

/// The hidden gate window goes once the main window's page is up (see [`GateWindow::hide`]); at most 30 s later anyway.
fn dispose_after_main(ctx: &Arc<AppContext>, svc: &Arc<UpdateService>, window: Arc<GateWindow>) {
    *svc.lingering.lock() = Some(window);
    let (ctx, svc) = (ctx.clone(), svc.clone());
    tauri::async_runtime::spawn(async move {
        let deadline = Instant::now() + Duration::from_secs(30);
        while !ctx.main_shown.load(Ordering::SeqCst) && Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
        // None: the install window already took it down (and the label now belongs to its own window).
        let lingering = svc.lingering.lock().take();
        if let Some(window) = lingering {
            window.dispose();
        }
    });
}

/// The step 1.1.4 ran before the startup gate (`signalUpdateReady` then `waitForUpdateWindowGone(4000)`, index.ts whenReady):
/// the update window of the update that just finished (1.1.x Electron or 1.2.x) may say "done" now. True when that window
/// still supervises: the caller then waits for it ([`wait_update_window_gone`], at most 4 s) off the main thread before the
/// gate or the main window, so the prompt of a still newer release never appears next to it. Windows, updates active only.
pub fn signal_ready_before_gate(ctx: &AppContext) -> bool {
    if !cfg!(windows) || !crate::startup::updates_active(&ctx.overrides) {
        return false;
    }
    uw::signal_update_ready(&ctx.data_dir, VERSION);
    uw::update_window_alive(&ctx.data_dir, now_ms() as f64)
}

/// `waitForUpdateWindowGone(4000)`: polls the window's heartbeat every 100 ms.
pub fn wait_update_window_gone(data_dir: &std::path::Path) {
    let deadline = Instant::now() + UPDATE_WINDOW_GONE_WAIT;
    while Instant::now() < deadline && uw::update_window_alive(data_dir, now_ms() as f64) {
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// `scheduleUpdateCleanup` (1.1.4 startMainApp): 30 s after the start `<data>/update` goes (the signals of a finished
/// update and the private Electron runtime of a 1.1.x update window), unless this process hands over or an installer may
/// still run. The installed Windows app also removes what electron-updater of 1.1.x left in `%LOCALAPPDATA%\unimux-updater`
/// (U3; never the Tauri updater's own files there).
pub fn schedule_update_cleanup(ctx: &Arc<AppContext>) {
    let has_update_dir = uw::update_dir(&ctx.data_dir).exists();
    let electron_leftovers = cfg!(windows) && unimux_core::PACKAGED;
    if !has_update_dir && !electron_leftovers {
        return;
    }
    let ctx = ctx.clone();
    let _ = std::thread::Builder::new().name("update-cleanup".into()).spawn(move || {
        std::thread::sleep(legacy::UPDATE_CLEANUP_DELAY);
        if has_update_dir {
            let svc = ctx.update.get().cloned();
            // The hand-over writes `update/work` under the staging lock: the check and the removal never interleave with it.
            let lock = svc.as_ref().map(|s| s.stage_lock.clone());
            let _staging = lock.as_ref().map(|l| l.lock());
            let busy_here = svc.as_ref().is_some_and(|s| s.handover_committed());
            if legacy::update_dir_cleanup_allowed(&ctx.data_dir, VERSION, busy_here, now_ms() as f64)
                && !legacy::remove_update_dir(&ctx.data_dir)
            {
                ctx.crash.warn("update folder not removed (retried on the next start)");
            }
        }
        if electron_leftovers {
            let removed = legacy::remove_electron_updater_leftovers(&uw::updater_root(), VERSION);
            if removed > 0 {
                ctx.crash.info(&format!("removed {removed} files left by the 1.1.x updater"));
            }
        }
    });
}

/// A version that failed to install lately is not downloaded and offered again before its time. Every start knows that from the
/// file, whether it has a gate or not.
pub fn remember_failed_version(ctx: &AppContext) {
    let Some(svc) = ctx.update.get() else { return };
    let state = ctx.state.get();
    let mode = UpdateMode::parse(state.pointer("/settings/updateMode").and_then(Value::as_str));
    let failure = gate::read_gate_failure(&ctx.data_dir);
    let failed = gate::gate_skip_version(failure.as_ref(), VERSION, now_ms() as f64);
    if let Some(version) = failed.filter(|_| mode != UpdateMode::Manual) {
        svc.coordinator.block(Some(&version));
    }
}

/// `runUpdateGate`: decides whether the startup check runs before the main window. False: start the app now (nothing was
/// started). True: the gate runs and calls `start_app` when the current version is to start (it never does when the
/// installer took over).
pub fn startup_gate(ctx: &Arc<AppContext>, app: &AppHandle, start_app: Arc<dyn Fn() + Send + Sync>) -> bool {
    let Some(svc) = ctx.update.get().cloned() else { return false };
    let now = now_ms() as f64;
    let failure = gate::read_gate_failure(&ctx.data_dir);
    let recent = gate::is_active_failure(failure.as_ref(), VERSION, now);
    let state = ctx.state.get();
    let mode = UpdateMode::parse(state.pointer("/settings/updateMode").and_then(Value::as_str));
    let env = GateEnv {
        supported_platform: cfg!(any(windows, target_os = "macos")),
        packaged: svc.active,
        portable: svc.portable,
        mode,
        recent_failure: recent,
    };
    if !gate::should_gate_on_startup(&env) || !svc.ui.acquire(UpdateUiOwner::StartupGate) {
        return false;
    }
    ctx.lifecycle.set_gating(true);
    let skip = gate::gate_skip_version(failure.as_ref(), VERSION, now);
    let (ctx, app) = (ctx.clone(), app.clone());
    tauri::async_runtime::spawn(async move {
        // The update window of the update that just finished was told and waited for before the gate (U3,
        // `signal_ready_before_gate`), so nothing of this start appears next to it.
        let texts = GateTexts::new(&language(&ctx), "Aktualizacja nie powiodła się - uruchamiam obecną wersję");
        let handle = GateHandle::new();
        let window = GateWindow::new(&ctx, app.clone(), texts, handle.clone());
        *svc.gate.lock() = Some(window.clone());
        // WebView2 starts while the check waits for the network, not after it.
        if BUILDS_AHEAD {
            window.prepare();
        }
        let handed = Arc::new(Mutex::new(None));
        let deps =
            Arc::new(AppGateDeps { svc: svc.clone(), window: window.clone(), remember_failure: true, handed: handed.clone() });
        let result = gate::run_startup_gate(deps, handle, startup_options(skip)).await;
        *svc.gate.lock() = None;
        ctx.mark("update-gate-done");
        if result != GateResult::Installing {
            ctx.lifecycle.set_gating(false);
            svc.ui.release(UpdateUiOwner::StartupGate);
            start_app();
            dispose_after_main(&ctx, &svc, window);
            return;
        }
        // After a hand-over the app is quitting for the installer. If it has not quit this long after, it starts normally
        // instead of hanging unseen (the update window still supervising means the installer is only slow: keep waiting).
        let armed = Instant::now();
        tokio::time::sleep(gate::HANDOFF_QUIT_WATCHDOG).await;
        while gate::handoff_watchdog_waits(
            uw::install_in_progress(&ctx.data_dir, VERSION, uw::START_BLOCK_MS, now_ms() as f64),
            armed.elapsed(),
        ) {
            tokio::time::sleep(gate::HANDOFF_QUIT_WATCHDOG / 3).await;
        }
        ctx.crash.error("the installer did not quit the app, starting normally");
        if let Some(version) = handed.lock().clone() {
            svc.record_failure(&version);
        }
        uw::abort_update_window(&ctx.data_dir);
        ctx.lifecycle.set_gating(false);
        svc.ui.release(UpdateUiOwner::StartupGate);
        start_app();
        dispose_after_main(&ctx, &svc, window);
    });
    true
}

/// `openInstallWindow`: the status bar button of an offered, downloading or downloaded update opens the one update window,
/// which shows the download (joining the running one), then the hand-over.
pub fn open_install_window(ctx: &Arc<AppContext>) {
    let Some(svc) = ctx.update.get().cloned() else { return };
    let Some(version) = svc.coordinator.current_target() else { return };
    if !svc.can_install_now() || !svc.ui.acquire(UpdateUiOwner::InstallWindow) {
        return;
    }
    let Some(app) = ctx.app().cloned() else {
        svc.ui.release(UpdateUiOwner::InstallWindow);
        return;
    };
    let ctx = ctx.clone();
    tauri::async_runtime::spawn(async move {
        // The startup gate's hidden window still holds the label (the button can be clicked within a second of the main
        // window showing): it goes first, the main window keeps the WebView2 browser process.
        let lingering = svc.lingering.lock().take();
        if let Some(old) = lingering {
            old.dispose();
            // The label is free once the event loop has handled the destruction.
            let deadline = Instant::now() + Duration::from_secs(5);
            while app.get_webview_window(crate::update_gate::LABEL).is_some() && Instant::now() < deadline {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        }
        let texts = GateTexts::new(&language(&ctx), "Aktualizacja nie powiodła się");
        let handle = GateHandle::new();
        let window = GateWindow::new(&ctx, app, texts, handle.clone());
        *svc.gate.lock() = Some(window.clone());
        let deps = Arc::new(AppGateDeps {
            svc: svc.clone(),
            window: window.clone(),
            // The failure is shown by the status bar (with a retry); nothing is remembered for the next start.
            remember_failure: false,
            handed: Arc::new(Mutex::new(None)),
        });
        let result = gate::run_install_window(deps, handle, gate_options(None), version).await;
        *svc.gate.lock() = None;
        if result != GateResult::Installing {
            // The main window keeps the WebView2 browser process: the window can go at once.
            window.dispose();
            svc.ui.release(UpdateUiOwner::InstallWindow);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A window that is ready comes up at once, so it waits longer than one that only begins to be built then.
    #[test]
    fn the_startup_check_shows_a_window_built_ahead_later() {
        let expected = if BUILDS_AHEAD { gate::SHOW_AFTER_AHEAD } else { gate::SHOW_AFTER };
        assert_eq!(startup_options(None).timings.show_after, expected);
        let source = include_str!("update.rs");
        let start = &source[source.find("pub fn startup_gate(").unwrap()..];
        assert!(start.contains("run_startup_gate(deps, handle, startup_options(skip))"));
    }

    /// Also without a gate, as in a start that the system made: its menu would offer the version again and again.
    #[test]
    fn a_version_that_failed_lately_is_not_offered_again() {
        let blocked = |settings: Value, failed_at: i64| {
            let (_dir, ctx, _router) = crate::cells::test_ctx(json!({ "version": 1, "projects": [], "settings": settings }));
            gate::write_gate_record(&ctx.data_dir, "99.0.0", failed_at);
            remember_failed_version(&ctx);
            let blocked = ctx.update.get().unwrap().coordinator.blocked_version();
            ctx.saver.stop();
            blocked
        };
        assert_eq!(blocked(json!({ "updateMode": "ask" }), now_ms()).as_deref(), Some("99.0.0"));
        assert_eq!(blocked(json!({ "updateMode": "ask" }), 1), None, "it was long ago");
        assert_eq!(blocked(json!({}), now_ms()), None, "the user asks for each update");
    }
}
