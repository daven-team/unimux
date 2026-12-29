//! The main window (PLAN F11): created in code after the startup gate, hidden until its page has drawn the logo of the start
//! screen, or without one until the first page load finished or the renderer booted (5 s fallback), with the WebView2 settings and browser arguments of 1.1.4, the boot values for window.mc,
//! the navigation lock and the minimize/restore detection behind `window:shown`.
//!
//! When it comes up, hides and what is told about it is up to [`crate::background`].
//!
//! No system title bar (W1, [`apply_chrome`]): the page draws unimux's own title bar and the caption buttons like 1.1.4's
//! overlay; caption.rs puts the native hit-test children over them.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

use unimux_ipc::Scope;

use crate::context::{AppContext, app_origins};

pub const MAIN: &str = "main";

/// The browser arguments of every app webview (they share one WebView2 data folder, so they must be identical: a mismatch
/// fails with 0x8007139F). WebGL contexts for a 5x4 grid, no background throttling, autoplay for alert sounds.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn browser_args(debug_port: Option<u16>) -> String {
    args_of(WITHOUT_GRAPHICS.load(Ordering::SeqCst), debug_port)
}

/// The pages do without the graphics card (`graphics` of desk.json): one choice for the whole run.
static WITHOUT_GRAPHICS: AtomicBool = AtomicBool::new(false);

/// Before the first webview.
pub fn do_without_graphics() {
    WITHOUT_GRAPHICS.store(true, Ordering::SeqCst);
}

/// `MC_FAKE_MIC` (dev overrides): every page hears this wav file in place of a microphone, once. Before the first webview. The
/// question whether a page may hear stays ours: the switch that would answer it is never given.
#[cfg(dev_overrides)]
static FAKE_MICROPHONE: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();

#[cfg(dev_overrides)]
pub fn use_fake_microphone(wav: Option<&std::path::Path>) {
    if let Some(wav) = wav {
        let _ = FAKE_MICROPHONE.set(wav.to_path_buf());
    }
}

#[cfg(dev_overrides)]
fn fake_microphone(wav: &std::path::Path) -> String {
    format!(" --use-fake-device-for-media-stream \"--use-file-for-fake-audio-capture={}%noloop\" --mute-audio", wav.display())
}

/// Whether this run draws with the graphics card: the setting counts from the next start.
pub fn graphics_at_start() -> &'static str {
    if WITHOUT_GRAPHICS.load(Ordering::SeqCst) { "off" } else { "on" }
}

fn args_of(without_graphics: bool, debug_port: Option<u16>) -> String {
    let mut args = String::from(
        "--max-active-webgl-contexts=96 --disable-background-timer-throttling --disable-renderer-backgrounding \
         --disable-backgrounding-occluded-windows --autoplay-policy=no-user-gesture-required \
         --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion",
    );
    if without_graphics {
        args.push_str(" --disable-gpu");
    }
    // The DevTools port exists only in builds with dev-overrides: a release binary does not even contain the switch.
    #[cfg(dev_overrides)]
    if let Some(wav) = FAKE_MICROPHONE.get() {
        args.push_str(&fake_microphone(wav));
    }
    #[cfg(dev_overrides)]
    if let Some(port) = debug_port {
        return format!("{args} --remote-debugging-port={port}");
    }
    #[cfg(not(dev_overrides))]
    let _ = debug_port;
    args
}

#[cfg(windows)]
static WEBVIEW_DIR: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();

/// Chooses the WebView2 user data folder of every app window once, before any webview exists: `<data>/webview2` when it is a
/// directory this user can write, else `%TEMP%\unimux-webview2\<hash of the data dir>` (PLAN.md U2 / SP6: WebView2 handed a
/// folder it cannot create shows Edge's own "cannot create data directory" box, which a user must never see). When neither is
/// usable the start fails with the app's own message (the same as an unreadable state.json) instead of that box. Windows only
/// (WKWebView uses its default store).
#[cfg(windows)]
pub fn init_webview_dir(data_dir: &std::path::Path, crash: &unimux_core::crash_log::RollingLog) {
    let preferred = data_dir.join("webview2");
    let fallback = unimux_platform::webview::temp_fallback_for(data_dir);
    let (chosen, refused) = unimux_platform::webview::choose_folder(&preferred, std::slice::from_ref(&fallback));
    for e in &refused {
        crash.warn(&format!("WebView2 data folder not usable: {e}"));
    }
    match chosen {
        Some(dir) => {
            if dir != preferred {
                crash.warn(&format!("WebView2 data folder: using {}", dir.display()));
            }
            let _ = WEBVIEW_DIR.set(dir);
        }
        None => crate::startup::startup_failed("no usable WebView2 data folder", Some(&preferred)),
    }
}

