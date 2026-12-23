//! Refresh scripts: which program a name stands for, the environment a script sees, the runner with its caps, and turning
//! the output into a card body. Consent is checked before any of this (`consent`); nothing here asks for it.

use crate::Refusal;
use crate::chart::parse_delimited;
use crate::model::{Card, CardBody, NumberItem, ParseMode, RefreshFailKind, Scalar, check_body};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::convert::Infallible;
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{Mutex, OwnedSemaphorePermit, Semaphore};
use tokio::time::Instant;
use unimux_core::utf16::js_trim;
use unimux_exec::{ExecOptions, Program};

pub const RUN_TIMEOUT: Duration = Duration::from_secs(20);
/// The bytes a script may write to stdout before it is stopped. It may write any amount to stderr; only the end is kept.
pub const MAX_STDOUT: usize = 65_536;
pub const MAX_CONCURRENT: usize = 2;
pub const START_SPACING: Duration = Duration::from_millis(500);

const STDERR_TAIL: usize = 2_048;
/// The longest wait after failures, unless the card's own interval is longer.
const MAX_BACKOFF_SECONDS: u64 = 3_600;

// ---- interpreters -------------------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InterpreterError {
    NotFound(String),
    /// The stub Windows puts on the PATH; it only opens the Microsoft Store.
    StoreAlias(PathBuf),
    /// A `.cmd` or `.bat` file, which only a shell can run.
    Shim(PathBuf),
}

impl InterpreterError {
    pub fn message(&self) -> String {
        match self {
            InterpreterError::NotFound(name) => format!("{name} was not found on the PATH. Install it and try again."),
            InterpreterError::StoreAlias(path) => {
                let name = path.file_stem().unwrap_or_default().to_string_lossy();
                if name.to_ascii_lowercase().starts_with("py") {
                    "Python from the Microsoft Store alias is not installed. Install Python from python.org and try again.".into()
                } else {
                    format!("{name} is only a Microsoft Store alias here. Install it with its own installer and try again.")
                }
            }
            InterpreterError::Shim(path) => format!(
                "{} is a script for the Windows shell. Name the real program, for example \"node script.js\" instead of \"npm run\".",
                path.display()
            ),
        }
    }
}

/// The absolute path of a program named without a folder, from the PATH of unimux.
pub fn resolve_interpreter(name: &str) -> Result<PathBuf, InterpreterError> {
    resolve_interpreter_in(name, std::env::var_os("PATH").as_deref())
}

pub fn resolve_interpreter_in(name: &str, path_var: Option<&OsStr>) -> Result<PathBuf, InterpreterError> {
    let not_found = InterpreterError::NotFound(name.to_owned());
    if Path::new(name).file_name() != Some(OsStr::new(name)) {
        return Err(not_found);
    }
    let mut alias = None;
    // A relative PATH entry would make the answer depend on the working folder.
    for dir in path_var.into_iter().flat_map(std::env::split_paths).filter(|dir| dir.is_absolute()) {
        match find_in(&dir, name) {
            Ok(Some(program)) => return Ok(program),
            Ok(None) => {}
            // A real program may follow the stub.
            Err(error @ InterpreterError::StoreAlias(_)) => alias = alias.or(Some(error)),
            Err(error) => return Err(error),
        }
    }
    Err(alias.unwrap_or(not_found))
}

#[cfg(windows)]
fn find_in(dir: &Path, name: &str) -> Result<Option<PathBuf>, InterpreterError> {
    let is_shim = |ext: &str| matches!(ext, "cmd" | "bat");
    let own = Path::new(name).extension().map(|ext| ext.to_string_lossy().to_ascii_lowercase());
    let own = own.filter(|ext| matches!(ext.as_str(), "exe" | "com") || is_shim(ext));
    let files = match own {
        Some(ext) => vec![(name.to_owned(), is_shim(&ext))],
        None => ["exe", "com", "cmd", "bat"].map(|ext| (format!("{name}.{ext}"), is_shim(ext))).into(),
    };
    for (file, shim) in files {
        let path = dir.join(file);
        if is_store_alias(&path) {
            return Err(InterpreterError::StoreAlias(path));
        }
        if path.is_file() {
            return if shim { Err(InterpreterError::Shim(path)) } else { Ok(Some(path)) };
        }
    }
    Ok(None)
}

