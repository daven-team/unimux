//! The services of one app run, shared by every command (`Arc<AppContext>`). Built before `tauri::Builder` (state is loaded
//! and owned by Rust from the first wave); the AppHandle is filled in by `setup`.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use parking_lot::Mutex;
use serde_json::Value;
use tauri::{AppHandle, Emitter, EventTarget, Manager};

use unimux_core::crash_log::{ReportLimiter, RollingLog};
use unimux_core::dev_overrides::DevOverrides;
use unimux_core::startup_timing::{StartupLog, StartupTimer};
use unimux_ipc::{Call, EventSink, Events, Ports, Router, Scope, SendQueue, WindowGuard};
use unimux_oscrypt::{Origin, SafeStorage};
use unimux_state::broadcast::StateBroadcaster;
use unimux_state::store::Saver;
use unimux_state::{Normalizer, Platform, StateController, StateNormalizer};

use crate::notices::Notice;

/// Origins the app windows load from: production (WebView2 `http://tauri.localhost`, WKWebView `tauri://localhost`) and the
/// Vite dev server of `npm run tauri dev`.
pub fn app_origins() -> Vec<String> {
    let mut origins =
        vec!["http://tauri.localhost".to_string(), "https://tauri.localhost".to_string(), "tauri://localhost".to_string()];
    if cfg!(dev_overrides) {
        origins.push("http://localhost:5174".to_string());
        origins.push("http://127.0.0.1:5174".to_string());
    }
    origins
}

/// The window that shows a notice: the one with the cell, else the main one.
fn notice_scope(cell: Option<&str>) -> Scope {
    cell.map_or(Scope::Main, |cell| Scope::Cell(cell.to_string()))
}

/// Emits through Tauri once the app exists (events before that are dropped: no window can listen yet).
#[derive(Default)]
pub struct TauriSink {
    pub app: OnceLock<AppHandle>,
}

impl EventSink for TauriSink {
    fn app_windows(&self) -> Vec<String> {
        let Some(app) = self.app.get() else { return vec![] };
        let mut labels: Vec<String> =
            app.webview_windows().into_keys().filter(|l| l == "main" || l.starts_with("detached-")).collect();
        labels.sort_by_key(|l| l != "main");
        labels
    }
    fn emit_to(&self, label: &str, event: &str, payload: &Value) {
        if let Some(app) = self.app.get() {
            let _ = app.emit_to(EventTarget::webview_window(label), event, payload);
        }
    }
    fn has_desk_chat(&self) -> bool {
        self.app.get().is_some_and(|app| app.get_webview_window(unimux_ipc::guard::DESK_CHAT).is_some())
    }
}

/// The safeStorage of this data dir. When the key is opened (Windows: at start, see main.rs; macOS: first use, lazy Keychain
/// access) startup.log gets a `safe-storage-<origin>` mark and crash.log a line for a replaced or unreadable key.
fn safe_storage(
    data_dir: &std::path::Path,
    overrides: &DevOverrides,
    crash: &Arc<RollingLog>,
    timer: &Arc<StartupTimer>,
    startup_log: &Arc<StartupLog>,
) -> SafeStorage {
    let (crash, timer, startup_log) = (crash.clone(), timer.clone(), startup_log.clone());
    // MC_SAFE_STORAGE_NAME (dev overrides only): a scratch Keychain item, so a harness run on a Mac never opens the real key.
    let app_name = overrides.safe_storage_name.as_deref().unwrap_or(unimux_core::APP_NAME);
    SafeStorage::new(data_dir, app_name, overrides.ssh_no_safestorage).on_open(move |origin, took| {
        timer.mark(&format!("safe-storage-{}", origin.label()));
        startup_log.flush(&timer);
        let ms = took.as_millis();
        match origin {
            Origin::Replaced(reason) => {
                crash.warn(&format!("safeStorage: Local State had no usable key, a new one was stored ({reason}, {ms} ms)"))
            }
            Origin::Failed(reason) => crash.warn(&format!("safeStorage unavailable: {reason} ({ms} ms)")),
            Origin::Created | Origin::Migrated => crash.info(&format!("safeStorage key {} ({ms} ms)", origin.label())),
            Origin::Existing | Origin::Off | Origin::Given => {}
        }
    })
}

