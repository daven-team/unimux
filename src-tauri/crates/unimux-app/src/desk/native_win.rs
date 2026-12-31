//! What the desktop looks like now, asked from Windows: the screens, the windows of other programs, full screen and lock,
//! the last key or click. Nothing here waits, listens to the mouse or runs on a timer of its own.

use std::cell::{Cell, RefCell};
use std::sync::OnceLock;
use std::sync::atomic::{AtomicIsize, Ordering};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use unimux_platform::screen::{Monitor, Rect};
use windows::Win32::Foundation::{COLORREF, CloseHandle, HWND, LPARAM, POINT, RECT};
use windows::Win32::Graphics::Dwm::{
    DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS, DWMWA_TRANSITIONS_FORCEDISABLED, DWMWA_WINDOW_CORNER_PREFERENCE,
    DWMWCP_DONOTROUND, DWMWINDOWATTRIBUTE, DwmGetWindowAttribute, DwmSetWindowAttribute,
};
use windows::Win32::Graphics::Gdi::{
    EnumDisplayMonitors, ExtCreateRegion, GetMonitorInfoW, HDC, HMONITOR, MONITOR_DEFAULTTONEAREST, MONITORINFO, MONITORINFOEXW,
    MonitorFromWindow, RDH_RECTANGLES, RGNDATAHEADER, SetWindowRgn,
};
use windows::Win32::System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RegGetValueW};
use windows::Win32::System::SystemInformation::GetTickCount;
use windows::Win32::System::Threading::{
    GetCurrentProcessId, OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};
use windows::Win32::UI::Accessibility::{HWINEVENTHOOK, SetWinEventHook, UnhookWinEvent};
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
use windows::Win32::UI::Input::KeyboardAndMouse::{EnableWindow, GetLastInputInfo, LASTINPUTINFO};
use windows::Win32::UI::Shell::{
    QUNS_NOT_PRESENT, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN, SHQueryUserNotificationState,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EVENT_OBJECT_LOCATIONCHANGE, EVENT_SYSTEM_DESKTOPSWITCH, EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_MINIMIZEEND,
    EVENT_SYSTEM_MINIMIZESTART, EVENT_SYSTEM_MOVESIZEEND, EnumChildWindows, EnumWindows, GW_HWNDPREV, GWL_EXSTYLE, GWL_STYLE,
    GetClassNameW, GetCursorPos, GetForegroundWindow, GetLayeredWindowAttributes, GetWindow, GetWindowLongPtrW, GetWindowRect,
    GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible, IsZoomed, LAYERED_WINDOW_ATTRIBUTES_FLAGS, LWA_ALPHA,
    LWA_COLORKEY, MONITORINFOF_PRIMARY, OBJID_WINDOW, SPI_GETSCREENREADER, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
    SystemParametersInfoW, WINEVENT_OUTOFCONTEXT, WS_CAPTION, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
    WS_EX_TRANSPARENT,
};
use windows::core::{BOOL, PWSTR, w};

use super::life::Sky;
use super::place::{self, Seen, Traits};

fn rect_of(r: &RECT) -> Rect {
    Rect::new(f64::from(r.left), f64::from(r.top), f64::from(r.right - r.left), f64::from(r.bottom - r.top))
}

pub fn monitors() -> Vec<Monitor> {
    unsafe extern "system" fn each(monitor: HMONITOR, _: HDC, _: *mut RECT, out: LPARAM) -> BOOL {
        let mut info = MONITORINFOEXW::default();
        info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
        let (mut dpi, mut dpi_y) = (96, 96);
        // SAFETY: `out` is the vector of `monitors` below, which waits for this call; the structs have their right size.
        unsafe {
            if GetMonitorInfoW(monitor, (&raw mut info).cast::<MONITORINFO>()).as_bool() {
                let _ = GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut dpi, &mut dpi_y);
                let end = info.szDevice.iter().position(|c| *c == 0).unwrap_or(info.szDevice.len());
                (*(out.0 as *mut Vec<Monitor>)).push(Monitor {
                    name: String::from_utf16_lossy(&info.szDevice[..end]),
                    bounds: rect_of(&info.monitorInfo.rcMonitor),
                    work_area: rect_of(&info.monitorInfo.rcWork),
                    scale: f64::from(dpi) / 96.0,
                    primary: info.monitorInfo.dwFlags & MONITORINFOF_PRIMARY != 0,
                });
            }
        }
        true.into()
    }
    let mut found: Vec<Monitor> = Vec::new();
    // SAFETY: the callback runs before this returns.
    unsafe {
        let _ = EnumDisplayMonitors(None, None, Some(each), LPARAM(&raw mut found as isize));
    }
    found
}