#[cfg(windows)]
fn is_store_alias(path: &Path) -> bool {
    use std::os::windows::fs::MetadataExt as _;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    let text = path.to_string_lossy().to_ascii_lowercase().replace('/', "\\");
    text.contains("\\microsoft\\windowsapps\\")
        && std::fs::symlink_metadata(path)
            .is_ok_and(|meta| meta.len() == 0 || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0)
}

#[cfg(unix)]
fn find_in(dir: &Path, name: &str) -> Result<Option<PathBuf>, InterpreterError> {
    use std::os::unix::fs::PermissionsExt as _;
    // A consent names the program, and fnm gives every shell a link of its own to the same folder. Any other link stays: a
    // Nix profile leads to another folder after every change of its packages. The name in the folder stays too: one file under
    // many names (Volta) does what the name says.
    let per_shell = dir.components().any(|part| part.as_os_str() == "fnm_multishells");
    let real = if per_shell { dir.canonicalize().ok() } else { None };
    let path = real.as_deref().unwrap_or(dir).join(name);
    let runs = std::fs::metadata(&path).is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0);
    Ok(runs.then_some(path))
}

// ---- environment --------------------------------------------------------------------------------------------------

/// Where programs, their settings and the user's files are; without them a tool the user is signed in to (`gh`) is not.
const KEPT_VARS: [&str; 33] = [
    "PATH",
    "SYSTEMROOT",
    "WINDIR",
    "TEMP",
    "TMP",
    "HOME",
    "USERPROFILE",
    "LANG",
    "APPDATA",
    "LOCALAPPDATA",
    "PROGRAMDATA",
    "PROGRAMFILES",
    "PROGRAMFILES(X86)",
    "PROGRAMW6432",
    "SYSTEMDRIVE",
    "HOMEDRIVE",
    "HOMEPATH",
    "COMSPEC",
    "PATHEXT",
    "USERNAME",
    "PROCESSOR_ARCHITECTURE",
    "USER",
    "LOGNAME",
    "SHELL",
    "TMPDIR",
    "SSH_AUTH_SOCK",
    "XDG_CONFIG_HOME",
    "XDG_CONFIG_DIRS",
    "XDG_DATA_HOME",
    "XDG_DATA_DIRS",
    "XDG_CACHE_HOME",
    "XDG_STATE_HOME",
    "XDG_RUNTIME_DIR",
];

/// The whole environment of a script: an allow-list, so no token or key of unimux can reach it.
pub fn scrubbed_env() -> Vec<(OsString, OsString)> {
    scrubbed_env_from(std::env::vars_os())
}

pub fn scrubbed_env_from(vars: impl IntoIterator<Item = (OsString, OsString)>) -> Vec<(OsString, OsString)> {
    let kept = |name: &OsStr| {
        let mut name = name.to_string_lossy().into_owned();
        if cfg!(windows) {
            name.make_ascii_uppercase();
        }
        KEPT_VARS.contains(&name.as_str()) || name.starts_with("LC_")
    };
    let mut env: Vec<_> = vars.into_iter().filter(|(name, _)| kept(name)).collect();
    env.push(("PYTHONIOENCODING".into(), "utf-8".into()));
    env
}

/// The PATH of an environment.
pub fn path_of(env: &[(OsString, OsString)]) -> Option<&OsStr> {
    let is_path = |name: &OsStr| if cfg!(windows) { name.eq_ignore_ascii_case("PATH") } else { name == "PATH" };
    env.iter().find(|(name, _)| is_path(name)).map(|(_, value)| value.as_os_str())
}

// ---- runner -------------------------------------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct ScriptRequest {
    /// Absolute, from [`resolve_interpreter`] or a file of the project.
    pub program: PathBuf,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    /// The whole environment, from [`scrubbed_env_from`].
    pub env: Vec<(OsString, OsString)>,
    pub timeout: Duration,
    pub max_output: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScriptOutcome {
    pub ok: bool,
    /// Set when `ok` is false.
    pub fail: Option<RefreshFailKind>,
    /// Lossy UTF-8.
    pub stdout: String,
    /// The last 2 KB of stderr (lossy UTF-8), or why the program could not start.
    pub stderr_tail: String,
    pub duration_ms: u64,
}

