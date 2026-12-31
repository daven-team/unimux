//! The screen of Windows for [`super::take`]: a plain copy of its pixels, the places of the windows (never their titles), and
//! the two marks that keep a window out of a picture.

use windows::Win32::Foundation::{HWND, LPARAM, POINT, RECT};
use windows::Win32::Graphics::Dwm::{
    DWMWA_CLOAK, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS, DWMWINDOWATTRIBUTE, DwmFlush, DwmGetWindowAttribute,
    DwmSetWindowAttribute,
};
use windows::Win32::Graphics::Gdi::{
    BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BitBlt, CreateCompatibleDC, CreateDIBSection, DIB_RGB_COLORS, DeleteDC, DeleteObject,
    EnumDisplayMonitors, GdiFlush, GetDC, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO, ReleaseDC, SRCCOPY, SelectObject,
};
use windows::Win32::System::Threading::GetCurrentProcessId;
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GWL_EXSTYLE, GetClassNameW, GetCursorPos, GetWindowDisplayAffinity, GetWindowLongPtrW, GetWindowRect,
    GetWindowThreadProcessId, IsIconic, IsWindowVisible, SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE, WDA_NONE,
    WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT,
};
use windows::core::BOOL;

use super::{CLOAK_SETTLES, Desktop, Place, Way};

/// The first Windows that knows `WDA_EXCLUDEFROMCAPTURE` (2004); an older one paints the window black instead.
const EXCLUDES: u32 = 19041;

pub struct Screen;

/// The same windows with the same marks, and painted pixels. For a run that must not read the screen.
pub struct Painted;

fn place_of(r: &RECT) -> Place {
    Place { x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top }
}

pub fn displays() -> Vec<Place> {
    unsafe extern "system" fn each(monitor: HMONITOR, _: HDC, _: *mut RECT, out: LPARAM) -> BOOL {
        let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
        // SAFETY: `out` is the vector of `displays` below, which waits for this call.
        unsafe {
            if GetMonitorInfoW(monitor, &mut info).as_bool() {
                (*(out.0 as *mut Vec<Place>)).push(place_of(&info.rcMonitor));
            }
        }
        true.into()
    }
    let mut found: Vec<Place> = Vec::new();
    let mut pointer = POINT::default();
    // SAFETY: the callback runs before the call returns; a plain query.
    let has_pointer = unsafe {
        let _ = EnumDisplayMonitors(None, None, Some(each), LPARAM(&raw mut found as isize));
        GetCursorPos(&mut pointer).is_ok()
    };
    let pointer = Place { x: pointer.x, y: pointer.y, width: 1, height: 1 };
    found.sort_by_key(|display| (!(has_pointer && pointer.within(display).is_some()), display.x, display.y));
    found
}

fn all_windows() -> Vec<HWND> {
    unsafe extern "system" fn each(window: HWND, out: LPARAM) -> BOOL {
        // SAFETY: `out` is the vector of `all_windows` below, which waits for this call.
        unsafe { (*(out.0 as *mut Vec<HWND>)).push(window) };
        true.into()
    }
    let mut windows: Vec<HWND> = Vec::new();
    // SAFETY: the callback runs before the call returns.
    unsafe {
        let _ = EnumWindows(Some(each), LPARAM(&raw mut windows as isize));
    }
    windows
}

fn is_ours(window: HWND) -> bool {
    let mut process = 0;
    // SAFETY: plain queries.
    unsafe {
        GetWindowThreadProcessId(window, Some(&mut process));
        process == GetCurrentProcessId()
    }
}

fn dwm<T: Default>(window: HWND, attribute: DWMWINDOWATTRIBUTE) -> Option<T> {
    let mut value = T::default();
    // SAFETY: the buffer is a value of the size that is passed.
    unsafe { DwmGetWindowAttribute(window, attribute, (&raw mut value).cast(), size_of::<T>() as u32) }.ok()?;
    Some(value)
}