fn class_of(window: HWND) -> String {
    let mut name = [0u16; 64];
    // SAFETY: a buffer of this function.
    let length = unsafe { GetClassNameW(window, &mut name) };
    String::from_utf16_lossy(&name[..length.max(0) as usize])
}

/// A window that is less to be seen than this lets one look through it.
const GLASS: u8 = 128;
/// More windows than this are never on top of all others.
const MOST_ABOVE: usize = 400;

/// Whether it is the dock or the island. From any thread.
pub fn is_desk(window: HWND) -> bool {
    class_of(window) == "UnimuxDesk"
}

/// The window of the small chat: it covers nothing, though it is one the user can switch to like to those that do.
static CHAT: AtomicIsize = AtomicIsize::new(0);

/// That window is gone, and its number may be given to another one.
pub fn forget_chat() {
    CHAT.store(0, Ordering::Release);
}

/// The window of the small chat is a piece of the shape around it: no frame, corner or shadow of its own, no fading in of the
/// system. Before it shows.
pub fn plain(window: HWND) {
    CHAT.store(window.0 as isize, Ordering::Release);
    let set = |attribute, value: i32| {
        // SAFETY: a value of the size that is passed, for a window of this app.
        let _ = unsafe { DwmSetWindowAttribute(window, attribute, (&raw const value).cast(), size_of::<i32>() as u32) };
    };
    set(DWMWA_TRANSITIONS_FORCEDISABLED, 1);
    set(DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND.0);
}

/// How much of a window can be seen, 0 to 255; `None`: every point of it has its own.
fn alpha_of(window: HWND, extended: u32) -> Option<u8> {
    if extended & WS_EX_LAYERED.0 == 0 {
        return Some(u8::MAX);
    }
    let (mut key, mut alpha, mut flags) = (COLORREF::default(), 0, LAYERED_WINDOW_ATTRIBUTES_FLAGS::default());
    // SAFETY: values of this function; a window that draws every point by itself answers with an error.
    unsafe { GetLayeredWindowAttributes(window, Some(&raw mut key), Some(&raw mut alpha), Some(&raw mut flags)) }.ok()?;
    // Windows may also answer without any of the two: then nobody has said it yet.
    match flags {
        _ if flags.contains(LWA_ALPHA) => Some(alpha),
        _ if flags.contains(LWA_COLORKEY) => Some(u8::MAX),
        _ => None,
    }
}

fn dwm<T: Default>(window: HWND, attribute: DWMWINDOWATTRIBUTE) -> Option<T> {
    let mut value = T::default();
    // SAFETY: the buffer is a value of the size that is passed.
    unsafe { DwmGetWindowAttribute(window, attribute, (&raw mut value).cast(), size_of::<T>() as u32) }.ok()?;
    Some(value)
}

