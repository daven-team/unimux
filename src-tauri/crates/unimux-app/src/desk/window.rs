//! A window of the dock or the island (ruling R1): our own window without any window of the browser in it. The page is a
//! picture in it (WebView2's visual hosting), the mouse belongs to us and is handed on, and nothing about it ever takes the
//! keyboard. The page is no Tauri page: it has no commands and no connection, it can only post the words of view.rs, and its
//! files come from the app's own assets. Everything here runs on the UI thread.

use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{
    CreateCoreWebView2CompositionControllerCompletedHandler, CursorChangedEventHandler, NavigationStartingEventHandler,
    NewWindowRequestedEventHandler, PermissionRequestedEventHandler, ProcessFailedEventHandler, WebMessageReceivedEventHandler,
    WebResourceRequestedEventHandler, take_pwstr,
};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::DirectComposition::{
    DCompositionCreateDevice2, IDCompositionDesktopDevice, IDCompositionTarget, IDCompositionVisual, IDCompositionVisual2,
};
use windows::Win32::Graphics::Gdi::{ClientToScreen, ScreenToClient};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Accessibility::{UiaReturnRawElementProvider, UiaRootObjectId};
use windows::Win32::UI::Controls::WM_MOUSELEAVE;
use windows::Win32::UI::Input::KeyboardAndMouse::{ReleaseCapture, SetCapture, TME_LEAVE, TRACKMOUSEEVENT, TrackMouseEvent};
use windows::Win32::UI::Shell::SHCreateMemStream;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{HSTRING, Interface, PCWSTR, PWSTR, w};

use super::life::{Kind, Sight};
use super::native_win;
use super::place::{ISLANDS as ISLANDS_MOST, Place};
use super::reader::{self, Part};

/// Where the pages are. The address leads nowhere: every request is answered from the app.
const ORIGIN: &str = "http://desk.localhost/";

/// What a window tells the service.
#[derive(Debug, Clone, PartialEq)]
pub enum Tale {
    /// A message of the page, as JSON.
    Word(String),
    /// The page or the window is gone, or could not be built.
    Died(String),
    /// The pointer pulls the window (see [`drag`]): where it is on the screens, and how far down the dock it took hold, 0 to 1.
    /// The window may be higher than the dock, and by another part of it while it is pulled.
    Dragged { x: i32, y: i32, grab: f64 },
    /// The button is up again.
    Dropped,
    /// The menu is closed: the row that was picked.
    Picked(Option<usize>),
    /// Whether nothing lies above the pill of the control ([`look_above`]), and the number that came with the question.
    OnTop(bool, u64),
    /// Another scale, screen or taskbar.
    Screens,
    /// The computer woke up.
    Woke,
    /// The browser of every page ended.
    BrowserGone,
}

/// A file of the pages by its name: its bytes and its media type.
pub type Files = dyn Fn(&str) -> Option<(Vec<u8>, String)> + Send + Sync;

pub struct Host {
    pub tell: Box<dyn Fn(Kind, Tale) + Send + Sync>,
    pub file: Box<Files>,
}

static HOST: OnceLock<Host> = OnceLock::new();

/// Once, before the first window.
pub fn set_host(host: Host) {
    let _ = HOST.set(host);
}

fn tell(kind: Kind, tale: Tale) {
    if let Some(host) = HOST.get() {
        (host.tell)(kind, tale);
    }
}

struct Parts {
    window: HWND,
    composition: ICoreWebView2CompositionController,
    controller: ICoreWebView2Controller,
    core: ICoreWebView2,
    _device: IDCompositionDesktopDevice,
    _target: IDCompositionTarget,
    cursor: Cell<HCURSOR>,
    /// The size and the scale the page has now.
    size: Cell<(i32, i32)>,
    scale: Cell<f64>,
    /// What a screen reader finds, and in which language.
    said: RefCell<Vec<Part>>,
    culture: Cell<i32>,
    /// The panel on the screen, without the free part of the window beside it.
    panel: Cell<RECT>,
    /// How far down the window the dock begins and how high it is, in pixels.
    strip: Cell<(f64, f64)>,
    /// The message the page has.
    posted: RefCell<String>,
    /// When it was put on top of another program's window last ([`come_up`]).
    raised: Cell<Option<Instant>>,
}

#[derive(Default)]
struct Slot {
    /// Also while its page is still to come.
    window: Option<HWND>,
    parts: Option<Rc<Parts>>,
    /// How far down the dock the button went down, 0 to 1; `None` while it is up.
    down: Option<f64>,
    is_dragged: bool,
    /// Where on the screen a button of the mouse went down last; `None`: a screen reader pressed something after that.
    pressed: Option<POINT>,
    /// The rows of the menu that opens next.
    menu: Vec<Option<String>>,
}

/// Opens the menu of the slot, from inside the window procedure: the menu runs a message loop of its own, and in a callback of
/// the app's own loop nothing else would go on meanwhile.
const WM_MENU: u32 = WM_APP + 1;

