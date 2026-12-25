//! A window of the desk without any window of the browser in it (WebView2's visual hosting): the page is a picture in our own
//! window, the mouse belongs to us and is handed on. Built without waiting, so the UI thread goes on in the meantime.

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use serde_json::Value;
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{
    AddScriptToExecuteOnDocumentCreatedCompletedHandler, CreateCoreWebView2CompositionControllerCompletedHandler,
    NewWindowRequestedEventHandler, WebMessageReceivedEventHandler, WebResourceRequestedEventHandler,
};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::DirectComposition::{
    DCompositionCreateDevice2, IDCompositionDesktopDevice, IDCompositionTarget, IDCompositionVisual, IDCompositionVisual2,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Controls::WM_MOUSELEAVE;
use windows::Win32::UI::Input::KeyboardAndMouse::{EnableWindow, TME_LEAVE, TRACKMOUSEEVENT, TrackMouseEvent};
use windows::Win32::UI::Shell::SHCreateMemStream;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{HSTRING, Interface, w};

use crate::app::{Guarded, Look, keep, mark_ready};
use crate::win;

struct Parts {
    composition: ICoreWebView2CompositionController,
    controller: ICoreWebView2Controller,
    _device: IDCompositionDesktopDevice,
    _target: IDCompositionTarget,
    /// UI thread time of the second half of the build.
    late: Duration,
}

thread_local! {
    static OPEN: RefCell<HashMap<isize, Parts>> = RefCell::new(HashMap::new());
}

unsafe extern "system" fn proc(h: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    let hand_on = |kind: COREWEBVIEW2_MOUSE_EVENT_KIND, data: u32| {
        let at = POINT { x: (l.0 & 0xffff) as i16 as i32, y: ((l.0 >> 16) & 0xffff) as i16 as i32 };
        // The borrow ends before the call: the browser may come back into this window while it runs.
        let composition = OPEN.with_borrow(|o| o.get(&win::raw(h)).map(|p| p.composition.clone()));
        if let Some(c) = composition {
            let keys = COREWEBVIEW2_MOUSE_EVENT_VIRTUAL_KEYS((w.0 & 0x7f) as i32);
            let _ = unsafe { c.SendMouseInput(kind, keys, data, at) };
        }
    };
    win::note_focus(h, msg, w);
    match msg {
        WM_MOUSEACTIVATE => return LRESULT(MA_NOACTIVATE as isize),
        WM_POINTERACTIVATE => return LRESULT(PA_NOACTIVATE as isize),
        WM_MOUSEMOVE => {
            let mut leave =
                TRACKMOUSEEVENT { cbSize: size_of::<TRACKMOUSEEVENT>() as u32, dwFlags: TME_LEAVE, hwndTrack: h, dwHoverTime: 0 };
            let _ = unsafe { TrackMouseEvent(&mut leave) };
            hand_on(COREWEBVIEW2_MOUSE_EVENT_KIND_MOVE, 0);
        }
        WM_LBUTTONDOWN => hand_on(COREWEBVIEW2_MOUSE_EVENT_KIND_LEFT_BUTTON_DOWN, 0),
        WM_LBUTTONUP => hand_on(COREWEBVIEW2_MOUSE_EVENT_KIND_LEFT_BUTTON_UP, 0),
        WM_MOUSELEAVE if crate::scenarios::STAY.load(Ordering::SeqCst) => {}
        WM_MOUSELEAVE => hand_on(COREWEBVIEW2_MOUSE_EVENT_KIND_LEAVE, 0),
        WM_DESTROY => {
            if let Some(parts) = OPEN.with_borrow_mut(|o| o.remove(&win::raw(h))) {
                let _ = unsafe { parts.controller.Close() };
            }
        }
        _ => return unsafe { DefWindowProcW(h, msg, w, l) },
    }
    LRESULT(0)
}

/// What happens with the finished page instead of loading its file.
type Then = Box<dyn FnOnce(&ICoreWebView2)>;

/// Builds the window on the UI thread and returns at once; the page follows by itself. `environment` is the one of the main
/// window, so all pages share one browser.
pub fn open(environment: &ICoreWebView2Environment, look: &Look, init: String, size: (i32, i32)) -> isize {
    build(environment, look, init, size, None)
}

/// The next window a page opens with `window.open` becomes this one. Only to measure what two pages in one process cost.
pub fn adopt(opener: &ICoreWebView2, environment: &ICoreWebView2Environment, look: &Look, init: String, size: (i32, i32)) {
    let (env, look) = (environment.clone(), look.clone());
    let on = NewWindowRequestedEventHandler::create(Box::new(move |_, args| {
        let Some(args) = args else { return Ok(()) };
        let wait = unsafe { args.GetDeferral() }?;
        let then: Then = Box::new(move |core| {
            let _ = unsafe { args.SetNewWindow(core).and_then(|()| args.SetHandled(true)).and_then(|()| wait.Complete()) };
        });
        let top = build(&env, &look, init.clone(), size, Some(then));
        let _ = unsafe { ShowWindow(win::hwnd(top), SW_SHOWNOACTIVATE) };
        Ok(())
    }));
    let mut token = 0;
    unsafe { opener.add_NewWindowRequested(&on, &mut token) }.expect("new window");
}

fn build(environment: &ICoreWebView2Environment, look: &Look, init: String, size: (i32, i32), then: Option<Then>) -> isize {
    let class = w!("DeskTrialComposed");
    let top = unsafe {
        let module = GetModuleHandleW(None).unwrap_or_default();
        RegisterClassW(&WNDCLASSW {
            lpfnWndProc: Some(proc),
            hInstance: module.into(),
            lpszClassName: class,
            hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
            ..Default::default()
        });
        CreateWindowExW(
            WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_NOREDIRECTIONBITMAP,
            class,
            w!("unimux"),
            WS_POPUP,
            look.at.0,
            look.at.1,
            size.0,
            size.1,
            None,
            None,
            Some(module.into()),
            None,
        )
        .expect("window")
    };
    let env = environment.clone();
    let look = look.clone();
    let done = CreateCoreWebView2CompositionControllerCompletedHandler::create(Box::new(move |code, composition| {
        code?;
        let start = Instant::now();
        let composition = composition.expect("composition controller");
        fill(&env, composition, top, &look, &init, size, then)?;
        OPEN.with_borrow_mut(|o| {
            if let Some(p) = o.get_mut(&win::raw(top)) {
                p.late = start.elapsed();
            }
        });
        Ok(())
    }));
    unsafe {
        environment
            .cast::<ICoreWebView2Environment3>()
            .and_then(|e| e.CreateCoreWebView2CompositionController(top, &done))
            .expect("composition controller");
    }
    win::raw(top)
}

fn fill(
    env: &ICoreWebView2Environment,
    composition: ICoreWebView2CompositionController,
    top: HWND,
    look: &Look,
    init: &str,
    size: (i32, i32),
    then: Option<Then>,
) -> windows::core::Result<()> {
    unsafe {
        let device: IDCompositionDesktopDevice = DCompositionCreateDevice2(None::<&windows::core::IUnknown>)?;
        let target = device.CreateTargetForHwnd(top, true)?;
        let visual: IDCompositionVisual2 = device.CreateVisual()?;
        target.SetRoot(&visual.cast::<IDCompositionVisual>()?)?;
        composition.SetRootVisualTarget(&visual)?;
        device.Commit()?;

        let controller: ICoreWebView2Controller = composition.cast()?;
        let c3: ICoreWebView2Controller3 = composition.cast()?;
        c3.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR { A: 0, R: 0, G: 0, B: 0 })?;
        c3.SetShouldDetectMonitorScaleChanges(false)?;
        c3.SetRasterizationScale(look.scale)?;
        controller.SetBounds(RECT { left: 0, top: 0, right: size.0, bottom: size.1 })?;
        controller.SetIsVisible(true)?;
        if look.guarded == Guarded::ComposedCovered {
            for child in win::children(top) {
                let _ = EnableWindow(child, false);
            }
        }

        let core = controller.CoreWebView2()?;
        let mut token = 0;
        core.AddWebResourceRequestedFilter(w!("http://desk.localhost/*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL)?;
        let env = env.clone();
        core.add_WebResourceRequested(
            &WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut uri = windows::core::PWSTR::null();
                args.Request()?.Uri(&mut uri)?;
                let uri = webview2_com::take_pwstr(uri);
                let (kind, body) = page_file(uri.trim_start_matches("http://desk.localhost/"));
                let code = if body.is_empty() { 404 } else { 200 };
                let head = HSTRING::from(format!("Content-Type: {kind}"));
                let answer = env.CreateWebResourceResponse(SHCreateMemStream(Some(body)).as_ref(), code, w!("OK"), &head)?;
                args.SetResponse(&answer)
            })),
            &mut token,
        )?;
        let label = look.label;
        core.add_WebMessageReceived(
            &WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
                let mut text = windows::core::PWSTR::null();
                if let Some(args) = args {
                    args.WebMessageAsJson(&mut text)?;
                }
                let message: Value = serde_json::from_str(&webview2_com::take_pwstr(text)).unwrap_or(Value::Null);
                if message["what"] == "ready" {
                    mark_ready(label);
                }
                Ok(())
            })),
            &mut token,
        )?;
        core.AddScriptToExecuteOnDocumentCreated(
            &HSTRING::from(init),
            &AddScriptToExecuteOnDocumentCreatedCompletedHandler::create(Box::new(|_, _| Ok(()))),
        )?;
        match then {
            Some(then) => then(&core),
            None => core.Navigate(&HSTRING::from(format!("http://desk.localhost/{}", look.page)))?,
        }
        keep(label, &controller, &core);
        OPEN.with_borrow_mut(|o| {
            o.insert(win::raw(top), Parts { composition, controller, _device: device, _target: target, late: Duration::ZERO })
        });
    }
    Ok(())
}

/// UI thread time of the second half of the build of a window, once it is there.
pub fn late(top: isize) -> Duration {
    OPEN.with_borrow(|o| o.get(&top).map(|p| p.late)).unwrap_or_default()
}

pub fn close(top: isize) {
    let _ = unsafe { DestroyWindow(win::hwnd(top)) };
}

fn page_file(name: &str) -> (&'static str, &'static [u8]) {
    match name {
        "desk-dock.html" => ("text/html; charset=utf-8", include_bytes!("../pages/desk-dock.html")),
        "desk-island.html" => ("text/html; charset=utf-8", include_bytes!("../pages/desk-island.html")),
        "desk.css" => ("text/css; charset=utf-8", include_bytes!("../pages/desk.css")),
        "desk.js" => ("text/javascript; charset=utf-8", include_bytes!("../pages/desk.js")),
        "dock.js" => ("text/javascript; charset=utf-8", include_bytes!("../pages/dock.js")),
        "island.js" => ("text/javascript; charset=utf-8", include_bytes!("../pages/island.js")),
        _ => ("text/plain", b""),
    }
}