/// Where a window that is on the screen seems to be, without the invisible edges it can be dragged by.
fn seen(window: HWND) -> Option<Place> {
    // SAFETY: plain queries; a window that is gone answers with an error or zero.
    unsafe {
        let is_cloaked = || dwm::<u32>(window, DWMWA_CLOAKED).is_some_and(|cloaked| cloaked != 0);
        if !IsWindowVisible(window).as_bool() || IsIconic(window).as_bool() || is_cloaked() {
            return None;
        }
        let rect = dwm::<RECT>(window, DWMWA_EXTENDED_FRAME_BOUNDS).or_else(|| {
            let mut rect = RECT::default();
            GetWindowRect(window, &mut rect).ok().map(|()| rect)
        })?;
        Some(place_of(&rect)).filter(|place| place.width > 0 && place.height > 0)
    }
}

/// The desktop and the taskbars, and what lets the mouse through or is a tooltip or a palette: no window to click on.
fn is_background(window: HWND) -> bool {
    let mut name = [0u16; 64];
    // SAFETY: plain queries, one into a buffer of this function.
    let (style, length) = unsafe { (GetWindowLongPtrW(window, GWL_EXSTYLE) as u32, GetClassNameW(window, &mut name)) };
    let class = String::from_utf16_lossy(&name[..length.max(0) as usize]);
    style & (WS_EX_TRANSPARENT.0 | WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0) != 0
        || matches!(class.as_str(), "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd")
}

fn affinity(window: HWND) -> Option<u32> {
    let mut value = 0;
    // SAFETY: a plain query.
    unsafe { GetWindowDisplayAffinity(window, &mut value) }.ok().map(|()| value)
}

fn cloak(window: HWND, on: bool) -> bool {
    let value = BOOL::from(on);
    // SAFETY: a value of the size that is passed, for a window of this app.
    unsafe { DwmSetWindowAttribute(window, DWMWA_CLOAK, (&raw const value).cast(), size_of::<BOOL>() as u32) }.is_ok()
}

fn handle(window: isize) -> HWND {
    HWND(window as *mut _)
}

impl Desktop for Screen {
    fn own(&self) -> Vec<(isize, Place)> {
        // One that is never in a picture stays as it is.
        let is_in_pictures = |window: &HWND| affinity(*window) != Some(WDA_EXCLUDEFROMCAPTURE.0);
        let ours = all_windows().into_iter().filter(|window| is_ours(*window)).filter(is_in_pictures);
        ours.filter_map(|window| Some((window.0 as isize, seen(window)?))).collect()
    }

    fn others(&self) -> Vec<Place> {
        all_windows().into_iter().filter(|window| !is_ours(*window) && !is_background(*window)).filter_map(seen).collect()
    }

    fn put_out(&self, window: isize, way: Way) -> bool {
        match way {
            // What Windows says it is afterwards counts, not that it said yes.
            Way::Exclude => {
                // SAFETY: a mark on a window of this app.
                crate::windows_build() >= EXCLUDES
                    && unsafe { SetWindowDisplayAffinity(handle(window), WDA_EXCLUDEFROMCAPTURE) }.is_ok()
                    && affinity(handle(window)) == Some(WDA_EXCLUDEFROMCAPTURE.0)
            }
            Way::Cloak => cloak(handle(window), true),
        }
    }

    fn put_back(&self, window: isize, way: Way) {
        match way {
            // SAFETY: a mark on a window of this app; one that is gone answers with an error.
            Way::Exclude => _ = unsafe { SetWindowDisplayAffinity(handle(window), WDA_NONE) },
            Way::Cloak => _ = cloak(handle(window), false),
        }
    }

    fn settle(&self, way: Way) {
        if way == Way::Cloak {
            std::thread::sleep(CLOAK_SETTLES);
        }
        // The picture that is being made now may still be the old one, the next one is not.
        for _ in 0..2 {
            // SAFETY: waits for the next picture of the screen.
            let _ = unsafe { DwmFlush() };
        }
    }