thread_local! {
    static DOCK: RefCell<Slot> = RefCell::default();
    static ISLANDS: [RefCell<Slot>; ISLANDS_MOST] = Default::default();
    /// A menu of a window is open. It is no higher than the windows on the desktop, so none of them is put on top meanwhile.
    static HAS_MENU: Cell<bool> = const { Cell::new(false) };
    /// The window of the small chat and the one of ours it lies in: it is always the higher one of the two.
    static CHAT: Cell<Option<(Kind, HWND)>> = const { Cell::new(None) };
    /// The windows with the frozen picture of the screen, while there are some (`crate::screen`): all of ours stay behind them.
    static PICTURE: RefCell<Vec<HWND>> = const { RefCell::new(Vec::new()) };
}

const CLASS: PCWSTR = w!("UnimuxDesk");
/// Between two times that a window of ours goes on top of the same other one by itself.
const INSISTS: Duration = Duration::from_secs(60);

/// No borrow lasts while the browser or Windows is called: both come back into the window procedure.
fn slot<T>(kind: Kind, f: impl FnOnce(&mut Slot) -> T) -> T {
    match kind {
        Kind::Dock => DOCK.with_borrow_mut(f),
        Kind::Island(n) => ISLANDS.with(|all| f(&mut all[usize::from(n)].borrow_mut())),
    }
}

fn parts(kind: Kind) -> Option<Rc<Parts>> {
    slot(kind, |slot| slot.parts.clone())
}

fn kind_of(window: HWND) -> Option<Kind> {
    Kind::ALL.into_iter().find(|kind| slot(*kind, |slot| slot.window == Some(window)))
}

/// What the window says to a screen reader now.
pub fn said(kind: Kind) -> Vec<Part> {
    parts(kind).map(|parts| parts.said.borrow().clone()).unwrap_or_default()
}

/// The language of that ([`reader::culture`]).
pub fn culture(kind: Kind) -> i32 {
    parts(kind).map_or(0, |parts| parts.culture.get())
}

/// A screen reader pressed something: the word its page would have said.
pub fn say(kind: Kind, word: &serde_json::Value) {
    slot(kind, |slot| slot.pressed = None);
    tell(kind, Tale::Word(word.to_string()));
}

fn on_screen(window: HWND, mut at: POINT) -> POINT {
    // SAFETY: a query about our own window.
    let _ = unsafe { ClientToScreen(window, &mut at) };
    at
}

/// The two halves of a message value as a point.
fn point(l: LPARAM) -> POINT {
    POINT { x: i32::from(l.0 as i16), y: i32::from((l.0 >> 16) as i16) }
}

unsafe extern "system" fn procedure(window: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    let Some(kind) = kind_of(window) else {
        // SAFETY: the message as it came.
        return unsafe { DefWindowProcW(window, message, w, l) };
    };
    let hand_on = |event: COREWEBVIEW2_MOUSE_EVENT_KIND, data: u32, at: POINT| {
        if let Some(parts) = parts(kind) {
            let keys = COREWEBVIEW2_MOUSE_EVENT_VIRTUAL_KEYS((w.0 & 0x7f) as i32);
            // SAFETY: the live controller, on its thread.
            let _ = unsafe { parts.composition.SendMouseInput(event, keys, data, at) };
        }
    };
    // SAFETY: calls about our own window, on its thread.
    unsafe {
        match message {
            WM_MOUSEACTIVATE => return LRESULT(MA_NOACTIVATE as isize),
            WM_POINTERACTIVATE => return LRESULT(PA_NOACTIVATE as isize),
            WM_MOUSEMOVE => {
                let size = size_of::<TRACKMOUSEEVENT>() as u32;
                let mut leave = TRACKMOUSEEVENT { cbSize: size, dwFlags: TME_LEAVE, hwndTrack: window, dwHoverTime: 0 };
                let _ = TrackMouseEvent(&mut leave);
                hand_on(COREWEBVIEW2_MOUSE_EVENT_KIND_MOVE, 0, point(l));
                if let Some(grab) = slot(kind, |slot| slot.down.filter(|_| slot.is_dragged)) {
                    let at = on_screen(window, point(l));
                    tell(kind, Tale::Dragged { x: at.x, y: at.y, grab });
                }
            }
            WM_MOUSELEAVE => hand_on(COREWEBVIEW2_MOUSE_EVENT_KIND_LEAVE, 0, POINT::default()),
            WM_LBUTTONDOWN => {
                native_win::disable_children(window);
                // A drag may leave the window.
                SetCapture(window);
                let (top, height) = parts(kind).map_or((0.0, 1.0), |parts| parts.strip.get());
                let grab = (f64::from(point(l).y) - top) / height.max(1.0);
                let at = on_screen(window, point(l));
                slot(kind, |slot| (slot.down, slot.pressed) = (Some(grab.clamp(0.0, 1.0)), Some(at)));
                hand_on(COREWEBVIEW2_MOUSE_EVENT_KIND_LEFT_BUTTON_DOWN, 0, point(l));
            }
            WM_LBUTTONUP => {
                hand_on(COREWEBVIEW2_MOUSE_EVENT_KIND_LEFT_BUTTON_UP, 0, point(l));
                let _ = ReleaseCapture();
                let_go(kind);
            }
            // Another window took the mouse in the middle of a pull.
            WM_CAPTURECHANGED => let_go(kind),
            WM_MENU => run_menu(kind, window),
            WM_RBUTTONDOWN => {
                let at = on_screen(window, point(l));
                slot(kind, |slot| slot.pressed = Some(at));
                hand_on(COREWEBVIEW2_MOUSE_EVENT_KIND_RIGHT_BUTTON_DOWN, 0, point(l));
            }
            WM_RBUTTONUP => hand_on(COREWEBVIEW2_MOUSE_EVENT_KIND_RIGHT_BUTTON_UP, 0, point(l)),
            WM_MOUSEWHEEL => {
                let mut at = point(l);
                let _ = ScreenToClient(window, &mut at);
                hand_on(COREWEBVIEW2_MOUSE_EVENT_KIND_WHEEL, i32::from((w.0 >> 16) as i16) as u32, at);
            }
            WM_SETCURSOR => {
                let cursor = parts(kind).map(|parts| parts.cursor.get()).filter(|cursor| !cursor.is_invalid());
                let Some(cursor) = cursor else { return DefWindowProcW(window, message, w, l) };
                SetCursor(Some(cursor));
                return LRESULT(1);
            }
            // The place is worked out anew for the new scale; the size Windows proposes would leave the edge.
            WM_DPICHANGED | WM_DISPLAYCHANGE => tell(kind, Tale::Screens),
            WM_SETTINGCHANGE if w.0 == SPI_SETWORKAREA.0 as usize => tell(kind, Tale::Screens),
            WM_POWERBROADCAST if w.0 == PBT_APMRESUMEAUTOMATIC as usize => tell(kind, Tale::Woke),
            WM_GETOBJECT if l.0 as i32 == UiaRootObjectId => {
                return UiaReturnRawElementProvider(window, w, l, &reader::provider(window, kind));
            }
            // Only the service closes it.
            WM_CLOSE => {}
            WM_DESTROY => {
                // Not by us: `destroy` empties the slot first.
                let parts = slot(kind, std::mem::take).parts;
                close(parts);
                tell(kind, Tale::Died("window destroyed".into()));
            }
            _ => return DefWindowProcW(window, message, w, l),
        }
    }
    LRESULT(0)
}

