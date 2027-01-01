//! The frame around the window an agent uses. It lies directly above that window and below the ones the user has in front,
//! lets every click through, never takes the focus and is in no picture. Four thin strips, so a large window costs nothing.

use std::cell::RefCell;
use std::sync::mpsc::{Receiver, Sender, channel};
use std::time::{Duration, Instant};

use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, SIZE, WPARAM};
use windows::Win32::Graphics::Gdi::{
    AC_SRC_ALPHA, AC_SRC_OVER, BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BLENDFUNCTION, CreateCompatibleDC, CreateDIBSection,
    DIB_RGB_COLORS, DeleteDC, DeleteObject, SelectObject,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Accessibility::{HWINEVENTHOOK, SetWinEventHook, UnhookWinEvent};
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{PCWSTR, w};

use super::{Hwnd, Rect, picture, program};

/// How long the frame stays after the last step.
const STAYS: Duration = Duration::from_secs(3);
/// Pixels at 100 percent: how thick the line is, and how round the corners.
const THICK: f32 = 2.0;
const ROUND: f32 = 10.0;
/// The accent of unimux, for an agent without a colour.
pub const ACCENT: u32 = 0x6d8dfa;
const WAKE: u32 = WM_APP + 1;
const CLASS: PCWSTR = w!("unimux-control-frame");

enum Told {
    Show(Hwnd, u32),
    Hide,
}

/// The frame, from the thread that acts.
pub struct Frame {
    tell: Sender<Told>,
    thread: u32,
}

impl Frame {
    /// Starts the thread of the frame.
    pub fn start() -> Self {
        let (tell, told) = channel();
        let (say, hear) = channel();
        std::thread::spawn(move || {
            // SAFETY: a plain query.
            let _ = say.send(unsafe { GetCurrentThreadId() });
            run(&told);
        });
        Self { tell, thread: hear.recv().unwrap_or(0) }
    }

    /// Around `window` until three seconds after the last call.
    pub fn show(&self, window: Hwnd, color: Option<u32>) {
        self.say(Told::Show(window, color.unwrap_or(ACCENT)));
    }

    pub fn hide(&self) {
        self.say(Told::Hide);
    }

    fn say(&self, what: Told) {
        let _ = self.tell.send(what);
        // SAFETY: a message to our own thread; it looks for new words by itself when it is lost.
        unsafe {
            let _ = PostThreadMessageW(self.thread, WAKE, WPARAM(0), LPARAM(0));
        }
    }
}

/// What the strips are drawn for: a new picture is only made when it changes.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Look {
    width: i32,
    height: i32,
    scale: f32,
    color: u32,
}

struct Shown {
    window: Hwnd,
    color: u32,
    until: Instant,
    hooks: Vec<HWINEVENTHOOK>,
    look: Option<Look>,
    place: Rect,
    is_visible: bool,
}

struct State {
    strips: [HWND; 4],
    shown: Option<Shown>,
}

thread_local! {
    static STATE: RefCell<Option<State>> = const { RefCell::new(None) };
}

fn with(run: impl FnOnce(&mut State)) {
    STATE.with(|state| {
        // Windows may call back while a call of ours is still running: then the slow clock looks again.
        if let Ok(mut state) = state.try_borrow_mut()
            && let Some(state) = state.as_mut()
        {
            run(state);
        }
    });
}

unsafe extern "system" fn strip_proc(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match message {
        WM_NCHITTEST => LRESULT(HTTRANSPARENT as isize),
        WM_MOUSEACTIVATE => LRESULT(MA_NOACTIVATE as isize),
        // SAFETY: the default for everything else.
        _ => unsafe { DefWindowProcW(window, message, wparam, lparam) },
    }
}

unsafe extern "system" fn moved(_: HWINEVENTHOOK, _: u32, window: HWND, object: i32, _: i32, _: u32, _: u32) {
    if object == OBJID_WINDOW.0 {
        with(|state| {
            if state.shown.as_ref().is_some_and(|shown| shown.window == window.into()) {
                state.place();
            }
        });
    }
}