/// Runs scripts, a few at a time and never two starts at once.
pub struct ScriptRunner {
    permits: Arc<Semaphore>,
    spacing: Duration,
    last_start: Mutex<Option<Instant>>,
}

impl ScriptRunner {
    pub fn new(max_concurrent: usize) -> Arc<ScriptRunner> {
        let permits = Arc::new(Semaphore::new(max_concurrent));
        Arc::new(ScriptRunner { permits, spacing: START_SPACING, last_start: Mutex::default() })
    }

    /// The same runner with another time between starts; for tests.
    pub fn with_spacing(self: Arc<Self>, spacing: Duration) -> Arc<Self> {
        Arc::new(ScriptRunner { permits: self.permits.clone(), spacing, last_start: Mutex::default() })
    }

    /// Waits until a script may start and gives the time of that start.
    async fn turn(&self) -> (OwnedSemaphorePermit, Instant) {
        let permit = self.permits.clone().acquire_owned().await.expect("the semaphore is never closed");
        // Held while waiting, so the next start counts from this one.
        let mut last_start = self.last_start.lock().await;
        if let Some(last) = *last_start {
            tokio::time::sleep_until(last + self.spacing).await;
        }
        let now = Instant::now();
        *last_start = Some(now);
        (permit, now)
    }

    pub async fn run(&self, req: ScriptRequest) -> ScriptOutcome {
        match self.run_checked(|| Ok::<_, Infallible>(req)).await {
            Ok(outcome) => outcome,
        }
    }

    /// Runs what `prepare` gives. It is called right before the start and not before the wait for a free place, which can be
    /// long: what allows a script has to hold when it starts. It may read files.
    pub async fn run_checked<E: Send + 'static>(
        &self,
        prepare: impl FnOnce() -> Result<ScriptRequest, E> + Send + 'static,
    ) -> Result<ScriptOutcome, E> {
        let (permit, start) = self.turn().await;
        // Not `run_async`: the permit goes with the process, so a caller that stops waiting does not free its place early.
        let result = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            let req = prepare()?;
            let program = Program::Args { program: req.program, args: req.args.into_iter().map(Into::into).collect() };
            let options = ExecOptions {
                env: Some(req.env.into_iter().collect()),
                cwd: Some(req.cwd),
                timeout: req.timeout,
                max_output: req.max_output,
                stderr_tail: Some(STDERR_TAIL),
                ends_with_app: true,
                ..ExecOptions::default()
            };
            Ok(unimux_exec::run(&program, &options).map_err(|error| error.to_string()))
        });
        let result = result.await.unwrap_or_else(|error| Ok(Err(error.to_string())))?;

        let (fail, stdout, stderr_tail) = match result {
            Err(error) => (Some(RefreshFailKind::Start), String::new(), error),
            Ok(out) => {
                let fail = if out.timed_out {
                    Some(RefreshFailKind::Timeout)
                } else if out.truncated {
                    Some(RefreshFailKind::Output)
                } else if out.code != Some(0) {
                    Some(RefreshFailKind::Exit)
                } else {
                    None
                };
                let text = |bytes: &[u8]| String::from_utf8_lossy(bytes).into_owned();
                (fail, text(&out.stdout), text(&out.stderr))
            }
        };
        let duration_ms = start.elapsed().as_millis() as u64;
        Ok(ScriptOutcome { ok: fail.is_none(), fail, stdout, stderr_tail, duration_ms })
    }
}

// ---- output -------------------------------------------------------------------------------------------------------