fn let_go(kind: Kind) {
    let was_dragged = slot(kind, |slot| {
        slot.down = None;
        std::mem::take(&mut slot.is_dragged)
    });
    if was_dragged {
        tell(kind, Tale::Dropped);
    }
}

/// From now on the window tells where the pointer is until the button is up.
pub fn drag(kind: Kind) {
    let is_down = slot(kind, |slot| {
        slot.is_dragged = slot.down.is_some();
        slot.is_dragged
    });
    if !is_down {
        tell(kind, Tale::Dropped);
    }
}

/// A menu of the system where the mouse went down, or beside the panel for a screen reader; `None` is a line. It answers with
/// [`Tale::Picked`] in any case.
pub fn open_menu(kind: Kind, rows: Vec<Option<String>>) {
    let window = slot(kind, |slot| {
        slot.menu = rows;
        slot.window
    });
    // SAFETY: a message without pointers to our own window.
    let is_sent = window.is_some_and(|window| unsafe { PostMessageW(Some(window), WM_MENU, WPARAM(0), LPARAM(0)) }.is_ok());
    if !is_sent {
        tell(kind, Tale::Picked(None));
    }
}

fn run_menu(kind: Kind, window: HWND) {
    let (rows, pressed) = slot(kind, |slot| (std::mem::take(&mut slot.menu), slot.pressed));
    let (at, side) = match pressed {
        Some(at) => (at, TPM_LEFTALIGN),
        None => beside(kind, window),
    };
    // SAFETY: a menu made and destroyed here. Its loop runs the window procedure again: no slot is borrowed meanwhile.
    let picked = unsafe {
        let Ok(menu) = CreatePopupMenu() else { return tell(kind, Tale::Picked(None)) };
        for (at, row) in rows.iter().enumerate() {
            let _ = match row {
                // A single "&" would underline the letter after it.
                Some(text) => AppendMenuW(menu, MF_STRING, at + 1, &HSTRING::from(text.replace('&', "&&"))),
                None => AppendMenuW(menu, MF_SEPARATOR, 0, None),
            };
        }
        HAS_MENU.set(true);
        // Without the foreground a click beside the menu would leave it open. The program the user works in gets it back.
        let before = GetForegroundWindow();
        let _ = SetForegroundWindow(window);
        let picked = TrackPopupMenu(menu, TPM_RETURNCMD | TPM_RIGHTBUTTON | side, at.x, at.y, None, window, None).0;
        if GetForegroundWindow() == window {
            let _ = SetForegroundWindow(before);
        }
        let _ = DestroyMenu(menu);
        HAS_MENU.set(false);
        usize::try_from(picked).ok().and_then(|row| row.checked_sub(1))
    };
    Kind::ALL.into_iter().for_each(raise);
    tell(kind, Tale::Picked(picked));
}

/// The place of a menu beside the panel, on the side of the screen that is free.
fn beside(kind: Kind, window: HWND) -> (POINT, TRACK_POPUP_MENU_FLAGS) {
    let (mut all, panel) = (RECT::default(), parts(kind).map(|parts| parts.panel.get()).unwrap_or_default());
    // SAFETY: a query about our own window.
    let _ = unsafe { GetWindowRect(window, &mut all) };
    // The dock at the right edge has the free part of its window on its left.
    if panel.left > all.left && panel.right >= all.right {
        return (POINT { x: panel.left, y: panel.top }, TPM_RIGHTALIGN);
    }
    let at = if kind.is_island() { (panel.left, panel.bottom) } else { (panel.right, panel.top) };
    (POINT { x: at.0, y: at.1 }, TPM_LEFTALIGN)
}

