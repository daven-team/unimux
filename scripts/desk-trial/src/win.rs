//! Plain Win32: the tree of windows and processes, the region, the simulated click, memory and processor time.

use std::ffi::c_void;
use std::sync::Mutex;

use serde_json::{Value, json};
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    BITMAPINFO, BITMAPINFOHEADER, CreateCompatibleBitmap, CreateCompatibleDC, DIB_RGB_COLORS, DeleteDC, DeleteObject,
    ExtCreateRegion, GetDC, GetDIBits, HRGN, RDH_RECTANGLES, RGNDATA, RGNDATAHEADER, ReleaseDC, ScreenToClient, SelectObject,
    SetWindowRgn,
};
use windows::Win32::Storage::Xps::{PRINT_WINDOW_FLAGS, PrintWindow};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX2};
use windows::Win32::System::Threading::{GetCurrentThread, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_VM_READ};
use windows::Win32::System::WindowsProgramming::{QueryProcessCycleTime, QueryThreadCycleTime};
use windows::Win32::UI::Accessibility::{HWINEVENTHOOK, SetWinEventHook};
use windows::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::BOOL;

use crate::outline::Mask;

pub fn hwnd(raw: isize) -> HWND {
    HWND(raw as *mut c_void)
}
pub fn raw(h: HWND) -> isize {
    h.0 as isize
}

/// Every message and event about focus that anybody saw since the last [`take_log`].
static LOG: Mutex<Vec<String>> = Mutex::new(Vec::new());

pub fn note(line: String) {
    LOG.lock().unwrap().push(line);
}
pub fn take_log() -> Vec<String> {
    std::mem::take(&mut LOG.lock().unwrap())
}

pub fn class_of(h: HWND) -> String {
    let mut buf = [0u16; 128];
    let n = unsafe { GetClassNameW(h, &mut buf) };
    String::from_utf16_lossy(&buf[..n.max(0) as usize])
}
pub fn owner(h: HWND) -> (u32, u32) {
    let mut pid = 0;
    let tid = unsafe { GetWindowThreadProcessId(h, Some(&mut pid)) };
    (pid, tid)
}

pub fn rect(h: HWND) -> RECT {
    let mut r = RECT::default();
    let _ = unsafe { GetWindowRect(h, &mut r) };
    r
}

pub fn children(top: HWND) -> Vec<HWND> {
    unsafe extern "system" fn each(h: HWND, out: LPARAM) -> BOOL {
        unsafe { (*(out.0 as *mut Vec<HWND>)).push(h) };
        true.into()
    }
    let mut out: Vec<HWND> = Vec::new();
    let _ = unsafe { EnumChildWindows(Some(top), Some(each), LPARAM(&raw mut out as isize)) };
    out
}

pub fn describe(h: HWND) -> Value {
    let (pid, _) = owner(h);
    let (style, ex) = unsafe { (GetWindowLongPtrW(h, GWL_STYLE) as u32, GetWindowLongPtrW(h, GWL_EXSTYLE) as u32) };
    let names = [
        (WS_EX_NOACTIVATE.0, "NOACTIVATE"),
        (WS_EX_TOOLWINDOW.0, "TOOLWINDOW"),
        (WS_EX_APPWINDOW.0, "APPWINDOW"),
        (WS_EX_TOPMOST.0, "TOPMOST"),
        (WS_EX_LAYERED.0, "LAYERED"),
        (WS_EX_TRANSPARENT.0, "TRANSPARENT"),
        (WS_EX_NOREDIRECTIONBITMAP.0, "NOREDIRECTIONBITMAP"),
    ];
    let ex_names: Vec<&str> = names.iter().filter(|(bit, _)| ex & bit != 0).map(|(_, n)| *n).collect();
    json!({
        "class": class_of(h), "ours": pid == std::process::id(), "visible": style & WS_VISIBLE.0 != 0,
        "disabled": style & WS_DISABLED.0 != 0, "ex": ex_names,
    })
}

const NOTED: [(u32, &str); 6] = [
    (WM_ACTIVATE, "WM_ACTIVATE"),
    (WM_ACTIVATEAPP, "WM_ACTIVATEAPP"),
    (WM_NCACTIVATE, "WM_NCACTIVATE"),
    (WM_SETFOCUS, "WM_SETFOCUS"),
    (WM_KILLFOCUS, "WM_KILLFOCUS"),
    (WM_MOUSEACTIVATE, "WM_MOUSEACTIVATE"),
];

pub fn note_focus(h: HWND, msg: u32, w: WPARAM) {
    if let Some((_, name)) = NOTED.iter().find(|(m, _)| *m == msg) {
        note(format!("{name}({}) {}", w.0 & 0xffff, class_of(h)));
    }
}

