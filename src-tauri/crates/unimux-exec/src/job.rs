//! Windows Job Objects: one per started tree, `KILL_ON_JOB_CLOSE`, so closing the handle (or `terminate`) ends the program
//! and everything it started. The program is created suspended and assigned before its first instruction runs, so no
//! grandchild can escape the job; then its threads are resumed.

use std::io;
use std::process::Child;

use windows::Win32::Foundation::{CloseHandle, HANDLE, NTSTATUS};
use windows::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JobObjectExtendedLimitInformation, SetInformationJobObject, TerminateJobObject,
};

pub struct Job(HANDLE);

// SAFETY: a job handle may be used from any thread.
unsafe impl Send for Job {}
unsafe impl Sync for Job {}

impl Job {
    pub fn new_kill_on_close() -> io::Result<Self> {
        // SAFETY: plain Win32 calls with owned handles.
        unsafe {
            let handle = CreateJobObjectW(None, None).map_err(io::Error::other)?;
            let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const core::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
            .map_err(io::Error::other)?;
            Ok(Job(handle))
        }
    }

    pub fn assign(&self, child: &Child) -> io::Result<()> {
        use std::os::windows::io::AsRawHandle;
        // SAFETY: the child's process handle is valid while `child` lives.
        unsafe { AssignProcessToJobObject(self.0, HANDLE(child.as_raw_handle())).map_err(io::Error::other) }
    }

    /// [`Job::assign`] for a process handle of another child type (tokio's `Child::raw_handle`).
    pub fn assign_raw(&self, handle: std::os::windows::io::RawHandle) -> io::Result<()> {
        // SAFETY: the caller passes the handle of a child it still owns.
        unsafe { AssignProcessToJobObject(self.0, HANDLE(handle)).map_err(io::Error::other) }
    }

    /// Ends every process of the job.
    pub fn terminate(&self) {
        // SAFETY: a valid job handle.
        unsafe {
            let _ = TerminateJobObject(self.0, 1);
        }
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        // SAFETY: closing our own handle; KILL_ON_JOB_CLOSE ends what is left.
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

// The windows crate has no entry for it.
#[link(name = "ntdll")]
unsafe extern "system" {
    fn NtResumeProcess(process: HANDLE) -> NTSTATUS;
}

/// Resumes a process created suspended. By its handle: a look for its threads goes through every thread of the system, one look
/// at a time in all programs, and on a busy computer that took seconds for each git command.
pub fn resume_process(process: std::os::windows::io::RawHandle) -> io::Result<()> {
    // SAFETY: the caller passes the handle of a child it still owns.
    unsafe { NtResumeProcess(HANDLE(process)).ok().map_err(io::Error::other) }
}

#[cfg(test)]
mod tests {
    use std::os::windows::{io::AsRawHandle, process::CommandExt};
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    use windows::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, TH32CS_SNAPTHREAD};

    use super::*;

    #[test]
    fn a_program_is_resumed_without_a_look_at_every_thread_of_the_system() {
        let quickest = |act: &dyn Fn() -> Duration| (0..5).map(|_| act()).min().unwrap();
        let a_look = quickest(&|| {
            let start = Instant::now();
            // SAFETY: a snapshot of our own, closed here.
            unsafe {
                let look = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0).unwrap();
                let took = start.elapsed();
                let _ = CloseHandle(look);
                took
            }
        });
        let resuming = quickest(&|| {
            let mut child = Command::new("cmd.exe")
                .args(["/d", "/c", "exit 7"])
                .stdin(Stdio::null())
                .creation_flags(crate::CREATE_NO_WINDOW | crate::CREATE_SUSPENDED)
                .spawn()
                .unwrap();
            let start = Instant::now();
            resume_process(child.as_raw_handle()).unwrap();
            let took = start.elapsed();
            assert_eq!(child.wait().unwrap().code(), Some(7), "it runs");
            took
        });
        assert!(resuming < a_look, "{resuming:?}, a look at the threads {a_look:?}");
        assert!(resume_process(std::ptr::null_mut()).is_err());
    }
}
