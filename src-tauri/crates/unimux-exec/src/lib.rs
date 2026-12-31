//! Every child process of unimux goes through this crate (PLAN F14, ARCHITECTURE "Process tree rules"):
//!
//! - no console window (CREATE_NO_WINDOW), stdio always piped or null, never inherited and never mixed;
//! - the whole tree in a Job Object (Windows, kill-on-close, started suspended so no grandchild escapes before assignment) or
//!   its own process group (macOS), so a timeout or a quit kills everything the program started;
//! - [`clean_env`]: the variables of a parent agent session never leak into children (src/shared/env.ts);
//! - output caps (256 KiB per stream by default, like execFile's maxBuffer) and timeouts;
//! - raw Windows command lines (`cmd /d /s /c "..."` verbatim) for the CLI probes;
//! - [`spawn_detached`] for editors and the update window: breakaway from the job, so they outlive the app;
//! - [`spawn_piped`] for long-lived provider CLIs talking over stdin/stdout, read line by line with [`LineReader`].
//!
//! The calls are blocking; async callers use [`run_async`] (tokio `spawn_blocking`), so a slow CreateProcess (a 300 MB
//! codex.exe takes about 0.8 s to map) never blocks the event loop.

use std::collections::HashMap;
use std::ffi::OsString;
use std::io::{self, Read, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, mpsc};
use std::thread;
use std::time::{Duration, Instant};

use parking_lot::Mutex;

#[cfg(windows)]
mod job;
mod lines;
mod piped;

pub use lines::{LineReader, MAX_LINE};
pub use piped::{ChildHandle, PipedChild, PipedOptions, spawn_piped};

/// Output kept per stream by default (EXEC_MAX_BUFFER of offMainExec.ts).
pub const DEFAULT_MAX_OUTPUT: usize = 256 * 1024;

/// The output of a program that ended is waited for this long. What it started outside its own tree (a daemon with a session of
/// its own) can keep the pipes open for as long as it runs.
const PIPE_WAIT: Duration = Duration::from_secs(2);

/// `SESSION_ENV` of src/shared/env.ts: variables describing the session that launched us (a parent Claude Code). Leaking them
/// makes child `claude` instances think they are sub-sessions.
pub fn is_session_var(name: &str) -> bool {
    let n = name.to_ascii_uppercase();
    const EXACT: [&str; 11] = [
        "CLAUDECODE",
        "CLAUDE_PID",
        "CLAUDE_EFFORT",
        "AI_AGENT",
        "UNIMUX_MCP_TOKEN",
        "AJZ_MCP_TOKEN",
        "MC_CELL_ID",
        "CLAUDE_CODE_CHILD_SESSION",
        "CLAUDE_CODE_ENTRYPOINT",
        "CLAUDE_CODE_EXECPATH",
        "ELECTRON_RUN_AS_NODE",
    ];
    EXACT.contains(&n.as_str())
        || n == "ELECTRON_RENDERER_URL"
        || n.starts_with("CLAUDE_CODE_MESSAGING_")
        || n.starts_with("CLAUDE_CODE_SESSION_")
}

/// `cleanEnv(env)`: the environment without the session variables.
pub fn clean_env<I, K, V>(env: I) -> HashMap<OsString, OsString>
where
    I: IntoIterator<Item = (K, V)>,
    K: Into<OsString>,
    V: Into<OsString>,
{
    env.into_iter()
        .map(|(k, v)| (k.into(), v.into()))
        .filter(|(k, _): &(OsString, OsString)| !is_session_var(&k.to_string_lossy()))
        .collect()
}

/// The current process environment, cleaned.
pub fn clean_process_env() -> HashMap<OsString, OsString> {
    clean_env(std::env::vars_os())
}

/// What to run.
#[derive(Debug, Clone)]
pub enum Program {
    /// A program with an argv array (never through a shell).
    Args { program: PathBuf, args: Vec<OsString> },
    /// Windows only: the command line after the program name exactly as given (`cmd /d /s /c "..."` probes).
    Raw { program: PathBuf, raw: String },
}