/// The folder chosen by [`init_webview_dir`] (`<data>/webview2` before it ran).
#[cfg(windows)]
pub fn webview_dir(ctx: &AppContext) -> std::path::PathBuf {
    WEBVIEW_DIR.get().cloned().unwrap_or_else(|| ctx.data_dir.join("webview2"))
}

/// The script that sends the commands of a page, for the windows that can show HTML pages of the Dashboard in a frame.
pub const INVOKE_SYSTEM: &str = include_str!("invoke_system.js");

/// An initialization script that does nothing in a frame. WebView2 runs them there too, whatever the builder was told.
pub fn main_frame_only(script: &str) -> String {
    format!("if (window === window.top) {{\n{script}\n}}")
}

/// Whether the page of `label` begins with the start screen: the main window of a start that the user sees. A window built
/// again after a crash comes back to work that goes on, an off-screen run has it only with `MC_OPENING`, and the user may
/// have switched it off (`settings.appearance.startAnimation`): then the window comes with the app in it.
fn has_opening(ctx: &AppContext, label: &str) -> bool {
    label == MAIN
        && !ctx.background.is_away()
        && !ctx.main_shown.load(Ordering::SeqCst)
        && (!ctx.overrides.offscreen || ctx.overrides.opening)
        && ctx.state.get().pointer("/settings/appearance/startAnimation") != Some(&json!(false))
}

/// `window.__MC_BOOT__`: the synchronous values of window.mc (platform, windowsBuild, label, whether the window comes up
/// when its page is there, and whether it begins with the start screen; a page that loads again gets the same, so it asks
/// `window:isShown` too).
pub fn boot_script(ctx: &AppContext, label: &str) -> String {
    let shown = label != MAIN || !ctx.background.is_away();
    let boot = json!({
        "platform": ctx.platform.as_str(), "windowsBuild": ctx.windows_build, "label": label, "shown": shown, "opening": has_opening(ctx, label)
    });
    main_frame_only(&format!("window.__MC_BOOT__ = Object.freeze({boot});"))
}

/// Navigation stays inside the app; an http(s) link opens in the browser and the app stays where it is.
pub(crate) fn allow_navigation(url: &tauri::Url) -> bool {
    let s = url.as_str();
    let origin = unimux_ipc::guard::origin_of(s);
    if app_origins().iter().any(|o| o.eq_ignore_ascii_case(origin)) || s.starts_with("about:blank") {
        return true;
    }
    // WKWebView asks about frames too (WebView2 only about the window): the HTML pages of the Dashboard load in one. What may
    // load in a frame at all is decided before by `frame-src` of the app's policy.
    if cfg!(target_os = "macos") && url.scheme() == unimux_dashboard::pages_scheme::PAGE_SCHEME {
        return true;
    }
    if matches!(url.scheme(), "http" | "https") {
        unimux_platform::open_url(s);
    }
    false
}