fn close(parts: Option<Rc<Parts>>) {
    if let Some(parts) = parts {
        // SAFETY: the controller of a window that goes away, on its thread.
        let _ = unsafe { parts.controller.Close() };
    }
}

/// Makes the window and asks the browser for its page, and returns: the page follows by itself and says `ready`.
/// `environment` is that of the main page, so there is one browser.
pub fn build(kind: Kind, place: &Place, environment: &ICoreWebView2Environment) {
    if let Err(why) = start(kind, place, environment) {
        destroy(kind);
        tell(kind, Tale::Died(format!("not built: {why}")));
    }
}

fn start(kind: Kind, place: &Place, environment: &ICoreWebView2Environment) -> windows::core::Result<()> {
    destroy(kind);
    // SAFETY: a window class and a window of this module, on the UI thread.
    let window = unsafe {
        let module = GetModuleHandleW(None)?;
        // The second time the class is there already.
        RegisterClassW(&WNDCLASSW {
            lpfnWndProc: Some(procedure),
            hInstance: module.into(),
            lpszClassName: CLASS,
            hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
            ..Default::default()
        });
        CreateWindowExW(
            WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_NOREDIRECTIONBITMAP,
            CLASS,
            w!("unimux"),
            WS_POPUP,
            place.x,
            place.y,
            place.width,
            place.height,
            None,
            None,
            Some(module.into()),
            None,
        )?
    };
    slot(kind, |slot| slot.window = Some(window));
    let (env, place) = (environment.clone(), place.clone());
    let done = CreateCoreWebView2CompositionControllerCompletedHandler::create(Box::new(move |code, composition| {
        // It was closed in the meantime, or another one was built.
        let is_ours = slot(kind, |slot| slot.window == Some(window));
        let made = code.and_then(|()| composition.ok_or_else(windows::core::Error::empty));
        if !is_ours {
            if let Ok(controller) = made.and_then(|c| c.cast::<ICoreWebView2Controller>()) {
                // SAFETY: a controller nobody else has.
                let _ = unsafe { controller.Close() };
            }
            return Ok(());
        }
        if let Err(why) = made.and_then(|composition| fill(kind, &env, composition, window, &place)) {
            destroy(kind);
            tell(kind, Tale::Died(format!("not built: {why}")));
        }
        Ok(())
    }));
    // SAFETY: the window is alive, and the handler keeps what it needs.
    unsafe { environment.cast::<ICoreWebView2Environment3>()?.CreateCoreWebView2CompositionController(window, &done) }
}

fn fill(
    kind: Kind,
    environment: &ICoreWebView2Environment,
    composition: ICoreWebView2CompositionController,
    window: HWND,
    place: &Place,
) -> windows::core::Result<()> {
    // SAFETY: COM calls on the UI thread about objects made here.
    unsafe {
        let device: IDCompositionDesktopDevice = DCompositionCreateDevice2(None::<&windows::core::IUnknown>)?;
        let target = device.CreateTargetForHwnd(window, true)?;
        let visual: IDCompositionVisual2 = device.CreateVisual()?;
        target.SetRoot(&visual.cast::<IDCompositionVisual>()?)?;
        composition.SetRootVisualTarget(&visual)?;
        device.Commit()?;

        let controller: ICoreWebView2Controller = composition.cast()?;
        let scaled: ICoreWebView2Controller3 = composition.cast()?;
        scaled.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR { A: 0, R: 0, G: 0, B: 0 })?;
        scaled.SetShouldDetectMonitorScaleChanges(false)?;
        scaled.SetRasterizationScale(place.scale)?;
        controller.SetBounds(RECT { left: 0, top: 0, right: place.width, bottom: place.height })?;
        controller.SetIsVisible(true)?;
        native_win::disable_children(window);

        let core = controller.CoreWebView2()?;
        crate::windows::webview_settings(&core)?;
        lock(kind, environment, &core)?;
        let mut token = 0;
        composition.add_CursorChanged(
            &CursorChangedEventHandler::create(Box::new(move |composition, _| {
                let mut cursor = HCURSOR::default();
                if let (Some(composition), Some(parts)) = (composition, parts(kind)) {
                    composition.Cursor(&mut cursor)?;
                    parts.cursor.set(cursor);
                }
                Ok(())
            })),
            &mut token,
        )?;
        let own = Parts {
            window,
            composition,
            controller,
            core: core.clone(),
            _device: device,
            _target: target,
            cursor: Cell::default(),
            size: Cell::new((place.width, place.height)),
            scale: Cell::new(place.scale),
            said: RefCell::default(),
            culture: Cell::default(),
            panel: Cell::default(),
            strip: Cell::new((0.0, f64::from(place.height))),
            posted: RefCell::default(),
            raised: Cell::default(),
        };
        slot(kind, |slot| slot.parts = Some(Rc::new(own)));
        core.Navigate(&HSTRING::from(page(kind)))
    }
}

fn page(kind: Kind) -> String {
    format!("{ORIGIN}{}.html", kind.page())
}

/// How long the page may keep a file. The folder of the pictures of faces is named after what is in them, so those are kept for
/// good and a face that comes back is there at once; a page of an older version must not stay.
fn kept(uri: &str) -> &'static str {
    if uri.strip_prefix(ORIGIN).is_some_and(|name| name.starts_with("faces/")) {
        "max-age=31536000, immutable"
    } else {
        "no-store"
    }
}