pub struct AppContext {
    pub data_dir: PathBuf,
    pub overrides: DevOverrides,
    /// The development feature switches of this run (1.3.0): `DEFAULTS`, plus `MC_FEATURES` in builds with the overrides.
    pub features: unimux_core::features::Features,
    pub platform: Platform,
    pub windows_build: u32,
    pub crash: Arc<RollingLog>,
    /// Electron's safeStorage for the SSH vault, the DB vault and the GitHub token (B2): opened on first use.
    pub safe_storage: Arc<SafeStorage>,
    pub timer: Arc<StartupTimer>,
    pub startup_log: Arc<StartupLog>,
    pub state: Arc<StateController>,
    /// Which ids of the state are really gone: asked before anything stored under them is deleted.
    pub saved_ids: Arc<crate::saved_data::SavedIds>,
    pub saver: Arc<Saver>,
    pub broadcaster: Arc<StateBroadcaster>,
    pub sink: Arc<TauriSink>,
    pub events: Arc<Events>,
    pub guard: Arc<WindowGuard>,
    pub ports: Arc<Ports>,
    pub router: OnceLock<Arc<Router>>,
    pub sends: OnceLock<SendQueue<Call>>,
    /// The renderer -> host port messages, in order per window and port (lanes `<label>\0port:<kind>`).
    pub port_posts: OnceLock<SendQueue<crate::ipc::PortPost>>,
    /// `claimAppStart`: true only for the first renderer load of this run.
    pub app_start_unclaimed: AtomicBool,
    pub report_limiter: Mutex<ReportLimiter>,
    /// The main window's page is up (first page load, renderer-boot or the 5 s fallback); the window itself may be in the
    /// background ([`crate::background`]).
    pub main_shown: AtomicBool,
    /// 1.3.0: unimux without its window: the icon, the start with the system, the computer kept awake.
    pub background: crate::background::Background,
    /// 1.3.0: dictation and the spoken conversation.
    pub voice: crate::voice::Voice,
    /// What runs when the main window gets the focus, whichever window that is by then.
    main_focus_hooks: Mutex<Vec<Arc<dyn Fn() + Send + Sync>>>,
    /// W4: notifications, the copied secret, shell, dialogs, Dock badge (set by commands::os::register).
    pub os: OnceLock<Arc<crate::commands::os::OsService>>,
    /// U1: the update coordinator, the startup gate and its window (set by commands::update::register).
    pub update: OnceLock<Arc<crate::update::UpdateService>>,
    /// Detached windows (W5): the registry's windows, attach / detach, and the cell owners every routed event uses.
    pub detached: Arc<crate::detached::DetachedService>,
    /// Quit question, wind-down registry, session end, renderer crash and hang (W6).
    pub lifecycle: Arc<crate::lifecycle::Lifecycle>,
    /// The agent status hook server (H1) and the routing of its signals.
    pub hooks: Arc<crate::hooks::Hooks>,
    /// W7: the cell bookkeeping (alive cells, forgetCell / revokeCell / cancelOrphans hooks, cell:runtime observers) and the
    /// startup gates.
    pub cells: Arc<crate::cells::Cells>,
    /// W7: the startup steps the domains add behind the window (cell file prune, account recovery and migration).
    pub startup_steps: crate::cells::startup::Steps,
    /// The SSH vault, known hosts and command history of `<data>/ssh` (S1); opened at start by `commands::ssh::app_started`.
    pub ssh: Arc<unimux_ssh::stores::SshStores>,
    /// S3: the SSH coordinator, its owner slots (P5 / T1 / D2) and its event routes (set by commands::ssh::register).
    pub ssh_link: OnceLock<Arc<crate::commands::ssh::SshLink>>,
    /// Check build only: every renderer startup mark with the window label and the time (test_bridge `marks`).
    #[cfg(feature = "test-bridge")]
    pub test_marks: Mutex<Vec<(String, String, f64)>>,
    /// What runs when the main window's page starts loading (a reload; 1.1.4 `did-start-loading`): the domains drop what
    /// belonged to the old page (G5: the local files it opened).
    pub main_page_hooks: Mutex<Vec<Arc<dyn Fn() + Send + Sync>>>,
    /// Files the OS asked to open (command line, a second start, Finder), waiting for the main window's renderer.
    pub open_files: crate::open_files::OpenFiles,
    /// The notices no page has shown yet ([`Self::app_notice`]).
    notices: crate::notices::Notices,
    /// Check build only: not-yet calls and recorded calls for the real-app harness (test_bridge `notYet`, `record`).
    #[cfg(feature = "test-bridge")]
    pub test_record: crate::test_record::TestRecorder,
    /// Check build only: the state as loaded and normalized at startup (revision 0), before any renderer edit (test_bridge
    /// `loaded`, verify-tauri-normalize).
    #[cfg(feature = "test-bridge")]
    pub test_loaded: Value,
    /// 1.3.0: who was asked in this turn whether to end the pause of automation.
    pub pauses: crate::mcp_app::pause::Pauses,
    /// 1.3.0 (plan 07): the usage ledger, started after the first paint when the `usageLedger` switch is on
    /// (`ledger_wiring::ensure_ledger`).
    pub ledger: OnceLock<Arc<unimux_usage::LedgerService>>,
    /// Opens once `ledger` is set (or its start failed): `ledger:costs` waits for it instead of starting the ledger.
    pub ledger_started: crate::cells::gates::StartupGate,
    /// Which provider CLIs are installed, made on first use (`commands::agents::cli_detector`).
    pub cli_detector: OnceLock<Arc<unimux_agents::cli::CliDetector>>,
    /// 1.3.0 (plan 04): the providers, their environment, secrets and versions (`ProviderService::get`).
    pub providers: OnceLock<Arc<crate::providers::ProviderService>>,
    /// 1.3.0 (plan 05): the chat service of Agent mode, made on first use (`chat_wiring::ensure_chat`).
    pub chat: OnceLock<Arc<unimux_chat::ChatService>>,
    /// 1.3.0 (plan 13): the folders the user trusts, read on first use (`chat_wiring::folder_trust`).
    pub folder_trust: OnceLock<Arc<unimux_chat::FolderTrust>>,
    /// 1.3.0 (plan 05): the owner of the `chat` port; keeps the windows' sinks until the chat service exists.
    pub chat_port: Arc<crate::commands::chat::ChatPort>,
    /// 1.3.0: the files the user dropped or chose, which the page may put into a chat (`commands::chat_media`).
    pub given_paths: Arc<crate::commands::chat_media::GivenPaths>,
    /// 1.3.0 (plan 05): which terminal cell or chat thread holds which provider session.
    pub ownership: Arc<crate::cells::ownership::SessionOwnership>,
    /// 1.3.0 (plan 11): the Dashboard, made on first use (`DashboardService::get_or_start`).
    pub dashboard: OnceLock<Arc<crate::dashboard::DashboardService>>,
    /// 1.3.0 (plan 09): the agent definitions and skills, made on first use (`catalog_wiring::ensure_catalog`).
    pub catalog: OnceLock<Arc<unimux_catalog::CatalogStore>>,
    /// 1.3.0 (plan 09): the secrets of the user's own MCP servers, made on first use (`mcp_servers::ensure`).
    pub mcp_servers: OnceLock<Arc<crate::mcp_servers::McpServersService>>,
    /// 1.3.0 (plan 10): the conductor channels, read on first use (`commands::chat::channel_store`).
    pub channels: OnceLock<unimux_chat::ChannelStore>,
    /// 1.3.1: what the user was asked to remove for good (`crate::removal`).
    pub removals: crate::removal::Removals,
    /// 1.3.0 (plan 10): the conductor over the chat service, made with it.
    pub conductor: OnceLock<Arc<crate::orchestration::conductor::Conductor>>,
    /// 1.3.0: the dock, the island and the small chat on the desktop, and `desk.json`.
    pub desk: Arc<crate::desk::DeskService>,
    /// 1.3.0 (plan 10): the routines, made on first use or at the start when they are on (`routines::RoutineService::ensure`).
    pub routines: OnceLock<Arc<crate::routines::RoutineService>>,
    /// 1.3.1: whether the user is there for what an agent does (`attended::start`), whatever is switched on.
    pub attended: OnceLock<Arc<crate::attended::Attended>>,
    /// 1.3.0: an agent uses a program of this computer (`control::start`); never set while that is switched off.
    pub control: OnceLock<Arc<crate::control::ControlService>>,
    /// 1.3.1: the browser beside a chat (`browser::start`); never set while that is switched off.
    pub browser: OnceLock<Arc<crate::browser::BrowserService>>,
}

