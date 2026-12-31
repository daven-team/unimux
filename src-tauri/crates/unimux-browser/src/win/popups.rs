//! The windows that the browser opens beside a page: lists, calendars, colours, hints, and whatever a newer one may have. The user
//! gets them where they are. A page that the agent has gets none: they lie over other programs, with words of the page in them.
//! `world.js` keeps the click of an agent away from them; this is for what comes by another way.

use std::cell::RefCell;

use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, WPARAM};
use windows::Win32::UI::Accessibility::{HWINEVENTHOOK, SetWinEventHook, UnhookWinEvent};
use windows::Win32::UI::WindowsAndMessaging::{
    EVENT_OBJECT_CREATE, EVENT_OBJECT_SHOW, GWL_EXSTYLE, GWL_STYLE, GetWindowLongPtrW, LWA_ALPHA, OBJID_WINDOW, PostMessageW,
    SW_HIDE, SetLayeredWindowAttributes, SetWindowLongPtrW, ShowWindowAsync, WINEVENT_OUTOFCONTEXT, WM_CLOSE, WS_CHILD,
    WS_EX_LAYERED,
};

use super::{calm, engine};

/// Windows tells of the windows of one process as long as this lives.
struct Watch {
    engine: u64,
    process: u32,
    hook: HWINEVENTHOOK,
}

impl Drop for Watch {
    fn drop(&mut self) {
        // SAFETY: our own hook, on the thread that made it.
        _ = unsafe { UnhookWinEvent(self.hook) };
    }
}

thread_local! {
    static WATCHES: RefCell<Vec<Watch>> = const { RefCell::new(Vec::new()) };
}

/// The browser of `engine` is `process`. On the thread of the window, which hears of its windows from now on.
pub fn watch(engine: u64, process: u32) {
    if WATCHES.with_borrow(|all| all.iter().any(|one| one.engine == engine && one.process == process)) {
        return;
    }
    // SAFETY: a function that lives as long as the program, called on this thread between its messages.
    let hook =
        unsafe { SetWinEventHook(EVENT_OBJECT_CREATE, EVENT_OBJECT_SHOW, None, Some(heard), process, 0, WINEVENT_OUTOFCONTEXT) };
    let new = (!hook.is_invalid()).then_some(Watch { engine, process, hook });
    let old = WATCHES.with_borrow_mut(|all| {
        let old: Vec<_> = all.extract_if(.., |one| one.engine == engine).collect();
        all.extend(new);
        old
    });
    drop(old);
}

pub fn forget(engine: u64) {
    let gone: Vec<_> = WATCHES.with_borrow_mut(|all| all.extract_if(.., |one| one.engine == engine).collect());
    drop(gone);
}

unsafe extern "system" fn heard(hook: HWINEVENTHOOK, event: u32, window: HWND, object: i32, child: i32, _: u32, _: u32) {
    calm(|| {
        if object != OBJID_WINDOW.0 || child != 0 || window.is_invalid() {
            return;
        }
        let engine = WATCHES.with_borrow(|all| all.iter().find(|one| one.hook == hook).map(|one| one.engine));
        if engine.is_some_and(|engine| !engine::is_user_there(engine)) {
            hide(window, event);
        }
    });
}

fn hide(window: HWND, event: u32) {
    // SAFETY: calls about a window of the browser; one that is gone already is an error and nothing more.
    unsafe {
        // The pages themselves are inside of windows of ours.
        if GetWindowLongPtrW(window, GWL_STYLE) as u32 & WS_CHILD.0 != 0 {
            return;
        }
        if event == EVENT_OBJECT_CREATE {
            // Nothing of it can be seen, also when it is shown before we hear of that.
            let style = GetWindowLongPtrW(window, GWL_EXSTYLE);
            SetWindowLongPtrW(window, GWL_EXSTYLE, style | WS_EX_LAYERED.0 as isize);
            _ = SetLayeredWindowAttributes(window, COLORREF(0), 0, LWA_ALPHA);
        } else if event == EVENT_OBJECT_SHOW {
            _ = ShowWindowAsync(window, SW_HIDE);
            // The page would wait for it.
            _ = PostMessageW(Some(window), WM_CLOSE, WPARAM(0), LPARAM(0));
        }
    }
}