/// The page stays the one page it is: its files from the app, no other address, no new window, no permission.
///
/// # Safety
/// On the UI thread, with a page of [`fill`].
unsafe fn lock(kind: Kind, environment: &ICoreWebView2Environment, core: &ICoreWebView2) -> windows::core::Result<()> {
    let mut token = 0;
    // SAFETY: see above; every handler runs on the UI thread too.
    unsafe {
        core.AddWebResourceRequestedFilter(w!("*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL)?;
        let environment = environment.clone();
        core.add_WebResourceRequested(
            &WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut uri = PWSTR::null();
                args.Request()?.Uri(&mut uri)?;
                let uri = take_pwstr(uri);
                let file = uri.strip_prefix(ORIGIN).zip(HOST.get()).and_then(|(name, host)| (host.file)(name));
                let answer = match file {
                    Some((body, kind)) => {
                        let head = HSTRING::from(format!("Content-Type: {kind}\r\nCache-Control: {}", kept(&uri)));
                        let body = SHCreateMemStream(Some(&body));
                        environment.CreateWebResourceResponse(body.as_ref(), 200, w!("OK"), &head)?
                    }
                    None => environment.CreateWebResourceResponse(None, 404, w!("Not Found"), w!(""))?,
                };
                args.SetResponse(&answer)
            })),
            &mut token,
        )?;
        core.add_NavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut uri = PWSTR::null();
                args.Uri(&mut uri)?;
                args.SetCancel(take_pwstr(uri) != page(kind))
            })),
            &mut token,
        )?;
        core.add_NewWindowRequested(
            &NewWindowRequestedEventHandler::create(Box::new(|_, args| args.map_or(Ok(()), |args| args.SetHandled(true)))),
            &mut token,
        )?;
        core.add_PermissionRequested(
            &PermissionRequestedEventHandler::create(Box::new(|_, args| {
                args.map_or(Ok(()), |args| args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY))
            })),
            &mut token,
        )?;
        core.add_WebMessageReceived(
            &WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let (mut from, mut word) = (PWSTR::null(), PWSTR::null());
                args.Source(&mut from)?;
                args.WebMessageAsJson(&mut word)?;
                let (from, word) = (take_pwstr(from), take_pwstr(word));
                if from == page(kind) {
                    tell(kind, Tale::Word(word));
                }
                Ok(())
            })),
            &mut token,
        )?;
        core.add_ProcessFailed(
            &ProcessFailedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut failed = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                args.ProcessFailedKind(&mut failed)?;
                match failed {
                    COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => tell(kind, Tale::BrowserGone),
                    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                    | COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE => {
                        tell(kind, Tale::Died(format!("page ended ({})", failed.0)));
                    }
                    _ => {}
                }
                Ok(())
            })),
            &mut token,
        )?;
    }
    Ok(())
}

/// Puts the window at its place in its shape and gives the page what to draw. `region`: the shape in pixels.
pub fn show(kind: Kind, sight: &Sight, region: &[[i32; 4]]) {
    let Some(parts) = parts(kind) else { return };
    let place = &sight.place;
    // SAFETY: the live window and controller, on their thread. A call that fails leaves the window as it was.
    unsafe {
        let size = (place.width, place.height);
        let is_visible = IsWindowVisible(parts.window).as_bool();
        native_win::cut(parts.window, region);
        let order = if HAS_MENU.get() { SWP_NOZORDER } else { SET_WINDOW_POS_FLAGS(0) };
        let below = below_of(kind);
        let _ = SetWindowPos(parts.window, Some(below), place.x, place.y, size.0, size.1, SWP_NOACTIVATE | order);
        parts.strip.set((sight.strip.0 * place.scale, sight.strip.1 * place.scale));
        let [x, y, width, height] = sight.shape.spot.map(|v| (v * place.scale).round() as i32);
        let (left, top) = (place.x + x, place.y + y);
        parts.panel.set(RECT { left, top, right: left + width, bottom: top + height });
        if parts.scale.replace(place.scale) != place.scale
            && let Ok(scaled) = parts.controller.cast::<ICoreWebView2Controller3>()
        {
            let _ = scaled.SetRasterizationScale(place.scale);
        }
        if parts.size.replace(size) != size {
            let _ = parts.controller.SetBounds(RECT { left: 0, top: 0, right: size.0, bottom: size.1 });
        }
        // Tooltips of the page find their place by this.
        let _ = parts.controller.NotifyParentWindowPositionChanged();
        parts.said.replace(reader::parts(kind, &sight.post["view"]));
        parts.culture.set(reader::culture(&sight.post["view"]));
        // A dock that is only pulled along shows the same.
        let post = sight.post.to_string();
        if parts.posted.replace(post.clone()) != post {
            let _ = parts.core.PostWebMessageAsJson(&HSTRING::from(post));
        }
        if !is_visible {
            appear(parts.window, kind);
        }
    }
}

/// Shows a window that has its place in the order already. Windows may put it on top of all when it comes up.
fn appear(window: HWND, kind: Kind) {
    // SAFETY: a live window of this app, on its thread.
    let _ = unsafe { ShowWindow(window, SW_SHOWNOACTIVATE) };
    if highest() != HWND_TOPMOST {
        put_below(window, below_of(kind));
    }
}