impl AppContext {
    pub fn new(
        data_dir: PathBuf,
        overrides: DevOverrides,
        crash: Arc<RollingLog>,
        timer: Arc<StartupTimer>,
        startup_log: Arc<StartupLog>,
        state: Value,
    ) -> Arc<Self> {
        let normalizer: Arc<dyn Normalizer> = Arc::new(StateNormalizer);
        let controller = Arc::new(StateController::new(state, normalizer.clone()));
        #[cfg(feature = "test-bridge")]
        let test_loaded = controller.snapshot().to_json();
        let crash_for_saver = crash.clone();
        let saver = Saver::new(data_dir.clone(), Arc::new(move |m: &str| crash_for_saver.warn(m)));
        let sink = Arc::new(TauriSink::default());
        let events = Arc::new(Events::new(sink.clone()));
        let ev = events.clone();
        let broadcaster = StateBroadcaster::new(
            controller.snapshot(),
            Arc::new(move |change: Value| ev.emit_raw(&Scope::Broadcast, "state:changed", &Value::Array(vec![change]))),
        );
        // Every change: saved (debounced) and sent to the windows, in revision order.
        let saver_hook = saver.clone();
        let b = broadcaster.clone();
        controller.on_change(move |change| {
            saver_hook.save(change.snapshot.state.clone());
            b.changed(change.snapshot, change.batch);
        });
        let saved_ids = crate::saved_data::SavedIds::following(&controller);
        // A waiting batched state change leaves before any other event (stateBroadcast.ts flush).
        let b = broadcaster.clone();
        events.before_emit(move || b.flush());
        crate::commands::state::tell_unsaved(&saver, &events);
        let safe_storage = Arc::new(safe_storage(&data_dir, &overrides, &crash, &timer, &startup_log));
        // 1.1.4 startSsh: the history keeps only hosts that are still saved (`state.sshHosts`).
        let (hosts_of, ids) = (controller.clone(), saved_ids.clone());
        let ssh = unimux_ssh::stores::SshStores::new(
            &data_dir,
            safe_storage.clone(),
            Arc::new(move |id: &str| {
                let state = hosts_of.get();
                state
                    .get("sshHosts")
                    .and_then(Value::as_array)
                    .is_some_and(|hosts| hosts.iter().any(|h| h.get("id").and_then(Value::as_str) == Some(id)))
                    || !ids.may_forget(id)
            }),
        );
        // After the saver and the broadcaster: its hook sees every change once they have it.
        let crash_for_detached = crash.clone();
        let detached = crate::detached::DetachedService::new(
            controller.clone(),
            events.clone(),
            overrides.offscreen && !crate::detached::host::hidden_mode(),
            Arc::new(move |m: &str| crash_for_detached.warn(m)),
        );
        let d = Arc::downgrade(&detached);
        events.on_focus_cell(move |label| {
            if let Some(d) = d.upgrade() {
                d.focus_label(label);
            }
        });
        let lifecycle = Arc::new(crate::lifecycle::Lifecycle::new());
        lifecycle.note_events(&events);
        crate::lifecycle::register_own_steps(&lifecycle, events.clone(), broadcaster.clone(), saver.clone(), crash.clone());
        // Detached windows (W5) in the wind-down: from the start of the quit a closing window no longer gives its tab back, and
        // in their own phase they close as they are (1.1.4 `quitting = true` in before-quit, then closeAllDetached).
        let det = detached.clone();
        lifecycle.wind_down.register(
            crate::lifecycle::wind_down::phase::STOP_SERVICES,
            "detached: quitting",
            Duration::from_secs(1),
            move || async move {
                det.set_quitting(true);
            },
        );
        let det = detached.clone();
        lifecycle.wind_down.register(
            crate::lifecycle::wind_down::phase::CLOSE_DETACHED,
            "close detached windows",
            Duration::from_secs(1),
            move || async move {
                det.close_all();
            },
        );
        // H1 / H2: the hook server, the Claude settings files and the cell file folders of this data dir.
        let hooks = Arc::new(crate::hooks::Hooks::new(&data_dir));
        let cells = Arc::new(crate::cells::Cells::default());
        wire_cells(&controller, &cells, &hooks, &detached);
        let features = unimux_core::features::Features::from_overrides(&overrides);
        let desk = crate::desk::DeskService::new(&data_dir);
        let background = crate::background::Background::new(overrides.offscreen || cfg!(test));
        let voice = crate::voice::Voice::new(&overrides, events.clone());
        Arc::new(Self {
            data_dir,
            overrides,
            features,
            platform: Platform::current(),
            windows_build: unimux_platform::windows_build(),
            crash,
            safe_storage,
            timer,
            startup_log,
            state: controller,
            saved_ids,
            saver,
            broadcaster,
            sink,
            events,
            guard: Arc::new(WindowGuard::new(app_origins())),
            ports: Arc::new(Ports::new()),
            router: OnceLock::new(),
            sends: OnceLock::new(),
            port_posts: OnceLock::new(),
            app_start_unclaimed: AtomicBool::new(true),
            report_limiter: Mutex::new(ReportLimiter::default()),
            main_shown: AtomicBool::new(false),
            background,
            voice,
            main_focus_hooks: Mutex::default(),
            os: OnceLock::new(),
            update: OnceLock::new(),
            detached,
            lifecycle,
            hooks,
            cells,
            startup_steps: Default::default(),
            pauses: Default::default(),
            ssh,
            ssh_link: OnceLock::new(),
            #[cfg(feature = "test-bridge")]
            test_marks: Mutex::new(Vec::new()),
            main_page_hooks: Mutex::new(Vec::new()),
            open_files: Default::default(),
            notices: Default::default(),
            #[cfg(feature = "test-bridge")]
            test_record: crate::test_record::TestRecorder::from_env(),
            #[cfg(feature = "test-bridge")]
            test_loaded,
            ledger: OnceLock::new(),
            ledger_started: Default::default(),
            cli_detector: OnceLock::new(),
            providers: OnceLock::new(),
            chat: OnceLock::new(),
            chat_port: Arc::default(),
            given_paths: Arc::default(),
            ownership: Arc::default(),
            dashboard: OnceLock::new(),
            catalog: OnceLock::new(),
            mcp_servers: OnceLock::new(),
            folder_trust: OnceLock::new(),
            channels: OnceLock::new(),
            removals: Default::default(),
            conductor: OnceLock::new(),
            desk,
            routines: OnceLock::new(),
            attended: OnceLock::new(),
            control: OnceLock::new(),
            browser: OnceLock::new(),
        })
    }

