//! unimux 1.2.0: the Tauri application. Order of `main()` (ARCHITECTURE section 1, PLAN F5/F6/F11):
//! legacy entry points -> data dir -> single instance -> crash log -> state -> context and router -> tauri::Builder ->
//! startup gate -> main window.

// The tests keep the console: without one, each program they start opens a window of its own.
#![cfg_attr(not(any(debug_assertions, test)), windows_subsystem = "windows")]

mod account_groups;
mod agent_work;
mod app_layer;
mod attended;
mod background;
mod browser;
mod caption;
#[cfg(all(windows, feature = "test-bridge"))]
mod caption_test;
mod catalog_wiring;
mod cells;
#[cfg(feature = "test-bridge")]
mod channel_bench;
mod chat_attention;
mod chat_usage;
mod chat_wiring;
mod commands;
mod context;
mod control;
mod dashboard;
mod desk;
mod detached;
#[cfg(feature = "test-bridge")]
mod eval_bridge;
mod file_drop;
mod hooks;
mod ipc;
mod ledger_wiring;
mod lifecycle;
mod mac_chrome;
mod mcp_app;
mod mcp_bridge;
mod mcp_servers;
mod media_scheme;
mod notices;
mod notify_cli;
mod open_files;
mod orchestration;
mod port_message;
mod providers;
mod pty_transport;
mod removal;
mod routines;
mod saved_data;
mod screen;
#[cfg(feature = "test-bridge")]
mod spike_pty;
#[cfg(feature = "test-bridge")]
mod spike_windows;
mod startup;
#[cfg(feature = "test-bridge")]
mod test_bridge;
#[cfg(feature = "test-bridge")]
mod test_record;
mod theme;
mod update;
mod update_gate;
mod update_window;
mod vault;
mod voice;
mod webview_import;
mod windows;

/// The Tauri context (config, embedded frontend, capabilities). Expanded once: the app and the update window mode share it,
/// so the frontend is embedded only once.
fn tauri_context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}

use std::sync::Arc;
use std::time::{Duration, Instant};

use tauri::RunEvent;

use unimux_core::crash_log::RollingLog;
use unimux_core::dev_overrides::DevOverrides;
use unimux_core::startup_timing::{StartupLog, StartupTimer};
use unimux_ipc::{Call, Contract, RouterBuilder, SendQueue};
use unimux_platform::instance::{Acquire, acquire};
use unimux_state::normalize::unless_restoring;
use unimux_state::store::{LoadOptions, load_saved_state};
use unimux_state::{Normalizer, Platform, StateNormalizer};

use crate::context::AppContext;

/// AUMID of the installed app; a run from the repository gets its own (never the installed app's taskbar entry).
const AUMID: &str = if unimux_core::PACKAGED { "com.unimux.app" } else { "com.unimux.app.dev" };

fn build_router(ctx: &Arc<AppContext>) -> RouterBuilder {
    let mut builder = RouterBuilder::new(Contract::embedded());
    commands::register_all(&mut builder, ctx);
    builder
}

/// `unimux --ipc-routes`: every contract channel with its status, for `npm run ipc:report` (dev and check builds).
fn print_routes() -> i32 {
    let dir = std::env::temp_dir().join(format!("unimux-ipc-routes-{}", std::process::id()));
    let ctx = AppContext::new(
        dir.clone(),
        DevOverrides::default(),
        Arc::new(RollingLog::new(dir.join("crash.log"), None)),
        Arc::new(StartupTimer::new(Instant::now())),
        Arc::new(StartupLog::new(dir.join("startup.log"), "")),
        StateNormalizer.default_state(Platform::current()),
    );
    let builder = build_router(&ctx);
    let errors = builder.errors().to_vec();
    let router = builder.build(ctx.guard.clone());
    let out = serde_json::json!({ "routes": router.report(), "errors": errors });
    println!("{out}");
    ctx.saver.stop();
    let _ = std::fs::remove_dir_all(&dir);
    if errors.is_empty() { 0 } else { 1 }
}