/// Notes the focus messages of a window of ours and, with `refuse`, answers the question before a click with "no activation".
pub fn watch(h: HWND, refuse: bool) {
    unsafe extern "system" fn proc(h: HWND, msg: u32, w: WPARAM, l: LPARAM, _id: usize, refuse: usize) -> LRESULT {
        note_focus(h, msg, w);
        if refuse != 0 {
            crate::app::hand_on(h, msg, l);
        }
        if refuse != 0 && msg == WM_MOUSEACTIVATE {
            return LRESULT(MA_NOACTIVATE as isize);
        }
        if refuse != 0 && msg == WM_POINTERACTIVATE {
            return LRESULT(PA_NOACTIVATE as isize);
        }
        unsafe { DefSubclassProc(h, msg, w, l) }
    }
    let _ = unsafe { SetWindowSubclass(h, Some(proc), 0x7472, refuse as usize) };
}

/// Notes every change of the foreground window and of the focus on this desktop. Runs on a thread with a message loop.
pub fn watch_events() {
    unsafe extern "system" fn on(_: HWINEVENTHOOK, event: u32, h: HWND, _: i32, _: i32, _: u32, _: u32) {
        let name = if event == EVENT_SYSTEM_FOREGROUND { "EVENT_FOREGROUND" } else { "EVENT_FOCUS" };
        note(format!("{name} {}", class_of(h)));
        if event == EVENT_SYSTEM_FOREGROUND {
            crate::scenarios::foreground_changed();
        }
    }
    for event in [EVENT_SYSTEM_FOREGROUND, EVENT_OBJECT_FOCUS] {
        let hook = unsafe { SetWinEventHook(event, event, None, Some(on), 0, 0, WINEVENT_OUTOFCONTEXT) };
        if hook.is_invalid() {
            note(format!("no hook for {event:x}"));
        }
    }
}

pub fn gui(tid: u32) -> Value {
    let mut info = GUITHREADINFO { cbSize: size_of::<GUITHREADINFO>() as u32, ..Default::default() };
    if unsafe { GetGUIThreadInfo(tid, &mut info) }.is_err() {
        return Value::Null;
    }
    let name = |h: HWND| if h.is_invalid() { Value::Null } else { json!(format!("{} {:x}", class_of(h), raw(h))) };
    json!({
        "active": name(info.hwndActive), "focus": name(info.hwndFocus), "caret": name(info.hwndCaret),
        "caretAt": [info.rcCaret.left, info.rcCaret.top, info.rcCaret.right, info.rcCaret.bottom],
    })
}

pub fn foreground() -> String {
    let h = unsafe { GetForegroundWindow() };
    if h.is_invalid() { "none".into() } else { format!("{} {:x}", class_of(h), raw(h)) }
}

pub fn set_region(h: HWND, mask: &Mask) -> bool {
    let rects = mask.rects();
    let head = size_of::<RGNDATAHEADER>();
    let mut data = vec![0u32; (head + rects.len() * size_of::<RECT>()) / 4];
    let header = RGNDATAHEADER {
        dwSize: head as u32,
        iType: RDH_RECTANGLES,
        nCount: rects.len() as u32,
        nRgnSize: 0,
        rcBound: RECT { left: 0, top: 0, right: mask.w as i32, bottom: mask.h as i32 },
    };
    unsafe {
        data.as_mut_ptr().cast::<RGNDATAHEADER>().write(header);
        let body = data.as_mut_ptr().cast::<u8>().add(head).cast::<RECT>();
        for (i, r) in rects.iter().enumerate() {
            body.add(i).write(RECT { left: r[0], top: r[1], right: r[2], bottom: r[3] });
        }
        let region: HRGN = ExtCreateRegion(None, (data.len() * 4) as u32, data.as_ptr().cast::<RGNDATA>());
        !region.is_invalid() && SetWindowRgn(h, Some(region), true) != 0
    }
}

/// The visible windows of this desktop, front to back.
pub fn visible() -> Vec<isize> {
    let mut out = Vec::new();
    let mut at = unsafe { GetTopWindow(None) }.unwrap_or_default();
    while !at.is_invalid() {
        if unsafe { IsWindowVisible(at) }.as_bool() {
            out.push(raw(at));
        }
        at = unsafe { GetWindow(at, GW_HWNDNEXT) }.unwrap_or_default();
    }
    out
}

/// The pointer comes to rest at a point of a window.
pub fn rest_at(top: HWND, x: i32, y: i32) {
    let place = LPARAM(((y as isize) << 16) | x as isize);
    for _ in 0..3 {
        let _ = unsafe { PostMessageW(Some(top), WM_MOUSEMOVE, WPARAM(0), place) };
        std::thread::sleep(std::time::Duration::from_millis(30));
    }
}