    /// Registers `hook` for every start of a page load in the main window (reloads included).
    pub fn on_main_page_started(&self, hook: impl Fn() + Send + Sync + 'static) {
        self.main_page_hooks.lock().push(Arc::new(hook));
    }

    /// The main window's page started loading (windows.rs, PageLoadEvent::Started).
    pub fn main_page_started(&self) {
        let hooks: Vec<_> = self.main_page_hooks.lock().clone();
        for hook in hooks {
            hook();
        }
    }

    /// Registers `hook` for every time the main window gets the focus, also one that is built again.
    pub fn on_main_focus(&self, hook: impl Fn() + Send + Sync + 'static) {
        self.main_focus_hooks.lock().push(Arc::new(hook));
    }

    pub fn main_focused(&self) {
        let hooks: Vec<_> = self.main_focus_hooks.lock().clone();
        for hook in hooks {
            hook();
        }
    }

    pub fn app(&self) -> Option<&AppHandle> {
        self.sink.app.get()
    }

    pub fn router(&self) -> &Arc<Router> {
        self.router.get().expect("router is built before the app runs")
    }

    /// Records a startup mark and rewrites this launch's line of startup.log.
    pub fn mark(&self, name: &str) {
        self.timer.mark(name);
        self.startup_log.flush(&self.timer);
    }

