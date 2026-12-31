//! The window a page lies in: a child of the window of the app, above its page. What it does not cover (the holes for menus and
//! tooltips, the round corners) shows the app, and the mouse goes to the app there.

use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_MOVE_FOCUS_REASON_NEXT, COREWEBVIEW2_MOVE_FOCUS_REASON_PREVIOUS, ICoreWebView2Controller,
    ICoreWebView2Controller3,
};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{CombineRgn, CreateRectRgn, CreateRoundRectRgn, DeleteObject, HRGN, RGN_DIFF, SetWindowRgn};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Input::KeyboardAndMouse::{EnableWindow, GetFocus, SetFocus};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, GUITHREADINFO, GWLP_USERDATA, GetCursorPos, GetGUIThreadInfo, GetParent,
    GetWindowLongPtrW, GetWindowRect, GetWindowThreadProcessId, HWND_TOP, IDC_ARROW, IsChild, IsWindowVisible, LoadCursorW,
    RegisterClassW, SW_HIDE, SWP_NOACTIVATE, SWP_SHOWWINDOW, SetWindowLongPtrW, SetWindowPos, ShowWindow, WINDOW_EX_STYLE,
    WM_DESTROY, WM_ERASEBKGND, WM_SETFOCUS, WNDCLASSW, WS_CHILD, WS_CLIPCHILDREN, WS_CLIPSIBLINGS,
};
use windows::core::{Interface, Result, w};

use crate::engine::Place;

/// The size of a page that was never shown: an agent works with it without the panel.
const SIZE: (i32, i32) = (1280, 800);

unsafe extern "system" fn procedure(window: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    // SAFETY: a message for our own window, on its thread.
    super::calm(|| answer(window, message)).flatten().unwrap_or_else(|| unsafe { DefWindowProcW(window, message, w, l) })
}

/// `None`: what Windows does by itself comes next.
fn answer(window: HWND, message: u32) -> Option<LRESULT> {
    // SAFETY: calls about our own window, on its thread.
    unsafe {
        match message {
            // The page draws all of it.
            WM_ERASEBKGND => return Some(LRESULT(1)),
            WM_SETFOCUS => super::engine::focus(tab_of(window), false),
            // Not by us: the window of the app is gone, and this one with it.
            WM_DESTROY => {
                let id = tab_of(window);
                SetWindowLongPtrW(window, GWLP_USERDATA, 0);
                super::engine::lost(id);
            }
            _ => {}
        }
        None
    }
}

fn tab_of(window: HWND) -> u32 {
    // SAFETY: a query about our own window.
    unsafe { GetWindowLongPtrW(window, GWLP_USERDATA) as u32 }
}

/// A hidden window for the page of tab `id`.
pub fn create(parent: HWND, id: u32) -> Result<HWND> {
    // SAFETY: a class and a window of this module, on the thread of the parent.
    unsafe {
        let module = GetModuleHandleW(None)?;
        // From the second time on the class is there already.
        RegisterClassW(&WNDCLASSW {
            lpfnWndProc: Some(procedure),
            hInstance: module.into(),
            lpszClassName: w!("UnimuxBrowser"),
            hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
            ..Default::default()
        });
        let style = WS_CHILD | WS_CLIPSIBLINGS | WS_CLIPCHILDREN;
        let (width, height) = SIZE;
        let module = Some(module.into());
        let window = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            w!("UnimuxBrowser"),
            w!(""),
            style,
            0,
            0,
            width,
            height,
            Some(parent),
            None,
            module,
            None,
        )?;
        SetWindowLongPtrW(window, GWLP_USERDATA, id as isize);
        Ok(window)
    }
}

pub fn destroy(window: HWND) {
    // SAFETY: our own window; after this its procedure knows no tab any more.
    unsafe {
        SetWindowLongPtrW(window, GWLP_USERDATA, 0);
        _ = DestroyWindow(window);
    }
}

/// The page fills its window and lives before anybody placed it.
pub fn fill(controller: &ICoreWebView2Controller) -> Result<()> {
    // SAFETY: the live controller, on its thread.
    unsafe {
        controller.cast::<ICoreWebView2Controller3>()?.SetShouldDetectMonitorScaleChanges(false)?;
        controller.SetBounds(RECT { left: 0, top: 0, right: SIZE.0, bottom: SIZE.1 })?;
        // It takes this from the window, which is hidden. A page that is not visible draws nothing, and gives no picture either.
        controller.SetIsVisible(true)
    }
}

