//! The app of the trial: Tauri as unimux uses it, with one ordinary window that stands for the grid, and the windows of the
//! desk built the way `desk/window.rs` would build them.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use base64::Engine as _;
use serde_json::{Value, json};
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2, ICoreWebView2_2, ICoreWebView2Controller, ICoreWebView2Controller3, ICoreWebView2Environment,
};
use webview2_com::{CallDevToolsProtocolMethodCompletedHandler, ExecuteScriptCompletedHandler};
use windows::Win32::Foundation::{HWND, LPARAM};
use windows::Win32::UI::Controls::WM_MOUSELEAVE;
use windows::Win32::UI::Input::KeyboardAndMouse::{EnableWindow, IsWindowEnabled};
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{HSTRING, Interface};

use crate::outline::Outline;
use crate::{composed, win};

/// The same as `windows::browser_args` of the app: all pages share one browser.
const BROWSER_ARGS: &str = "--max-active-webgl-contexts=96 --disable-background-timer-throttling --disable-renderer-backgrounding \
     --disable-backgrounding-occluded-windows --autoplay-policy=no-user-gesture-required \
     --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion";

pub static OUT: OnceLock<PathBuf> = OnceLock::new();
/// The pages by their label. COM objects of the UI thread, used only there.
type Pages = HashMap<&'static str, (ICoreWebView2Controller, ICoreWebView2)>;
thread_local! {
    static PAGES: RefCell<Pages> = RefCell::new(HashMap::new());
}
static READY: Mutex<Option<HashSet<String>>> = Mutex::new(None);

/// How a window of the desk defends the focus.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Guarded {
    /// Not at all, to see that the test would notice.
    No,
    /// `focusable(false)`, which is WS_EX_NOACTIVATE.
    Style,
    /// The style, and "no activation" as the answer to the question before every click.
    Full,
    /// As before, and the windows of the browser are disabled: the mouse reaches our window, which hands it to the page.
    Covered,
    /// The browser draws into our window without one of its own on top of it (`composed.rs`).
    Composed,
    /// As before, and the helper window the browser still keeps in ours is disabled, so it cannot take the focus.
    ComposedCovered,
}

#[derive(Clone)]
pub struct Look {
    pub label: &'static str,
    pub page: &'static str,
    pub shape: Outline,
    pub view: Value,
    pub motion: &'static str,
    pub scale: f64,
    pub at: (i32, i32),
    pub guarded: Guarded,
}

pub struct Desk {
    label: &'static str,
    window: Option<WebviewWindow>,
    pub top: isize,
    pub size: (i32, i32),
    /// How long the UI thread was in the builder, and until the page had drawn.
    pub build_ms: f64,
    pub ready_ms: f64,
}

pub fn run(scenario: &str, out: &Path) {
    let _ = OUT.set(out.to_path_buf());
    *READY.lock().unwrap() = Some(HashSet::new());
    let scenario = scenario.to_string();
    let out = out.to_path_buf();
    std::panic::set_hook(Box::new({
        let out = out.clone();
        move |info| {
            let _ = std::fs::write(out.join("panic.txt"), info.to_string());
        }
    }));
    let app = tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![page, pull])
        .setup(|app| {
            win::watch_events();
            let main =
                builder(app.handle(), "main", "front.html").inner_size(1100.0, 700.0).visible(false).focused(false).build()?;
            main.with_webview(|v| keep_tauri("main", &v))?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("the app of the trial");
    let handle = app.handle().clone();
    std::thread::spawn(move || {
        wait_ready("main", Duration::from_secs(15));
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| crate::scenarios::run(&handle, &scenario)));
        let ok = result.is_ok();
        if let Ok(v) = result {
            let text = serde_json::to_string_pretty(&v).unwrap_or_default();
            let _ = std::fs::write(out.join(format!("{scenario}.json")), text + "\n");
        }
        handle.exit(if ok { 0 } else { 1 });
    });
    app.run(|_, _| {});
}

#[tauri::command]
fn page(window: WebviewWindow, what: String, data: Value) {
    let _ = data;
    if what == "ready" {
        mark_ready(window.label());
    }
}

pub fn mark_ready(label: &str) {
    READY.lock().unwrap().as_mut().unwrap().insert(label.to_string());
}