    /// The last save (quit, session end): retried for up to 3 s.
    pub fn flush_state(&self) -> bool {
        self.broadcaster.flush();
        self.saver.flush_until_saved(Duration::from_secs(3), Duration::from_millis(250))
    }

    /// A window is gone (WindowEvent::Destroyed): its send and port lanes (and their worker tasks), its port sinks and its
    /// detached registration go with it. Labels of detached windows are unique, so nothing else would ever free them.
    pub fn window_destroyed(&self, label: &str) {
        if let Some(q) = self.sends.get() {
            q.forget(label);
        }
        if let Some(q) = self.port_posts.get() {
            q.forget(label);
        }
        self.ports.detach_window(label);
        crate::pty_transport::window_destroyed(label);
        self.guard.forget_detached(label);
    }

    pub fn claim_app_start(&self) -> bool {
        self.app_start_unclaimed.swap(false, Ordering::SeqCst)
    }

    /// `appStartClaim.cancel()`: a pty service crash or fatal stop before the renderer claimed the start spends it, so
    /// the SSH hosts that reconnect at app start do not connect after the restart (D5).
    pub fn cancel_app_start(&self) {
        self.app_start_unclaimed.store(false, Ordering::SeqCst);
    }

    /// A one-line notice the main window shows as a toast. It waits here until the page takes it (`app:takeNotices`, at its
    /// start and on every `app:notice`): a cell may start before the page listens, and a page that reloads hears nothing.
    pub fn app_notice(&self, text: &str) {
        self.cell_notice(None, text);
    }

