//! Starts one run on a desktop of its own and ends all of it.

use std::path::Path;
use std::time::Duration;

use windows::Win32::Foundation::{CloseHandle, GENERIC_ALL, POINT, WAIT_OBJECT_0};
use windows::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JobObjectExtendedLimitInformation, SetInformationJobObject,
};
use windows::Win32::System::StationsAndDesktops::{CloseDesktop, CreateDesktopW, DESKTOP_CONTROL_FLAGS};
use windows::Win32::System::Threading::{
    CREATE_NO_WINDOW, CREATE_SUSPENDED, CreateProcessW, GetExitCodeProcess, PROCESS_INFORMATION, ResumeThread, STARTUPINFOW,
    WaitForSingleObject,
};
use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;
use windows::core::{HSTRING, PCWSTR, PWSTR};

/// The longest run: a scenario ends by itself well before.
const LIMIT: Duration = Duration::from_secs(70);

pub fn run(scenario: &str, out: &Path) -> i32 {
    std::fs::create_dir_all(out).expect("the folder for the results");
    let out = std::path::absolute(out).expect("the folder for the results");
    let me = std::env::current_exe().expect("own path");
    let name = HSTRING::from(format!("desk-trial-{}", std::process::id()));
    let before = (crate::win::foreground(), cursor());
    let (code, child) = unsafe {
        let desktop = CreateDesktopW(&name, PCWSTR::null(), None, DESKTOP_CONTROL_FLAGS(0), GENERIC_ALL.0, None)
            .expect("a desktop of its own");
        let job = CreateJobObjectW(None, PCWSTR::null()).expect("job");
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )
        .expect("job limit");

        let mut place: Vec<u16> = format!("WinSta0\\{name}\0").encode_utf16().collect();
        let start = STARTUPINFOW {
            cb: size_of::<STARTUPINFOW>() as u32,
            lpDesktop: if crate::scenarios::far() { PWSTR::null() } else { PWSTR(place.as_mut_ptr()) },
            ..Default::default()
        };
        let mut line: Vec<u16> = format!("\"{}\" host {scenario} \"{}\"\0", me.display(), out.display()).encode_utf16().collect();
        let mut child = PROCESS_INFORMATION::default();
        CreateProcessW(
            PCWSTR::null(),
            Some(PWSTR(line.as_mut_ptr())),
            None,
            None,
            false,
            CREATE_NO_WINDOW | CREATE_SUSPENDED,
            None,
            PCWSTR::null(),
            &start,
            &mut child,
        )
        .expect("start");
        AssignProcessToJobObject(job, child.hProcess).expect("into the job");
        ResumeThread(child.hThread);
        let ended = WaitForSingleObject(child.hProcess, LIMIT.as_millis() as u32) == WAIT_OBJECT_0;
        let mut code = 1;
        if ended {
            let _ = GetExitCodeProcess(child.hProcess, &mut code);
        } else {
            eprintln!("{scenario}: not ready after {} s, ended", LIMIT.as_secs());
        }
        let _ = CloseHandle(child.hThread);
        let _ = CloseHandle(child.hProcess);
        // Ends the browser processes that are still there.
        let _ = CloseHandle(job);
        let _ = CloseDesktop(desktop);
        (code as i32, child.dwProcessId)
    };
    println!(
        "{scenario}: code {code}; front window here before {} after {}; pointer {:?} {:?}",
        before.0,
        crate::win::foreground(),
        before.1,
        cursor()
    );
    for _ in 0..20 {
        if std::fs::remove_dir_all(out.join(format!("webview2-{child}"))).is_ok() {
            break;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    code
}

fn cursor() -> (i32, i32) {
    let mut p = POINT::default();
    let _ = unsafe { GetCursorPos(&mut p) };
    (p.x, p.y)
}
