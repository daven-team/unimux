//! The windows that the browser opens beside a page: lists, calendars, colours, hints, and whatever a newer one may have. The user
//! gets them where they are. A page that the agent has gets none: they lie over other programs, with words of the page in them.
//! `world.js` keeps the click of an agent away from them; this is for what comes by another way. A window can be there for a few
//! milliseconds before Windows tells of it.

use std::cell::Cell;
use std::collections::{HashMap, HashSet};

use parking_lot::Mutex;
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, WPARAM};
use windows::Win32::System::Threading::{GetCurrentThread, GetCurrentThreadId, SetThreadPriority, THREAD_PRIORITY_TIME_CRITICAL};
use windows::Win32::UI::Accessibility::{HWINEVENTHOOK, SetWinEventHook, UnhookWinEvent};
use windows::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, EVENT_OBJECT_CREATE, EVENT_OBJECT_SHOW, GWL_EXSTYLE, GWL_STYLE, GetMessageW, GetWindowLongPtrW, LWA_ALPHA,
    MSG, OBJID_WINDOW, PostMessageW, PostThreadMessageW, SW_HIDE, SetLayeredWindowAttributes, SetWindowLongPtrW, ShowWindowAsync,
    WINEVENT_OUTOFCONTEXT, WM_CLOSE, WM_QUIT, WS_CHILD, WS_EX_LAYERED,
};

use super::{calm, host};

/// A thread that hears of the windows of one process. The one of the app may have something else to do just then.
struct Watch {
    process: u32,
    thread: u32,
}

impl Drop for Watch {
    fn drop(&mut self) {
        // SAFETY: a message without pointers. The thread ends with it, and only with it.
        _ = unsafe { PostThreadMessageW(self.thread, WM_QUIT, WPARAM(0), LPARAM(0)) };
    }
}

#[derive(Default)]
struct Known {
    watches: HashMap<u64, Watch>,
    /// The windows of the pages that the user has, of each engine.
    users: HashMap<u64, HashSet<isize>>,
}

static KNOWN: Mutex<Option<Known>> = Mutex::new(None);

thread_local! {
    static ENGINE: Cell<u64> = const { Cell::new(0) };
}

fn known<T>(work: impl FnOnce(&mut Known) -> T) -> T {
    work(KNOWN.lock().get_or_insert_default())
}

/// The browser of `engine` is `process`.
pub fn watch(engine: u64, process: u32) {
    if known(|known| known.watches.get(&engine).is_some_and(|one| one.process == process)) {
        return;
    }
    let (tell, told) = std::sync::mpsc::channel();
    let begun = std::thread::Builder::new().name("browser-popups".into()).spawn(move || {
        ENGINE.set(engine);
        // SAFETY: a hook of this thread, with a function that lives as long as the program, called between the messages below.
        unsafe {
            _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_TIME_CRITICAL);
            let hook =
                SetWinEventHook(EVENT_OBJECT_CREATE, EVENT_OBJECT_SHOW, None, Some(heard), process, 0, WINEVENT_OUTOFCONTEXT);
            let mut message = MSG::default();
            _ = tell.send(GetCurrentThreadId());
            while GetMessageW(&mut message, None, 0, 0).0 > 0 {
                DispatchMessageW(&message);
            }
            _ = UnhookWinEvent(hook);
        }
    });
    let new = begun.ok().and_then(|_| told.recv().ok()).map(|thread| Watch { process, thread });
    known(|known| new.and_then(|new| known.watches.insert(engine, new)));
}

pub fn forget(engine: u64) {
    known(|known| (known.watches.remove(&engine), known.users.remove(&engine)));
}

/// The page in `window` is the user's, or not any more.
pub fn give(engine: u64, window: HWND, to_user: bool) {
    let window = window.0 as isize;
    known(|known| {
        let users = known.users.entry(engine).or_default();
        if to_user { users.insert(window) } else { users.remove(&window) }
    });
}

unsafe extern "system" fn heard(_: HWINEVENTHOOK, event: u32, window: HWND, object: i32, child: i32, _: u32, _: u32) {
    calm(|| {
        if object != OBJID_WINDOW.0 || child != 0 || window.is_invalid() {
            return;
        }
        let users = known(|known| known.users.get(&ENGINE.get()).cloned()).unwrap_or_default();
        if !users.into_iter().any(|page| host::is_in_use(HWND(page as *mut _))) {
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
