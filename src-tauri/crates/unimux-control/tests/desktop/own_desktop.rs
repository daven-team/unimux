//! Starts this program again on a desktop of its own.

use windows::Win32::Foundation::{CloseHandle, GENERIC_ALL};
use windows::Win32::System::StationsAndDesktops::{CloseDesktop, CreateDesktopW, DESKTOP_CONTROL_FLAGS};
use windows::Win32::System::Threading::{
    CreateProcessW, GetExitCodeProcess, INFINITE, PROCESS_CREATION_FLAGS, PROCESS_INFORMATION, STARTUPINFOW, WaitForSingleObject,
};
use windows::core::{PCWSTR, PWSTR};

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

pub fn run_checks(args: &[String]) -> i32 {
    let name = format!("unimux-control-test-{}", std::process::id());
    let desktop = wide(&name);
    // SAFETY: the strings live until the process runs; the handles are closed at the end.
    unsafe {
        let made = CreateDesktopW(PCWSTR(desktop.as_ptr()), None, None, DESKTOP_CONTROL_FLAGS(0), GENERIC_ALL.0, None);
        let made = made.expect("a desktop of its own: without it the checks do not run");
        let program = std::env::current_exe().expect("this program");
        let mut line = format!("\"{}\" --checks", program.display());
        for arg in args {
            line.push_str(&format!(" \"{arg}\""));
        }
        let (mut line, mut where_to) = (wide(&line), wide(&format!("winsta0\\{name}")));
        let start =
            STARTUPINFOW { cb: size_of::<STARTUPINFOW>() as u32, lpDesktop: PWSTR(where_to.as_mut_ptr()), ..Default::default() };
        let mut process = PROCESS_INFORMATION::default();
        let flags = PROCESS_CREATION_FLAGS(0);
        CreateProcessW(None, Some(PWSTR(line.as_mut_ptr())), None, None, true, flags, None, None, &start, &mut process)
            .expect("the checks start");
        WaitForSingleObject(process.hProcess, INFINITE);
        let mut code = 1;
        let _ = GetExitCodeProcess(process.hProcess, &mut code);
        let _ = CloseHandle(process.hProcess);
        let _ = CloseHandle(process.hThread);
        let _ = CloseDesktop(made);
        code as i32
    }
}
