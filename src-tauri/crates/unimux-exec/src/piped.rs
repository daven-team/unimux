//! Long-lived piped children for provider CLIs (stream-json, JSON-RPC, ACP, RPC over stdin/stdout): all three stdio piped,
//! no console window, the cleaned environment plus the caller's variables, the whole tree in a Job Object (Windows, created
//! suspended and assigned before its first instruction) or its own process group (macOS), killed with [`ChildHandle`] or
//! when it drops. Stderr is drained into a ring of the last bytes for diagnostics.

use std::collections::{HashMap, VecDeque};
use std::ffi::OsString;
use std::io;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;

use parking_lot::Mutex;
use tokio::io::AsyncReadExt;
use tokio::process::{Child, ChildStdin, ChildStdout};
use tokio::task::JoinHandle;

use crate::{ExecError, Program, clean_process_env, command, program_name};

/// How a piped child starts.
#[derive(Debug, Clone)]
pub struct PipedOptions {
    pub cwd: Option<PathBuf>,
    /// Added on top of [`clean_process_env`].
    pub extra_env: Vec<(OsString, OsString)>,
    /// Removed last, so they win over `extra_env` (case-insensitive on Windows).
    pub unset_env: Vec<OsString>,
    /// The bytes of stderr kept for [`PipedChild::stderr_tail`].
    pub stderr_ring_bytes: usize,
}

impl Default for PipedOptions {
    fn default() -> Self {
        Self {
            cwd: None,
            extra_env: Vec::new(),
            unset_env: vec!["CLAUDECODE".into(), "CLAUDE_CODE_ENTRYPOINT".into()],
            stderr_ring_bytes: 65_536,
        }
    }
}

/// A started provider CLI: its pipes and the handle that owns its tree.
pub struct PipedChild {
    pub stdin: ChildStdin,
    pub stdout: ChildStdout,
    handle: ChildHandle,
}

impl PipedChild {
    pub fn pid(&self) -> u32 {
        self.handle.pid()
    }

    /// The last bytes of stderr (lossy UTF-8); the caller redacts them.
    pub fn stderr_tail(&self) -> String {
        self.handle.stderr_tail()
    }

    /// The exit code; None when the program was ended by a signal.
    pub async fn wait(&mut self) -> io::Result<Option<i32>> {
        self.handle.wait().await
    }

    /// Ends the whole tree (also when the child drops).
    pub fn kill_tree(&mut self) {
        self.handle.kill_tree();
    }

    /// The pipes and the handle apart, for a writer task, a reader task and the owner.
    pub fn split(self) -> (ChildStdin, ChildStdout, ChildHandle) {
        (self.stdin, self.stdout, self.handle)
    }
}

/// What kills the tree of a piped child: on [`ChildHandle::kill_tree`] and on drop.
struct TreeGuard {
    #[cfg(windows)]
    job: crate::job::Job,
    #[cfg(unix)]
    pgid: i32,
    killed: bool,
}

impl TreeGuard {
    fn kill(&mut self) {
        if self.killed {
            return;
        }
        self.killed = true;
        #[cfg(windows)]
        {
            self.job.terminate();
        }
        #[cfg(unix)]
        {
            // SAFETY: a plain syscall on the child's own process group (the leader is not reaped yet or its group is gone).
            unsafe {
                libc::killpg(self.pgid, libc::SIGKILL);
            }
        }
    }
}

impl Drop for TreeGuard {
    fn drop(&mut self) {
        self.kill();
        // Windows: closing the job handle (the Job's own Drop) ends what is left with KILL_ON_JOB_CLOSE.
    }
}

/// The owner of a piped child's process tree.
pub struct ChildHandle {
    // Dropped first: the tree ends before the child's handle goes.
    guard: TreeGuard,
    child: Child,
    pid: u32,
    ring: Arc<Mutex<VecDeque<u8>>>,
    drain: JoinHandle<()>,
}

impl ChildHandle {
    pub fn pid(&self) -> u32 {
        self.pid
    }