/// The shape alone, once the page has drawn the way to it.
pub fn cut(kind: Kind, region: &[[i32; 4]]) {
    if let Some(parts) = parts(kind) {
        native_win::cut(parts.window, region);
    }
}

/// Above the other windows again: another program may have put its own there.
pub fn raise(kind: Kind) {
    if let Some(parts) = parts(kind).filter(|_| !HAS_MENU.get())
        && !native_win::is_under_taskbar(parts.window, &parts.panel.get())
    {
        put_below(parts.window, below_of(kind));
    }
}

/// Whether anything lies above the pill that says that the computer is used. Then it goes on top again, and counts once it is
/// seen there.
pub fn look_above(kind: Kind, stands: u64) {
    let Some(parts) = parts(kind) else { return };
    // SAFETY: a plain query about our window.
    let is_there = unsafe { IsWindowVisible(parts.window) }.as_bool();
    let chat = CHAT.get().filter(|(host, _)| *host == kind).map(|(_, window)| window);
    let is_free = is_there && native_win::is_free_above(parts.window, &parts.panel.get(), chat);
    if is_there && !is_free && !HAS_MENU.get() {
        put_below(parts.window, below_of(kind));
    }
    tell(kind, Tale::OnTop(is_free, stands));
}

/// Another program put its window on top of ours, and no event says so. Whoever does it again at once stays there: two that take
/// turns would flicker.
pub fn come_up() {
    for kind in Kind::ALL {
        let Some(parts) = parts(kind) else { continue };
        // SAFETY: a plain query about our window.
        let is_buried =
            unsafe { IsWindowVisible(parts.window) }.as_bool() && native_win::is_buried(parts.window, &parts.panel.get());
        if is_buried && parts.raised.get().is_none_or(|at| at.elapsed() >= INSISTS) {
            parts.raised.set(Some(Instant::now()));
            raise(kind);
        }
    }
}

fn put_below(window: HWND, below: HWND) {
    // SAFETY: a live window of this app, on its thread; one that is gone answers with an error.
    let _ = unsafe { SetWindowPos(window, Some(below), 0, 0, 0, 0, SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE) };
}

/// What a window of ours goes behind: the chat that lies in it, put on top first, or nothing.
fn below_of(kind: Kind) -> HWND {
    match CHAT.get().filter(|(host, _)| *host == kind && !HAS_MENU.get()) {
        Some((_, chat)) => {
            put_below(chat, highest());
            chat
        }
        None => highest(),
    }
}

/// The highest place a window of ours may have: over all others, but behind every window of the picture of the screen. Those lie
/// on different displays, and the dock may be on any of them, so the lowest one counts.
fn highest() -> HWND {
    let picture = PICTURE.with_borrow(Clone::clone);
    if picture.is_empty() {
        return HWND_TOPMOST;
    }
    native_win::lowest_shown(&picture).unwrap_or(HWND_TOPMOST)
}

/// The windows of the picture of the screen that are up now; empty: it is over. On the UI thread.
pub fn stay_behind(picture: Vec<HWND>) {
    PICTURE.set(picture);
    Kind::ALL.into_iter().for_each(raise);
}

/// The small chat lies in this window from now on, in front of it; `None`: in none.
pub fn above(chat: Option<(Kind, HWND)>) {
    CHAT.set(chat);
    if let Some((kind, _)) = chat {
        raise(kind);
    }
}