/// A window the user can see and that takes room ([`place::takes_room`]); ours on the desktop do not.
fn seen(window: HWND) -> Option<Seen> {
    // SAFETY: plain queries; a window that is gone answers with an error or zero.
    unsafe {
        if window.is_invalid() || !IsWindowVisible(window).as_bool() || IsIconic(window).as_bool() {
            return None;
        }
        let extended = GetWindowLongPtrW(window, GWL_EXSTYLE) as u32;
        let class = class_of(window);
        let traits = Traits {
            class: &class,
            is_of_shell: place::needs_shell(&class) && is_of_shell(process_of(window)),
            is_aside: extended & (WS_EX_TRANSPARENT.0 | WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0) != 0,
            is_cloaked: dwm::<u32>(window, DWMWA_CLOAKED).is_some_and(|cloaked| cloaked != 0),
            alpha: alpha_of(window, extended),
        };
        if !place::takes_room(&traits) || window.0 as isize == CHAT.load(Ordering::Acquire) {
            return None;
        }
        // Without the invisible borders a window can be dragged by.
        let rect = dwm::<RECT>(window, DWMWA_EXTENDED_FRAME_BOUNDS).or_else(|| {
            let mut rect = RECT::default();
            GetWindowRect(window, &mut rect).ok().map(|()| rect)
        })?;
        let has_caption = GetWindowLongPtrW(window, GWL_STYLE) as u32 & WS_CAPTION.0 == WS_CAPTION.0;
        let is_empty = rect.right <= rect.left || rect.bottom <= rect.top;
        (!is_empty).then(|| Seen {
            rect: rect_of(&rect),
            maximized: has_caption && IsZoomed(window).as_bool(),
            is_ours: is_ours(window),
            is_glass: traits.alpha.is_none_or(|alpha| alpha < GLASS),
        })
    }
}

pub fn sky() -> Sky {
    unsafe extern "system" fn each(window: HWND, out: LPARAM) -> BOOL {
        if let Some(seen) = seen(window) {
            // SAFETY: `out` is the vector of `sky` below, which waits for this call.
            unsafe { (*(out.0 as *mut Vec<Seen>)).push(seen) };
        }
        true.into()
    }
    let mut windows: Vec<Seen> = Vec::new();
    // SAFETY: the callback runs before this returns; the others are plain queries.
    let (front, state) = unsafe {
        let _ = EnumWindows(Some(each), LPARAM(&raw mut windows as isize));
        (GetForegroundWindow(), SHQueryUserNotificationState())
    };
    let says = |what| state.as_ref().is_ok_and(|state| *state == what);
    Sky {
        monitors: monitors(),
        windows,
        front: seen(front),
        is_locked: says(QUNS_NOT_PRESENT),
        is_presenting: says(QUNS_PRESENTATION_MODE),
        is_game: says(QUNS_RUNNING_D3D_FULL_SCREEN),
    }
}

/// Whether nothing at all lies above this window on `part` of the screen, for the pill that says that the computer is used: the
/// user has to see it and its button. Whatever class or program the other one has, and also when one may look through it: nobody
/// can tell. Only what the system draws nowhere does not count, what is neither to be
/// seen nor to be clicked, and `chat`, which lies in the island below its head. In doubt something does.
pub fn is_free_above(window: HWND, part: &RECT, chat: Option<HWND>) -> bool {
    let part = rect_of(part);
    let mut last = window;
    for _ in 0..MOST_ABOVE {
        // SAFETY: plain queries; the end of the order is an error, and so is a window that is gone.
        let Ok(other) = (unsafe { GetWindow(last, GW_HWNDPREV) }) else { return unsafe { IsWindow(Some(last)) }.as_bool() };
        if Some(other) != chat && hides(other, &part) {
            return false;
        }
        last = other;
    }
    false
}

/// See [`is_free_above`].
fn hides(window: HWND, part: &Rect) -> bool {
    let mut rect = RECT::default();
    // SAFETY: plain queries; a window that is gone answers with an error or zero.
    let (is_there, extended) = unsafe {
        let is_there = IsWindowVisible(window).as_bool() && !IsIconic(window).as_bool();
        (is_there && GetWindowRect(window, &mut rect).is_ok(), GetWindowLongPtrW(window, GWL_EXSTYLE) as u32)
    };
    if !is_there || !place::touch(&rect_of(&rect), part) {
        return false;
    }
    let is_nothing = extended & WS_EX_TRANSPARENT.0 != 0 && alpha_of(window, extended) == Some(0);
    !is_nothing && dwm::<u32>(window, DWMWA_CLOAKED).is_none_or(|cloaked| cloaked == 0)
}