    /// The last bytes of stderr (lossy UTF-8, starting at a character boundary); the caller redacts them.
    pub fn stderr_tail(&self) -> String {
        let ring = self.ring.lock();
        let (a, b) = ring.as_slices();
        let mut bytes = Vec::with_capacity(ring.len());
        bytes.extend_from_slice(a);
        bytes.extend_from_slice(b);
        drop(ring);
        // The ring may start inside a multi-byte character: skip its continuation bytes.
        let start = bytes.iter().take(3).take_while(|&&b| b & 0xC0 == 0x80).count();
        String::from_utf8_lossy(&bytes[start..]).into_owned()
    }

    /// The bytes the stderr ring holds in memory.
    pub fn buffered_bytes(&self) -> usize {
        self.ring.lock().capacity()
    }

    /// The exit code; None when the program was ended by a signal.
    pub async fn wait(&mut self) -> io::Result<Option<i32>> {
        let status = self.child.wait().await?;
        Ok(status.code())
    }

    /// Ends the whole tree.
    pub fn kill_tree(&mut self) {
        self.guard.kill();
        let _ = self.child.start_kill();
    }
}

impl Drop for ChildHandle {
    fn drop(&mut self) {
        // The guard kills the tree when it drops after this; the drain ends with the pipe, aborted for certain here.
        self.drain.abort();
    }
}

/// Copies stderr into a ring of the last `cap` bytes until the pipe closes.
fn drain_stderr(mut stderr: tokio::process::ChildStderr, ring: Arc<Mutex<VecDeque<u8>>>, cap: usize) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut buf = vec![0u8; 8 * 1024];
        loop {
            match stderr.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let data = &buf[n - n.min(cap)..n];
                    let mut ring = ring.lock();
                    let over = (ring.len() + data.len()).saturating_sub(cap);
                    // `data` is at most `cap` bytes, so `over` never exceeds what the ring holds.
                    ring.drain(..over);
                    ring.extend(data);
                }
            }
        }
    })
}

/// The environment of a piped child: the cleaned process environment, then `extra_env`, then without `unset_env`.
fn child_env(options: &PipedOptions) -> HashMap<OsString, OsString> {
    let same = |a: &OsString, b: &OsString| {
        if cfg!(windows) { a.to_string_lossy().eq_ignore_ascii_case(&b.to_string_lossy()) } else { a == b }
    };
    let mut env = clean_process_env();
    for (k, v) in &options.extra_env {
        env.retain(|key, _| !same(key, k));
        env.insert(k.clone(), v.clone());
    }
    env.retain(|key, _| !options.unset_env.iter().any(|u| same(key, u)));
    env
}