pub fn keep(label: &'static str, controller: &ICoreWebView2Controller, core: &ICoreWebView2) {
    PAGES.with_borrow_mut(|p| p.insert(label, (controller.clone(), core.clone())));
}

fn keep_tauri(label: &'static str, v: &tauri::webview::PlatformWebview) {
    let controller = v.controller();
    if let Ok(core) = unsafe { controller.CoreWebView2() } {
        keep(label, &controller, &core);
    }
}

fn environment() -> ICoreWebView2Environment {
    let core = PAGES.with_borrow(|p| p["main"].1.clone());
    unsafe { core.cast::<ICoreWebView2_2>().and_then(|c| c.Environment()) }.expect("environment")
}

/// "Terminal output": 4 KB, 2 ms after it was asked for, the way the ports of the app are pulled.
#[tauri::command]
async fn pull() -> tauri::ipc::Response {
    let _ = tauri::async_runtime::spawn_blocking(|| std::thread::sleep(Duration::from_millis(2))).await;
    tauri::ipc::Response::new(vec![b'x'; 4096])
}

fn builder<'a>(app: &'a AppHandle, label: &str, page: &str) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    WebviewWindowBuilder::new(app, label, WebviewUrl::App(page.into()))
        .title("unimux")
        .additional_browser_args(BROWSER_ARGS)
        .data_directory(OUT.get().unwrap().join(format!("webview2-{}", std::process::id())))
        .zoom_hotkeys_enabled(false)
        .browser_extensions_enabled(false)
        .general_autofill_enabled(false)
        .disable_drag_drop_handler()
}

/// Runs `f` on the UI thread and waits for its answer.
pub fn on_main<T: Send + 'static>(app: &AppHandle, f: impl FnOnce(&AppHandle) -> T + Send + 'static) -> T {
    let (tx, rx) = mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = tx.send(f(&handle));
    })
    .expect("ui thread");
    rx.recv_timeout(Duration::from_secs(20)).expect("ui thread answers")
}

pub fn wait_ready(label: &str, limit: Duration) {
    let end = Instant::now() + limit;
    while !READY.lock().unwrap().as_ref().unwrap().contains(label) {
        assert!(Instant::now() < end, "{label} did not draw");
        std::thread::sleep(Duration::from_millis(2));
    }
}