fn main() {
    let started = Instant::now();
    if let Some(code) = startup::legacy_entry() {
        std::process::exit(code);
    }
    // The helper that reads and uses the windows of other programs for an agent: it only answers the app that started it.
    if unimux_control::helper_arg() {
        std::process::exit(unimux_control::run_helper());
    }
    // The update window process (a copy of this exe in %LOCALAPPDATA%\unimux-updater) and its cleanup: before the data dir,
    // the instance lock and crash.log, none of which they touch.
    if let Some(config) = update_window::config_arg() {
        std::process::exit(update_window::run(&config, tauri_context()));
    }
    if let Some(cleanup) = update_window::cleanup_arg() {
        std::process::exit(update_window::run_cleanup(&cleanup));
    }
    // An agent's MCP server over stdio (Agent mode): it only forwards to the running app.
    if let Some(file) = mcp_bridge::bridge_arg() {
        std::process::exit(mcp_bridge::run_bridge(&file));
    }
    // An outside command that wakes a wait of an agent: it only posts to the running app.
    if let Some(args) = notify_cli::notify_arg() {
        std::process::exit(notify_cli::run(&args, &startup::current_data_dir(&DevOverrides::from_env())));
    }
    // The same for a script that starts an automation with a webhook.
    if let Some(args) = notify_cli::run_arg() {
        std::process::exit(notify_cli::run_routine(&args, &startup::current_data_dir(&DevOverrides::from_env())));
    }
    if std::env::args().any(|a| a == "--ipc-routes") && !unimux_core::PACKAGED {
        std::process::exit(print_routes());
    }
    // Check build: `--launch-line <json>` prints the launch line of a cell for scripts/verify-cli-contract.mjs (P4), and never
    // starts the app (an unknown flag would).
    #[cfg(feature = "test-bridge")]
    if let Some(code) = test_bridge::launch_line_cli() {
        std::process::exit(code);
    }

    // A relaunch (a start during the last wind-down) waits for the old process to end before it touches the data dir.
    lifecycle::wait_for_relaunching_process();

    let timer = Arc::new(StartupTimer::new(started));
    timer.mark("process-start");
    let overrides = DevOverrides::from_env();
    if overrides.offscreen {
        startup::set_quiet();
    }
    let early_log: Vec<String> = Vec::new();
    let early = parking_lot::Mutex::new(early_log);
    let data_dir = startup::data_dir(&overrides, &|m: &str| early.lock().push(m.to_string()));

    // crash.log first: everything after this point that fails leaves a trace.
    let crash = Arc::new(RollingLog::crash_log(&data_dir));
    startup::install_crash_handling(crash.clone());
    for line in early.lock().drain(..) {
        crash.warn(&line);
    }

    // Above normal priority (Windows): this process moves every key and every terminal byte between the ptys and the window,
    // so a build using every core (in a cell or elsewhere) must not delay it. Children (shells, agents, the WebView2 browser)
    // still start at normal priority: Windows passes only idle and below normal on. See lifecycle::webview::raise_priority.
    #[cfg(windows)]
    // SAFETY: the pseudo handle of this process needs no closing.
    unsafe {
        use ::windows::Win32::System::Threading::{ABOVE_NORMAL_PRIORITY_CLASS, GetCurrentProcess, SetPriorityClass};
        let _ = SetPriorityClass(GetCurrentProcess(), ABOVE_NORMAL_PRIORITY_CLASS);
    }

    // One instance per data dir, Electron 1.1.x included (it forwards to us; we forward to it).
    let second: Arc<parking_lot::Mutex<Option<Arc<AppContext>>>> = Arc::new(parking_lot::Mutex::new(None));
    let second_ctx = second.clone();
    let on_second = Arc::new(move |s: unimux_platform::instance::SecondInstance| {
        // The files it was started with (Explorer's "Open with": `unimux.exe "<path>"`), relative ones against its folder.
        let args = unimux_platform::instance::split_command_line(&s.command_line);
        let files = open_files::file_args(&args, std::path::Path::new(&s.cwd));
        // The system starts unimux without a window, and it runs already.
        if background::is_quiet_start(&args, &files) {
            return;
        }
        if let Some(ctx) = second_ctx.lock().clone() {
            let c = ctx.clone();
            if let Some(app) = ctx.app() {
                // Focus and open the files, or (while winding down) start again after the exit.
                let _ = app.run_on_main_thread(move || lifecycle::second_instance(&c, files));
            } else {
                // Not running Tauri yet: the files wait for the main window like the ones of our own command line.
                ctx.open_files.push(files);
            }
        }
    });
    let instance = match acquire(&data_dir, on_second) {
        Ok(Acquire::Primary(guard)) => guard,
        Ok(Acquire::Forwarded) => std::process::exit(0),
        Ok(Acquire::Busy) => {
            crash.warn("another instance holds the data directory and did not answer; not starting");
            std::process::exit(0);
        }
        Err(e) => startup::startup_failed(&format!("single instance: {e}"), None),
    };
    // The installer an update window started is replacing this build's files right now: starting would crash (1.1.4).
    if startup::install_in_progress_at_start(&data_dir) {
        crash.warn("an update is being installed; not starting");
        drop(instance);
        std::process::exit(0);
    }
    timer.mark("instance-lock");
    unimux_platform::set_app_user_model_id(AUMID);
    // Before any webview: a WebView2 data folder that cannot be created would make Edge show its own dialog. Windows only:
    // WKWebView keeps its default store and 1.1.4 never had <data>/webview2 on macOS.
    #[cfg(windows)]
    windows::init_webview_dir(&data_dir, &crash);

    let startup_log = Arc::new(StartupLog::new(
        data_dir.join("startup.log"),
        format!("{} {} {}", unimux_core::time::iso_now(), unimux_core::VERSION, Platform::current().as_str()),
    ));

    // The state is Rust's from the first wave: a locked state.json stops the start (nothing is overwritten).
    let crash_for_load = crash.clone();
    let log = move |m: &str| crash_for_load.warn(m);
    let options = LoadOptions { log: &log, seams: None };
    let saved = match load_saved_state(&data_dir, Platform::current(), &StateNormalizer, &options) {
        Ok(saved) => saved,
        Err(e) => startup::startup_failed(&e.to_string(), Some(&e.path)),
    };
    timer.mark("state-loaded");

    let (state, found) = saved_data::Found::split(saved);
    let ctx = AppContext::new(data_dir.clone(), overrides, crash.clone(), timer.clone(), startup_log, unless_restoring(state));
    saved_data::state_loaded(&ctx, &found);
    // Held for the whole run; released before a relaunch (W6).
    ctx.lifecycle.keep_instance(instance);
    // Files on our own command line (Explorer's "Open with" / default app): they wait for the main window's renderer.
    let own_args: Vec<String> = std::env::args_os().map(|a| a.to_string_lossy().into_owned()).collect();
    let files = open_files::file_args(&own_args, &std::env::current_dir().unwrap_or_default());
    // The system started it (`--background`): no window until the user opens it, and nothing asks before.
    if background::is_quiet_start(&own_args, &files) {
        ctx.background.start_hidden();
    }
    ctx.open_files.push(files);
    // Before the first webview: every one has the same arguments.
    if ctx.desk.store.behaviour().graphics.as_deref() == Some("off") {
        windows::do_without_graphics();
    }
    #[cfg(dev_overrides)]
    windows::use_fake_microphone(ctx.overrides.fake_mic.as_deref());
    let builder = build_router(&ctx);
    for error in builder.errors() {
        crash.error(&format!("ipc registration: {error}"));
    }
    let _ = ctx.router.set(Arc::new(builder.build(ctx.guard.clone())));
    *second.lock() = Some(ctx.clone());
    // Windows: Chromium's OSCrypt::Init runs at 1.1.4's start (an idle run already writes Local State); here off the main
    // thread so the window never waits for DPAPI. macOS opens the Keychain on first use only (B2).
    if cfg!(windows) {
        let storage = ctx.safe_storage.clone();
        let _ = std::thread::Builder::new().name("safe-storage".into()).spawn(move || {
            storage.warm();
        });
    }

    // WebKit reads its text defaults once per process: before the first webview (W2).
    #[cfg(target_os = "macos")]
    mac_chrome::prepare_process();

    let tauri_ctx = tauri_context();
    let setup_ctx = ctx.clone();
    let builder = tauri::Builder::default();
    // 1.1.4's macOS menu bar (app + Edit menu, no reload / close); Windows has none.
    #[cfg(target_os = "macos")]
    let builder = builder.menu(mac_chrome::app_menu).on_menu_event(|_app, event| mac_chrome::on_menu_event(event.id().as_ref()));
    // The web content process of a WKWebView ended (WebView2 reports it through ProcessFailed, lifecycle/webview.rs).
    #[cfg(target_os = "macos")]
    let builder = {
        let c = ctx.clone();
        builder.on_web_content_process_terminate(move |webview| {
            lifecycle::renderer_gone(&c, webview.label(), "crashed", 0);
        })
    };
    let app = builder
        .manage(ctx.clone())
        // The HTML pages of the Dashboard (1.3.0), served to a sandboxed frame.
        .register_asynchronous_uri_scheme_protocol(unimux_dashboard::pages_scheme::PAGE_SCHEME, dashboard::scheme::handle)
        // The pictures of the chats (1.3.0), served to the app's own pages.
        .register_asynchronous_uri_scheme_protocol(media_scheme::MEDIA_SCHEME, media_scheme::handle)
        // The key of the commands never reaches that frame.
        .invoke_system(windows::INVOKE_SYSTEM)
        .invoke_handler(handlers())
        .setup(move |app| {
            let ctx = setup_ctx.clone();
            let _ = ctx.sink.app.set(app.handle().clone());
            // An outside close of tao's event loop window (WM_CLOSE, taskkill without /F) is a normal quit, never its end.
            #[cfg(windows)]
            lifecycle::guard_event_loop_window(&ctx);
            // The bundled conpty.dll + OpenConsole.exe (tauri.windows.conf.json `bundle.resources`), before any terminal.
            #[cfg(windows)]
            if let Ok(dir) = tauri::Manager::path(&*app).resource_dir() {
                unimux_pty::conpty::ConptyApi::set_resource_dir(dir.join("resources").join("conpty").join("x64"));
            }
            // Sends run in order per window on the async runtime (ipcRenderer.send ordering).
            let router = ctx.router().clone();
            let _ = ctx.sends.set(SendQueue::new(
                Duration::from_secs(2),
                Arc::new(move |call: Call| {
                    let router = router.clone();
                    Box::pin(async move { router.run_send(call).await })
                }),
            ));
            // Port messages (pty write/resize/ack) in order per window and port, like a MessagePort.
            let ports = ctx.ports.clone();
            let crash = ctx.crash.clone();
            let _ = ctx.port_posts.set(SendQueue::new(
                Duration::from_secs(2),
                Arc::new(move |post: ipc::PortPost| {
                    for message in post.messages {
                        if let Err(e) = ports.post(&post.kind, &post.label, message) {
                            crash.warn(&format!("port {} post from {}: {e}", post.kind, post.label));
                            break;
                        }
                    }
                    Box::pin(async {})
                }),
            ));
            // Every window is built in the theme of the user, the startup gate included.
            theme::start(app.handle(), &ctx);
            ctx.mark("app-ready");
            // H3: agent cells wait for this answer. It needs no window, so it comes while the update check and WebView2 take their
            // time.
            commands::agents::app_started(&ctx);
            // macOS: how the previous update ended, recorded for the gate before it runs (U5).
            #[cfg(target_os = "macos")]
            startup::previous_mac_update(&ctx.data_dir, &ctx.overrides);
            // U1: the background update checks (8 s after the start, then every 30 min).
            if let Some(updates) = ctx.update.get() {
                updates.start();
            }
            // The update window of the update that just finished may say "done" now (U3, 1.1.4 signalUpdateReady); while it
            // still supervises, the gate and the main window wait for it (at most 4 s) off the main thread.
            if update::signal_ready_before_gate(&ctx) {
                let (app, ctx) = (app.handle().clone(), ctx.clone());
                let _ = std::thread::Builder::new().name("update-window-wait".into()).spawn(move || {
                    update::wait_update_window_gone(&ctx.data_dir);
                    let on_main = app.clone();
                    let _ = app.run_on_main_thread(move || {
                        if let Err(e) = gate_or_start(&on_main, &ctx) {
                            startup::startup_failed(&format!("{e}"), None);
                        }
                    });
                });
            } else {
                gate_or_start(app.handle(), &ctx)?;
            }
            Ok(())
        })
        .build(tauri_ctx);
    let app = match app {
        Ok(app) => app,
        Err(e) => startup::startup_failed(&format!("{e}"), None),
    };

    let run_ctx = ctx.clone();
    app.run(move |_app, event| match event {
        // Tauri never ends the app by itself: the last window closing (code None) or app.exit (Some) goes through the quit
        // (question, wind-down), which allows the exit it asks for at the end. While the startup gate decides, a closed gate
        // window does not end the app (1.1.4 window-all-closed with `gating`).
        RunEvent::ExitRequested { code, api, .. } => {
            if lifecycle::exit_allowed(&run_ctx) {
                return;
            }
            api.prevent_exit();
            if code.is_none() && (run_ctx.lifecycle.is_gating() || run_ctx.lifecycle.rebuild.runs()) {
                return;
            }
            // Its last window went while it winds down: nobody asked for anything.
            if run_ctx.lifecycle.is_quitting() {
                return;
            }
            lifecycle::request_quit(&run_ctx, lifecycle::QuitSource::Request);
        }
        RunEvent::Exit => {
            // A copied key that still waits is cleared before the process ends (W4, 1.1.4 will-quit).
            commands::os::on_exit(&run_ctx);
            // The conversation index saves itself (1.1.4's will-quit convSearch.stop()).
            commands::agents::on_exit();
            // The MCP and hook servers stop at the latest here (the wind-down stops them in their own phases).
            commands::mcp::stop();
            hooks::stop(&run_ctx);
            // After the wind-down (or a forced exit): whatever came in after the last save, then a pending relaunch.
            lifecycle::after_exit(&run_ctx);
        }
        // A click on the icon in the Dock opens the window again.
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { has_visible_windows, .. } => {
            if !has_visible_windows || run_ctx.background.is_away() {
                background::show(&run_ctx);
            }
        }
        // Finder's Open With / a file dropped on the Dock icon (at the start too: the files wait for the main window).
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        RunEvent::Opened { urls } => {
            let files = open_files::file_urls(&urls);
            if !files.is_empty() {
                lifecycle::second_instance(&run_ctx, files);
            }
        }
        _ => {}
    });
}