#[derive(Debug, Clone)]
pub struct ExecOptions {
    /// The full environment of the child; None = the cleaned environment of this process.
    pub env: Option<HashMap<OsString, OsString>>,
    pub cwd: Option<PathBuf>,
    pub timeout: Duration,
    pub max_output: usize,
    /// End the tree when a stream goes over `max_output` (execFile's maxBuffer). False: the excess is drained and dropped and
    /// the program runs to its end (a git write must never be stopped half way, PLAN G1).
    pub stop_at_cap: bool,
    /// Keep the last bytes of stderr, at most this many, and let it neither stop the program nor count as `truncated`. None:
    /// stderr has the same cap as stdout.
    pub stderr_tail: Option<usize>,
    pub stdin: Option<Vec<u8>>,
    /// [`kill_running`] ends the tree. Only for a program that may be stopped half way (a git write may not).
    pub ends_with_app: bool,
}

impl Default for ExecOptions {
    fn default() -> Self {
        Self {
            env: None,
            cwd: None,
            timeout: Duration::from_secs(10),
            max_output: DEFAULT_MAX_OUTPUT,
            stop_at_cap: true,
            stderr_tail: None,
            stdin: None,
            ends_with_app: false,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ExecOutput {
    /// The exit code; None when the program was killed (timeout) or ended by a signal.
    pub code: Option<i32>,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub timed_out: bool,
    /// A stream went over `max_output` (execFile fails then; callers decide).
    pub truncated: bool,
}

impl ExecOutput {
    /// Exited with 0 in time and within the caps (execFile's success).
    pub fn ok(&self) -> bool {
        self.code == Some(0) && !self.timed_out && !self.truncated
    }
}

#[derive(Debug, thiserror::Error)]
pub enum ExecError {
    #[error("could not start {program}: {source}")]
    Spawn { program: String, source: io::Error },
    #[error("{0}")]
    Io(#[from] io::Error),
}

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(windows)]
const CREATE_SUSPENDED: u32 = 0x0000_0004;
#[cfg(windows)]
const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
#[cfg(windows)]
const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;

/// A program that shows no console window, also when this process has no console: what the tests start their programs with
/// (`test/rust-program-starts.test.ts`). The app itself uses [`run`], [`piped`] or [`spawn_detached`].
pub fn quiet(program: impl AsRef<std::ffi::OsStr>) -> Command {
    #[cfg_attr(not(windows), allow(unused_mut))]
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

fn command(program: &Program) -> Command {
    match program {
        Program::Args { program, args } => {
            let mut c = Command::new(program);
            c.args(args);
            c
        }
        Program::Raw { program, raw } => {
            let mut c = Command::new(program);
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                c.raw_arg(raw);
            }
            #[cfg(not(windows))]
            {
                c.args(raw.split_whitespace());
            }
            c
        }
    }
}

fn program_name(program: &Program) -> String {
    match program {
        Program::Args { program, .. } | Program::Raw { program, .. } => program.display().to_string(),
    }
}

/// A started tree: the child and what kills its whole tree.
struct Tree {
    child: Child,
    #[cfg(windows)]
    job: job::Job,
}

impl Tree {
    fn kill(&mut self) {
        #[cfg(windows)]
        {
            self.job.terminate();
        }
        #[cfg(unix)]
        {
            let pid = self.child.id() as i32;
            // SAFETY: plain syscalls on our own process group.
            unsafe {
                libc::killpg(pid, libc::SIGTERM);
            }
            thread::sleep(Duration::from_millis(50));
            unsafe {
                libc::killpg(pid, libc::SIGKILL);
            }
        }
        let _ = self.child.kill();
    }
}

fn spawn_tree(program: &Program, options: &ExecOptions) -> Result<Tree, ExecError> {
    let mut cmd = command(program);
    cmd.env_clear();
    match &options.env {
        Some(env) => {
            cmd.envs(env);
        }
        None => {
            cmd.envs(clean_process_env());
        }
    }
    if let Some(cwd) = &options.cwd {
        cmd.current_dir(cwd);
    }
    cmd.stdin(if options.stdin.is_some() { Stdio::piped() } else { Stdio::null() });
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::{io::AsRawHandle, process::CommandExt};
        cmd.creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED);
        let job = job::Job::new_kill_on_close().map_err(ExecError::Io)?;
        let child = cmd.spawn().map_err(|source| ExecError::Spawn { program: program_name(program), source })?;
        let mut tree = Tree { child, job };
        if let Err(e) = tree.job.assign(&tree.child).and_then(|()| job::resume_process(tree.child.as_raw_handle())) {
            let _ = tree.child.kill();
            return Err(ExecError::Io(e));
        }
        Ok(tree)
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
        let child = cmd.spawn().map_err(|source| ExecError::Spawn { program: program_name(program), source })?;
        Ok(Tree { child })
    }
}

/// The process groups of the runs with `ends_with_app` whose leader is not reaped yet, so their ids are not used again.
#[cfg(unix)]
static ENDED_WITH_APP: Mutex<Vec<i32>> = Mutex::new(Vec::new());

/// Ends the programs of the runs with `ends_with_app` that still run: the app quits, and nobody is left to stop them at their
/// timeout. Windows does it by itself, their jobs close with the app.
pub fn kill_running() {
    #[cfg(unix)]
    for group in std::mem::take(&mut *ENDED_WITH_APP.lock()) {
        // SAFETY: a plain syscall on a process group of our own.
        unsafe {
            libc::killpg(group, libc::SIGKILL);
        }
    }
}

/// The child of a run, listed for [`kill_running`] until it is reaped.
struct Listed {
    #[cfg(unix)]
    group: Option<i32>,
}

impl Listed {
    #[cfg_attr(windows, allow(unused_variables))]
    fn new(tree: &Tree, options: &ExecOptions) -> Listed {
        #[cfg(unix)]
        {
            let group = options.ends_with_app.then(|| tree.child.id() as i32);
            ENDED_WITH_APP.lock().extend(group);
            Listed { group }
        }
        #[cfg(windows)]
        Listed {}
    }