/// The main window as [`create_main`] builds it.
fn main_builder<'a>(app: &'a AppHandle, ctx: &Arc<AppContext>) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    let offscreen = ctx.overrides.offscreen;
    let (w, h) = if offscreen { (1100.0, 700.0) } else { (1600.0, 1000.0) };
    let page_ctx = ctx.clone();
    let mut builder = WebviewWindowBuilder::new(app, MAIN, WebviewUrl::App("index.html".into()))
        .title("unimux")
        .inner_size(w, h)
        .min_inner_size(800.0, 500.0)
        .visible(false)
        .initialization_script(boot_script(ctx, MAIN))
        .on_navigation(allow_navigation)
        .on_page_load(move |window, payload| {
            let finished = payload.event() == PageLoadEvent::Finished;
            if finished {
                crate::lifecycle::webview::raise_priority(&window);
            }
            crate::lifecycle::page_load(&page_ctx, MAIN, finished);
            if !finished {
                page_ctx.main_page_started();
            }
            if finished {
                page_ctx.mark("page-loaded");
                main_loaded(&page_ctx);
            }
        })
        .devtools(cfg!(dev_overrides))
        .zoom_hotkeys_enabled(false)
        .browser_extensions_enabled(false)
        // No WebView2 "Suggestions" popups over the app's own inputs (and no form data it would store for them).
        .general_autofill_enabled(false)
        // HTML5 drag and drop (tab reorder and detach, snippets, notes, the explorer, SFTP) needs WebView2's own drop
        // target; Tauri's handler would replace it. OS file drops get their paths on the side (file_drop.rs, pathsForFiles).
        .disable_drag_drop_handler();
    // First start after 1.1.x: its localStorage, stored by an extra script before the bridge and the app run (W3).
    if let Some(script) = crate::webview_import::script_for_main(app) {
        builder = builder.initialization_script(script);
    }
    #[cfg(windows)]
    {
        builder = builder.additional_browser_args(&browser_args(ctx.overrides.debug_port)).data_directory(webview_dir(ctx));
    }
    #[cfg(target_os = "macos")]
    {
        let asked = ctx.clone();
        builder = builder.on_permission_request(move |webview, kind| crate::voice::permission::answer(&asked, &webview, kind));
    }
    // No system title bar on Windows (W1), the traffic lights of 1.1.4 on macOS (W2).
    builder = apply_chrome(builder, crate::mac_chrome::WindowKind::Main);
    if offscreen {
        builder = builder.position(-6000.0, 0.0).skip_taskbar(true).focused(false).focusable(false);
    } else {
        builder = builder.center();
    }
    builder
}

/// Builds a window again while the browser of the last unimux still holds the WebView2 folder: it ends a moment after the
/// process it belongs to, so a start right after a quit found the folder busy and failed.
pub(crate) fn while_folder_is_busy<T, E: std::fmt::Display>(
    limit: Duration,
    mut build: impl FnMut() -> Result<T, E>,
) -> Result<T, E> {
    /// ERROR_BUSY, and ERROR_INVALID_STATE of a browser that runs with the arguments of another version.
    const HELD: [&str; 2] = ["0x800700AA", "0x8007139F"];
    let end = Instant::now() + limit;
    loop {
        match build() {
            Err(e) if Instant::now() < end && HELD.iter().any(|code| e.to_string().contains(code)) => {
                std::thread::sleep(Duration::from_millis(100));
            }
            built => return built,
        }
    }
}

pub fn create_main(app: &AppHandle, ctx: &Arc<AppContext>) -> tauri::Result<WebviewWindow> {
    let window = while_folder_is_busy(Duration::from_secs(10), || main_builder(app, ctx).build())?;
    ctx.mark("window-created");
    crate::theme::dress(&window);
    apply_webview_settings(&window);
    crate::file_drop::install(&window, ctx.clone());
    crate::port_message::install(&window, ctx.clone());
    crate::voice::permission::install(&window, ctx.clone());
    watch_window_state(&window, ctx.clone());
    forget_on_destroy(&window, ctx.clone());
    // Close and quit, session end, renderer crash and hang (W6).
    crate::lifecycle::attach_main(&window, ctx);
    crate::caption::install(&window, ctx);
    // Tabs in windows of their own close as they are with the main one, unless it comes again (their registry stays).
    let closing = ctx.clone();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) && !closing.lifecycle.rebuild.runs() {
            closing.detached.close_all();
        }
    });
    crate::background::built(ctx);

    // The page may never report (a renderer stuck in boot): this version runs, and the window comes up, after 5 s anyway.
    let fallback = ctx.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(5));
        main_ready(&fallback);
    });
    Ok(window)
}

