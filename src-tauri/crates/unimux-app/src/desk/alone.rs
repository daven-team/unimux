//! For tests: real windows, on a desktop of their own that nobody sees.

use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::Graphics::Gdi::HBRUSH;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{HSTRING, PCWSTR, w};

#[link(name = "user32")]
unsafe extern "system" {
    fn CreateDesktopW(name: PCWSTR, device: usize, mode: usize, flags: u32, access: u32, security: usize) -> isize;
    fn SetThreadDesktop(desktop: isize) -> i32;
    fn CloseDesktop(desktop: isize) -> i32;
}

#[link(name = "imm32")]
unsafe extern "system" {
    fn ImmDisableIME(thread: u32) -> i32;
}

pub fn alone(test: impl FnOnce() + Send + 'static) {
    let run = move || {
        let name = HSTRING::from(format!("unimux-test-{}-{:?}", std::process::id(), std::thread::current().id()));
        // SAFETY: a new thread without windows; the desktop goes with its last window and handle.
        unsafe {
            const GENERIC_ALL: u32 = 0x1000_0000;
            let desktop = CreateDesktopW(PCWSTR(name.as_ptr()), 0, 0, 0, GENERIC_ALL, 0);
            // The text services of Windows wait on such a desktop now and then for ever when the thread ends.
            ImmDisableIME(0);
            assert!(desktop != 0 && SetThreadDesktop(desktop) != 0, "no desktop of its own");
            test();
            CloseDesktop(desktop);
        }
    };
    std::thread::spawn(run).join().unwrap();
}

/// A visible window that knows nothing of the others, high above the usual ones.
pub fn made(rect: [i32; 4]) -> HWND {
    named(w!("UnimuxTest"), rect)
}

/// The same with this name of its class.
pub fn named(class: PCWSTR, [x, y, width, height]: [i32; 4]) -> HWND {
    // SAFETY: plain calls with a class of this test; one that is there already stays.
    unsafe {
        unsafe extern "system" fn plain(window: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
            // SAFETY: what Windows gave.
            unsafe { DefWindowProcW(window, message, w, l) }
        }
        let info =
            WNDCLASSW { lpfnWndProc: Some(plain), lpszClassName: class, hbrBackground: HBRUSH::default(), ..Default::default() };
        RegisterClassW(&info);
        let styles = WS_POPUP | WS_VISIBLE;
        CreateWindowExW(WS_EX_TOPMOST, class, w!(""), styles, x, y, width, height, None, None, None, None).unwrap()
    }
}

/// Ours from the highest to the lowest.
pub fn order(all: &[(HWND, &'static str)]) -> Vec<&'static str> {
    let mut found = Vec::new();
    // SAFETY: plain queries.
    unsafe {
        let mut next = GetTopWindow(None);
        while let Ok(window) = next {
            found.extend(all.iter().filter(|(own, _)| *own == window).map(|(_, name)| *name));
            next = GetWindow(window, GW_HWNDNEXT);
        }
    }
    found
}