/// What Windows does for a click, as far as messages can do it: it asks the window under the point whether the click may
/// activate, then sends move, press and release there. Answers (class asked, answer).
pub fn click(x: i32, y: i32, top: HWND) -> (String, usize, usize) {
    let at = POINT { x, y };
    unsafe {
        let under = WindowFromPoint(at);
        let mut client = at;
        let _ = ScreenToClient(under, &mut client);
        let place = LPARAM(((client.y as isize) << 16) | (client.x as isize & 0xffff));
        let ask = |msg: u32, l: isize| {
            let mut answer = usize::MAX;
            SendMessageTimeoutW(under, msg, WPARAM(raw(top) as usize), LPARAM(l), SMTO_ABORTIFHUNG, 1000, Some(&mut answer));
            answer
        };
        let mouse = ask(WM_MOUSEACTIVATE, ((WM_LBUTTONDOWN as isize) << 16) | HTCLIENT as isize);
        let touch = ask(WM_POINTERACTIVATE, raw(top));
        let _ = PostMessageW(Some(under), WM_MOUSEMOVE, WPARAM(0), place);
        let _ = PostMessageW(Some(under), WM_LBUTTONDOWN, WPARAM(1), place);
        let _ = PostMessageW(Some(under), WM_LBUTTONUP, WPARAM(0), place);
        (class_of(under), mouse, touch)
    }
}

/// This process and everything it started, without the program that stands for another one.
pub fn tree(without: u32) -> Vec<(u32, String)> {
    let mut all: Vec<(u32, u32, String)> = Vec::new();
    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return Vec::new() };
        let mut e = PROCESSENTRY32W { dwSize: size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut more = Process32FirstW(snap, &mut e).is_ok();
        while more {
            let end = e.szExeFile.iter().position(|c| *c == 0).unwrap_or(0);
            all.push((e.th32ProcessID, e.th32ParentProcessID, String::from_utf16_lossy(&e.szExeFile[..end])));
            more = Process32NextW(snap, &mut e).is_ok();
        }
        let _ = CloseHandle(snap);
    }
    let me = std::process::id();
    let mut out = vec![(me, "desk-trial.exe".to_string())];
    let mut i = 0;
    while i < out.len() {
        let parent = out[i].0;
        for (pid, ppid, name) in &all {
            if *ppid == parent && *pid != without && !out.iter().any(|(p, _)| p == pid) {
                out.push((*pid, name.clone()));
            }
        }
        i += 1;
    }
    out
}

pub struct Cost {
    pub private_mib: f64,
    pub working_mib: f64,
    /// Processor cycles: exact, unlike the times of a process, which Windows counts in steps of 16 ms.
    pub cycles: u64,
    pub processes: usize,
}

/// Private memory (committed and in RAM) and processor time of all processes of the trial together.
pub fn cost(without: u32) -> Cost {
    let mut out = Cost { private_mib: 0.0, working_mib: 0.0, cycles: 0, processes: 0 };
    for (pid, _) in tree(without) {
        unsafe {
            let Ok(p) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, false, pid)
                .or_else(|_| OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid))
            else {
                continue;
            };
            let mut m = PROCESS_MEMORY_COUNTERS_EX2 { cb: size_of::<PROCESS_MEMORY_COUNTERS_EX2>() as u32, ..Default::default() };
            if GetProcessMemoryInfo(p, (&raw mut m).cast::<PROCESS_MEMORY_COUNTERS>(), m.cb).is_ok() {
                out.private_mib += m.PrivateUsage as f64 / 1_048_576.0;
                out.working_mib += m.PrivateWorkingSetSize as f64 / 1_048_576.0;
                out.processes += 1;
            }
            let mut cycles = 0;
            if QueryProcessCycleTime(p, &mut cycles).is_ok() {
                out.cycles += cycles;
            }
            let _ = CloseHandle(p);
        }
    }
    out
}

/// Cycles a core gives in one second, from a thread that works without a pause for a moment.
pub fn cycles_per_second() -> f64 {
    let read = || {
        let mut n = 0;
        let _ = unsafe { QueryThreadCycleTime(GetCurrentThread(), &mut n) };
        n
    };
    (0..5)
        .map(|_| {
            let (from, start) = (read(), std::time::Instant::now());
            while start.elapsed().as_millis() < 60 {
                std::hint::spin_loop();
            }
            (read() - from) as f64 / start.elapsed().as_secs_f64()
        })
        .fold(0.0, f64::max)
}

/// The window as Windows itself has it (BGRA), from the compositor.
pub fn print(h: HWND, (w, height): (i32, i32)) -> Vec<u8> {
    let mut out = vec![0u8; (w * height * 4) as usize];
    unsafe {
        let screen = GetDC(None);
        let dc = CreateCompatibleDC(Some(screen));
        let bitmap = CreateCompatibleBitmap(screen, w, height);
        let old = SelectObject(dc, bitmap.into());
        let _ = PrintWindow(h, dc, PRINT_WINDOW_FLAGS(PW_RENDERFULLCONTENT));
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                ..Default::default()
            },
            ..Default::default()
        };
        GetDIBits(dc, bitmap, 0, height as u32, Some(out.as_mut_ptr().cast()), &mut info, DIB_RGB_COLORS);
        SelectObject(dc, old);
        let _ = DeleteObject(bitmap.into());
        let _ = DeleteDC(dc);
        ReleaseDC(None, screen);
    }
    out
}