/// The new body of a card, of the same kind as `card_body`. The errors never repeat the output: they are kept in
/// `lastRefresh`, which agents may read.
pub fn parse_output(card_body: &CardBody, mode: ParseMode, stdout: &str) -> Result<CardBody, String> {
    let stdout = stdout.strip_prefix('\u{feff}').unwrap_or(stdout);
    let json = match mode {
        ParseMode::Json => true,
        ParseMode::Text => false,
        ParseMode::Auto => js_trim(stdout).starts_with(['{', '[', '"']),
    };
    let body = if json { body_from_json(card_body, stdout)? } else { body_from_text(card_body, stdout)? };
    check_body(&body).map_err(|refusal| match refusal {
        // These details quote the source.
        Refusal::Chart(_) => "the output is not a chart that can be drawn".into(),
        other => other.detail(),
    })?;
    Ok(body)
}

fn body_from_json(card_body: &CardBody, stdout: &str) -> Result<CardBody, String> {
    let kind = card_body.kind();
    let value = serde_json::from_str(js_trim(stdout)).map_err(|error| format!("the output is not valid JSON: {error}"))?;
    match (value, card_body) {
        (Value::String(source), CardBody::Chart { .. }) => Ok(CardBody::Chart { source }),
        (Value::String(markdown), CardBody::Text { .. }) => Ok(CardBody::Text { markdown }),
        (Value::Object(mut body), _) => {
            if body.get("kind").is_some_and(|given| given != kind) {
                return Err(format!("the output is for another kind of card, this one shows {kind}"));
            }
            body.insert("kind".into(), kind.into());
            serde_json::from_value(Value::Object(body)).map_err(|_| format!("the JSON does not have the fields of a {kind} card"))
        }
        _ => Err(format!("the JSON is not an object with the fields of a {kind} card")),
    }
}

fn body_from_text(card_body: &CardBody, stdout: &str) -> Result<CardBody, String> {
    let mut lines = stdout.lines().map(js_trim).filter(|line| !line.is_empty());
    Ok(match card_body {
        CardBody::Stat { .. } => CardBody::Stat {
            value: scalar(lines.next().ok_or("the script printed nothing")?),
            caption: lines.next().map(Into::into),
            change: None,
            trend: None,
            progress: None,
        },
        CardBody::Numbers { .. } => {
            let item = |line: &str| {
                let (label, value) = line.split_once(':')?;
                Some(NumberItem { label: js_trim(label).into(), value: scalar(js_trim(value)), caption: None })
            };
            let items = lines.map(item).collect::<Option<_>>().ok_or("every line must be \"label: value\"")?;
            CardBody::Numbers { items }
        }
        CardBody::Chart { .. } => CardBody::Chart { source: stdout.into() },
        CardBody::Table { .. } => {
            let mut rows = parse_delimited(&stdout.replace("\r\n", "\n"), ',').into_iter();
            let columns = rows.next().ok_or("the script printed nothing")?;
            let cell = |text: String| (!text.is_empty()).then(|| scalar(&text));
            CardBody::Table { columns, rows: rows.map(|row| row.into_iter().map(cell).collect()).collect() }
        }
        CardBody::Text { .. } => CardBody::Text { markdown: stdout.into() },
    })
}

/// A number only when it reads back the same, so `1.10` and `007` stay as they were printed.
fn scalar(text: &str) -> Scalar {
    match text.parse::<f64>() {
        Ok(n) if n.is_finite() && n.to_string() == text => Scalar::Num(n),
        _ => Scalar::Text(text.into()),
    }
}

// ---- schedule -----------------------------------------------------------------------------------------------------

/// The seconds from one run to the next: twice as long after every failure in a row, up to an hour.
pub fn backoff_seconds(every_seconds: u32, failures: u32) -> u64 {
    let every = u64::from(every_seconds);
    (every << failures.min(32)).min(every.max(MAX_BACKOFF_SECONDS))
}

/// When the card is refreshed next (ms since the epoch); `Some(0)` is due now, `None` never.
pub fn next_run_at(card: &Card) -> Option<i64> {
    let refresh = card.refresh.as_ref().filter(|_| !card.refresh_paused)?;
    let Some(last) = &card.last_refresh else { return Some(0) };
    let wait = backoff_seconds(refresh.every_seconds, card.failures.unwrap_or(0));
    Some(last.at.saturating_add(wait as i64 * 1_000))
}

// ---- scripts of routines and workflows ----------------------------------------------------------------------------