/// The window chrome of every app window, applied by every builder of one (the main window, W5's detached windows, the
/// check build's spike windows):
/// - Windows (W1): no system title bar (1.1.4's `titleBarStyle: 'hidden'`), the frame shadow and Aero snap stay; unimux's
///   title bar is the page's (drag region through WebView2's non-client regions), the caption buttons are drawn by the page
///   over the native children of caption.rs ([`crate::caption::install`] after the build);
/// - macOS (W2): the hidden title bar with 1.1.4's traffic lights and no WebKit throttling ([`crate::mac_chrome::apply`]).
pub fn apply_chrome<'a, R: tauri::Runtime, M: Manager<R>>(
    builder: WebviewWindowBuilder<'a, R, M>,
    kind: crate::mac_chrome::WindowKind,
) -> WebviewWindowBuilder<'a, R, M> {
    #[cfg(windows)]
    {
        let _ = kind;
        builder.decorations(false).shadow(true)
    }
    #[cfg(target_os = "macos")]
    {
        crate::mac_chrome::apply(builder, kind)
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = kind;
        builder
    }
}

/// The first load of the page of the main window. The app draws a moment later: with the start screen the window is there by
/// then, without one it waits for the app (`app-drawn`), or the user would see an empty window first.
fn main_loaded(ctx: &Arc<AppContext>) {
    let comes_up = has_opening(ctx, MAIN);
    if runs(ctx) && comes_up {
        crate::background::page_ready(ctx);
    }
}

/// The app is in the main window (renderer-boot), or its page takes longer than 5 s: a window that was just built comes up,
/// unless it is in the background.
pub fn main_ready(ctx: &Arc<AppContext>) {
    if runs(ctx) {
        crate::background::page_ready(ctx);
    }
}

/// The page of the main window is there, or late. The first time says that this version runs, also of one that nobody sees.
/// False without a window.
fn runs(ctx: &Arc<AppContext>) -> bool {
    if ctx.app().and_then(|a| a.get_webview_window(MAIN)).is_none() {
        return false;
    }
    if !ctx.main_shown.swap(true, Ordering::SeqCst) {
        this_version_runs(ctx);
    }
    true
}

/// signalUpdateReady (1.1.4 did it on ready-to-show): completes the update window's last step; clearGateFailureIfUpdated
/// (U1): the record of an attempt ends once the version it targeted runs. The heartbeat wait runs before the gate (U3).
fn this_version_runs(ctx: &AppContext) {
    let data_dir = ctx.data_dir.clone();
    #[cfg(target_os = "macos")]
    let updates_active = crate::startup::updates_active(&ctx.overrides);
    std::thread::spawn(move || {
        // macOS (U5): markReady (1.1.4's signalMacUpdateReady on ready-to-show): `updates/mac/ready` for the update window or
        // a waiting 1.1.4 swap script, marker and backup cleanup. Only when updates are active, like 1.1.4. How the previous
        // update ended was settled at start, before the gate (startup::previous_mac_update).
        #[cfg(target_os = "macos")]
        if updates_active {
            unimux_update::mac::signal_ready(&data_dir, unimux_core::VERSION, unimux_core::PACKAGED);
        }
        unimux_update::window::signal_update_ready(&data_dir, unimux_core::VERSION);
        unimux_update::gate::clear_gate_failure_if_updated(&data_dir, unimux_core::VERSION);
    });
}

/// Shows a window without activating it (SW_SHOWNOACTIVATE), where it is.
#[cfg(windows)]
pub(crate) fn show_without_focus(window: &WebviewWindow) {
    use windows::Win32::UI::WindowsAndMessaging::{SW_SHOWNOACTIVATE, ShowWindow};
    if let Ok(hwnd) = window.hwnd() {
        // SAFETY: the window's own handle; SW_SHOWNOACTIVATE never activates it.
        unsafe {
            let _ = ShowWindow(windows::Win32::Foundation::HWND(hwnd.0), SW_SHOWNOACTIVATE);
        }
    }
}

#[cfg(not(windows))]
pub(crate) fn show_without_focus(window: &WebviewWindow) {
    let _ = window.show();
}