unsafe extern "system" fn reordered(_: HWINEVENTHOOK, _: u32, _: HWND, _: i32, _: i32, _: u32, _: u32) {
    with(State::place);
}

fn run(told: &Receiver<Told>) {
    // SAFETY: windows of this thread, made, used and destroyed here.
    unsafe {
        let module = GetModuleHandleW(None).unwrap_or_default();
        let class =
            WNDCLASSW { lpfnWndProc: Some(strip_proc), hInstance: module.into(), lpszClassName: CLASS, ..Default::default() };
        RegisterClassW(&class);
        let mut strips = [HWND::default(); 4];
        let style = WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW;
        for strip in &mut strips {
            let made = CreateWindowExW(style, CLASS, None, WS_POPUP, 0, 0, 1, 1, None, None, Some(module.into()), None);
            let Ok(made) = made else { return };
            let _ = SetWindowDisplayAffinity(made, WDA_EXCLUDEFROMCAPTURE);
            *strip = made;
        }
        STATE.with(|state| *state.borrow_mut() = Some(State { strips, shown: None }));
        // The queue of messages exists only after the first look at it.
        let mut message = MSG::default();
        let _ = PeekMessageW(&mut message, None, 0, 0, PM_NOREMOVE);
        loop {
            loop {
                match told.try_recv() {
                    Ok(Told::Show(window, color)) => with(|state| state.show(window, color)),
                    Ok(Told::Hide) => with(State::hide),
                    Err(std::sync::mpsc::TryRecvError::Empty) => break,
                    Err(std::sync::mpsc::TryRecvError::Disconnected) => return,
                }
            }
            let mut is_shown = false;
            with(|state| {
                state.check();
                is_shown = state.shown.is_some();
            });
            // Nothing to do without a frame: the thread sleeps until somebody speaks to it.
            MsgWaitForMultipleObjects(None, false, if is_shown { 250 } else { 5000 }, QS_ALLINPUT);
            while PeekMessageW(&mut message, None, 0, 0, PM_REMOVE).as_bool() {
                DispatchMessageW(&message);
            }
        }
    }
}

impl State {
    fn show(&mut self, window: Hwnd, color: u32) {
        let until = Instant::now() + STAYS;
        match &mut self.shown {
            Some(shown) if shown.window == window && shown.color == color => shown.until = until,
            _ => {
                self.hide();
                let hooks = hooks(window);
                self.shown = Some(Shown { window, color, until, hooks, look: None, place: Rect::default(), is_visible: false });
            }
        }
        self.place();
    }

    fn hide(&mut self) {
        let Some(shown) = self.shown.take() else { return };
        for hook in shown.hooks {
            // SAFETY: a hook of this thread.
            let _ = unsafe { UnhookWinEvent(hook) };
        }
        self.set_visible(false);
    }

    fn set_visible(&self, is_visible: bool) {
        for strip in self.strips {
            // SAFETY: a window of this thread.
            let _ = unsafe { ShowWindow(strip, if is_visible { SW_SHOWNOACTIVATE } else { SW_HIDE }) };
        }
    }

    fn check(&mut self) {
        let Some(shown) = &self.shown else { return };
        if Instant::now() >= shown.until || !program::exists(shown.window) { self.hide() } else { self.place() }
    }