/// `runUpdateGate` then `startMainApp`: the startup gate (U1) may hold the main window back; it then starts the app itself
/// once the current version is to run (never when the installer took over). On the main thread.
fn gate_or_start(app: &tauri::AppHandle, ctx: &Arc<AppContext>) -> tauri::Result<()> {
    let (gate_app, gate_ctx) = (app.clone(), ctx.clone());
    let start_later: Arc<dyn Fn() + Send + Sync> = Arc::new(move || {
        let (app, ctx) = (gate_app.clone(), gate_ctx.clone());
        let on_main = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Err(e) = start_main_app(&on_main, &ctx) {
                startup::startup_failed(&format!("{e}"), None);
            }
            startup::mark_started();
        });
    });
    // Also for a start without a window: its menu must not offer what has just failed.
    update::remember_failed_version(ctx);
    // A start without a window asks nothing: the update waits in the menu of the icon and in the window.
    if ctx.background.starts_hidden() || !update::startup_gate(ctx, app, start_later) {
        ctx.mark("update-gate-done");
        start_main_app(app, ctx)?;
        startup::mark_started();
    }
    Ok(())
}

/// `startMainApp`: the window first, then the rest in parallel behind it. Runs after the startup gate (U1), on the main thread.
fn start_main_app(app: &tauri::AppHandle, ctx: &Arc<AppContext>) -> tauri::Result<()> {
    webview_import::prepare(app, ctx);
    // The icon first: a start without a window has nothing else on the screen.
    background::start(ctx);
    windows::create_main(app, ctx)?;
    // The macOS stand-in for CDP (MC_EVAL_PORT, check build only).
    #[cfg(feature = "test-bridge")]
    let _ = eval_bridge::start(ctx.clone());
    // Tabs that were in their own window at the last quit open there again (W5), with the main window.
    ctx.detached.set_host(detached::host::TauriHost::new(app.clone(), ctx));
    if !ctx.background.starts_hidden() {
        ctx.detached.start();
    }
    // In parallel with the window (1.1.4: hooks.start next to the cell file prune and the MCP server, the MCP server retried
    // twice in the background), then the cell services gate; the account work and its gates beside them (W7).
    cells::startup::start(ctx, hooks::start(ctx), commands::mcp::start(ctx));
    // 1.1.4 scheduleUpdateCleanup: `update/` of a finished update 30 s after the start, plus the 1.1.x updater's cache (U3).
    update::schedule_update_cleanup(ctx);
    // H3: the providers beyond Claude and Codex, which were looked for before the update check.
    commands::agents::look_for_providers(ctx);
    // S1: the SSH vault and known hosts open off the main thread; the command history is written at quit.
    commands::ssh::app_started(ctx);
    // P3: the Monitor's running cells and the terminals' wind-down step.
    commands::pty::app_started(ctx);
    // 1.3.0: the dock, the island and the small chat. Makes nothing now; the first window comes seconds later.
    desk::service::start(ctx);
    // The wind-down stops the hook server in its own phase (1.1.4 before-quit: hooks.stop after the MCP server).
    let stopping = ctx.hooks.clone();
    ctx.lifecycle.wind_down.register(
        lifecycle::wind_down::phase::HOOKS,
        "hooks stop",
        Duration::from_secs(1),
        move || async move {
            stopping.server.stop();
        },
    );
    // M1: the wind-down stops the MCP server in its own phase, before the hook server.
    ctx.lifecycle.wind_down.register(lifecycle::wind_down::phase::MCP, "mcp stop", Duration::from_secs(1), || async {
        commands::mcp::stop();
    });
    Ok(())
}

