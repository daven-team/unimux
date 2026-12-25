//! The Windows half: it runs in the helper process, all but [`is_locked`].

mod final_press;
mod frame;
mod picture;
mod program;
pub mod server;
mod start;
mod tree;

use windows::Win32::Foundation::{HWND, RECT};

/// A window by its handle. A plain number, so it may go to another thread.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct Hwnd(isize);

impl Hwnd {
    fn raw(self) -> HWND {
        HWND(self.0 as *mut core::ffi::c_void)
    }
}

impl From<HWND> for Hwnd {
    fn from(hwnd: HWND) -> Self {
        Self(hwnd.0 as isize)
    }
}

/// A rectangle in pixels of the screen.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
struct Rect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

impl Rect {
    fn width(self) -> i32 {
        self.right - self.left
    }

    fn height(self) -> i32 {
        self.bottom - self.top
    }

    fn is_empty(self) -> bool {
        self.width() <= 0 || self.height() <= 0
    }

    fn grown(self, by: i32) -> Self {
        Self { left: self.left - by, top: self.top - by, right: self.right + by, bottom: self.bottom + by }
    }

    fn moved(self, x: i32, y: i32) -> Self {
        Self { left: self.left + x, top: self.top + y, right: self.right + x, bottom: self.bottom + y }
    }

    /// The part both have; empty when they do not meet.
    fn within(self, other: Self) -> Self {
        Self {
            left: self.left.max(other.left),
            top: self.top.max(other.top),
            right: self.right.min(other.right),
            bottom: self.bottom.min(other.bottom),
        }
    }
}

impl From<RECT> for Rect {
    fn from(r: RECT) -> Self {
        Self { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
    }
}

/// Whether the user locked the computer.
pub fn is_locked() -> bool {
    program::is_locked()
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}
