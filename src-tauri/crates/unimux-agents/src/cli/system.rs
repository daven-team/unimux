//! Real I/O for the [`CliDetector`](super::CliDetector) (port of src/main/cliSystem.ts): files through tokio, programs through
//! unimux-exec on the blocking pool (no console, Job Object per tree, capped output, timeout kills the tree), the registry PATH
//! through RegGetValueW with RRF_NOEXPAND (the raw REG_EXPAND_SZ text `reg query` printed in 1.1.4, without a cmd.exe run).

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use futures::FutureExt;
use futures::future::BoxFuture;
use unimux_exec::{ExecOptions, Program};

use super::detector::{CliDeps, ExecRequest, ExecResult};
use super::status::{Env, Os, RegistryPath, file_stem_lower};

/// `killProcessTree`: kills a process and everything it started (the install terminal's shell and its installer). Windows:
/// `taskkill /pid <pid> /T /F` from System32, hidden, on its own thread (fire and forget); elsewhere SIGKILL to the process
/// group the pty shell leads. A process that is already gone is not an error.
pub fn kill_process_tree(pid: u32) {
    if pid == 0 {
        return;
    }
    #[cfg(windows)]
    {
        let root = std::env::var_os("SystemRoot").map_or_else(|| PathBuf::from("C:\\Windows"), PathBuf::from);
        let program = Program::Args {
            program: root.join("System32").join("taskkill.exe"),
            args: vec!["/pid".into(), pid.to_string().into(), "/T".into(), "/F".into()],
        };
        let options = ExecOptions { timeout: Duration::from_secs(10), ..ExecOptions::default() };
        let _ = std::thread::Builder::new().name("unimux-killtree".into()).spawn(move || {
            let _ = unimux_exec::run(&program, &options);
        });
    }
    #[cfg(unix)]
    {
        let Ok(pid) = libc::pid_t::try_from(pid) else { return };
        // SAFETY: kill(2) with a negative pid signals the process group; no memory is involved.
        unsafe {
            libc::kill(-pid, libc::SIGKILL);
        }
    }
}

/// Output kept from a probe (`OUTPUT_LIMIT` of cliSystem.ts).
const OUTPUT_LIMIT: usize = 256 * 1024;
/// ~/.npmrc larger than this is not read.
const MAX_TEXT: usize = 64 * 1024;

/// Options of [`SystemCliDeps`] (`systemCliDeps(options)`).
#[derive(Clone, Default)]
pub struct SystemOptions {
    /// `MC_CLI_NO_REGISTRY` (dev-overrides builds): UI checks run against a sanitized PATH.
    pub disable_registry: bool,
    /// `MC_CLI_ROOTS` (dev-overrides builds): only programs below these folders are found.
    pub roots: Option<Vec<PathBuf>>,
    /// settings.shell of the current state.
    pub shell: Option<Arc<dyn Fn() -> Option<String> + Send + Sync>>,
    /// `MC_CLI_PROBE_PROFILE` (dev-overrides builds).
    pub probe_profile: Option<String>,
    /// Resolves once the main window was painted (None: at once). Providers other than Claude and Codex wait for it.
    pub first_paint: Option<Arc<dyn Fn() -> BoxFuture<'static, ()> + Send + Sync>>,
    /// `<data>/providers/program-versions.json`.
    pub versions_file: Option<PathBuf>,
}

pub struct SystemCliDeps {
    options: SystemOptions,
}

impl SystemCliDeps {
    pub fn new(options: SystemOptions) -> Arc<Self> {
        Arc::new(Self { options })
    }
}

/// The process environment as an ordered list (a variable that is not valid UTF-16/UTF-8 is converted lossily).
pub fn process_env() -> Env {
    std::env::vars_os().map(|(k, v)| (k.to_string_lossy().into_owned(), v.to_string_lossy().into_owned())).collect()
}