pub fn until(limit: Duration, what: &str, mut done: impl FnMut() -> bool) {
    let end = Instant::now() + limit;
    while !done() {
        assert!(Instant::now() < end, "waited too long: {what}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// One window of the desk: built hidden, shaped, placed, then shown above everything without an activation.
pub fn open(app: &AppHandle, look: &Look) -> Desk {
    READY.lock().unwrap().as_mut().unwrap().remove(look.label);
    let start = Instant::now();
    let l = look.clone();
    let (window, top, size, mut build_ms) = on_main(app, move |app| {
        let native = matches!(l.guarded, Guarded::Composed | Guarded::ComposedCovered);
        let init = init_script(&l, native);
        let (w, h) = l.shape.pixels(l.scale);
        let size = (w as i32, h as i32);
        let t = Instant::now();
        let (window, top) =
            if native { (None, composed::open(&environment(), &l, init, size)) } else { hosted(app, &l, init, size) };
        assert!(win::set_region(win::hwnd(top), &l.shape.region(l.scale)), "region");
        unsafe {
            let _ = ShowWindow(win::hwnd(top), SW_SHOWNOACTIVATE);
        }
        (window, top, size, t.elapsed().as_secs_f64() * 1000.0)
    });
    wait_ready(look.label, Duration::from_secs(10));
    let ready_ms = start.elapsed().as_secs_f64() * 1000.0;
    build_ms += on_main(app, move |_| composed::late(top)).as_secs_f64() * 1000.0;
    Desk { label: look.label, window, top, size, build_ms, ready_ms }
}

fn init_script(l: &Look, native: bool) -> String {
    let desk = json!({ "path": l.shape.svg(), "view": l.view, "motion": l.motion, "mark": mark(), "native": native });
    format!("window.__DESK__ = Object.freeze({desk});")
}

/// Lets the page of `desk` open `look` itself, with or without a way back to its opener.
pub fn open_from(app: &AppHandle, desk: &Desk, look: &Look, opener: bool) {
    let (label, l) = (desk.label, look.clone());
    READY.lock().unwrap().as_mut().unwrap().remove(look.label);
    on_main(app, move |_| {
        let core = PAGES.with_borrow(|p| p[label].1.clone());
        let (w, h) = l.shape.pixels(l.scale);
        composed::adopt(&core, &environment(), &l, init_script(&l, true), (w as i32, h as i32));
    });
    let how = if opener { "popup" } else { "popup,noopener" };
    eval(app, label, &format!("window.open('{}', '_blank', '{how}'), 0", look.page));
    wait_ready(look.label, Duration::from_secs(10));
}

/// The way of Tauri and wry: the browser puts windows of its own into ours.
fn hosted(app: &AppHandle, l: &Look, init: String, size: (i32, i32)) -> (Option<WebviewWindow>, isize) {
    let window = builder(app, l.label, l.page)
        .initialization_script(init)
        .inner_size(l.shape.width, l.shape.height)
        .decorations(false)
        .shadow(false)
        .transparent(true)
        .resizable(false)
        .skip_taskbar(true)
        .visible(false)
        .focused(false)
        .focusable(l.guarded == Guarded::No)
        .on_navigation(|url| url.host_str() == Some("tauri.localhost"))
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build()
        .expect("a window of the desk");
    let top = win::hwnd(window.hwnd().expect("hwnd").0 as isize);
    let refuse = matches!(l.guarded, Guarded::Full | Guarded::Covered);
    win::watch(top, refuse);
    for child in win::children(top) {
        // Only the windows of this process can be watched: wry's container and the outer window of WebView2.
        if win::owner(child).1 == win::owner(top).1 {
            win::watch(child, refuse);
        }
        if l.guarded == Guarded::Covered && win::class_of(child) == "WRY_WEBVIEW" {
            let _ = unsafe { EnableWindow(child, false) };
        }
    }
    unsafe {
        // Not in Alt+Tab and on no taskbar.
        let ex = GetWindowLongPtrW(top, GWL_EXSTYLE);
        let ex = (ex | WS_EX_TOOLWINDOW.0 as isize) & !(WS_EX_APPWINDOW.0 as isize);
        SetWindowLongPtrW(top, GWL_EXSTYLE, ex);
        let _ = SetWindowPos(top, Some(HWND_TOPMOST), l.at.0, l.at.1, size.0, size.1, SWP_NOACTIVATE | SWP_FRAMECHANGED);
    }
    let (scale, label) = (l.scale, l.label);
    let _ = window.with_webview(move |v| {
        keep_tauri(label, &v);
        if let Ok(c) = v.controller().cast::<ICoreWebView2Controller3>() {
            unsafe {
                let _ = c.SetShouldDetectMonitorScaleChanges(false);
                let _ = c.SetRasterizationScale(scale);
            }
        }
    });
    (Some(window), win::raw(top))
}

/// [`Guarded::Covered`]: a mouse message of our window becomes one of the page, through the protocol of the browser.
pub fn hand_on(h: HWND, msg: u32, l: LPARAM) {
    let (kind, button) = match msg {
        WM_MOUSEMOVE => ("mouseMoved", "none"),
        WM_LBUTTONDOWN => ("mousePressed", "left"),
        WM_LBUTTONUP => ("mouseReleased", "left"),
        WM_MOUSELEAVE if crate::scenarios::STAY.load(std::sync::atomic::Ordering::SeqCst) => return,
        WM_MOUSELEAVE => ("mouseMoved", "none"),
        _ => return,
    };
    if win::class_of(h) == "WRY_WEBVIEW"
        || !win::children(h).iter().any(|c| win::class_of(*c) == "WRY_WEBVIEW" && !unsafe { IsWindowEnabled(*c) }.as_bool())
    {
        return;
    }
    let mut scale = 1.0;
    let core = PAGES.with_borrow(|p| {
        p.iter().find(|(label, (c, _))| **label != "main" && parent_is(c, h)).map(|(_, (c, core))| {
            if let Ok(c) = c.cast::<ICoreWebView2Controller3>() {
                let _ = unsafe { c.RasterizationScale(&mut scale) };
            }
            core.clone()
        })
    });
    let Some(core) = core else { return };
    let (x, y) = (f64::from((l.0 & 0xffff) as i16) / scale, f64::from(((l.0 >> 16) & 0xffff) as i16) / scale);
    let (x, y) = if msg == WM_MOUSELEAVE { (-1.0, -1.0) } else { (x, y) };
    let args = json!({ "type": kind, "x": x, "y": y, "button": button, "clickCount": (button == "left") as i32 });
    let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
    let _ = unsafe {
        core.CallDevToolsProtocolMethod(&HSTRING::from("Input.dispatchMouseEvent"), &HSTRING::from(args.to_string()), &done)
    };
}

/// Whether the page of `c` lies in the window `top`.
fn parent_is(c: &ICoreWebView2Controller, top: HWND) -> bool {
    let mut parent = HWND::default();
    let _ = unsafe { c.ParentWindow(&mut parent) };
    unsafe { GetAncestor(parent, GA_ROOT) == top }
}

pub fn close(app: &AppHandle, desk: Desk) {
    let label = desk.label;
    on_main(app, move |_| {
        PAGES.with_borrow_mut(|p| p.remove(label));
    });
    match desk.window {
        Some(window) => {
            let _ = window.destroy();
            until(Duration::from_secs(5), "a window closes", || app.get_webview_window(label).is_none());
        }
        None => on_main(app, move |_| composed::close(desk.top)),
    }
}

/// Runs `f` with a page on the UI thread.
fn with_page(app: &AppHandle, label: &'static str, f: impl FnOnce(&ICoreWebView2) + Send + 'static) {
    on_main(app, move |_| {
        let core = PAGES.with_borrow(|p| p[label].1.clone());
        f(&core);
    });
}

/// The value of an expression in the page.
pub fn eval(app: &AppHandle, label: &'static str, js: &str) -> Value {
    let (tx, rx) = mpsc::channel();
    let js = HSTRING::from(js);
    with_page(app, label, move |core| {
        let done = ExecuteScriptCompletedHandler::create(Box::new(move |_, text| {
            let _ = tx.send(text);
            Ok(())
        }));
        unsafe { core.ExecuteScript(&js, &done) }.expect("script");
    });
    let text = rx.recv_timeout(Duration::from_secs(10)).expect("the page answers");
    serde_json::from_str(&text).unwrap_or(Value::Null)
}

/// A call of the browser's own protocol on one page.
fn protocol(app: &AppHandle, label: &'static str, method: &'static str, args: Value) -> Value {
    let (tx, rx) = mpsc::channel();
    with_page(app, label, move |core| {
        let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |code, text| {
            let _ = tx.send((code.is_ok(), text));
            Ok(())
        }));
        unsafe { core.CallDevToolsProtocolMethod(&HSTRING::from(method), &HSTRING::from(args.to_string()), &done) }
            .expect(method);
    });
    let (ok, text) = rx.recv_timeout(Duration::from_secs(10)).expect(method);
    assert!(ok, "{method}: {text}");
    serde_json::from_str(&text).unwrap_or(Value::Null)
}

/// What the page has drawn, with its transparency: (width, height, RGBA).
pub fn picture(app: &AppHandle, desk: &Desk) -> (usize, usize, Vec<u8>) {
    let clear = json!({ "color": { "r": 0, "g": 0, "b": 0, "a": 0 } });
    protocol(app, desk.label, "Emulation.setDefaultBackgroundColorOverride", clear);
    let shot = protocol(app, desk.label, "Page.captureScreenshot", json!({ "format": "png", "fromSurface": true }));
    let bytes = base64::engine::general_purpose::STANDARD.decode(shot["data"].as_str().expect("png")).expect("base64");
    let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::normalize_to_color8() | png::Transformations::ALPHA);
    let mut reader = decoder.read_info().expect("png");
    let mut data = vec![0; reader.output_buffer_size().expect("size")];
    let info = reader.next_frame(&mut data).expect("png");
    assert_eq!(info.color_type, png::ColorType::Rgba, "the picture has no transparency");
    data.truncate(info.buffer_size());
    (info.width as usize, info.height as usize, data)
}

fn mark() -> String {
    let icon = include_bytes!("../../../resources/icon-64.png");
    format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(icon))
}