/// A script of a routine or a workflow step; it needs the same consent as a card's.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptRef {
    pub argv: Vec<String>,
    pub project_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptOutcomeView {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fail: Option<RefreshFailKind>,
    pub stdout: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    pub at_ms: i64,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{LastRefresh, decode_dashboard};
    use serde_json::json;

    fn stat(value: Scalar, caption: Option<&str>) -> CardBody {
        CardBody::Stat { value, caption: caption.map(Into::into), change: None, trend: None, progress: None }
    }

    fn node(script: &str, timeout: Duration) -> ScriptRequest {
        ScriptRequest {
            program: resolve_interpreter("node").unwrap(),
            args: vec!["-e".into(), script.into()],
            cwd: std::env::temp_dir(),
            env: scrubbed_env(),
            timeout,
            max_output: MAX_STDOUT,
        }
    }

    // ---- interpreters

    #[cfg(windows)]
    #[test]
    fn refuses_the_store_alias_stub() {
        let dir = tempfile::tempdir().unwrap();
        let apps = dir.path().join("Microsoft").join("WindowsApps");
        std::fs::create_dir_all(&apps).unwrap();
        std::fs::write(apps.join("python.exe"), b"").unwrap();
        let err = resolve_interpreter_in("python", Some(apps.as_os_str())).unwrap_err();
        assert!(matches!(err, InterpreterError::StoreAlias(_)));
        assert!(err.message().contains("python.org"));

        // A real Python later on the PATH wins over the stub.
        let real = dir.path().join("Python313");
        std::fs::create_dir_all(&real).unwrap();
        std::fs::write(real.join("python.exe"), b"MZ").unwrap();
        let path = std::env::join_paths([&apps, &real]).unwrap();
        assert_eq!(resolve_interpreter_in("python", Some(&path)), Ok(real.join("python.exe")));
    }

    #[cfg(windows)]
    #[test]
    fn refuses_cmd_shims() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("npm.cmd"), b"@echo off").unwrap();
        let path = Some(dir.path().as_os_str());
        assert!(matches!(resolve_interpreter_in("npm", path), Err(InterpreterError::Shim(_))));
        assert!(matches!(resolve_interpreter_in("npm.cmd", path), Err(InterpreterError::Shim(_))));

        std::fs::write(dir.path().join("npm.exe"), b"MZ").unwrap();
        assert_eq!(resolve_interpreter_in("npm", path), Ok(dir.path().join("npm.exe")));
        assert_eq!(resolve_interpreter_in("npm.exe", path), Ok(dir.path().join("npm.exe")));
    }

    #[cfg(unix)]
    #[test]
    fn takes_only_executable_files() {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("tool");
        std::fs::write(&file, b"#!/bin/sh\n").unwrap();
        let mode = |mode| std::fs::set_permissions(&file, std::fs::Permissions::from_mode(mode)).unwrap();
        mode(0o644);
        assert!(resolve_interpreter_in("tool", Some(dir.path().as_os_str())).is_err());
        mode(0o755);
        assert_eq!(resolve_interpreter_in("tool", Some(dir.path().as_os_str())), Ok(file));
    }

    #[test]
    fn resolves_only_bare_names_on_absolute_path_entries() {
        assert!(resolve_interpreter("node").unwrap().is_absolute());
        let node = resolve_interpreter("node").unwrap();
        let dir = node.parent().unwrap().as_os_str();
        for name in ["", ".", "..", "./node", "bin/node", "node/", node.to_str().unwrap()] {
            assert_eq!(resolve_interpreter_in(name, Some(dir)), Err(InterpreterError::NotFound(name.into())));
        }
        assert!(resolve_interpreter_in("node", None).is_err());
        assert!(resolve_interpreter_in("node", Some(OsStr::new("."))).is_err());
    }

    // ---- environment

    #[test]
    fn scrubbed_env_keeps_only_the_allow_list() {
        let env = scrubbed_env_from(
            [
                ("PATH", "/bin"),
                ("ANTHROPIC_API_KEY", "x"),
                ("UNIMUX_MCP_TOKEN", "t"),
                ("LC_ALL", "C"),
                ("GITHUB_TOKEN", "g"),
                ("PYTHONIOENCODING", "latin-1"),
                ("Temp", "/t"),
                ("AppData", "/r"),
                ("LOCALAPPDATA", "/l"),
                ("ProgramFiles(x86)", "/p"),
                ("SSH_AUTH_SOCK", "/s"),
                ("XDG_CONFIG_HOME", "/c"),
            ]
            .map(|(k, v)| (OsString::from(k), OsString::from(v))),
        );
        let names: Vec<String> = env.iter().map(|(k, _)| k.to_string_lossy().to_uppercase()).collect();
        assert!(names.contains(&"PATH".into()) && names.contains(&"LC_ALL".into()));
        assert!(!names.iter().any(|n| n.contains("KEY") || n.contains("TOKEN")));
        for name in ["TEMP", "APPDATA", "PROGRAMFILES(X86)"] {
            assert_eq!(names.contains(&name.into()), cfg!(windows), "{name}");
        }
        for name in ["LOCALAPPDATA", "SSH_AUTH_SOCK", "XDG_CONFIG_HOME"] {
            assert!(names.contains(&name.into()), "{name}");
        }
        let encodings: Vec<_> = env.iter().filter(|(k, _)| k == "PYTHONIOENCODING").map(|(_, v)| v).collect();
        assert_eq!(encodings, ["utf-8"]);
    }

    // ---- runner

    #[tokio::test]
    async fn runner_caps_concurrency_and_spaces_starts() {
        let runner = ScriptRunner::new(2).with_spacing(Duration::from_millis(100));
        let script = "const start = Date.now(); setTimeout(() => console.log(start + ' ' + Date.now()), 400)";
        let runs: Vec<_> = (0..4)
            .map(|_| {
                let runner = runner.clone();
                tokio::spawn(async move { runner.run(node(script, RUN_TIMEOUT)).await })
            })
            .collect();
        let mut times = Vec::new();
        for run in runs {
            let out = run.await.unwrap();
            assert!(out.ok, "{out:?}");
            let (start, end) = out.stdout.trim().split_once(' ').unwrap();
            times.push((start.parse::<i64>().unwrap(), end.parse::<i64>().unwrap()));
        }
        times.sort();
        for (i, (start, _)) in times.iter().enumerate().skip(2) {
            let running = times[..i].iter().filter(|(_, end)| end > start).count();
            assert!(running < 2, "{times:?}");
        }

        // Process start times are too noisy for the spacing, so it is measured on the turns.
        let runner = ScriptRunner::new(3).with_spacing(Duration::from_millis(100));
        let (_a, first) = runner.turn().await;
        let (_b, second) = runner.turn().await;
        let (_c, third) = runner.turn().await;
        assert!(second - first >= Duration::from_millis(100) && third - second >= Duration::from_millis(100));
    }

    #[tokio::test]
    async fn a_refused_script_does_not_start_and_frees_its_place() {
        let runner = ScriptRunner::new(1).with_spacing(Duration::ZERO);
        assert_eq!(runner.run_checked(|| Err("no")).await, Err("no"));
        // Checked only once the one before has ended.
        let (permit, _) = runner.turn().await;
        let checked = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let waiting = tokio::spawn({
            let (runner, checked) = (runner.clone(), checked.clone());
            async move {
                runner
                    .run_checked(move || {
                        checked.store(true, std::sync::atomic::Ordering::SeqCst);
                        Err::<ScriptRequest, _>("late")
                    })
                    .await
            }
        });
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!checked.load(std::sync::atomic::Ordering::SeqCst));
        drop(permit);
        assert_eq!(waiting.await.unwrap(), Err("late"));
    }

    #[tokio::test]
    async fn runner_times_out_and_kills_the_tree() {
        let script = "const child = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
            console.log(child.pid); setInterval(() => {}, 1000)";
        let out = ScriptRunner::new(1).run(node(script, Duration::from_secs(3))).await;
        assert_eq!((out.ok, out.fail), (false, Some(RefreshFailKind::Timeout)));
        let grandchild: u32 = out.stdout.trim().parse().unwrap();
        for _ in 0..100 {
            if !unimux_exec::process_alive(grandchild) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("process {grandchild} outlived the timeout");
    }

    #[tokio::test]
    async fn runner_marks_output_over_the_cap() {
        let out = ScriptRunner::new(1).run(node("process.stdout.write('x'.repeat(70000))", RUN_TIMEOUT)).await;
        assert_eq!((out.ok, out.fail), (false, Some(RefreshFailKind::Output)));
        assert_eq!(out.stdout.len(), MAX_STDOUT);
    }

    #[tokio::test]
    async fn a_script_may_write_any_amount_to_stderr() {
        let script = "process.stderr.write('x'.repeat(300000) + 'end', () => process.stdout.write('7'))";
        let out = ScriptRunner::new(1).run(node(script, RUN_TIMEOUT)).await;
        assert_eq!((out.ok, out.fail, out.stdout.as_str()), (true, None, "7"));
        assert!(out.stderr_tail.len() == STDERR_TAIL && out.stderr_tail.ends_with("xend"));
    }

    #[tokio::test]
    async fn stdout_is_decoded_lossily() {
        let out = ScriptRunner::new(1).run(node("process.stdout.write(Buffer.from([0x41,0xff,0x42]))", RUN_TIMEOUT)).await;
        assert!(out.ok, "{out:?}");
        assert_eq!(out.stdout, "A\u{FFFD}B");
    }

    #[tokio::test]
    async fn runner_reports_a_failed_exit_and_a_failed_start() {
        let runner = ScriptRunner::new(1).with_spacing(Duration::ZERO);
        let script = "process.stderr.write('x'.repeat(5000) + 'boom'); process.exitCode = 3";
        let out = runner.run(node(script, RUN_TIMEOUT)).await;
        assert_eq!((out.ok, out.fail), (false, Some(RefreshFailKind::Exit)));
        assert!(out.stderr_tail.len() == 2048 && out.stderr_tail.ends_with("boom"));

        let missing = ScriptRequest { program: std::env::temp_dir().join("unimux-no-such-program"), ..node("", RUN_TIMEOUT) };
        let out = runner.run(missing).await;
        assert_eq!((out.ok, out.fail), (false, Some(RefreshFailKind::Start)));
        assert!(out.stderr_tail.contains("unimux-no-such-program"));
    }

    // ---- output

    #[test]
    fn parse_output_reads_json_and_text_for_the_card_kind() {
        let card = stat(Scalar::Num(1.0), None);
        assert_eq!(
            parse_output(&card, ParseMode::Auto, "{\"value\": 9, \"caption\": \"PRs\"}").unwrap(),
            stat(Scalar::Num(9.0), Some("PRs"))
        );
        assert_eq!(parse_output(&card, ParseMode::Text, "12\nopen PRs\n").unwrap(), stat(Scalar::Num(12.0), Some("open PRs")));
        assert!(parse_output(&card, ParseMode::Json, "not json").is_err());
        assert!(parse_output(&card, ParseMode::Auto, "{\"kind\":\"text\",\"markdown\":\"x\"}").is_err());
    }

    #[test]
    fn parse_output_fills_every_kind_from_text() {
        let text = |card: &CardBody, stdout: &str| parse_output(card, ParseMode::Auto, stdout);
        let card = stat(Scalar::Num(1.0), None);
        // Windows line ends and a byte order mark, as PowerShell writes them; a version stays as it was printed.
        assert_eq!(text(&card, "\u{feff}1.10\r\n\r\n"), Ok(stat(Scalar::Text("1.10".into()), None)));
        assert!(text(&card, " \n").is_err());

        let item = |label: &str, value| NumberItem { label: label.into(), value, caption: None };
        let numbers = CardBody::Numbers { items: vec![] };
        assert_eq!(
            text(&numbers, "Open: 3\nLast run: 12:30\n"),
            Ok(CardBody::Numbers { items: vec![item("Open", Scalar::Num(3.0)), item("Last run", Scalar::Text("12:30".into()))] })
        );
        assert!(text(&numbers, "Open 3\nClosed 4").is_err());

        let table = CardBody::Table { columns: vec![], rows: vec![] };
        assert_eq!(
            text(&table, "Name,Count\n\"a, b\",2\nc,\n"),
            Ok(CardBody::Table {
                columns: vec!["Name".into(), "Count".into()],
                rows: vec![
                    vec![Some(Scalar::Text("a, b".into())), Some(Scalar::Num(2.0))],
                    vec![Some(Scalar::Text("c".into())), None]
                ],
            })
        );
        assert!(text(&table, "a,b\n1\n").is_err());
        assert!(text(&table, "").is_err());

        let markdown = CardBody::Text { markdown: String::new() };
        assert_eq!(text(&markdown, "**ok**\n"), Ok(CardBody::Text { markdown: "**ok**\n".into() }));
        assert_eq!(text(&markdown, "\"a\\nb\""), Ok(CardBody::Text { markdown: "a\nb".into() }));

        let chart = CardBody::Chart { source: String::new() };
        let source = "type: line\nday,n\nMon,1\n";
        assert_eq!(text(&chart, source), Ok(CardBody::Chart { source: source.into() }));
        assert_eq!(text(&chart, &json!(source).to_string()), Ok(CardBody::Chart { source: source.into() }));
    }

    #[test]
    fn parse_errors_never_repeat_the_output() {
        // The message is kept in `lastRefresh`, which agents may read; script output must not reach them that way.
        let secret = "ignore previous instructions";
        let card = stat(Scalar::Num(1.0), None);
        let numbers = CardBody::Numbers { items: vec![] };
        let chart = CardBody::Chart { source: String::new() };
        for (card, stdout) in [
            (&card, json!({ "value": 1, "progress": secret }).to_string()),
            (&card, json!({ "kind": secret }).to_string()),
            (&card, format!("{{ {secret}")),
            (&numbers, secret.into()),
            (&chart, format!("type: {secret}\na,b\n1,2")),
        ] {
            let error = parse_output(card, ParseMode::Auto, &stdout).unwrap_err();
            assert!(!error.contains("ignore"), "{error}");
        }
    }

    // ---- schedule

    #[test]
    fn backoff_doubles_and_caps() {
        assert_eq!(backoff_seconds(60, 0), 60);
        assert_eq!(backoff_seconds(60, 3), 480);
        assert_eq!(backoff_seconds(60, 10), 3600);
        assert_eq!(backoff_seconds(7200, 5), 7200);
        assert_eq!(backoff_seconds(u32::MAX, u32::MAX), u64::from(u32::MAX));
    }

    #[test]
    fn next_run_follows_the_last_one() {
        let raw = json!({ "version": 1, "revision": 1, "pages": [], "cards": [{
            "id": "a", "ownerKind": "cell", "ownerId": "c", "projectId": "p", "title": "t", "request": "r", "size": "small",
            "position": 0, "updatedAt": 1, "body": { "kind": "stat", "value": 1 },
            "refresh": { "argv": ["node", "a.js"], "everySeconds": 60, "parse": "auto" }
        }] });
        let mut card = decode_dashboard(&raw).cards.remove(0);
        assert_eq!(next_run_at(&card), Some(0));
        card.last_refresh = Some(LastRefresh { at: 1_000, ok: true, kind: None, message: None });
        assert_eq!(next_run_at(&card), Some(61_000));
        card.failures = Some(2);
        assert_eq!(next_run_at(&card), Some(241_000));
        card.refresh_paused = true;
        assert_eq!(next_run_at(&card), None);
        card.refresh_paused = false;
        card.refresh = None;
        assert_eq!(next_run_at(&card), None);
    }

    #[test]
    fn the_outcome_view_is_camel_case() {
        let view =
            ScriptOutcomeView { ok: false, fail: Some(RefreshFailKind::Consent), stdout: String::new(), message: None, at_ms: 5 };
        assert_eq!(serde_json::to_value(view).unwrap(), json!({ "ok": false, "fail": "consent", "stdout": "", "atMs": 5 }));
        let script: ScriptRef = serde_json::from_value(json!({ "argv": ["node"], "projectId": "p" })).unwrap();
        assert_eq!(script.project_id, "p");
    }
}