fn handlers() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    #[cfg(feature = "test-bridge")]
    {
        tauri::generate_handler![
            ipc::mc_invoke,
            ipc::mc_send,
            ipc::mc_invoke_raw,
            ipc::mc_port_attach,
            ipc::mc_port_post,
            pty_transport::mc_port_pull,
            ipc::update_splash_init,
            ipc::update_splash_close,
            ipc::update_splash_open,
            mac_chrome::mac_title_double_click,
            file_drop::mc_dropped_paths,
            webview_import::mc_webview_import_done,
            test_bridge::test_bridge,
            channel_bench::test_channel_bench,
            channel_bench::test_channel_pull,
            spike_pty::spike_pty_attach,
            spike_pty::spike_pty
        ]
    }
    #[cfg(not(feature = "test-bridge"))]
    {
        tauri::generate_handler![
            ipc::mc_invoke,
            ipc::mc_send,
            ipc::mc_invoke_raw,
            ipc::mc_port_attach,
            ipc::mc_port_post,
            pty_transport::mc_port_pull,
            ipc::update_splash_init,
            ipc::update_splash_close,
            ipc::update_splash_open,
            mac_chrome::mac_title_double_click,
            file_drop::mc_dropped_paths,
            webview_import::mc_webview_import_done
        ]
    }
}