/// Runs a program with stdin closed, a hard timeout and capped output; never fails (`runProgram`).
pub async fn run_program(request: ExecRequest) -> ExecResult {
    let program = if request.verbatim && cfg!(windows) {
        Program::Raw { program: PathBuf::from(&request.file), raw: request.args.join(" ") }
    } else {
        Program::Args { program: PathBuf::from(&request.file), args: request.args.iter().map(OsString::from).collect() }
    };
    let options = ExecOptions {
        env: Some(request.env.iter().map(|(k, v)| (OsString::from(k), OsString::from(v))).collect()),
        cwd: None,
        timeout: Duration::from_millis(request.timeout_ms),
        max_output: OUTPUT_LIMIT,
        // runProgram ignored the child's stderr and only stopped appending stdout at OUTPUT_LIMIT: a noisy shell profile or
        // rc file must never end the probe before it prints its markers.
        stop_at_cap: false,
        ..ExecOptions::default()
    };
    match unimux_exec::run_async(program, options).await {
        Ok(out) => ExecResult {
            ok: out.code == Some(0) && !out.timed_out,
            stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
            timed_out: out.timed_out,
        },
        Err(_) => ExecResult::default(),
    }
}

/// `path` lies below one of `roots` (Windows: in any letter case; a `..` in it never does).
fn is_below(path: &str, roots: &[PathBuf]) -> bool {
    let parts = |p: &Path| -> Vec<String> {
        let text = |c: std::path::Component| c.as_os_str().to_string_lossy().into_owned();
        p.components().map(text).map(|c| if cfg!(windows) { c.to_lowercase() } else { c }).collect()
    };
    let path = parts(Path::new(path));
    !path.iter().any(|c| c == "..") && roots.iter().any(|root| path.starts_with(&parts(root)))
}

/// Whether `path`, whose real file is `file`, belongs to a version manager (Volta, mise, asdf, Scoop): it stays the same when
/// the program it starts is replaced.
fn is_launcher(path: &str, file: &str) -> bool {
    let in_its_folder = |path: &str| {
        let parts: Vec<String> = path.split(['/', '\\']).map(str::to_lowercase).collect();
        let folder = &parts[..parts.len() - 1];
        match folder {
            [.., last] if last == "shims" => true,
            [.., volta, bin] => bin == "bin" && volta.trim_start_matches('.') == "volta",
            _ => false,
        }
    };
    // `opencode` that is really `volta-shim` or `mise`, not `opencode-1.19.6`.
    !file_stem_lower(file).starts_with(&file_stem_lower(path)) || in_its_folder(path) || in_its_folder(file)
}

impl CliDeps for SystemCliDeps {
    fn os(&self) -> Os {
        Os::current()
    }
    fn home(&self) -> String {
        unimux_core::home::home_dir().to_string_lossy().into_owned()
    }
    fn env(&self) -> Env {
        process_env()
    }
    fn now(&self) -> i64 {
        unimux_core::time::now_ms()
    }
    fn is_file(&self, path: String) -> BoxFuture<'static, bool> {
        if self.options.roots.as_ref().is_some_and(|roots| !is_below(&path, roots)) {
            return async { false }.boxed();
        }
        async move { tokio::fs::metadata(&path).await.map(|m| m.is_file()).unwrap_or(false) }.boxed()
    }
    fn read_dir(&self, path: String) -> BoxFuture<'static, Vec<String>> {
        async move {
            let mut out = Vec::new();
            if let Ok(mut rd) = tokio::fs::read_dir(&path).await {
                while let Ok(Some(entry)) = rd.next_entry().await {
                    out.push(entry.file_name().to_string_lossy().into_owned());
                }
            }
            out
        }
        .boxed()
    }
    fn read_file(&self, path: String) -> BoxFuture<'static, Option<String>> {
        async move {
            let bytes = tokio::fs::read(&path).await.ok()?;
            let text = String::from_utf8_lossy(&bytes).into_owned();
            // JS counts UTF-16 units; the limit only keeps a huge file out.
            (text.encode_utf16().count() <= MAX_TEXT).then_some(text)
        }
        .boxed()
    }
    fn file_stamp(&self, path: String) -> BoxFuture<'static, Option<String>> {
        async move {
            let file = tokio::fs::canonicalize(&path).await.ok()?;
            if is_launcher(&path, &file.to_string_lossy()) {
                return None;
            }
            let meta = tokio::fs::metadata(&file).await.ok()?;
            let changed = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis();
            Some(format!("{}|{}|{changed}", file.to_string_lossy(), meta.len()))
        }
        .boxed()
    }
    fn versions_file(&self) -> Option<PathBuf> {
        self.options.versions_file.clone()
    }
    fn exec(&self, request: ExecRequest) -> BoxFuture<'static, ExecResult> {
        run_program(request).boxed()
    }
    fn has_registry(&self) -> bool {
        cfg!(windows) && !self.options.disable_registry
    }
    fn read_windows_path(&self) -> BoxFuture<'static, Option<RegistryPath>> {
        async move { tokio::task::spawn_blocking(read_registry_path).await.ok().flatten() }.boxed()
    }
    fn shell(&self) -> Option<String> {
        self.options.shell.as_ref().and_then(|f| f())
    }
    fn probe_profile(&self) -> Option<String> {
        self.options.probe_profile.clone()
    }
    fn first_paint(&self) -> BoxFuture<'static, ()> {
        match &self.options.first_paint {
            Some(wait) => wait(),
            None => async {}.boxed(),
        }
    }
}