    /// Puts the strips around the window and directly above it.
    fn place(&mut self) {
        let strips = self.strips;
        let Some(shown) = &mut self.shown else { return };
        let rect = (program::is_showing(shown.window) && !program::is_minimized(shown.window))
            .then(|| picture::frame_of(shown.window).or_else(|| program::rect_of(shown.window)))
            .flatten();
        let Some(rect) = rect else {
            if std::mem::take(&mut shown.is_visible) {
                self.set_visible(false);
            }
            return;
        };
        // SAFETY: a plain query.
        let scale = unsafe { GetDpiForWindow(shown.window.raw()) }.max(96) as f32 / 96.0;
        let look = Look { width: rect.width(), height: rect.height(), scale, color: shown.color };
        let parts = parts(look);
        if shown.look != Some(look) {
            for (strip, part) in strips.iter().zip(parts) {
                draw(*strip, look, part);
            }
        }
        let flags = SWP_NOACTIVATE | SWP_NOSIZE | SWP_NOOWNERZORDER | SWP_NOSENDCHANGING;
        let above = above(shown.window, &strips);
        if above.is_some() || shown.place != rect || !shown.is_visible {
            for (strip, part) in strips.iter().zip(parts) {
                let order = if above.is_some() { flags } else { flags | SWP_NOZORDER };
                // SAFETY: a window of this thread.
                unsafe {
                    let _ = SetWindowPos(*strip, above, rect.left + part.left, rect.top + part.top, 0, 0, order);
                }
            }
        }
        (shown.look, shown.place) = (Some(look), rect);
        if !std::mem::replace(&mut shown.is_visible, true) {
            self.set_visible(true);
        }
    }
}

/// What the strips go behind to lie directly above `window`; None when they do already.
fn above(window: Hwnd, strips: &[HWND; 4]) -> Option<HWND> {
    let mut at = window.raw();
    let mut found = 0;
    loop {
        // SAFETY: plain queries.
        let Ok(next) = (unsafe { GetWindow(at, GW_HWNDPREV) }) else { return (found < 4).then_some(HWND_TOP) };
        if strips.contains(&next) {
            found += 1;
            if found == 4 {
                return None;
            }
        } else if unsafe { IsWindowVisible(next) }.as_bool() {
            // Behind a window that is always on top, a strip would become one too.
            let is_top = unsafe { GetWindowLongW(next, GWL_EXSTYLE) } as u32 & WS_EX_TOPMOST.0 != 0;
            let is_own_top = unsafe { GetWindowLongW(window.raw(), GWL_EXSTYLE) } as u32 & WS_EX_TOPMOST.0 != 0;
            return Some(if is_top && !is_own_top { HWND_TOP } else { next });
        }
        at = next;
    }
}

/// Follows the window while it moves, and the order of the windows.
fn hooks(window: Hwnd) -> Vec<HWINEVENTHOOK> {
    let flags = WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS;
    let pid = program::pid_of(window);
    // SAFETY: the callbacks run on this thread, which has a loop for them, and end with `hide`.
    let hooks = unsafe {
        [
            SetWinEventHook(EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_LOCATIONCHANGE, None, Some(moved), pid, 0, flags),
            SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, None, Some(reordered), 0, 0, flags),
        ]
    };
    hooks.into_iter().filter(|hook| !hook.is_invalid()).collect()
}

/// Top, bottom, left and right, inside of the window: the strips above and below hold the round corners.
fn parts(look: Look) -> [Rect; 4] {
    let thick = (THICK * look.scale).ceil() as i32;
    let corner = ((ROUND * look.scale).ceil() as i32).min(look.height / 2).max(thick);
    let (width, height) = (look.width, look.height);
    [
        Rect { left: 0, top: 0, right: width, bottom: corner },
        Rect { left: 0, top: height - corner, right: width, bottom: height },
        Rect { left: 0, top: corner, right: thick, bottom: height - corner },
        Rect { left: width - thick, top: corner, right: width, bottom: height - corner },
    ]
}

/// How much of the pixel at the middle point (`x`, `y`) the line covers, 0 to 1.
fn cover(look: Look, x: f32, y: f32) -> f32 {
    let (thick, round) = (THICK * look.scale, ROUND * look.scale);
    let (w, h) = (look.width as f32 / 2.0, look.height as f32 / 2.0);
    let round = round.min(w).min(h);
    // The distance to the edge of the rounded rectangle: below zero inside.
    let (dx, dy) = ((x - w).abs() - (w - round), (y - h).abs() - (h - round));
    let outside = (dx.max(0.0).powi(2) + dy.max(0.0).powi(2)).sqrt() + dx.max(dy).min(0.0) - round;
    (0.5 - outside).clamp(0.0, 1.0) * (outside + thick + 0.5).clamp(0.0, 1.0)
}