/// Starts `program` as a long-lived piped child. Must be called inside a tokio runtime (stderr is drained by a task).
pub fn spawn_piped(program: &Program, options: &PipedOptions) -> Result<PipedChild, ExecError> {
    let spawn_error = |source: io::Error| ExecError::Spawn { program: program_name(program), source };
    let mut cmd = command(program);
    cmd.env_clear();
    cmd.envs(child_env(options));
    if let Some(cwd) = &options.cwd {
        cmd.current_dir(cwd);
    }
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());

    #[cfg(windows)]
    let (mut child, guard) = {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(crate::CREATE_NO_WINDOW | crate::CREATE_SUSPENDED);
        let job = crate::job::Job::new_kill_on_close().map_err(ExecError::Io)?;
        let mut child = tokio::process::Command::from(cmd).spawn().map_err(spawn_error)?;
        let assigned = match child.raw_handle() {
            Some(handle) => job.assign_raw(handle),
            None => Err(io::Error::other("the child has no process handle")),
        };
        if let Err(e) = assigned {
            let _ = child.start_kill();
            return Err(ExecError::Io(e));
        }
        if let Some(pid) = child.id() {
            crate::job::resume_process(pid);
        }
        (child, TreeGuard { job, killed: false })
    };
    #[cfg(unix)]
    let (mut child, guard) = {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
        let child = tokio::process::Command::from(cmd).spawn().map_err(spawn_error)?;
        let pgid = child.id().map(|p| p as i32).unwrap_or(0);
        (child, TreeGuard { pgid, killed: pgid <= 0 })
    };

    let pid = child.id().unwrap_or(0);
    let (Some(stdin), Some(stdout), Some(stderr)) = (child.stdin.take(), child.stdout.take(), child.stderr.take()) else {
        // Dropping the guard ends the tree.
        drop(guard);
        return Err(ExecError::Io(io::Error::other("a pipe of the child is missing")));
    };
    let ring = Arc::new(Mutex::new(VecDeque::with_capacity(options.stderr_ring_bytes.min(64 * 1024))));
    let drain = drain_stderr(stderr, ring.clone(), options.stderr_ring_bytes);
    Ok(PipedChild { stdin, stdout, handle: ChildHandle { guard, child, pid, ring, drain } })
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    use super::*;

    fn shell(script: &str) -> Program {
        if cfg!(windows) {
            Program::Raw { program: "cmd.exe".into(), raw: format!("/d /s /c \"{script}\"") }
        } else {
            Program::Args { program: "/bin/sh".into(), args: vec!["-c".into(), script.into()] }
        }
    }

    #[tokio::test]
    async fn roundtrip_after_stdin_closed() {
        let prog = if cfg!(windows) { shell("findstr x") } else { shell("cat") };
        let mut child = spawn_piped(&prog, &PipedOptions::default()).unwrap();
        child.stdin.write_all(b"xyz\n").await.unwrap();
        let (stdin, mut stdout, mut handle) = child.split();
        drop(stdin);
        let mut out = String::new();
        stdout.read_to_string(&mut out).await.unwrap();
        assert_eq!(out.trim(), "xyz");
        assert_eq!(handle.wait().await.unwrap(), Some(0));
    }

    #[tokio::test]
    async fn unset_env_wins_over_extra_env() {
        let prog =
            if cfg!(windows) { shell("echo %UNIMUX_T%-%CLAUDECODE%") } else { shell("echo \"$UNIMUX_T-${CLAUDECODE:-unset}\"") };
        let opts = PipedOptions {
            extra_env: vec![("UNIMUX_T".into(), "1".into()), ("CLAUDECODE".into(), "1".into())],
            ..PipedOptions::default()
        };
        let mut child = spawn_piped(&prog, &opts).unwrap();
        let mut out = String::new();
        child.stdout.read_to_string(&mut out).await.unwrap();
        assert_eq!(out.trim(), if cfg!(windows) { "1-%CLAUDECODE%" } else { "1-unset" });
    }

    #[tokio::test]
    async fn stderr_ring_keeps_the_last_64_kib() {
        let line = "0123456789012345678901234567890123456789012345678";
        let script = if cfg!(windows) {
            format!("(for /l %i in (1,1,2000) do @echo {line} 1>&2) & echo END 1>&2")
        } else {
            format!("i=0; while [ $i -lt 2000 ]; do echo {line} >&2; i=$((i+1)); done; echo END >&2")
        };
        let mut child = spawn_piped(&shell(&script), &PipedOptions::default()).unwrap();
        child.wait().await.unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        let tail = child.stderr_tail();
        assert!(tail.len() <= 65_536, "{}", tail.len());
        assert!(tail.trim_end().ends_with("END"));
    }

    #[tokio::test]
    async fn kill_tree_and_drop_end_the_process() {
        let sleeper = if cfg!(windows) { shell("ping -n 30 127.0.0.1 >nul") } else { shell("sleep 30") };
        let mut a = spawn_piped(&sleeper, &PipedOptions::default()).unwrap();
        a.kill_tree();
        assert!(tokio::time::timeout(Duration::from_secs(5), a.wait()).await.is_ok());
        let b = spawn_piped(&sleeper, &PipedOptions::default()).unwrap();
        let pid = b.pid();
        drop(b);
        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        while crate::process_alive(pid) && std::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(!crate::process_alive(pid));
    }
}