    /// [`Self::app_notice`] about a cell: the window that shows the cell takes it.
    pub fn cell_notice(&self, cell: Option<&str>, text: &str) {
        self.push_notice(cell, Notice { text: text.into(), saved_data: false });
    }

    /// [`Self::app_notice`] about damaged saved data: it stays on the screen until the user closes it.
    pub fn saved_data_notice(&self, text: &str) {
        self.push_notice(None, Notice { text: text.into(), saved_data: true });
    }

    fn push_notice(&self, cell: Option<&str>, notice: Notice) {
        self.notices.push(cell, notice);
        self.events.emit(notice_scope(cell), "app:notice", vec![]);
    }

    /// The texts of [`Self::hand_over_notices`].
    #[cfg(test)]
    pub fn take_notices(&self, label: &str, max: usize) -> Vec<String> {
        self.hand_over_notices(label, max).into_iter().map(|notice| notice.text).collect()
    }

    /// The oldest `max` notices that wait for the window; each is handed over once.
    pub fn hand_over_notices(&self, label: &str, max: usize) -> Vec<Notice> {
        self.notices.take(max, |cell| self.events.targets(&notice_scope(cell)).iter().any(|l| l == label))
    }
}

/// W7: the controller's change hook of the cell bookkeeping (after the saver, the broadcaster and the detached windows), and
/// the alive cells as the hook routing and the detached windows see them. forgetCell drops the cell's codexHooked mark
/// always and its hook nonce and cell files (H2) only while no process of it runs (index.ts `forgetCell`).
fn wire_cells(
    controller: &Arc<StateController>,
    cells: &Arc<crate::cells::Cells>,
    hooks: &Arc<crate::hooks::Hooks>,
    detached: &Arc<crate::detached::DetachedService>,
) {
    let c = Arc::downgrade(cells);
    controller.on_change(move |change| {
        if let Some(cells) = c.upgrade() {
            cells.state_changed(change.previous, &change.snapshot.state);
        }
    });
    let c = Arc::downgrade(cells);
    hooks.set_alive(move |cell| c.upgrade().is_some_and(|c| c.is_alive(cell)));
    let c = Arc::downgrade(cells);
    detached.hooks().is_alive = Some(Arc::new(move |cell: &str| c.upgrade().is_some_and(|c| c.is_alive(cell))));
    let h = Arc::downgrade(hooks);
    cells.on_forget("codexHooked", move |cell| {
        if let Some(h) = h.upgrade() {
            h.forget_codex_hooked(cell);
        }
    });
    let h = Arc::downgrade(hooks);
    cells.on_forget_unless_alive("hooks", move |cell| {
        if let Some(h) = h.upgrade() {
            h.forget_files(cell);
        }
    });
}