/// Whether a window that takes room lies above this one, somewhere on `part` of the screen. A tool that takes pictures of the
/// screen stays there.
pub fn is_buried(window: HWND, part: &RECT) -> bool {
    let part = rect_of(part);
    // SAFETY: a plain query; the end of the order is an error. The order may change while it is read.
    let next = |window: &HWND| unsafe { GetWindow(*window, GW_HWNDPREV) }.ok();
    let mut above = std::iter::successors(next(&window), next).take(MOST_ABOVE).filter_map(seen);
    above.any(|seen| !seen.is_glass && place::touch(&seen.rect, &part))
}

/// The lowest of these windows that can be seen.
pub fn lowest_shown(all: &[HWND]) -> Option<HWND> {
    unsafe extern "system" fn each(window: HWND, out: LPARAM) -> BOOL {
        // SAFETY: `out` is the pair of `lowest_shown` below, which waits for this call; a plain query.
        unsafe {
            let (all, lowest) = &mut *(out.0 as *mut (&[HWND], Option<HWND>));
            if all.contains(&window) && IsWindowVisible(window).as_bool() {
                *lowest = Some(window);
            }
        }
        true.into()
    }
    let mut found = (all, None);
    // SAFETY: the callback runs before this returns, from the highest window to the lowest.
    let _ = unsafe { EnumWindows(Some(each), LPARAM(&raw mut found as isize)) };
    found.1
}

fn process_of(window: HWND) -> u32 {
    let mut process = 0;
    // SAFETY: a plain query.
    unsafe { GetWindowThreadProcessId(window, Some(&mut process)) };
    process
}

fn is_ours(window: HWND) -> bool {
    // SAFETY: a plain query.
    process_of(window) == unsafe { GetCurrentProcessId() }
}

/// The processes that were asked for their program, and when. Their numbers are given again.
static ASKED: Mutex<Vec<(u32, bool, Instant)>> = Mutex::new(Vec::new());
const KNOWN: Duration = Duration::from_secs(60);

/// Check build only: a script plays the windows of the system with this process.
#[cfg(feature = "test-bridge")]
pub static STAND_IN: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

/// Whether a process is one of the programs of the system ([`place::is_shell`]).
fn is_of_shell(process: u32) -> bool {
    #[cfg(feature = "test-bridge")]
    if process != 0 && process == STAND_IN.load(Ordering::Acquire) {
        return true;
    }
    let mut asked = ASKED.lock();
    asked.retain(|(.., at)| at.elapsed() < KNOWN);
    if let Some((_, is, _)) = asked.iter().find(|(known, ..)| *known == process) {
        return *is;
    }
    let is = program_of(process).is_some_and(|name| place::is_shell(&name));
    asked.push((process, is, Instant::now()));
    is
}

/// The name of the file a process was started from.
fn program_of(process: u32) -> Option<String> {
    let (mut path, mut length) = ([0_u16; 1024], 1024);
    // SAFETY: the buffer has the length that is passed, and the handle is closed.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process).ok()?;
        let is_told = QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, PWSTR(path.as_mut_ptr()), &mut length);
        let _ = CloseHandle(handle);
        is_told.ok()?;
    }
    let path = String::from_utf16_lossy(&path[..length as usize]);
    path.rsplit('\\').next().map(str::to_string)
}

/// Whether a window of this process has the keyboard.
pub fn is_in_front() -> bool {
    // SAFETY: a plain query.
    is_ours(unsafe { GetForegroundWindow() })
}

/// Where the pointer is on the displays, in pixels.
pub fn pointer() -> (f64, f64) {
    let mut at = POINT::default();
    // SAFETY: a value of this function.
    let _ = unsafe { GetCursorPos(&mut at) };
    (f64::from(at.x), f64::from(at.y))
}