    /// `reap` may reap the child; its group leaves the list under the same lock then.
    fn reap<T>(&mut self, reap: impl FnOnce() -> io::Result<Option<T>>) -> io::Result<Option<T>> {
        #[cfg(unix)]
        if let Some(group) = self.group {
            let mut groups = ENDED_WITH_APP.lock();
            let reaped = reap()?;
            if reaped.is_some() {
                groups.retain(|other| *other != group);
                self.group = None;
            }
            return Ok(reaped);
        }
        reap()
    }
}

#[cfg(unix)]
impl Drop for Listed {
    fn drop(&mut self) {
        if let Some(group) = self.group {
            ENDED_WITH_APP.lock().retain(|other| *other != group);
        }
    }
}

/// A stream of the child, read on a thread of its own until it closes.
struct Reader {
    out: Arc<Mutex<Vec<u8>>>,
    /// Closes when the thread ends.
    ended: mpsc::Receiver<()>,
}

impl Reader {
    /// `keep` takes each chunk into the output.
    fn new(mut r: impl Read + Send + 'static, mut keep: impl FnMut(&mut Vec<u8>, &[u8]) + Send + 'static) -> Reader {
        let out = Arc::<Mutex<Vec<u8>>>::default();
        let (end, ended) = mpsc::channel();
        let into = out.clone();
        thread::spawn(move || {
            let _end: mpsc::Sender<()> = end;
            let mut buf = [0u8; 16 * 1024];
            while let Ok(n @ 1..) = r.read(&mut buf) {
                keep(&mut into.lock(), &buf[..n]);
            }
        });
        Reader { out, ended }
    }