/// Hides a window however it was shown: tao does not know about one shown by [`show_without_focus`], so its own hide() alone
/// would do nothing.
pub(crate) fn hide(window: &WebviewWindow) {
    let _ = window.hide();
    #[cfg(windows)]
    if let Ok(hwnd) = window.hwnd() {
        use windows::Win32::UI::WindowsAndMessaging::{SW_HIDE, ShowWindow};
        // SAFETY: the window's own handle.
        unsafe {
            let _ = ShowWindow(windows::Win32::Foundation::HWND(hwnd.0), SW_HIDE);
        }
    }
}

/// Off-screen runs only (MC_OFFSCREEN): parks the window off every monitor, turns its DWM transitions off (a minimize or
/// restore animation would otherwise draw on the user's monitor) and shows it without activating it. The builder's
/// position(-6000, 0) does not survive the creation (tao puts the window at the cascade position), so the park happens
/// here, before the window is ever shown.
#[cfg(windows)]
pub(crate) fn show_offscreen(window: &WebviewWindow) {
    use windows::Win32::Graphics::Dwm::{DWMWA_TRANSITIONS_FORCEDISABLED, DwmSetWindowAttribute};
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowRect, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER, SetWindowPos};
    if let Ok(hwnd) = window.hwnd() {
        let hwnd = windows::Win32::Foundation::HWND(hwnd.0);
        // SAFETY: the window's own handle; a BOOL attribute of the right size.
        unsafe {
            let off = windows::core::BOOL(1);
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_TRANSITIONS_FORCEDISABLED,
                (&raw const off).cast(),
                size_of::<windows::core::BOOL>() as u32,
            );
            let mut r = windows::Win32::Foundation::RECT::default();
            if GetWindowRect(hwnd, &mut r).is_err() || r.left > OFFSCREEN_X / 2 {
                let _ = SetWindowPos(hwnd, None, OFFSCREEN_X, 0, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
            }
        }
    }
    show_without_focus(window);
}

/// Where an off-screen run (MC_OFFSCREEN) keeps its windows: left of every monitor.
#[cfg(windows)]
const OFFSCREEN_X: i32 = -6000;

#[cfg(not(windows))]
pub(crate) fn show_offscreen(window: &WebviewWindow) {
    show_without_focus(window);
}

/// Frees what a window leaves behind (send and port lanes, port sinks, detached registration) once it is destroyed. Every
/// app window (main and, from W5, the detached ones) is built with this.
pub fn forget_on_destroy(window: &WebviewWindow, ctx: Arc<AppContext>) {
    let label = window.label().to_string();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            crate::voice::session::window_gone(&ctx, &label, crate::voice::session::Ended::Hidden);
            ctx.window_destroyed(&label);
        }
    });
}

/// `window:shown` (false while minimized or hidden) and `window:maximized`, sent to that window on every change. What the
/// main window tells is up to [`crate::background`], which also hides it.
pub(crate) fn watch_window_state(window: &WebviewWindow, ctx: Arc<AppContext>) {
    let shown = Arc::new(AtomicBool::new(true));
    let maximized = Arc::new(AtomicBool::new(false));
    let place = Arc::new(AtomicU8::new(0));
    let w = window.clone();
    window.on_window_event(move |event| {
        if !matches!(event, WindowEvent::Resized(_) | WindowEvent::Moved(_) | WindowEvent::Focused(_)) {
            return;
        }
        if w.label() == MAIN {
            crate::background::look(&ctx, &w);
            if matches!(event, WindowEvent::Focused(true)) {
                ctx.main_focused();
            }
        } else {
            let now_shown = w.is_visible().unwrap_or(true) && !w.is_minimized().unwrap_or(false);
            if shown.swap(now_shown, Ordering::SeqCst) != now_shown {
                ctx.events.emit(Scope::Window(w.label().to_string()), "window:shown", vec![Value::Bool(now_shown)]);
                crate::commands::pty::engine().set_window_hidden(w.label(), !now_shown);
            }
        }
        let now_max = w.is_maximized().unwrap_or(false);
        // The desktop hears at once who has the display now. A drag tells it by itself when it ends.
        let whole = w.is_fullscreen().unwrap_or(false);
        let hidden = w.is_minimized().unwrap_or(false);
        let now_place = u8::from(now_max) | u8::from(whole) << 1 | u8::from(hidden) << 2;
        if place.swap(now_place, Ordering::SeqCst) != now_place {
            ctx.desk.own_window_changed();
        }
        if maximized.swap(now_max, Ordering::SeqCst) != now_max {
            ctx.events.emit(Scope::Window(w.label().to_string()), "window:maximized", vec![Value::Bool(now_max)]);
        }
    });
}