/// How long ago the last key or click was, in ms.
pub fn since_input() -> i64 {
    let mut info = LASTINPUTINFO { cbSize: size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    // SAFETY: a struct of the right size.
    unsafe {
        if GetLastInputInfo(&mut info).as_bool() { i64::from(GetTickCount().wrapping_sub(info.dwTime)) } else { i64::MAX / 4 }
    }
}

/// Whether a screen reader runs. Narrator does not set the flag of the system that the others set, but notes that it runs.
pub fn has_reader() -> bool {
    let (mut flag, mut narrator, mut size) = (BOOL::default(), 0u32, size_of::<u32>() as u32);
    // SAFETY: plain queries into values of this function, each with its own size.
    unsafe {
        let asked =
            SystemParametersInfoW(SPI_GETSCREENREADER, 0, Some((&raw mut flag).cast()), SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0));
        let read = RegGetValueW(
            HKEY_CURRENT_USER,
            w!("Software\\Microsoft\\Narrator\\NoRoam"),
            w!("RunningState"),
            RRF_RT_REG_DWORD,
            None,
            Some((&raw mut narrator).cast()),
            Some(&mut size),
        );
        (asked.is_ok() && flag.as_bool()) || (read.is_ok() && narrator != 0)
    }
}

/// Cuts a window to these rectangles (left, top, right, bottom): only there it is drawn and takes the mouse.
pub fn cut(window: HWND, rects: &[[i32; 4]]) {
    if rects.is_empty() {
        return;
    }
    let head = size_of::<RGNDATAHEADER>();
    let bound = rects
        .iter()
        .fold([i32::MAX, i32::MAX, i32::MIN, i32::MIN], |b, r| [b[0].min(r[0]), b[1].min(r[1]), b[2].max(r[2]), b[3].max(r[3])]);
    let header = RGNDATAHEADER {
        dwSize: head as u32,
        iType: RDH_RECTANGLES,
        nCount: rects.len() as u32,
        nRgnSize: size_of_val(rects) as u32,
        rcBound: RECT { left: bound[0], top: bound[1], right: bound[2], bottom: bound[3] },
    };
    // Whole words, so the header lies where it has to.
    let mut data = vec![0u32; (head + size_of_val(rects)) / 4];
    // SAFETY: the header and four i32 for each rectangle fill the buffer exactly (RGNDATA); the window owns the region then.
    unsafe {
        data.as_mut_ptr().cast::<RGNDATAHEADER>().write(header);
        std::ptr::copy_nonoverlapping(rects.as_ptr().cast::<u32>(), data.as_mut_ptr().add(head / 4), rects.len() * 4);
        let region = ExtCreateRegion(None, (data.len() * 4) as u32, data.as_ptr().cast());
        if !region.is_invalid() {
            SetWindowRgn(window, Some(region), true);
        }
    }
}

/// The browser keeps a window of its own in ours, unused with visual hosting. A click could give it the keyboard, so it is
/// switched off, again whenever the browser made another one.
pub fn disable_children(window: HWND) {
    unsafe extern "system" fn each(child: HWND, _: LPARAM) -> BOOL {
        // SAFETY: a child of our window.
        let _ = unsafe { EnableWindow(child, false) };
        true.into()
    }
    // SAFETY: the callback runs before this returns.
    let _ = unsafe { EnumChildWindows(Some(window), Some(each), LPARAM(0)) };
}

static ON_CHANGE: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();

thread_local! {
    static HOOKS: RefCell<Vec<HWINEVENTHOOK>> = const { RefCell::new(Vec::new()) };
    /// Hears where the window in front goes: a film takes the whole display in the same window.
    static FRONT: Cell<Option<HWINEVENTHOOK>> = const { Cell::new(None) };
    /// Whether that window had its whole display.
    static IS_WHOLE: Cell<bool> = const { Cell::new(false) };
}

fn tell_change() {
    if let Some(tell) = ON_CHANGE.get() {
        tell();
    }
}

unsafe extern "system" fn changed(_: HWINEVENTHOOK, event: u32, _: HWND, _: i32, _: i32, _: u32, _: u32) {
    if event == EVENT_SYSTEM_FOREGROUND {
        follow_front(true);
    }
    tell_change();
}

/// It comes for every step of a window that is moved, and for the text cursor in it: only the whole display is news.
unsafe extern "system" fn moved(_: HWINEVENTHOOK, _: u32, window: HWND, object: i32, _: i32, _: u32, _: u32) {
    // SAFETY: a plain query.
    if object != OBJID_WINDOW.0 || window != unsafe { GetForegroundWindow() } {
        return;
    }
    let is = is_whole(window);
    if IS_WHOLE.replace(is) != is {
        tell_change();
    }
}