/// The page draws its way out; [`hide`] follows.
pub fn leave(kind: Kind) {
    if let Some(parts) = parts(kind) {
        // What comes next is another picture, also when it says the same.
        parts.posted.take();
        // SAFETY: the live page, on its thread.
        let _ = unsafe { parts.core.PostWebMessageAsJson(w!(r#"{"event":"desk:leave"}"#)) };
    }
}

/// The page stays as it is, without a frame to draw.
pub fn hide(kind: Kind) {
    if let Some(parts) = parts(kind) {
        // SAFETY: the live window, on its thread.
        let _ = unsafe { ShowWindow(parts.window, SW_HIDE) };
    }
}

/// The window, its page and the process of the page go. Nothing without a window.
pub fn destroy(kind: Kind) {
    let gone = slot(kind, std::mem::take);
    close(gone.parts);
    if let Some(window) = gone.window {
        // SAFETY: the window of this module, on its thread.
        let _ = unsafe { DestroyWindow(window) };
    }
}

/// Check build only: what the window is now, for the scripts that measure it.
#[cfg(feature = "test-bridge")]
pub fn look(kind: Kind) -> serde_json::Value {
    let Some(parts) = parts(kind) else { return serde_json::Value::Null };
    // SAFETY: plain queries about our window.
    unsafe {
        let mut rect = RECT::default();
        let _ = GetWindowRect(parts.window, &mut rect);
        serde_json::json!({
            "window": parts.window.0 as isize,
            "rect": [rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top],
            "visible": IsWindowVisible(parts.window).as_bool(),
            "scale": parts.scale.get(),
            "extendedStyle": GetWindowLongPtrW(parts.window, GWL_EXSTYLE),
        })
    }
}

/// Check build only: runs a script in the page, which has no other way in from outside.
#[cfg(feature = "test-bridge")]
pub fn run(kind: Kind, script: &str, done: impl FnOnce(String) + 'static) {
    let Some(parts) = parts(kind) else { return done("null".into()) };
    let done = webview2_com::ExecuteScriptCompletedHandler::create(Box::new(move |_, answer| {
        done(answer);
        Ok(())
    }));
    // SAFETY: the live page, on its thread.
    let _ = unsafe { parts.core.ExecuteScript(&HSTRING::from(script), &done) };
}

/// Real windows, on a desktop of their own that nobody sees.
#[cfg(test)]
mod tests {
    use super::super::alone::{alone, made, named, order};
    use super::super::joined::{self, STAGE};
    use super::super::life::{Life, Order, Sky, Views};
    use super::super::store::Behaviour;
    use super::*;

    #[test]
    fn the_chat_stays_in_front_of_the_window_it_lies_in() {
        alone(|| {
            let [dock, chat, other] = [(); 3].map(|()| made([0, 0, 100, 100]));
            let all = [(dock, "dock"), (chat, "chat"), (other, "other")];
            let raise = |kind| put_below(dock, below_of(kind));
            raise(Kind::Dock);
            assert_eq!(order(&all), ["dock", "other", "chat"]);
            CHAT.set(Some((Kind::Dock, chat)));
            raise(Kind::Dock);
            assert_eq!(order(&all), ["chat", "dock", "other"]);
            // Another program put its own there; the next look takes both up again.
            put_below(other, HWND_TOPMOST);
            assert_eq!(order(&all), ["other", "chat", "dock"]);
            raise(Kind::Dock);
            assert_eq!(order(&all), ["chat", "dock", "other"]);
            assert_eq!(below_of(Kind::Island(0)), HWND_TOPMOST, "the other window has nothing to do with it");
            above(None);
            raise(Kind::Dock);
            assert_eq!(order(&all), ["dock", "chat", "other"]);
        });
    }

    /// Every window that comes to the front makes them look for the top again, those of the picture too.
    #[test]
    fn nothing_of_the_desktop_comes_over_the_picture_of_the_screen() {
        alone(|| {
            let [first, second, dock, chat, other] = [(); 5].map(|()| made([0, 0, 100, 100]));
            let all = [(first, "first"), (second, "second"), (dock, "dock"), (chat, "chat"), (other, "other")];
            let raise = |kind| put_below(dock, below_of(kind));
            CHAT.set(Some((Kind::Dock, chat)));
            for window in [second, first] {
                put_below(window, HWND_TOPMOST);
            }
            stay_behind(vec![first, second]);
            raise(Kind::Dock);
            assert_eq!(order(&all), ["first", "second", "chat", "dock", "other"]);
            // The user goes to the other display.
            put_below(second, HWND_TOPMOST);
            raise(Kind::Dock);
            assert_eq!(order(&all), ["second", "first", "chat", "dock", "other"]);
            // One that comes up meanwhile, as the island does with news.
            // SAFETY: a live window of this test.
            let _ = unsafe { ShowWindow(other, SW_HIDE) };
            appear(other, Kind::Island(0));
            assert_eq!(order(&all)[..2], ["second", "first"]);
            // A window of the picture that is not up yet covers nothing.
            // SAFETY: as above.
            let _ = unsafe { ShowWindow(first, SW_HIDE) };
            raise(Kind::Dock);
            assert_eq!(order(&all)[..3], ["second", "chat", "dock"]);
            stay_behind(Vec::new());
            raise(Kind::Dock);
            assert_eq!(order(&all)[..2], ["chat", "dock"], "it is over");
            // SAFETY: a plain query.
            let extended = unsafe { GetWindowLongPtrW(dock, GWL_EXSTYLE) } as u32;
            assert!(extended & WS_EX_TOPMOST.0 != 0, "still over the other programs");
        });
    }

    /// The clicks: in the panel the chat, around it the dock, and everywhere else the program behind.
    #[test]
    fn beside_the_joined_shape_the_pointer_finds_the_program_behind() {
        alone(|| {
            let behind = made([0, 0, 1920, 1080]);
            let bounds = unimux_platform::screen::Rect::new(0.0, 0.0, 1920.0, 1080.0);
            let screen =
                unimux_platform::screen::Monitor { name: "A".into(), bounds, work_area: bounds, scale: 1.0, primary: true };
            let sky = Sky { monitors: vec![screen], ..Sky::default() };
            let view = serde_json::json!({ "edge": "right", "tucked": false, "seats": [], "more": 1, "terminals": null, "open": "new",
                "labels": { "plus": "", "menu": "" } });
            let views = Views { dock: serde_json::from_value(view).unwrap(), ..Views::default() };
            let mut life = Life::default();
            life.main_shown(0);
            life.main_booted(0);
            life.round(10_000, 0, &Behaviour::default(), &sky, |_, _| views.clone());
            life.ready(Kind::Dock, 10_000);
            let (orders, _) = life.round(10_000, 0, &Behaviour::default(), &sky, |_, _| views);
            let Some(Order::Show(Kind::Dock, sight)) = orders.into_iter().next() else { panic!() };
            let place = &sight.place;
            let dock = made([place.x, place.y, place.width, place.height]);
            native_win::cut(dock, &sight.shape.outline.region(1.0).rects());
            let chat = made(sight.chat_place().unwrap());
            // SAFETY: plain queries.
            let hit = |x: f64, y: f64| unsafe {
                let found = WindowFromPoint(POINT { x: place.x + x as i32, y: place.y + y as i32 });
                [(dock, "dock"), (chat, "chat"), (behind, "behind")]
                    .into_iter()
                    .find(|(own, _)| *own == found)
                    .map(|(_, name)| name)
            };
            let [x, y, width, height] = sight.chat.unwrap();
            let middle = y + height / 2.0;
            assert_eq!(hit(x + width / 2.0, middle), Some("chat"));
            assert_eq!(hit(x + 2.0, middle), Some("dock"), "the hairline and the round corners");
            assert_eq!(hit(STAGE - 28.0, middle), Some("dock"));
            assert_eq!(hit(1.0, middle), Some("behind"));
            assert_eq!(hit(x + 1.0, y + 1.0), Some("behind"), "outside the round corner");
            assert_eq!(hit(STAGE - 28.0, y + 20.0), Some("behind"), "over the dock, beside the panel");
            assert!(y + height + joined::MARGIN < 1080.0);
        });
    }

    #[test]
    fn only_the_pictures_of_faces_are_kept_by_the_page() {
        let of = |name: &str| kept(&format!("{ORIGIN}{name}"));
        assert_eq!(of("faces/0123abcd/owl-1-idle.webp"), "max-age=31536000, immutable");
        for name in ["desk-dock.html", "assets/desk-dock-x.js", "provider-claude.svg"] {
            assert_eq!(of(name), "no-store", "{name}");
        }
    }

    /// What the calm of the island looks past is above the pill of the control all the same.
    #[test]
    fn nothing_may_lie_above_the_pill_of_the_control() {
        alone(|| {
            let pill = made([700, 0, 440, 576]);
            let part = RECT { left: 800, top: 8, right: 1040, bottom: 40 };
            let is_free = || native_win::is_free_above(pill, &part, None);
            let layer = |window: HWND, styles: WINDOW_EX_STYLE| {
                // SAFETY: a live window of this test.
                unsafe { SetWindowLongPtrW(window, GWL_EXSTYLE, (WS_EX_TOPMOST | styles).0 as isize) };
            };
            let calm = || native_win::sky().windows.iter().filter(|seen| !seen.is_glass && seen.rect.width > 1_000.0).count();
            assert!(is_free());
            // Beside it.
            made([1040, 0, 200, 200]);
            assert!(is_free());
            // Nobody knows what one sees through it, and the mouse may go through it.
            for styles in [WS_EX_LAYERED, WS_EX_LAYERED | WS_EX_TRANSPARENT, WS_EX_LAYERED | WS_EX_TOOLWINDOW] {
                let glass = made([0, 0, 1920, 1080]);
                layer(glass, styles);
                assert_eq!((is_free(), calm()), (false, 0), "{styles:?}");
                // SAFETY: a live window of this test.
                unsafe { SetWindowPos(pill, Some(HWND_TOPMOST), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE) }.unwrap();
                assert!(is_free(), "on top again");
                // SAFETY: as above.
                unsafe { DestroyWindow(glass) }.unwrap();
            }
            // A menu, or what calls itself so: any program may have one.
            let menu = named(w!("tooltips_class32"), [0, 0, 1920, 1080]);
            assert_eq!((is_free(), calm()), (false, 0));
            // SAFETY: as above.
            unsafe { DestroyWindow(menu) }.unwrap();
            // Neither to be seen nor to be clicked.
            let nothing = made([0, 0, 1920, 1080]);
            layer(nothing, WS_EX_LAYERED | WS_EX_TRANSPARENT);
            // SAFETY: as above.
            unsafe { SetLayeredWindowAttributes(nothing, windows::Win32::Foundation::COLORREF(0), 0, LWA_ALPHA) }.unwrap();
            assert!(is_free());
            layer(nothing, WS_EX_LAYERED);
            assert!(!is_free(), "it takes the click on the button");
            assert!(native_win::is_free_above(pill, &part, Some(nothing)), "the chat that lies in it");
            // SAFETY: as above.
            unsafe { DestroyWindow(pill) }.unwrap();
            assert!(!is_free(), "nobody can see one that is gone");
        });
    }

    /// Whoever went to another program with a half written reply comes back with Alt+Tab, and the dock does not hide from it.
    #[test]
    fn one_can_switch_to_the_window_of_the_chat_and_it_covers_nothing() {
        alone(|| {
            let [chat, other] = [[10, 10, 100, 100], [20, 20, 200, 200]].map(made);
            assert!(!native_win::is_desk(chat));
            // SAFETY: a live window of this test.
            unsafe { SetWindowLongPtrW(chat, GWL_EXSTYLE, (WS_EX_APPWINDOW | WS_EX_TOPMOST).0 as isize) };
            let found = || native_win::sky().windows.iter().map(|seen| seen.rect.width as i32).collect::<Vec<_>>();
            assert_eq!(found(), [200, 100]);
            native_win::plain(chat);
            // SAFETY: a plain query.
            let extended = unsafe { GetWindowLongPtrW(chat, GWL_EXSTYLE) } as u32;
            assert!(extended & WS_EX_APPWINDOW.0 != 0 && extended & (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE).0 == 0);
            assert_eq!(found(), [200]);
            native_win::forget_chat();
            assert_eq!(found(), [200, 100]);
            let _ = other;
        });
    }
}