/// [`webview_settings`] of a Tauri window, with the non-client regions for the W1 caption buttons.
#[cfg(windows)]
pub(crate) fn apply_webview_settings(window: &WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings9;
    use windows::core::Interface;
    let _ = window.with_webview(|webview| {
        // SAFETY: COM calls on the live controller, on the thread Tauri runs this closure on.
        unsafe {
            let Ok(core) = webview.controller().CoreWebView2() else { return };
            let _ = webview_settings(&core);
            if let Ok(s9) = core.Settings().and_then(|settings| settings.cast::<ICoreWebView2Settings9>()) {
                let _ = s9.SetIsNonClientRegionSupportEnabled(true);
            }
        }
    });
}

/// WebView2 settings of 1.1.4's BrowserWindow, for every page of unimux: no default context menu, no browser accelerators
/// (Ctrl+R/F5/P/F reach the app), no zoom (Ctrl+wheel).
#[cfg(windows)]
pub(crate) fn webview_settings(core: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2) -> windows::core::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
    use windows::core::Interface;
    // SAFETY: COM calls on a live page, on the UI thread it belongs to.
    unsafe {
        let settings = core.Settings()?;
        let _ = settings.SetAreDefaultContextMenusEnabled(false);
        let _ = settings.SetIsZoomControlEnabled(false);
        let _ = settings.SetIsStatusBarEnabled(false);
        if !cfg!(dev_overrides) {
            let _ = settings.SetAreDevToolsEnabled(false);
        }
        if let Ok(s3) = settings.cast::<ICoreWebView2Settings3>() {
            let _ = s3.SetAreBrowserAcceleratorKeysEnabled(false);
        }
    }
    Ok(())
}

#[cfg(not(windows))]
pub(crate) fn apply_webview_settings(_window: &WebviewWindow) {}

#[cfg(test)]
mod tests {
    use super::*;

    /// The first `failures` builds fail with `error`: how the window came out, and after how many builds.
    fn built(failures: usize, error: &str, limit: Duration) -> (Result<(), String>, usize) {
        let mut builds = 0;
        let window = while_folder_is_busy(limit, || {
            builds += 1;
            if builds > failures { Ok(()) } else { Err(error.to_string()) }
        });
        (window, builds)
    }

    #[test]
    fn a_window_waits_for_the_browser_of_the_last_run() {
        let busy = "failed to create webview: WebView2 error: WindowsError(Error { code: HRESULT(0x800700AA) })";
        let minute = Duration::from_secs(60);
        assert_eq!(built(2, busy, minute), (Ok(()), 3));
        assert_eq!(built(2, busy, Duration::ZERO), (Err(busy.into()), 1));
        assert_eq!(built(2, "no runtime", minute), (Err("no runtime".into()), 1));
    }

    #[test]
    fn browser_args_are_the_same_for_every_webview() {
        let a = args_of(false, None);
        assert!(a.contains("--max-active-webgl-contexts=96"));
        assert!(a.contains("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion"));
        assert_eq!(a, browser_args(None));
        #[cfg(dev_overrides)]
        assert!(args_of(false, Some(9333)).ends_with(" --remote-debugging-port=9333"));
        #[cfg(not(dev_overrides))]
        assert_eq!(args_of(false, Some(9333)), a);
        assert_eq!(args_of(true, None), format!("{a} --disable-gpu"));
        assert!(!a.contains("media-stream"));
        #[cfg(dev_overrides)]
        assert_eq!(
            fake_microphone(std::path::Path::new("C:/a b/x.wav")),
            " --use-fake-device-for-media-stream \"--use-file-for-fake-audio-capture=C:/a b/x.wav%noloop\" --mute-audio"
        );
    }