    /// The output once the stream closed, at `deadline` at the latest: what came until then. A thread that is still blocked
    /// ends with the program that holds the stream.
    fn finish(self, deadline: Instant) -> Vec<u8> {
        let _ = self.ended.recv_timeout(deadline.saturating_duration_since(Instant::now()));
        std::mem::take(&mut *self.out.lock())
    }
}

fn read_capped(r: impl Read + Send + 'static, cap: usize, over: Arc<AtomicBool>) -> Reader {
    Reader::new(r, move |out, chunk| {
        let room = cap.saturating_sub(out.len());
        out.extend_from_slice(&chunk[..chunk.len().min(room)]);
        if chunk.len() > room {
            // It keeps draining so the child never blocks on a full pipe; with stop_at_cap the waiter ends the tree.
            over.store(true, Ordering::Relaxed);
        }
    })
}

fn read_tail(r: impl Read + Send + 'static, keep: usize) -> Reader {
    Reader::new(r, move |out, chunk| {
        out.extend_from_slice(chunk);
        out.drain(..out.len().saturating_sub(keep));
    })
}

/// Runs a program to its end (or its timeout, or its output cap with `stop_at_cap`, which kill the whole tree). Blocking.
pub fn run(program: &Program, options: &ExecOptions) -> Result<ExecOutput, ExecError> {
    let mut tree = spawn_tree(program, options)?;
    let mut listed = Listed::new(&tree, options);
    if let Some(input) = &options.stdin
        && let Some(mut stdin) = tree.child.stdin.take()
    {
        let input = input.clone();
        thread::spawn(move || {
            let _ = stdin.write_all(&input);
        });
    }
    let over = Arc::new(AtomicBool::new(false));
    let out = read_capped(tree.child.stdout.take().expect("piped stdout"), options.max_output, over.clone());
    let stderr = tree.child.stderr.take().expect("piped stderr");
    let err = match options.stderr_tail {
        Some(keep) => read_tail(stderr, keep),
        None => read_capped(stderr, options.max_output, over.clone()),
    };
    let start = Instant::now();
    let mut timed_out = false;
    let status = loop {
        if let Some(status) = listed.reap(|| tree.child.try_wait())? {
            break Some(status);
        }
        if options.stop_at_cap && over.load(Ordering::Relaxed) {
            tree.kill();
            break listed.reap(|| tree.child.wait().map(Some)).ok().flatten();
        }
        if start.elapsed() >= options.timeout {
            timed_out = true;
            tree.kill();
            let _ = listed.reap(|| tree.child.wait().map(Some));
            break None;
        }
        thread::sleep(Duration::from_millis(5));
    };
    // The tree may still hold the pipes (a grandchild): end it so the readers finish.
    tree.kill();
    let deadline = Instant::now() + PIPE_WAIT;
    let (stdout, stderr) = (out.finish(deadline), err.finish(deadline));
    Ok(ExecOutput {
        code: if timed_out { None } else { status.and_then(|s| s.code()) },
        stdout,
        stderr,
        timed_out,
        truncated: over.load(Ordering::Relaxed),
    })
}

/// [`run`] on tokio's blocking pool.
pub async fn run_async(program: Program, options: ExecOptions) -> Result<ExecOutput, ExecError> {
    tokio::task::spawn_blocking(move || run(&program, &options)).await.map_err(|e| ExecError::Io(io::Error::other(e)))?
}

/// Starts a program that must outlive unimux (an editor, `open -a`, the update window): out of the app's job, no console window,
/// stdio null, never waited for. Returns its pid.
pub fn spawn_detached(
    program: &Program,
    env: Option<HashMap<OsString, OsString>>,
    cwd: Option<PathBuf>,
) -> Result<u32, ExecError> {
    spawn_detached_child(program, env, cwd).map(|child| child.id())
}

/// [`spawn_detached`] that keeps the [`Child`], for a caller that waits for the exit code (the update window runs the
/// installer this way: if the window dies, the installer still finishes). Dropping the Child neither kills nor waits.
pub fn spawn_detached_child(
    program: &Program,
    env: Option<HashMap<OsString, OsString>>,
    cwd: Option<PathBuf>,
) -> Result<Child, ExecError> {
    let make = || {
        let mut cmd = command(program);
        cmd.env_clear();
        cmd.envs(env.clone().unwrap_or_else(clean_process_env));
        if let Some(cwd) = &cwd {
            cmd.current_dir(cwd);
        }
        cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        cmd
    };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // Not DETACHED_PROCESS, which switches CREATE_NO_WINDOW off: without any console, each console program that the started one
        // starts (the `.cmd` of an editor does) opens a window of its own.
        let base = CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW;
        let mut cmd = make();
        cmd.creation_flags(base | CREATE_BREAKAWAY_FROM_JOB);
        match cmd.spawn() {
            Ok(child) => Ok(child),
            // A job that forbids breakaway (some CI runners, terminals): start it inside, the best that is possible.
            Err(_) => {
                let mut cmd = make();
                cmd.creation_flags(base);
                cmd.spawn().map_err(|source| ExecError::Spawn { program: program_name(program), source })
            }
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        let mut cmd = make();
        // A session of its own: no signal of the app's group reaches it.
        unsafe {
            cmd.pre_exec(|| {
                libc::setsid();
                Ok(())
            });
        }
        cmd.spawn().map_err(|source| ExecError::Spawn { program: program_name(program), source })
    }
}

/// Whether the process `pid` still runs (`process.kill(pid, 0)` of updatesplash: a process we may not query counts as alive).
pub fn process_alive(pid: u32) -> bool {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::{CloseHandle, ERROR_ACCESS_DENIED, STILL_ACTIVE};
        use windows::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
        // SAFETY: a query-only handle that is closed again.
        unsafe {
            match OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
                Ok(handle) => {
                    let mut code = 0u32;
                    let alive = GetExitCodeProcess(handle, &mut code).is_ok() && code == STILL_ACTIVE.0 as u32;
                    let _ = CloseHandle(handle);
                    alive
                }
                Err(e) => e.code() == ERROR_ACCESS_DENIED.to_hresult(),
            }
        }
    }
    #[cfg(unix)]
    {
        // SAFETY: signal 0 only checks the pid.
        let r = unsafe { libc::kill(pid as i32, 0) };
        r == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shell(script: &str) -> Program {
        if cfg!(windows) {
            Program::Raw { program: "cmd.exe".into(), raw: format!("/d /s /c \"{script}\"") }
        } else {
            Program::Args { program: "/bin/sh".into(), args: vec!["-c".into(), script.into()] }
        }
    }

    #[test]
    fn session_variables_are_dropped() {
        let env = clean_env([
            ("PATH", "/bin"),
            ("CLAUDECODE", "1"),
            ("claude_code_session_id", "x"),
            ("CLAUDE_CODE_MESSAGING_SOCKET", "y"),
            ("CLAUDE_CODE_ENTRYPOINT", "cli"),
            ("CLAUDE_CODE_USE_BEDROCK", "1"),
            ("UNIMUX_MCP_TOKEN", "t"),
            ("MC_CELL_ID", "c"),
            ("ELECTRON_RUN_AS_NODE", "1"),
            ("HOME", "/h"),
        ]);
        let mut keys: Vec<String> = env.keys().map(|k| k.to_string_lossy().into_owned()).collect();
        keys.sort();
        assert_eq!(keys, vec!["CLAUDE_CODE_USE_BEDROCK", "HOME", "PATH"]);
    }

    #[test]
    fn runs_and_captures() {
        let out = run(&shell("echo hello"), &ExecOptions::default()).unwrap();
        assert!(out.ok(), "{out:?}");
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "hello");
    }

    #[test]
    fn passes_stdin_and_env() {
        let mut env = clean_process_env();
        env.insert("UNIMUX_TEST_VAR".into(), "abc".into());
        let script = if cfg!(windows) { "echo %UNIMUX_TEST_VAR%" } else { "echo $UNIMUX_TEST_VAR" };
        let out = run(&shell(script), &ExecOptions { env: Some(env), ..Default::default() }).unwrap();
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "abc");
        let cat = if cfg!(windows) { shell("findstr x") } else { shell("cat") };
        let out = run(&cat, &ExecOptions { stdin: Some(b"x1\n".to_vec()), ..Default::default() }).unwrap();
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "x1");
    }

    #[test]
    fn a_timed_out_tree_is_killed() {
        // The shell starts a grandchild that would run for 30 s; the timeout ends both.
        let script = if cfg!(windows) { "ping -n 30 127.0.0.1 >nul" } else { "sleep 30" };
        let start = Instant::now();
        let out = run(&shell(script), &ExecOptions { timeout: Duration::from_millis(500), ..Default::default() }).unwrap();
        assert!(out.timed_out);
        assert_eq!(out.code, None);
        assert!(start.elapsed() < Duration::from_secs(10), "{:?}", start.elapsed());
    }

    #[test]
    fn output_over_the_cap_is_truncated_and_the_tree_ends() {
        let script = if cfg!(windows) {
            "for /L %i in (1,1,100000) do @echo 0123456789012345678901234567890123456789"
        } else {
            "yes 0123456789012345678901234567890123456789"
        };
        let out =
            run(&shell(script), &ExecOptions { timeout: Duration::from_secs(60), max_output: 32 * 1024, ..Default::default() })
                .unwrap();
        assert!(out.truncated);
        assert_eq!(out.stdout.len(), 32 * 1024);
        assert!(!out.ok());
    }

    #[test]
    fn output_over_the_cap_is_dropped_without_stopping_when_asked() {
        let script = if cfg!(windows) {
            "(for /L %i in (1,1,200) do @echo 0123456789012345678901234567890123456789) & exit 7"
        } else {
            "i=0; while [ $i -lt 200 ]; do echo 0123456789012345678901234567890123456789; i=$((i+1)); done; exit 7"
        };
        let out = run(
            &shell(script),
            &ExecOptions { timeout: Duration::from_secs(30), max_output: 1024, stop_at_cap: false, ..Default::default() },
        )
        .unwrap();
        assert!(out.truncated);
        assert_eq!(out.stdout.len(), 1024);
        // ran to its end: the exit code is the program's own
        assert_eq!(out.code, Some(7));
    }

    /// A stream that stays open: a program outside the tree holds it.
    #[test]
    fn a_stream_that_stays_open_is_not_waited_for() {
        struct Held(Option<&'static [u8]>, mpsc::Receiver<()>);
        impl Read for Held {
            fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
                match self.0.take() {
                    Some(text) => {
                        buf[..text.len()].copy_from_slice(text);
                        Ok(text.len())
                    }
                    None => {
                        let _ = self.1.recv();
                        Ok(0)
                    }
                }
            }
        }
        let start = Instant::now();
        let mut holders = Vec::new();
        let mut held = || {
            let (holder, closed) = mpsc::channel();
            holders.push(holder);
            Held(Some(b"said"), closed)
        };
        let over = Arc::new(AtomicBool::new(false));
        let readers = [read_capped(held(), 100, over.clone()), read_tail(held(), 2)];
        let deadline = Instant::now() + Duration::from_millis(500);
        let read = readers.map(|reader| reader.finish(deadline));
        assert_eq!(read, [b"said".to_vec(), b"id".to_vec()]);
        assert!(start.elapsed() < Duration::from_secs(20), "{:?}", start.elapsed());
        assert!(!over.load(Ordering::Relaxed));
    }

    /// Starts a helper in a session of its own that prints its pid and holds stdout, then goes on with `then`.
    #[cfg(unix)]
    fn with_a_helper(then: &str) -> Program {
        let helper = r#"if (fork == 0) { setsid(); $| = 1; print "$$\n"; sleep 30 }"#;
        shell(&format!("perl -MPOSIX -e '{helper}'; sleep 0.5; {then}"))
    }

    #[cfg(unix)]
    #[test]
    fn a_helper_with_its_own_session_does_not_hold_the_run() {
        for (then, timeout, code) in [("exit 3", 20, Some(3)), ("sleep 30", 2, None)] {
            let start = Instant::now();
            let options = ExecOptions { timeout: Duration::from_secs(timeout), ..Default::default() };
            let out = run(&with_a_helper(then), &options).unwrap();
            assert!(start.elapsed() < Duration::from_secs(15), "{:?}", start.elapsed());
            assert_eq!((out.code, out.timed_out), (code, code.is_none()));
            let helper: i32 = String::from_utf8_lossy(&out.stdout).trim().parse().unwrap();
            // SAFETY: the helper of this test, which nothing else ends.
            assert_eq!(unsafe { libc::kill(helper, libc::SIGKILL) }, 0, "the helper is gone");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_quit_ends_only_the_runs_that_may_be_stopped() {
        let start = |ends_with_app, seconds| {
            thread::spawn(move || {
                let options = ExecOptions { ends_with_app, timeout: Duration::from_secs(60), ..Default::default() };
                run(&shell(&format!("sleep {seconds} & wait; echo end")), &options).unwrap()
            })
        };
        let (script, write) = (start(true, 30), start(false, 3));
        let began = Instant::now();
        while ENDED_WITH_APP.lock().is_empty() {
            assert!(began.elapsed() < Duration::from_secs(20));
            thread::sleep(Duration::from_millis(20));
        }
        kill_running();
        let script = script.join().unwrap();
        assert!(began.elapsed() < Duration::from_secs(25));
        assert_eq!((script.code, script.timed_out), (None, false));
        assert_eq!(write.join().unwrap().stdout, b"end\n");
        assert!(ENDED_WITH_APP.lock().is_empty());
    }

    #[test]
    fn a_missing_program_is_a_spawn_error() {
        let p = Program::Args { program: "definitely-not-a-program-unimux".into(), args: vec![] };
        assert!(matches!(run(&p, &ExecOptions::default()), Err(ExecError::Spawn { .. })));
    }

    /// Not a test of its own: writes into the file `UNIMUX_TEST_CONSOLE` whether this process has a console.
    #[cfg(windows)]
    #[test]
    #[ignore = "started by a_detached_program_has_a_console_for_what_it_starts"]
    fn tells_whether_it_has_a_console() {
        let Some(file) = std::env::var_os("UNIMUX_TEST_CONSOLE") else { return };
        // SAFETY: a plain query.
        let has_console = unsafe { windows::Win32::System::Console::GetConsoleCP() } != 0;
        std::fs::write(&file, has_console.to_string()).unwrap();
    }

    /// Without one, each console program it starts opens a window.
    #[cfg(windows)]
    #[test]
    fn a_detached_program_has_a_console_for_what_it_starts() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("console.txt");
        let mut env = clean_process_env();
        env.insert("UNIMUX_TEST_CONSOLE".into(), file.clone().into());
        let args = ["--ignored", "--exact", "tests::tells_whether_it_has_a_console"].map(OsString::from).to_vec();
        let program = Program::Args { program: std::env::current_exe().unwrap(), args };
        let mut child = spawn_detached_child(&program, Some(env), None).unwrap();
        assert!(child.wait().unwrap().success());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "true");
    }

    #[test]
    fn detached_programs_start() {
        let dir = tempfile::tempdir().unwrap();
        let marker = dir.path().join("ran.txt");
        let script = if cfg!(windows) {
            format!("echo ran> \"{}\"", marker.display())
        } else {
            format!("echo ran > '{}'", marker.display())
        };
        spawn_detached(&shell(&script), None, None).unwrap();
        for _ in 0..200 {
            if marker.exists() {
                break;
            }
            thread::sleep(Duration::from_millis(25));
        }
        assert!(marker.exists());
    }

    #[test]
    fn a_detached_child_reports_its_exit_code_and_liveness() {
        assert!(process_alive(std::process::id()));
        let mut child = spawn_detached_child(&shell("exit 3"), None, None).unwrap();
        let pid = child.id();
        let status = child.wait().unwrap();
        assert_eq!(status.code(), Some(3));
        // Reaped (Unix) / ended (Windows): no longer alive.
        assert!(!process_alive(pid));
    }
}
