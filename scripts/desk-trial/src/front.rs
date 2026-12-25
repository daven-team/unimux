//! The program in front: a plain window with a text field, as any program of the user. It says through window properties how
//! often it lost its place.

use std::sync::atomic::{AtomicU32, Ordering};

use windows::Win32::Foundation::{HANDLE, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::Graphics::Gdi::{COLOR_WINDOW, HBRUSH};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Accessibility::NotifyWinEvent;
use windows::Win32::UI::Input::KeyboardAndMouse::SetFocus;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::w;

/// Comes to the front and puts the caret into the text. With 1 in WPARAM it covers the whole screen, above everything.
pub const COME: u32 = WM_APP + 1;
/// Reports itself as the foreground window, as Windows does on a real desktop.
pub const SAY: u32 = WM_APP + 2;
pub const CLASS: windows::core::PCWSTR = w!("DeskTrialFront");
static LOST: AtomicU32 = AtomicU32::new(0);

unsafe extern "system" fn proc(h: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    unsafe {
        let field = || GetDlgItem(Some(h), 1).unwrap_or_default();
        match msg {
            COME => {
                if wp.0 == 1 {
                    let (cx, cy) = (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN));
                    SetWindowLongPtrW(h, GWL_STYLE, (WS_POPUP | WS_VISIBLE).0 as isize);
                    let _ = SetWindowPos(h, Some(HWND_TOPMOST), 0, 0, cx, cy, SWP_FRAMECHANGED);
                }
                let _ = SetForegroundWindow(h);
                let _ = SetFocus(Some(field()));
                SendMessageW(field(), 0x00B1, Some(WPARAM(5)), Some(LPARAM(5))); // EM_SETSEL: the caret after "Tutaj"
                LOST.store(0, Ordering::SeqCst);
                let _ = SetPropW(h, w!("lost"), Some(HANDLE(std::ptr::without_provenance_mut(1))));
                return LRESULT(1);
            }
            // Only the desktop a person sees reports a new foreground window; here the program says it in its place.
            SAY => NotifyWinEvent(EVENT_SYSTEM_FOREGROUND, h, 0, 0),
            WM_ACTIVATE if wp.0 & 0xffff == 0 => {
                let n = LOST.fetch_add(1, Ordering::SeqCst) + 1;
                let _ = SetPropW(h, w!("lost"), Some(HANDLE((n as usize + 1) as *mut _)));
            }
            WM_DESTROY => PostQuitMessage(0),
            _ => {}
        }
        DefWindowProcW(h, msg, wp, lp)
    }
}

/// How often the program lost its place since it came to the front.
pub fn lost(h: HWND) -> i64 {
    unsafe { GetPropW(h, w!("lost")) }.0 as i64 - 1
}

pub fn run() {
    unsafe {
        let module = GetModuleHandleW(None).unwrap_or_default();
        let class = WNDCLASSW {
            lpfnWndProc: Some(proc),
            hInstance: module.into(),
            lpszClassName: CLASS,
            hbrBackground: HBRUSH((COLOR_WINDOW.0 + 1) as usize as *mut _),
            ..Default::default()
        };
        RegisterClassW(&class);
        let top = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            CLASS,
            w!("program"),
            WS_OVERLAPPEDWINDOW | WS_VISIBLE,
            0,
            0,
            1000,
            800,
            None,
            None,
            Some(module.into()),
            None,
        )
        .expect("window");
        let field = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            w!("EDIT"),
            w!("Tutaj pisze"),
            WS_CHILD | WS_VISIBLE,
            20,
            20,
            400,
            30,
            Some(top),
            Some(HMENU(std::ptr::without_provenance_mut(1))),
            Some(module.into()),
            None,
        )
        .expect("field");
        let _ = SetFocus(Some(field));
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}