pub fn place(window: HWND, controller: &ICoreWebView2Controller, place: Option<&Place>) -> Result<()> {
    // SAFETY: our own window and the controller in it, on their thread.
    unsafe {
        let Some(place) = place else {
            leave(window);
            _ = ShowWindow(window, SW_HIDE);
            return Ok(());
        };
        let (width, height) = (place.width.max(1), place.height.max(1));
        // Taken over by the window, which deletes it.
        SetWindowRgn(window, region(width, height, place.radius, &place.holes), true);
        // First the scale, so the page is laid out once.
        controller.cast::<ICoreWebView2Controller3>()?.SetRasterizationScale(place.scale.clamp(0.25, 8.0))?;
        controller.SetBounds(RECT { left: 0, top: 0, right: width, bottom: height })?;
        SetWindowPos(window, Some(HWND_TOP), place.x, place.y, width, height, SWP_NOACTIVATE | SWP_SHOWWINDOW)?;
        controller.NotifyParentWindowPositionChanged()
    }
}

/// `None`: the whole window.
fn region(width: i32, height: i32, radius: i32, holes: &[[i32; 4]]) -> Option<HRGN> {
    if radius <= 0 && holes.is_empty() {
        return None;
    }
    // SAFETY: regions made here; the holes are deleted, the rest is given away.
    unsafe {
        let all = match radius {
            ..=0 => CreateRectRgn(0, 0, width, height),
            // This one leaves out the last row and column.
            _ => CreateRoundRectRgn(0, 0, width + 1, height + 1, radius * 2, radius * 2),
        };
        for [x, y, width, height] in holes {
            let hole = CreateRectRgn(*x, *y, x + width, y + height);
            CombineRgn(Some(all), Some(all), Some(hole), RGN_DIFF);
            _ = DeleteObject(hole.into());
        }
        Some(all)
    }
}

/// Without it the mouse passes the page and the keys do not reach it. What an agent does through the browser itself still works.
pub fn give_mouse(window: HWND, to_user: bool) {
    // SAFETY: our own window.
    unsafe { _ = EnableWindow(window, to_user) };
    // Only now: Windows gives the keyboard to nothing inside a window that is not enabled, so the page cannot take it again.
    if !to_user {
        leave(window);
    }
}

/// The keyboard goes back to the app, if the page has it.
pub fn leave(window: HWND) {
    // SAFETY: queries about our own window and its parent, on their thread.
    unsafe {
        if has_keys(window) {
            _ = SetFocus(GetParent(window).ok());
        }
    }
}

/// Whether the user works in the page: it is in sight, and the keyboard is in it or the mouse over it.
/// On any thread.
pub fn is_in_use(window: HWND) -> bool {
    let (mut mouse, mut place) = (POINT::default(), RECT::default());
    let mut has = GUITHREADINFO { cbSize: size_of::<GUITHREADINFO>() as u32, ..Default::default() };
    // SAFETY: queries about our own window; one that is gone is not visible.
    unsafe {
        if !IsWindowVisible(window).as_bool() {
            return false;
        }
        let is_known = GetCursorPos(&mut mouse).and_then(|()| GetWindowRect(window, &mut place)).is_ok();
        let is_over = (place.left..place.right).contains(&mouse.x) && (place.top..place.bottom).contains(&mouse.y);
        let is_heard = GetGUIThreadInfo(GetWindowThreadProcessId(window, None), &mut has).is_ok()
            && (has.hwndFocus == window || IsChild(window, has.hwndFocus).as_bool());
        is_heard || (is_known && is_over)
    }
}

/// Whether the keyboard is in the page.
fn has_keys(window: HWND) -> bool {
    // SAFETY: queries about our own window, on its thread.
    unsafe {
        let has = GetFocus();
        !has.is_invalid() && (has == window || IsChild(window, has).as_bool())
    }
}

pub fn focus(controller: &ICoreWebView2Controller, back: bool) {
    let reason = if back { COREWEBVIEW2_MOVE_FOCUS_REASON_PREVIOUS } else { COREWEBVIEW2_MOVE_FOCUS_REASON_NEXT };
    // SAFETY: the live controller, on its thread.
    _ = unsafe { controller.MoveFocus(reason) };
}