    fn copy(&self, place: &Place) -> Option<Vec<u8>> {
        let Place { x, y, width, height } = *place;
        // SAFETY: GDI calls on a memory DC and a bitmap of our own, released on every way out; the slice is that bitmap.
        unsafe {
            let screen = GetDC(None);
            if screen.is_invalid() {
                return None;
            }
            let dc = CreateCompatibleDC(Some(screen));
            let info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: width,
                    biHeight: -height,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut bits = std::ptr::null_mut();
            let bitmap = CreateDIBSection(Some(dc), &info, DIB_RGB_COLORS, &mut bits, None, 0);
            let pixels = bitmap.ok().and_then(|bitmap| {
                let old = SelectObject(dc, bitmap.into());
                let is_done = BitBlt(dc, 0, 0, width, height, Some(screen), x, y, SRCCOPY).is_ok();
                let _ = GdiFlush();
                let pixels = is_done.then(|| {
                    let mut pixels = std::slice::from_raw_parts(bits.cast::<u8>(), width as usize * height as usize * 4).to_vec();
                    for pixel in pixels.as_chunks_mut::<4>().0 {
                        pixel.swap(0, 2);
                        pixel[3] = 255;
                    }
                    pixels
                });
                SelectObject(dc, old);
                let _ = DeleteObject(bitmap.into());
                pixels
            });
            let _ = DeleteDC(dc);
            ReleaseDC(None, screen);
            pixels
        }
    }
}

impl Desktop for Painted {
    fn own(&self) -> Vec<(isize, Place)> {
        Screen.own()
    }
    fn others(&self) -> Vec<Place> {
        Screen.others()
    }
    fn put_out(&self, window: isize, way: Way) -> bool {
        Screen.put_out(window, way)
    }
    fn put_back(&self, window: isize, way: Way) {
        Screen.put_back(window, way);
    }
    fn settle(&self, way: Way) {
        Screen.settle(way);
    }
    /// Every place has another colour than the ones beside it, so none of them looks like a hole.
    fn copy(&self, place: &Place) -> Option<Vec<u8>> {
        // Four rows are the same. One pixel at a time took half of [`super::LIMIT`] in a build that is not optimised.
        let mut pixels = Vec::with_capacity((place.width * place.height * 4) as usize);
        for y in (0..place.height).step_by(4) {
            let row: Vec<u8> = (0..place.width).flat_map(|x| [(x / 4) as u8, (y / 4) as u8, 128, 255]).collect();
            (y..place.height.min(y + 4)).for_each(|_| pixels.extend_from_slice(&row));
        }
        Some(pixels)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::UI::WindowsAndMessaging::{CreateWindowExW, DestroyWindow, WINDOW_EX_STYLE, WS_POPUP};
    use windows::core::w;

    /// On a window nobody sees. No test here reads the screen.
    #[test]
    fn both_marks_can_be_set_on_a_window_of_ours_and_go_again() {
        // SAFETY: a window of this test, made and destroyed here.
        let window = unsafe {
            CreateWindowExW(WINDOW_EX_STYLE(0), w!("Static"), w!(""), WS_POPUP, -9000, 0, 60, 60, None, None, None, None)
        }
        .unwrap();
        let number = window.0 as isize;
        let is_cloaked = || dwm::<u32>(window, DWMWA_CLOAKED).is_some_and(|cloaked| cloaked != 0);
        if crate::windows_build() >= EXCLUDES {
            assert!(Screen.put_out(number, Way::Exclude));
            assert_eq!(affinity(window), Some(WDA_EXCLUDEFROMCAPTURE.0));
            Screen.put_back(number, Way::Exclude);
            assert_eq!(affinity(window), Some(WDA_NONE.0));
        }
        assert!(Screen.put_out(number, Way::Cloak) && is_cloaked());
        Screen.put_back(number, Way::Cloak);
        assert!(!is_cloaked());
        // SAFETY: as above.
        unsafe { DestroyWindow(window) }.unwrap();
        assert!(!Screen.put_out(number, Way::Exclude), "a window that is gone");
        Screen.put_back(number, Way::Exclude);
    }

    #[test]
    fn the_displays_are_found_without_looking_at_them() {
        let all = displays();
        assert!(all.iter().all(|display| display.width > 0 && display.height > 0));
        assert_eq!(all, displays());
    }
}