/// The pixels of a strip, with the alpha already in the colours.
fn pixels(look: Look, part: Rect) -> Vec<u32> {
    let [_, red, green, blue] = look.color.to_be_bytes();
    let mut out = Vec::with_capacity((part.width().max(0) * part.height().max(0)) as usize);
    for y in part.top..part.bottom {
        for x in part.left..part.right {
            let alpha = cover(look, x as f32 + 0.5, y as f32 + 0.5);
            let of = |part: u8| (f32::from(part) * alpha).round() as u8;
            out.push(u32::from_be_bytes([(alpha * 255.0).round() as u8, of(red), of(green), of(blue)]));
        }
    }
    out
}

fn draw(strip: HWND, look: Look, part: Rect) {
    if part.is_empty() {
        return;
    }
    let pixels = pixels(look, part);
    // SAFETY: a memory DC and a bitmap of our own, exactly as large as `pixels`, released at the end.
    unsafe {
        let dc = CreateCompatibleDC(None);
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: part.width(),
                biHeight: -part.height(),
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bits = std::ptr::null_mut();
        if let Ok(bitmap) = CreateDIBSection(Some(dc), &info, DIB_RGB_COLORS, &mut bits, None, 0) {
            std::slice::from_raw_parts_mut(bits.cast::<u32>(), pixels.len()).copy_from_slice(&pixels);
            let old = SelectObject(dc, bitmap.into());
            let size = SIZE { cx: part.width(), cy: part.height() };
            let from = POINT::default();
            let blend = BLENDFUNCTION {
                BlendOp: AC_SRC_OVER as u8,
                SourceConstantAlpha: 255,
                AlphaFormat: AC_SRC_ALPHA as u8,
                ..Default::default()
            };
            let _ =
                UpdateLayeredWindow(strip, None, None, Some(&size), Some(dc), Some(&from), COLORREF(0), Some(&blend), ULW_ALPHA);
            SelectObject(dc, old);
            let _ = DeleteObject(bitmap.into());
        }
        let _ = DeleteDC(dc);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOOK: Look = Look { width: 200, height: 100, scale: 1.0, color: 0x3366ff };

    #[test]
    fn a_line_with_round_corners_and_nothing_inside() {
        assert_eq!(cover(LOOK, 100.5, 0.5), 1.0);
        assert_eq!(cover(LOOK, 100.5, 1.5), 1.0);
        assert_eq!(cover(LOOK, 100.5, 3.5), 0.0);
        assert_eq!(cover(LOOK, 0.5, 0.5), 0.0, "the corner is round");
        assert_eq!(cover(LOOK, 100.5, 50.5), 0.0);
        assert_eq!(cover(LOOK, 199.5, 50.5), 1.0);
    }

    #[test]
    fn the_strips_go_around_the_window_without_a_gap() {
        for look in [LOOK, Look { scale: 1.5, ..LOOK }, Look { height: 12, ..LOOK }] {
            let parts = parts(look);
            for y in 0..look.height {
                for x in 0..look.width {
                    let is_in = |p: &Rect| (p.left..p.right).contains(&x) && (p.top..p.bottom).contains(&y);
                    let count = parts.iter().filter(|part| is_in(part)).count();
                    assert!(count <= 1, "{x} {y} twice");
                    assert!(count == 1 || cover(look, x as f32 + 0.5, y as f32 + 0.5) < 0.01, "{x} {y} missing");
                }
            }
        }
    }

    #[test]
    fn the_colour_is_the_one_of_the_agent() {
        let top = pixels(LOOK, parts(LOOK)[0]);
        assert_eq!(top[100], 0xff33_66ff);
        assert_eq!(top[0], 0);
    }
}