/// Whether a window reaches over its whole display.
fn is_whole(window: HWND) -> bool {
    let mut rect = RECT::default();
    let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
    // SAFETY: plain queries into values of this function; a window that is gone answers with an error.
    unsafe {
        let monitor = MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST);
        if GetWindowRect(window, &mut rect).is_err() || !GetMonitorInfoW(monitor, &mut info).as_bool() {
            return false;
        }
    }
    let all = info.rcMonitor;
    rect.left <= all.left && rect.top <= all.top && rect.right >= all.right && rect.bottom >= all.bottom
}

/// Listens to the thread of the window in front alone, and to nobody any more without `on`.
fn follow_front(on: bool) {
    // SAFETY: a hook of this thread, without code in other processes; the others are plain queries.
    unsafe {
        if let Some(hook) = FRONT.take() {
            let _ = UnhookWinEvent(hook);
        }
        let front = GetForegroundWindow();
        if !on || front.is_invalid() || is_ours(front) && !IsWindowVisible(front).as_bool() {
            return;
        }
        let mut process = 0;
        let thread = GetWindowThreadProcessId(front, Some(&mut process));
        let event = EVENT_OBJECT_LOCATIONCHANGE;
        let hook = SetWinEventHook(event, event, None, Some(moved), process, thread, WINEVENT_OUTOFCONTEXT);
        FRONT.set((!hook.is_invalid()).then_some(hook));
        IS_WHOLE.set(is_whole(front));
    }
}

/// The taskbar that hides came out over `part` of the screen and lies above this window: it stays there.
pub fn is_under_taskbar(window: HWND, part: &RECT) -> bool {
    /// So much of a hidden one stays at the edge, and a moment more.
    const SLIVER: i32 = 8;
    let deep =
        RECT { left: part.left + SLIVER, top: part.top + SLIVER, right: part.right - SLIVER, bottom: part.bottom - SLIVER };
    let part = rect_of(&deep);
    // SAFETY: a plain query; the end of the order is an error.
    let next = |window: &HWND| unsafe { GetWindow(*window, GW_HWNDPREV) }.ok();
    std::iter::successors(next(&window), next).take(MOST_ABOVE).any(|above| {
        let mut rect = RECT::default();
        place::is_taskbar(&class_of(above))
            // SAFETY: plain queries.
            && unsafe { IsWindowVisible(above).as_bool() && GetWindowRect(above, &mut rect).is_ok() }
            && place::touch(&rect_of(&rect), &part)
    })
}

/// What [`watch`] calls, on the UI thread; set once.
pub fn on_change(tell: impl Fn() + Send + Sync + 'static) {
    let _ = ON_CHANGE.set(Box::new(tell));
}

/// Listens to the lock screen and to windows that come to the front, end a move or are minimized and restored, or stops. On the
/// UI thread: the events come through its messages.
pub fn watch(on: bool) {
    HOOKS.with_borrow_mut(|hooks| {
        if on == !hooks.is_empty() {
            return;
        }
        // SAFETY: hooks of this thread, without code in other processes.
        unsafe {
            for hook in hooks.drain(..) {
                let _ = UnhookWinEvent(hook);
            }
            follow_front(on);
            if on {
                for (from, to) in [
                    (EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND),
                    (EVENT_SYSTEM_MOVESIZEEND, EVENT_SYSTEM_MOVESIZEEND),
                    // The lock screen and the question of an administrator have a desktop of their own.
                    (EVENT_SYSTEM_DESKTOPSWITCH, EVENT_SYSTEM_DESKTOPSWITCH),
                    (EVENT_SYSTEM_MINIMIZESTART, EVENT_SYSTEM_MINIMIZEEND),
                ] {
                    let hook = SetWinEventHook(from, to, None, Some(changed), 0, 0, WINEVENT_OUTOFCONTEXT);
                    if !hook.is_invalid() {
                        hooks.push(hook);
                    }
                }
            }
        }
    });
}