/// Raw Machine / User PATH; None when neither can be read.
#[cfg(windows)]
pub fn read_registry_path() -> Option<RegistryPath> {
    use windows::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    let machine =
        win::read_string(HKEY_LOCAL_MACHINE, "SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment", "Path");
    let user = win::read_string(HKEY_CURRENT_USER, "Environment", "Path");
    if machine.is_none() && user.is_none() { None } else { Some(RegistryPath { machine, user }) }
}

#[cfg(not(windows))]
pub fn read_registry_path() -> Option<RegistryPath> {
    None
}

#[cfg(windows)]
mod win {
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{HKEY, RRF_NOEXPAND, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ, RegGetValueW};
    use windows::core::{HSTRING, PCWSTR};

    /// A REG_SZ / REG_EXPAND_SZ value as stored (no expansion); None when absent, of another type or unreadable.
    pub fn read_string(root: HKEY, key: &str, value: &str) -> Option<String> {
        let key = HSTRING::from(key);
        let value = HSTRING::from(value);
        let flags = RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND;
        for _ in 0..3 {
            let mut size: u32 = 0;
            // SAFETY: size query with a null buffer; all pointers are valid for the call.
            let rc =
                unsafe { RegGetValueW(root, PCWSTR(key.as_ptr()), PCWSTR(value.as_ptr()), flags, None, None, Some(&mut size)) };
            if rc != ERROR_SUCCESS {
                return None;
            }
            let mut buf = vec![0u16; (size as usize).div_ceil(2) + 1];
            let mut len = (buf.len() * 2) as u32;
            // SAFETY: `buf` holds `len` bytes.
            let rc = unsafe {
                RegGetValueW(
                    root,
                    PCWSTR(key.as_ptr()),
                    PCWSTR(value.as_ptr()),
                    flags,
                    None,
                    Some(buf.as_mut_ptr().cast()),
                    Some(&mut len),
                )
            };
            if rc == ERROR_SUCCESS {
                let chars = (len as usize / 2).min(buf.len());
                let end = buf[..chars].iter().position(|c| *c == 0).unwrap_or(chars);
                return Some(String::from_utf16_lossy(&buf[..end]));
            }
            // ERROR_MORE_DATA: the value grew in between; ask again.
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn script(windows: String, unix: String) -> ExecRequest {
        let (file, args) = if cfg!(windows) {
            ("powershell.exe", vec!["-NoProfile".into(), "-NonInteractive".into(), "-Command".into(), windows])
        } else {
            ("/bin/sh", vec!["-c".into(), unix])
        };
        ExecRequest { file: file.into(), args, timeout_ms: 60_000, env: process_env(), verbatim: false }
    }

    /// `MC_CLI_ROOTS`: a program outside the folders is not there for the detector, one below them is.
    #[tokio::test]
    async fn only_programs_below_the_roots_are_found() {
        let dir = tempfile::tempdir().unwrap();
        let (ours, theirs) = (dir.path().join("ours"), dir.path().join("ours-not"));
        for folder in [&ours, &theirs] {
            std::fs::create_dir(folder).unwrap();
            std::fs::write(folder.join("codex.cmd"), "").unwrap();
        }
        let file = |folder: &Path| folder.join("codex.cmd").to_string_lossy().into_owned();
        let deps = SystemCliDeps::new(SystemOptions { roots: Some(vec![ours.clone()]), ..SystemOptions::default() });
        assert!(deps.is_file(file(&ours)).await);
        assert!(!deps.is_file(file(&theirs)).await);
        assert!(!deps.is_file(file(&ours.join("..").join("ours-not"))).await);
        if cfg!(windows) {
            assert!(deps.is_file(file(&ours).to_uppercase()).await);
        }
        assert!(SystemCliDeps::new(SystemOptions::default()).is_file(file(&theirs)).await);
    }

    #[tokio::test]
    async fn the_stamp_of_a_file_changes_when_it_is_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("opencode");
        let path = file.to_string_lossy().into_owned();
        let deps = SystemCliDeps::new(SystemOptions::default());
        assert_eq!(deps.file_stamp(path.clone()).await, None);
        std::fs::write(&file, "one").unwrap();
        let first = deps.file_stamp(path.clone()).await;
        assert!(first.is_some());
        assert_eq!(deps.file_stamp(path.clone()).await, first);
        // The same size, another time.
        std::fs::write(&file, "two").unwrap();
        let later = std::time::SystemTime::now() + Duration::from_secs(60);
        std::fs::File::options().write(true).open(&file).unwrap().set_modified(later).unwrap();
        assert_ne!(deps.file_stamp(path).await, first);
        // A version manager starts another program through the same file.
        let shims = dir.path().join("shims");
        std::fs::create_dir(&shims).unwrap();
        std::fs::write(shims.join("opencode"), "one").unwrap();
        assert_eq!(deps.file_stamp(shims.join("opencode").to_string_lossy().into_owned()).await, None);
    }

    #[test]
    fn the_files_of_version_managers_are_told_from_a_program_of_its_own() {
        for (path, file) in [
            ("/Users/a/.volta/bin/opencode", "/opt/homebrew/Cellar/volta/2.0.2/bin/volta-shim"),
            ("/Users/a/bin/opencode", "/opt/homebrew/Cellar/mise/2026.12.1/bin/mise"),
            ("/Users/a/bin/opencode", "/Users/a/.asdf/shims/opencode"),
            (
                "C:\\Users\\a\\AppData\\Local\\Volta\\bin\\opencode.cmd",
                "\\\\?\\C:\\Users\\a\\AppData\\Local\\Volta\\bin\\opencode.cmd",
            ),
            ("C:\\Users\\a\\scoop\\shims\\opencode.exe", "\\\\?\\C:\\Users\\a\\scoop\\shims\\opencode.exe"),
        ] {
            assert!(is_launcher(path, file), "{path}");
        }
        for (path, file) in [
            ("/opt/homebrew/bin/opencode", "/opt/homebrew/Cellar/opencode/1.19.6/bin/opencode"),
            ("/usr/local/bin/opencode", "/usr/local/lib/opencode-1.19.6"),
            ("C:\\npm\\opencode.cmd", "\\\\?\\C:\\npm\\opencode.cmd"),
            ("opencode", "/opencode"),
        ] {
            assert!(!is_launcher(path, file), "{path}");
        }
    }

    /// A probe whose profile writes far more than OUTPUT_LIMIT to stderr still runs to its end and prints its markers
    /// (runProgram ignored stderr; 1.1.4 found the CLI in this setup).
    #[tokio::test]
    async fn stderr_over_the_limit_never_ends_the_probe() {
        let n = OUTPUT_LIMIT + 64 * 1024;
        let out = run_program(script(
            format!("[Console]::Error.Write(('x' * {n})); [Console]::Error.Flush(); [Console]::Out.Write('__AJZ_PATH__ok')"),
            format!("head -c {n} /dev/zero | tr '\\0' x >&2; printf '__AJZ_PATH__ok'"),
        ))
        .await;
        assert!(out.ok && !out.timed_out, "ok={} timed_out={}", out.ok, out.timed_out);
        assert_eq!(out.stdout, "__AJZ_PATH__ok");
    }

    /// Stdout over OUTPUT_LIMIT is cut at the limit and the program is not stopped (cliSystem.ts only stopped appending).
    #[tokio::test]
    async fn stdout_over_the_limit_is_cut_without_stopping() {
        let n = OUTPUT_LIMIT + 64 * 1024;
        let out = run_program(script(
            format!("[Console]::Out.Write(('y' * {n})); exit 0"),
            format!("head -c {n} /dev/zero | tr '\\0' y; exit 0"),
        ))
        .await;
        assert!(out.ok && !out.timed_out, "ok={} timed_out={}", out.ok, out.timed_out);
        assert_eq!(out.stdout.len(), OUTPUT_LIMIT);
        assert!(out.stdout.bytes().all(|b| b == b'y'));
    }
}