    /// A start with the system after an update: the page is up and nobody sees it.
    #[tokio::test]
    async fn a_version_that_runs_without_a_window_ends_the_record_of_its_update() {
        let (dir, ctx, _router) = crate::cells::test_ctx(json!({ "version": 1, "projects": [] }));
        ctx.background.start_hidden();
        unimux_update::gate::write_gate_record(dir.path(), unimux_core::VERSION, 1);
        assert!(unimux_update::gate::read_gate_failure(dir.path()).is_some());
        this_version_runs(&ctx);
        let is_gone = || unimux_update::gate::read_gate_failure(dir.path()).is_none().then_some(());
        crate::dashboard::tests::wait_for("end of the record", is_gone).await;
        assert!(ctx.background.is_away() && !ctx.background.was_seen());
        ctx.saver.stop();
    }

    #[test]
    fn the_page_starts_with_whether_its_window_comes_up() {
        let (_dir, ctx, _router) = crate::cells::test_ctx(json!({ "version": 1, "projects": [] }));
        assert!(boot_script(&ctx, MAIN).contains(r#""shown":true"#));
        ctx.background.start_hidden();
        assert!(boot_script(&ctx, MAIN).contains(r#""shown":false"#));
        assert!(boot_script(&ctx, "detached-1").contains(r#""shown":true"#), "a window of its own opens with the user");
        ctx.saver.stop();
    }

    #[test]
    fn only_a_start_the_user_sees_begins_with_the_start_screen() {
        let opening_with = |offscreen, opening, settings: serde_json::Value| {
            let overrides = unimux_core::dev_overrides::DevOverrides { offscreen, opening, ..Default::default() };
            crate::cells::test_ctx_with(overrides, json!({ "version": 1, "projects": [], "settings": settings })).1
        };
        let opening = |offscreen, opening| opening_with(offscreen, opening, json!({}));
        let start = opening(false, false);
        assert!(boot_script(&start, MAIN).contains(r#""opening":true"#));
        assert!(!has_opening(&start, "detached-1"));
        start.background.start_hidden();
        assert!(!has_opening(&start, MAIN), "nobody is there to see it");
        let rebuilt = opening(false, false);
        rebuilt.main_shown.store(true, Ordering::SeqCst);
        assert!(!has_opening(&rebuilt, MAIN), "the app started long ago");
        let (script, asked) = (opening(true, false), opening(true, true));
        assert_eq!((has_opening(&script, MAIN), has_opening(&asked, MAIN)), (false, true));
        let switched = |on: bool| opening_with(false, false, json!({ "appearance": { "startAnimation": on } }));
        let (off, on) = (switched(false), switched(true));
        assert_eq!((has_opening(&off, MAIN), has_opening(&on, MAIN)), (false, true), "the switch of the user");
        for ctx in [start, rebuilt, script, asked, off, on] {
            ctx.saver.stop();
        }
    }

    #[test]
    fn a_frame_gets_nothing_from_an_initialization_script() {
        assert_eq!(main_frame_only("a(); // b"), "if (window === window.top) {\na(); // b\n}");
        assert!(INVOKE_SYSTEM.contains("if (window !== window.top) {"));
        // Every script of an app window; the update windows show no pages of agents.
        for source in [include_str!("windows.rs"), include_str!("detached/host.rs")] {
            let calls = source.split(".initialization_script(").skip(1);
            for call in calls.filter(|call| !call.starts_with('"')) {
                assert!(
                    ["boot_script(", "windows::boot_script(", "script)"].iter().any(|own| call.starts_with(own)),
                    "{call:.60}"
                );
            }
        }
        assert!(include_str!("webview_import.rs").contains("map(|import| main_frame_only(&script(import)))"));
    }

    #[test]
    fn navigation_stays_in_the_app() {
        assert!(allow_navigation(&"http://tauri.localhost/index.html?detached=x".parse().unwrap()));
        assert!(allow_navigation(&"tauri://localhost/index.html".parse().unwrap()));
        assert!(!allow_navigation(&"file:///C:/Windows/win.ini".parse().unwrap()));
        assert_eq!(allow_navigation(&"unimux-page://localhost/p1/7/static".parse().unwrap()), cfg!(target_os = "macos"));
    }
}
