//! test/cli-detect.test.ts ported: the same fake world (files, folders, texts, registry, clock, recorded exec calls) and one
//! #[tokio::test] per `it` (names in test/PORTING.md).

use super::*;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::Ordering::SeqCst;

type ExecFn = Arc<dyn Fn(&ExecRequest) -> BoxFuture<'static, ExecResult> + Send + Sync>;

struct World {
    os: Os,
    home: String,
    env: Env,
    files: HashSet<String>,
    dirs: HashMap<String, Vec<String>>,
    texts: HashMap<String, String>,
    /// None = no registry access at all; Some(None) = the read fails.
    registry: Option<Option<RegistryPath>>,
    clock: i64,
    calls: Vec<ExecRequest>,
    shell: Option<String>,
    probe_profile: Option<String>,
    /// Changes when the programs are replaced.
    stamp: String,
    versions_file: Option<PathBuf>,
    /// Open once the main window was painted (`first_paint` waits for it).
    paint: tokio::sync::watch::Sender<bool>,
}

struct Fake {
    w: Mutex<World>,
    exec: Mutex<ExecFn>,
}

impl CliDeps for Fake {
    fn os(&self) -> Os {
        self.w.lock().os
    }
    fn home(&self) -> String {
        self.w.lock().home.clone()
    }
    fn env(&self) -> Env {
        self.w.lock().env.clone()
    }
    fn now(&self) -> i64 {
        self.w.lock().clock
    }
    fn is_file(&self, path: String) -> BoxFuture<'static, bool> {
        let hit = self.w.lock().files.contains(&path);
        async move { hit }.boxed()
    }
    fn read_dir(&self, path: String) -> BoxFuture<'static, Vec<String>> {
        let v = self.w.lock().dirs.get(&path).cloned().unwrap_or_default();
        async move { v }.boxed()
    }
    fn read_file(&self, path: String) -> BoxFuture<'static, Option<String>> {
        let v = self.w.lock().texts.get(&path).cloned();
        async move { v }.boxed()
    }
    fn file_stamp(&self, _path: String) -> BoxFuture<'static, Option<String>> {
        let stamp = self.w.lock().stamp.clone();
        async move { Some(stamp) }.boxed()
    }
    fn versions_file(&self) -> Option<PathBuf> {
        self.w.lock().versions_file.clone()
    }
    fn exec(&self, request: ExecRequest) -> BoxFuture<'static, ExecResult> {
        self.w.lock().calls.push(request.clone());
        let f = self.exec.lock().clone();
        f(&request)
    }
    fn has_registry(&self) -> bool {
        self.w.lock().registry.is_some()
    }
    fn read_windows_path(&self) -> BoxFuture<'static, Option<RegistryPath>> {
        let v = self.w.lock().registry.clone().flatten();
        async move { v }.boxed()
    }
    fn shell(&self) -> Option<String> {
        self.w.lock().shell.clone()
    }
    fn probe_profile(&self) -> Option<String> {
        self.w.lock().probe_profile.clone()
    }
    fn first_paint(&self) -> BoxFuture<'static, ()> {
        let mut rx = self.w.lock().paint.subscribe();
        async move {
            let _ = rx.wait_for(|open| *open).await;
        }
        .boxed()
    }
}

fn res(ok: bool, stdout: &str, timed_out: bool) -> ExecResult {
    ExecResult { ok, stdout: stdout.into(), timed_out }
}
fn version_ok() -> ExecResult {
    res(true, "2.1.211 (Claude Code)\n", false)
}
fn sync_exec(f: impl Fn(&ExecRequest) -> ExecResult + Send + Sync + 'static) -> ExecFn {
    Arc::new(move |r| {
        let out = f(r);
        async move { out }.boxed()
    })
}
fn probe_out(path: &str, claude: &str, codex: &str) -> ExecResult {
    res(true, &format!("banner\n__AJZ_PATH__={path}\n__AJZ_CLAUDE__={claude}\n__AJZ_CODEX__={codex}\n"), false)
}
fn is_probe(r: &ExecRequest) -> bool {
    r.args.first().map(String::as_str) == Some("-ilc")
}
fn win_probe(claude: &str, codex: &str) -> ExecResult {
    res(true, &format!("Loading personal profile...\r\n__AJZ_CMD_CLAUDE__={claude}\r\n__AJZ_CMD_CODEX__={codex}\r\n"), false)
}
fn is_win_probe(r: &ExecRequest) -> bool {
    r.file == "powershell.exe" || r.file == "pwsh.exe"
}
fn env(pairs: &[(&str, &str)]) -> Env {
    pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
}
fn set(xs: &[&str]) -> HashSet<String> {
    xs.iter().map(|s| s.to_string()).collect()
}
fn get_path(e: &Env, os: Os) -> String {
    get_env(e, "PATH", os).unwrap_or_default().to_string()
}

/// The macOS world of the TS test.
fn world() -> World {
    World {
        os: Os::Mac,
        home: "/Users/a".into(),
        env: env(&[("PATH", "/usr/bin:/bin"), ("SHELL", "/bin/zsh")]),
        files: HashSet::new(),
        dirs: HashMap::new(),
        texts: HashMap::new(),
        registry: None,
        clock: 1_000_000,
        calls: vec![],
        shell: None,
        probe_profile: None,
        stamp: "1".into(),
        versions_file: None,
        paint: tokio::sync::watch::channel(true).0,
    }
}

/// The Windows world of the TS test.
fn win() -> World {
    World {
        os: Os::Windows,
        home: "C:\\Users\\a".into(),
        env: env(&[
            ("Path", "C:\\Windows"),
            ("PATHEXT", ".COM;.EXE;.BAT;.CMD"),
            ("USERPROFILE", "C:\\Users\\a"),
            ("APPDATA", "C:\\Users\\a\\AppData\\Roaming"),
            ("ComSpec", "C:\\Windows\\System32\\cmd.exe"),
        ]),
        ..world()
    }
}

struct T {
    fake: Arc<Fake>,
    d: Arc<CliDetector>,
}

impl T {
    fn calls(&self) -> Vec<ExecRequest> {
        self.fake.w.lock().calls.clone()
    }
    fn w(&self) -> parking_lot::MutexGuard<'_, World> {
        self.fake.w.lock()
    }
    async fn get(&self, cli: CliId) -> CliStatus {
        self.d.get(cli, GetOptions::default()).await
    }
}

fn detector(w: World, exec: ExecFn) -> T {
    let fake = Arc::new(Fake { w: Mutex::new(w), exec: Mutex::new(exec) });
    let d = CliDetector::new(fake.clone());
    T { fake, d }
}

fn plain(w: World) -> T {
    detector(w, sync_exec(|_| version_ok()))
}

use CliId::{Claude, Codex};

// ── macOS ────────────────────────────────────────────────────────────────────

#[tokio::test]
async fn finds_a_cli_in_a_known_install_directory_that_is_not_on_the_app_path_and_verifies_its_version() {
    let t = plain(World { files: set(&["/Users/a/.local/bin/claude"]), ..world() });
    let s = t.get(Claude).await;
    assert_eq!(s.state, CliState::Found);
    assert_eq!(s.path.as_deref(), Some("/Users/a/.local/bin/claude"));
    assert_eq!(s.version.as_deref(), Some("2.1.211"));
    assert_eq!(s.source, Some(CliSource::Known));
    let calls = t.calls();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].args, vec!["--version"]);
    assert_eq!(calls[0].timeout_ms, 5000);
    // the binary's directory is on the PATH of the version check (shims start `node` from there)
    assert_eq!(get_path(&calls[0].env, Os::Mac).split(':').next(), Some("/Users/a/.local/bin"));
}

#[tokio::test]
async fn finds_a_cli_through_the_path_walk() {
    let t = plain(World {
        env: env(&[("PATH", "/usr/bin:/custom/bin"), ("SHELL", "/bin/zsh")]),
        files: set(&["/custom/bin/codex"]),
        ..world()
    });
    let s = t.get(Codex).await;
    assert_eq!((s.state, s.path.as_deref(), s.source), (CliState::Found, Some("/custom/bin/codex"), Some(CliSource::Path)));
}

#[tokio::test]
async fn finds_the_newest_nvm_version_and_an_npm_prefix_from_npmrc() {
    let mut w = world();
    w.dirs.insert("/Users/a/.nvm/versions/node".into(), vec!["v18.1.0".into(), "v20.5.0".into()]);
    w.files = set(&["/Users/a/.nvm/versions/node/v20.5.0/bin/claude", "/Users/a/.npm-g/bin/codex"]);
    w.texts.insert("/Users/a/.npmrc".into(), "prefix=~/.npm-g".into());
    let t = plain(w);
    assert_eq!(t.get(Claude).await.path.as_deref(), Some("/Users/a/.nvm/versions/node/v20.5.0/bin/claude"));
    assert_eq!(t.get(Codex).await.path.as_deref(), Some("/Users/a/.npm-g/bin/codex"));
}

#[tokio::test]
async fn finds_a_cli_only_through_the_login_shell_probe_and_runs_the_probe_once_for_both_clis() {
    let t = detector(
        World { files: set(&["/opt/tools/claude", "/opt/tools/codex"]), ..world() },
        sync_exec(|r| if is_probe(r) { probe_out("/usr/bin:/opt/tools", "/opt/tools/claude", "") } else { version_ok() }),
    );
    let (claude, codex) = tokio::join!(t.get(Claude), t.get(Codex));
    assert_eq!(
        (claude.state, claude.path.as_deref(), claude.source),
        (CliState::Found, Some("/opt/tools/claude"), Some(CliSource::Shell))
    );
    assert_eq!(
        (codex.state, codex.path.as_deref(), codex.source),
        (CliState::Found, Some("/opt/tools/codex"), Some(CliSource::Shell))
    );
    let probes: Vec<_> = t.calls().into_iter().filter(is_probe).collect();
    assert_eq!(probes.len(), 1);
    assert_eq!(probes[0].file, "/bin/zsh");
    assert_eq!(probes[0].timeout_ms, 5000);
}

#[tokio::test]
async fn reports_missing_only_when_every_place_was_searched() {
    let t = detector(world(), sync_exec(|r| if is_probe(r) { probe_out("/usr/bin:/bin", "", "") } else { version_ok() }));
    let s = t.get(Claude).await;
    assert_eq!((s.state, s.reason), (CliState::Missing, Some(CliReason::NotOnPath)));
}

#[tokio::test]
async fn never_reports_missing_when_the_login_shell_resolves_the_name_to_an_alias_or_function() {
    let aliased = |value: &'static str| {
        detector(world(), sync_exec(move |r| if is_probe(r) { probe_out("/usr/bin:/bin", value, "") } else { version_ok() }))
    };
    for value in ["alias claude='/opt/x/claude --flag'", "claude", "claude is a shell function"] {
        let s = aliased(value).get(Claude).await;
        assert_eq!((s.state, s.reason), (CliState::Unknown, Some(CliReason::ShellAlias)), "{value}");
    }
    // the other CLI of the same probe is still judged on its own
    assert_eq!(aliased("alias claude='x'").get(Codex).await.state, CliState::Missing);
}

#[tokio::test]
async fn probes_with_the_shell_the_cells_run_not_shell() {
    let probe_exec = || sync_exec(|r| if is_probe(r) { probe_out("/usr/bin:/bin", "", "") } else { version_ok() });
    let t = detector(World { files: set(&["/bin/bash"]), shell: Some("bash".into()), ..world() }, probe_exec());
    t.get(Claude).await;
    assert_eq!(t.calls().into_iter().find(is_probe).unwrap().file, "/bin/bash");
    let zsh = detector(
        World {
            env: env(&[("PATH", "/usr/bin:/bin"), ("SHELL", "/bin/bash")]),
            files: set(&["/bin/zsh"]),
            shell: Some("zsh".into()),
            ..world()
        },
        probe_exec(),
    );
    zsh.get(Claude).await;
    assert_eq!(zsh.calls().into_iter().find(is_probe).unwrap().file, "/bin/zsh");
    // a configured shell that is not there falls back to $SHELL
    let absent = detector(World { shell: Some("bash".into()), ..world() }, probe_exec());
    absent.get(Claude).await;
    assert_eq!(absent.calls().into_iter().find(is_probe).unwrap().file, "/bin/zsh");
}

#[tokio::test]
async fn fails_open_unknown_when_the_login_shell_probe_times_out_or_the_shell_is_unsupported() {
    let timed_out = detector(world(), sync_exec(|_| res(false, "", true)));
    let s = timed_out.get(Claude).await;
    assert_eq!((s.state, s.reason), (CliState::Unknown, Some(CliReason::Timeout)));
    let unsupported = plain(World { env: env(&[("PATH", "/usr/bin"), ("SHELL", "/opt/homebrew/bin/nu")]), ..world() });
    let s = unsupported.get(Claude).await;
    assert_eq!((s.state, s.reason), (CliState::Unknown, Some(CliReason::ProbeFailed)));
    assert!(unsupported.calls().is_empty());
}

#[tokio::test]
async fn treats_a_binary_whose_version_check_fails_or_times_out_as_found_but_unverified() {
    let t = detector(World { files: set(&["/usr/local/bin/claude"]), ..world() }, sync_exec(|_| res(false, "", true)));
    let s = t.get(Claude).await;
    assert_eq!((s.state, s.reason, s.version), (CliState::Found, Some(CliReason::Timeout), None));
    let failed = detector(World { files: set(&["/usr/local/bin/claude"]), ..world() }, sync_exec(|_| res(false, "boom", false)));
    let s = failed.get(Claude).await;
    assert_eq!((s.state, s.reason), (CliState::Found, Some(CliReason::VersionFailed)));
}

#[tokio::test]
async fn never_exposes_anything_but_the_parsed_version_of_the_output() {
    let t = detector(
        World { files: set(&["/usr/local/bin/claude"]), ..world() },
        sync_exec(|_| res(true, "token sk-ant-123 1.2.3 more", false)),
    );
    let s = t.get(Claude).await;
    assert!(!serde_json::to_string(&s).unwrap().contains("sk-ant"));
    assert_eq!(s.version.as_deref(), Some("1.2.3"));
}

// ── Windows ──────────────────────────────────────────────────────────────────

#[tokio::test]
async fn finds_claude_exe_in_the_documented_local_bin_and_asks_it_through_cmd_exe() {
    let t = plain(World { files: set(&["C:\\Users\\a\\.local\\bin\\claude.exe"]), ..win() });
    let s = t.get(Claude).await;
    assert_eq!(
        (s.state, s.path.as_deref(), s.source),
        (CliState::Found, Some("C:\\Users\\a\\.local\\bin\\claude.exe"), Some(CliSource::Known))
    );
    let c = &t.calls()[0];
    assert_eq!(c.file, "C:\\Windows\\System32\\cmd.exe");
    assert_eq!(c.args, vec!["/d", "/s", "/c", "\"\"C:\\Users\\a\\.local\\bin\\claude.exe\" --version\""]);
    assert!(c.verbatim);
}

#[tokio::test]
async fn runs_an_exe_directly_when_its_path_cannot_be_quoted_for_cmd_exe() {
    let t = plain(World {
        files: set(&["C:\\100%\\claude.exe"]),
        env: env(&[("Path", "C:\\100%"), ("PATHEXT", ".EXE"), ("ComSpec", "C:\\Windows\\System32\\cmd.exe")]),
        ..win()
    });
    let s = t.get(Claude).await;
    assert_eq!((s.state, s.version.as_deref()), (CliState::Found, Some("2.1.211")));
    let c = &t.calls()[0];
    assert_eq!(c.file, "C:\\100%\\claude.exe");
    assert_eq!(c.args, vec!["--version"]);
    assert!(!c.verbatim);
}

#[tokio::test]
async fn runs_an_npm_cmd_shim_through_cmd_exe_with_a_safely_quoted_command_line() {
    let t = plain(World { files: set(&["C:\\Users\\a\\AppData\\Roaming\\npm\\codex.cmd"]), ..win() });
    let s = t.get(Codex).await;
    assert_eq!((s.state, s.path.as_deref()), (CliState::Found, Some("C:\\Users\\a\\AppData\\Roaming\\npm\\codex.cmd")));
    let c = &t.calls()[0];
    assert_eq!(c.file, "C:\\Windows\\System32\\cmd.exe");
    assert_eq!(c.args, vec!["/d", "/s", "/c", "\"\"C:\\Users\\a\\AppData\\Roaming\\npm\\codex.cmd\" --version\""]);
    assert!(c.verbatim);
}

#[tokio::test]
async fn quotes_a_shim_path_so_that_ampersand_in_a_folder_name_works_and_refuses_what_cannot_be_quoted() {
    let amp = plain(World {
        files: set(&["C:\\Users\\R&D\\x\\claude.cmd"]),
        env: env(&[("Path", "C:\\Users\\R&D\\x"), ("PATHEXT", ".CMD"), ("ComSpec", "C:\\Windows\\System32\\cmd.exe")]),
        ..win()
    });
    let s = amp.get(Claude).await;
    assert_eq!((s.state, s.version.as_deref()), (CliState::Found, Some("2.1.211")));
    assert_eq!(amp.calls()[0].args, vec!["/d", "/s", "/c", "\"\"C:\\Users\\R&D\\x\\claude.cmd\" --version\""]);
    let percent =
        plain(World { files: set(&["C:\\100%\\claude.cmd"]), env: env(&[("Path", "C:\\100%"), ("PATHEXT", ".CMD")]), ..win() });
    let s = percent.get(Claude).await;
    assert_eq!((s.state, s.reason), (CliState::Found, Some(CliReason::VersionFailed)));
    assert!(percent.calls().is_empty());
}

#[tokio::test]
async fn picks_up_a_directory_only_the_registry_path_has() {
    let t = plain(World {
        registry: Some(Some(RegistryPath { machine: Some("C:\\Windows".into()), user: Some("%USERPROFILE%\\tools".into()) })),
        files: set(&["C:\\Users\\a\\tools\\claude.exe"]),
        ..win()
    });
    let s = t.get(Claude).await;
    assert_eq!(
        (s.state, s.source, s.path.as_deref()),
        (CliState::Found, Some(CliSource::Path), Some("C:\\Users\\a\\tools\\claude.exe"))
    );
}

#[tokio::test]
async fn reports_missing_with_a_readable_registry_and_unknown_when_the_registry_cannot_be_read() {
    let exec = || sync_exec(|r| if is_win_probe(r) { win_probe("", "") } else { version_ok() });
    let readable = detector(
        World { registry: Some(Some(RegistryPath { machine: Some("C:\\Windows".into()), user: None })), ..win() },
        exec(),
    );
    assert_eq!(readable.get(Claude).await.state, CliState::Missing);
    let broken = detector(World { registry: Some(None), ..win() }, exec());
    let s = broken.get(Claude).await;
    assert_eq!((s.state, s.reason), (CliState::Unknown, Some(CliReason::RegistryFailed)));
}

#[tokio::test]
async fn refreshes_the_cell_path_from_the_registry_without_reordering_it_and_keeps_the_path_key() {
    let t = plain(World {
        registry: Some(Some(RegistryPath {
            machine: Some("C:\\Windows;C:\\Machine".into()),
            user: Some("%USERPROFILE%\\Other".into()),
        })),
        files: set(&["C:\\Users\\a\\.local\\bin\\claude.exe"]),
        ..win()
    });
    t.get(Claude).await;
    let e = t.d.apply_env(env(&[("Path", "C:\\Windows;C:\\Mine"), ("MC_CELL_ID", "c1")]), Some(Claude)).await;
    assert_eq!(
        e.iter().filter(|(k, _)| k.eq_ignore_ascii_case("path")).map(|(k, _)| k.as_str()).collect::<Vec<_>>(),
        vec!["Path"]
    );
    // the detected dir goes in front, the rest keeps its order, registry-only entries come last
    assert_eq!(get_path(&e, Os::Windows), "C:\\Users\\a\\.local\\bin;C:\\Windows;C:\\Mine;C:\\Machine;C:\\Users\\a\\Other");
    assert_eq!(get_env(&e, "MC_CELL_ID", Os::Windows), Some("c1"));
}

#[tokio::test]
async fn does_not_touch_a_path_that_already_has_everything() {
    let t = plain(World {
        registry: Some(Some(RegistryPath { machine: Some("C:\\Windows".into()), user: None })),
        files: set(&["C:\\Windows\\claude.exe"]),
        ..win()
    });
    t.get(Claude).await;
    assert_eq!(get_path(&t.d.apply_env(env(&[("Path", "C:\\Windows")]), Some(Claude)).await, Os::Windows), "C:\\Windows");
}

/// The Windows world of the profile-probe cases (the probe answer comes from `probed_exec`).
fn probed() -> World {
    World { files: set(&["C:\\Tools\\claude.exe"]), shell: Some("powershell".into()), ..win() }
}

fn probed_exec(claude: &'static str) -> ExecFn {
    sync_exec(move |r| if is_win_probe(r) { win_probe(claude, "") } else { version_ok() })
}

#[tokio::test]
async fn finds_an_application_the_profile_put_on_the_path_and_verifies_it() {
    let t = detector(probed(), probed_exec("Application|C:\\Tools\\claude.exe"));
    let s = t.get(Claude).await;
    assert_eq!(
        (s.state, s.path.as_deref(), s.source, s.version.as_deref()),
        (CliState::Found, Some("C:\\Tools\\claude.exe"), Some(CliSource::Shell), Some("2.1.211"))
    );
    let probe = t.calls().into_iter().find(is_win_probe).unwrap();
    assert_eq!(probe.file, "powershell.exe");
    assert!(probe.args.contains(&"-Command".to_string()));
    assert!(!probe.args.contains(&"-NoProfile".to_string())); // the profile is the point
    assert_eq!(probe.timeout_ms, 8000);
}

#[tokio::test]
async fn treats_an_alias_function_or_script_as_unknown_never_as_missing() {
    for kind in ["Alias|claude-real", "Function|", "ExternalScript|C:\\Tools\\claude.ps1", "Cmdlet|"] {
        let t = detector(probed(), probed_exec(kind));
        let s = t.get(Claude).await;
        assert_eq!((s.state, s.reason), (CliState::Unknown, Some(CliReason::ShellAlias)), "{kind}");
    }
}

#[tokio::test]
async fn is_missing_only_when_the_shell_itself_ran_and_knows_nothing() {
    assert_eq!(detector(probed(), probed_exec("")).get(Claude).await.state, CliState::Missing);
    let broken = detector(probed(), sync_exec(|_| res(false, "", true)));
    let s = broken.get(Claude).await;
    assert_eq!((s.state, s.reason), (CliState::Unknown, Some(CliReason::Timeout)));
    let no_output = detector(probed(), sync_exec(|_| res(true, "garbage", false)));
    let s = no_output.get(Claude).await;
    assert_eq!((s.state, s.reason), (CliState::Unknown, Some(CliReason::ProbeFailed)));
}

#[tokio::test]
async fn runs_one_probe_for_both_clis_and_none_when_the_binary_is_found_on_the_path() {
    let t = detector(probed(), probed_exec(""));
    tokio::join!(t.get(Claude), t.get(Codex));
    assert_eq!(t.calls().iter().filter(|c| is_win_probe(c)).count(), 1);
    let hit = plain(World { files: set(&["C:\\Windows\\claude.exe"]), shell: Some("powershell".into()), ..win() });
    hit.get(Claude).await;
    assert_eq!(hit.calls().iter().filter(|c| is_win_probe(c)).count(), 0);
}

#[tokio::test]
async fn uses_pwsh_for_the_pwsh_shell_falling_back_to_windows_powershell_and_skips_the_probe_for_cmd() {
    let t = detector(World { shell: Some("pwsh".into()), ..probed() }, probed_exec("Application|C:\\Tools\\claude.exe"));
    t.get(Claude).await;
    assert_eq!(t.calls().into_iter().find(is_win_probe).unwrap().file, "pwsh.exe");
    let fallback = detector(
        World { shell: Some("pwsh".into()), ..probed() },
        sync_exec(|r| match r.file.as_str() {
            "pwsh.exe" => res(false, "", false),
            "powershell.exe" => win_probe("Application|C:\\Tools\\claude.exe", ""),
            _ => version_ok(),
        }),
    );
    let s = fallback.get(Claude).await;
    assert_eq!((s.state, s.source), (CliState::Found, Some(CliSource::Shell)));
    let cmd = detector(World { shell: Some("cmd".into()), ..probed() }, probed_exec("Application|C:\\Tools\\claude.exe"));
    assert_eq!(cmd.get(Claude).await.state, CliState::Missing);
    assert_eq!(cmd.calls().iter().filter(|c| is_win_probe(c)).count(), 0);
}

#[tokio::test]
async fn dot_sources_the_test_profile_instead_of_the_real_one_when_asked() {
    let t = detector(World { probe_profile: Some("D:\\lab\\profile.ps1".into()), ..probed() }, probed_exec(""));
    t.get(Claude).await;
    let probe = t.calls().into_iter().find(is_win_probe).unwrap();
    assert!(probe.args.contains(&"-NoProfile".to_string()));
    assert!(probe.args.last().unwrap().contains(". 'D:\\lab\\profile.ps1'; "));
    let off =
        detector(World { probe_profile: Some("none".into()), ..probed() }, probed_exec("Application|C:\\Tools\\claude.exe"));
    assert_eq!(off.get(Claude).await.state, CliState::Missing);
    assert!(off.calls().is_empty());
}

// ── applyEnv on POSIX ────────────────────────────────────────────────────────

#[tokio::test]
async fn prepends_the_detected_directory_only_when_the_path_lacks_it_and_leaves_shell_cells_alone() {
    let t = plain(World { files: set(&["/Users/a/.local/bin/claude"]), ..world() });
    t.get(Claude).await;
    let p = |e: Env| get_path(&e, Os::Mac);
    assert_eq!(p(t.d.apply_env(env(&[("PATH", "/usr/bin:/bin")]), Some(Claude)).await), "/Users/a/.local/bin:/usr/bin:/bin");
    assert_eq!(p(t.d.apply_env(env(&[("PATH", "/x:/Users/a/.local/bin")]), Some(Claude)).await), "/x:/Users/a/.local/bin");
    assert_eq!(p(t.d.apply_env(env(&[("PATH", "/usr/bin")]), None).await), "/usr/bin");
}

// ── cache ────────────────────────────────────────────────────────────────────

#[tokio::test]
async fn shares_one_detection_between_concurrent_callers() {
    let t = plain(World { files: set(&["/usr/local/bin/claude"]), ..world() });
    let (a, b, c) = tokio::join!(t.get(Claude), t.get(Claude), t.get(Claude));
    assert_eq!(a, b);
    assert_eq!(b, c);
    assert_eq!(t.calls().len(), 1);
}

async fn wait_until(mut f: impl FnMut() -> bool) {
    for _ in 0..2000 {
        if f() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(1)).await;
    }
    panic!("condition not reached");
}

#[tokio::test]
async fn keeps_found_for_10_minutes_then_serves_the_stale_value_while_re_verifying_in_the_background() {
    let t = plain(World { files: set(&["/usr/local/bin/claude"]), ..world() });
    t.get(Claude).await;
    t.w().clock += FOUND_TTL_MS - 1;
    t.get(Claude).await;
    assert_eq!(t.calls().len(), 1);
    t.w().clock += 2;
    let stale = t.get(Claude).await;
    assert_eq!(stale.state, CliState::Found);
    wait_until(|| t.calls().len() == 2).await;
}

#[tokio::test]
async fn keeps_missing_for_30_seconds_and_then_looks_again() {
    let t = detector(world(), sync_exec(|r| if is_probe(r) { probe_out("/usr/bin", "", "") } else { version_ok() }));
    assert_eq!(t.get(Claude).await.state, CliState::Missing);
    let probes = || t.calls().iter().filter(|c| is_probe(c)).count();
    assert_eq!(probes(), 1);
    t.w().clock += MISSING_TTL_MS - 1;
    t.get(Claude).await;
    assert_eq!(probes(), 1);
    t.w().files.insert("/Users/a/.local/bin/claude".into());
    t.w().clock += 2;
    assert_eq!(t.get(Claude).await.state, CliState::Found);
}

#[tokio::test]
async fn invalidate_recheck_forget_the_cache_and_the_login_shell_snapshot() {
    let t = detector(world(), sync_exec(|r| if is_probe(r) { probe_out("/usr/bin", "", "") } else { version_ok() }));
    t.get(Claude).await;
    t.w().files.insert("/usr/local/bin/claude".into());
    assert_eq!(t.get(Claude).await.state, CliState::Missing); // still cached
    assert_eq!(t.d.recheck(Some(Claude)).await[Claude.as_str()].state, CliState::Found);
    assert_eq!(t.d.peek(Claude).unwrap().path.as_deref(), Some("/usr/local/bin/claude"));
    t.d.invalidate(None);
    assert!(t.d.peek(Claude).is_none());
    assert!(t.d.snapshot().is_empty());
}

#[tokio::test]
async fn does_not_let_an_older_slower_detection_overwrite_a_newer_recheck() {
    let (release, gate) = tokio::sync::oneshot::channel::<()>();
    let gate = Arc::new(Mutex::new(Some(gate)));
    let exec: ExecFn = Arc::new(move |_r| {
        let first = gate.lock().take();
        async move {
            if let Some(g) = first {
                let _ = g.await;
            }
            version_ok()
        }
        .boxed()
    });
    let t = detector(World { files: set(&["/usr/local/bin/claude"]), ..world() }, exec);
    let d = t.d.clone();
    let old = tokio::spawn(async move { d.get(Claude, GetOptions::default()).await });
    wait_until(|| t.calls().len() == 1).await;
    t.d.recheck(Some(Claude)).await;
    let _ = release.send(());
    old.await.unwrap();
    assert_eq!(t.d.peek(Claude).unwrap().state, CliState::Found);
}

#[tokio::test(start_paused = true)]
async fn returns_unknown_instead_of_blocking_when_a_detection_is_slower_than_the_caller_is_willing_to_wait() {
    let exec: ExecFn = Arc::new(|_| futures::future::pending::<ExecResult>().boxed()); // the probe never answers
    let t = detector(world(), exec);
    let s = t.d.get(Claude, GetOptions { wait_ms: 1000, force: false }).await;
    assert_eq!((s.state, s.reason), (CliState::Unknown, Some(CliReason::Timeout)));
}

#[tokio::test]
async fn notifies_listeners_about_changes_only() {
    let t = detector(
        World { files: set(&["/usr/local/bin/claude"]), ..world() },
        sync_exec(|r| if is_probe(r) { probe_out("/usr/bin", "", "") } else { version_ok() }),
    );
    let seen = Arc::new(Mutex::new(Vec::new()));
    let s2 = seen.clone();
    t.d.on_change(move |map| {
        s2.lock().push((map.get(Claude.as_str()).map(|s| s.state), map.get(Codex.as_str()).map(|s| s.state)))
    });
    t.get(Claude).await;
    t.d.recheck(Some(Claude)).await; // same result again: no second notification
    t.get(Codex).await; // codex is new (missing)
    assert_eq!(*seen.lock(), vec![(Some(CliState::Found), None), (Some(CliState::Found), Some(CliState::Missing))]);
}

// ── beyond the TS cases ──────────────────────────────────────────────────────

#[tokio::test(start_paused = true)]
async fn a_detection_the_caller_stopped_waiting_for_still_lands_in_the_cache() {
    let exec: ExecFn = Arc::new(|_| {
        async {
            tokio::time::sleep(Duration::from_millis(3000)).await;
            version_ok()
        }
        .boxed()
    });
    let t = detector(World { files: set(&["/usr/local/bin/claude"]), ..world() }, exec);
    let s = t.d.get(Claude, GetOptions { wait_ms: 1000, force: false }).await;
    assert_eq!(s.state, CliState::Unknown);
    tokio::time::sleep(Duration::from_millis(2500)).await;
    assert_eq!(t.d.peek(Claude).map(|s| s.state), Some(CliState::Found));
}

#[tokio::test]
async fn a_failed_registry_read_is_retried_on_the_next_spawn_and_focus_forgets_a_good_one() {
    let t = plain(World { registry: Some(None), ..win() });
    assert_eq!(t.d.apply_env(env(&[("Path", "C:\\A")]), None).await, env(&[("Path", "C:\\A")]));
    t.w().registry = Some(Some(RegistryPath { machine: Some("C:\\B".into()), user: None }));
    // the failed read was not cached
    assert_eq!(get_path(&t.d.apply_env(env(&[("Path", "C:\\A")]), None).await, Os::Windows), "C:\\A;C:\\B");
    t.w().registry = Some(Some(RegistryPath { machine: Some("C:\\C".into()), user: None }));
    // a good read is kept for a minute ...
    assert_eq!(get_path(&t.d.apply_env(env(&[("Path", "C:\\A")]), None).await, Os::Windows), "C:\\A;C:\\B");
    // ... unless a window focus forgot it
    t.d.invalidate_registry();
    assert_eq!(get_path(&t.d.apply_env(env(&[("Path", "C:\\A")]), None).await, Os::Windows), "C:\\A;C:\\C");
    t.w().registry = Some(Some(RegistryPath { machine: Some("C:\\D".into()), user: None }));
    t.w().clock += REGISTRY_TTL_MS + 1;
    assert_eq!(get_path(&t.d.apply_env(env(&[("Path", "C:\\A")]), None).await, Os::Windows), "C:\\A;C:\\D");
}

#[tokio::test]
async fn version_for_asks_the_binary_a_cell_path_really_runs() {
    let t = plain(World { files: set(&["/Users/a/.local/bin/claude", "/old/bin/claude"]), ..world() });
    t.get(Claude).await;
    // the detected folder first on the PATH: the detected version, no extra run
    let v = t.d.version_for(Claude, &env(&[("PATH", "/Users/a/.local/bin:/old/bin")]), 2000).await;
    assert_eq!(v.as_deref(), Some("2.1.211"));
    assert_eq!(t.calls().len(), 1);
    // an older install earlier on the PATH is asked itself, once (cached per path)
    *t.fake.exec.lock() = sync_exec(|_| res(true, "1.0.0 (Claude Code)", false));
    let v = t.d.version_for(Claude, &env(&[("PATH", "/old/bin:/Users/a/.local/bin")]), 2000).await;
    assert_eq!(v.as_deref(), Some("1.0.0"));
    let v = t.d.version_for(Claude, &env(&[("PATH", "/old/bin")]), 2000).await;
    assert_eq!(v.as_deref(), Some("1.0.0"));
    assert_eq!(t.calls().len(), 2);
    assert_eq!(t.calls()[1].env.iter().find(|(k, _)| k == "PATH").unwrap().1.split(':').next(), Some("/old/bin"));
}

// hook-fallback "the claude version a cell really runs" (H2: the version picks the cell's hook form)
#[tokio::test]
async fn takes_the_first_path_entry_the_cell_shell_would_run_not_the_newer_install_the_detection_prefers() {
    use crate::hooks::claude::{ClaudeHookForm, claude_hook_form};
    let t = detector(
        World { files: set(&["/Users/a/.local/bin/claude", "/opt/old/bin/claude"]), ..world() },
        sync_exec(|r| match r.file.as_str() {
            "/Users/a/.local/bin/claude" => res(true, "2.1.310 (Claude Code)\n", false),
            "/opt/old/bin/claude" => res(true, "2.1.50 (Claude Code)\n", false),
            _ => res(false, "", false),
        }),
    );
    assert_eq!(t.get(Claude).await.version.as_deref(), Some("2.1.310"));
    let old_runs = |t: &T| t.calls().iter().filter(|c| c.file == "/opt/old/bin/claude").count();
    let cell = env(&[("PATH", "/opt/old/bin:/Users/a/.local/bin:/usr/bin")]);
    let v = t.d.version_for(Claude, &cell, 2000).await;
    assert_eq!(v.as_deref(), Some("2.1.50"));
    assert_eq!(claude_hook_form(v.as_deref()), ClaudeHookForm::Shell);
    assert_eq!(t.d.version_for(Claude, &cell, 2000).await.as_deref(), Some("2.1.50"));
    assert_eq!(old_runs(&t), 1, "cached per path");
    // The detected binary first on the PATH: no extra process.
    let v = t.d.version_for(Claude, &env(&[("PATH", "/Users/a/.local/bin:/opt/old/bin")]), 2000).await;
    assert_eq!(v.as_deref(), Some("2.1.310"));
    // Not on the PATH at all (an alias, a login-shell PATH): the detection stands.
    assert_eq!(t.d.version_for(Claude, &env(&[("PATH", "/usr/bin")]), 2000).await.as_deref(), Some("2.1.310"));
    assert_eq!(old_runs(&t), 1);
}

#[tokio::test]
async fn gives_up_after_wait_ms_an_unknown_version_means_command_hooks() {
    use crate::hooks::claude::{ClaudeHookForm, claude_hook_form};
    let exec: ExecFn = Arc::new(|r: &ExecRequest| {
        if r.file == "/opt/old/bin/claude" { futures::future::pending().boxed() } else { async { version_ok() }.boxed() }
    });
    let t = detector(World { files: set(&["/Users/a/.local/bin/claude", "/opt/old/bin/claude"]), ..world() }, exec);
    t.get(Claude).await;
    let found = t.d.version_for(Claude, &env(&[("PATH", "/opt/old/bin:/Users/a/.local/bin")]), 20).await;
    assert_eq!(found, None);
    assert_eq!(claude_hook_form(found.as_deref()), ClaudeHookForm::Shell);
}

// ── 1.3.0: every registry provider (overrides, traps, fixed fallbacks) ──────

fn pid(id: &str) -> unimux_providers::ProviderId {
    unimux_providers::ProviderId::new(id).unwrap()
}

#[tokio::test]
async fn finds_a_new_provider_on_the_path_by_its_registry_binary() {
    let t = plain(World {
        env: env(&[("PATH", "/usr/bin:/opt/bin"), ("SHELL", "/bin/zsh")]),
        files: set(&["/opt/bin/cursor-agent"]),
        ..world()
    });
    let s = t.d.get_provider(&pid("cursor"), GetOptions::default()).await;
    assert_eq!((s.state, s.path.as_deref(), s.source), (CliState::Found, Some("/opt/bin/cursor-agent"), Some(CliSource::Path)));
    assert_eq!(s.cli.as_str(), "cursor");
}

#[tokio::test]
async fn trap_binary_on_path_is_refused() {
    // The editor launcher `cursor` is on PATH and the user pointed the override at it by mistake.
    let mut w =
        World { env: env(&[("PATH", "/usr/bin:/opt/bin"), ("SHELL", "/bin/zsh")]), files: set(&["/opt/bin/cursor"]), ..world() };
    w.env.push(("UNIMUX_CURSOR_PATH".into(), "/opt/bin/cursor".into()));
    let t = plain(w);
    let s = t.d.get_provider(&pid("cursor"), GetOptions::default()).await;
    assert_eq!((s.state, s.reason), (CliState::Missing, Some(CliReason::Trap)));
    assert!(t.calls().is_empty(), "a trap is never executed");
}

#[tokio::test]
async fn antigravity_is_only_found_in_its_fixed_folder() {
    let on_path = plain(World {
        env: env(&[("PATH", "/usr/bin:/opt/bin"), ("SHELL", "/bin/zsh")]),
        files: set(&["/opt/bin/antigravity"]),
        ..world()
    });
    let s = on_path.d.get_provider(&pid("antigravity"), GetOptions::default()).await;
    assert_eq!(s.state, CliState::Missing);
    let fixed = unimux_providers::registry().get("antigravity").unwrap().mac_fallbacks[0].clone();
    let path = format!("{fixed}/antigravity");
    let in_folder = plain(World { files: set(&[path.as_str()]), ..world() });
    let s = in_folder.d.get_provider(&pid("antigravity"), GetOptions::default()).await;
    assert_eq!((s.state, s.path.as_deref(), s.source), (CliState::Found, Some(path.as_str()), Some(CliSource::Fallback)));
}

#[tokio::test]
async fn binary_override_wins_and_a_missing_override_is_reported() {
    let t = plain(World { files: set(&["/Users/a/tools/opencode", "/Users/a/.local/bin/opencode"]), ..world() });
    t.d.set_binary_overrides([("opencode".to_string(), "/Users/a/tools/opencode".to_string())].into());
    let s = t.d.get_provider(&pid("opencode"), GetOptions::default()).await;
    assert_eq!((s.path.as_deref(), s.source), (Some("/Users/a/tools/opencode"), Some(CliSource::Override)));
    t.d.set_binary_overrides([("opencode".to_string(), "/nope/opencode".to_string())].into());
    let s = t.d.get_provider(&pid("opencode"), GetOptions::default()).await;
    assert_eq!((s.state, s.reason), (CliState::Missing, Some(CliReason::OverrideMissing)));
}

#[tokio::test]
async fn claude_and_codex_statuses_are_unchanged_by_provider_keys() {
    let t = plain(World { files: set(&["/Users/a/.local/bin/claude", "/Users/a/.local/bin/codex"]), ..world() });
    t.get(Claude).await;
    t.get(Codex).await;
    let json = serde_json::to_string(&t.d.snapshot()).unwrap();
    assert_eq!(
        json,
        r#"{"claude":{"cli":"claude","state":"found","path":"/Users/a/.local/bin/claude","version":"2.1.211","source":"known","checkedAt":1000000},"codex":{"cli":"codex","state":"found","path":"/Users/a/.local/bin/codex","version":"2.1.211","source":"known","checkedAt":1000000}}"#
    );
}

#[tokio::test]
async fn windows_fallback_uses_localappdata() {
    let dir = "C:\\Users\\a\\AppData\\Local\\Programs\\Antigravity\\bin";
    let mut w = win();
    w.env.push(("LOCALAPPDATA".into(), "C:\\Users\\a\\AppData\\Local".into()));
    w.files = set(&[&format!("{dir}\\antigravity.exe")]);
    let t = plain(w);
    let s = t.d.get_provider(&pid("antigravity"), GetOptions::default()).await;
    assert_eq!(s.source, Some(CliSource::Fallback));
}

#[tokio::test]
async fn a_provider_the_login_shell_resolves_is_found_through_the_one_binary_probe() {
    let t = detector(
        World { files: set(&["/Users/a/odd/goose"]), ..world() },
        sync_exec(|r| {
            if is_probe(r) && r.args[1].contains("__AJZ_BIN__") {
                res(true, "__AJZ_BIN__=/Users/a/odd/goose\n", false)
            } else if is_probe(r) {
                probe_out("/usr/bin:/bin", "", "")
            } else {
                res(true, "goose 1.9.0\n", false)
            }
        }),
    );
    let s = t.d.get_provider(&pid("goose"), GetOptions::default()).await;
    assert_eq!(
        (s.state, s.path.as_deref(), s.source, s.version.as_deref()),
        (CliState::Found, Some("/Users/a/odd/goose"), Some(CliSource::Shell), Some("1.9.0"))
    );
    // An alias is not a "missing" verdict.
    let t = detector(
        world(),
        sync_exec(|r| {
            if is_probe(r) && r.args[1].contains("__AJZ_BIN__") {
                res(true, "__AJZ_BIN__=alias goose='npx goose'\n", false)
            } else {
                probe_out("/usr/bin:/bin", "", "")
            }
        }),
    );
    let s = t.d.get_provider(&pid("goose"), GetOptions::default()).await;
    assert_eq!((s.state, s.reason), (CliState::Unknown, Some(CliReason::ShellAlias)));
}

#[tokio::test]
async fn a_provider_nowhere_is_missing_and_lands_in_the_string_keyed_map() {
    let t = detector(
        world(),
        sync_exec(|r| {
            if is_probe(r) && r.args[1].contains("__AJZ_BIN__") {
                res(true, "__AJZ_BIN__=\n", false)
            } else {
                probe_out("/usr/bin:/bin", "", "")
            }
        }),
    );
    let s = t.d.get_provider(&pid("mistral"), GetOptions::default()).await;
    assert_eq!((s.state, s.reason), (CliState::Missing, Some(CliReason::NotOnPath)));
    assert_eq!(t.d.peek_provider("mistral").map(|s| s.state), Some(CliState::Missing));
    // `vibe` is what was looked for.
    assert!(t.calls().iter().any(|c| c.args.get(1).is_some_and(|a| a.contains("command -v vibe"))));
    t.d.invalidate_provider(Some("mistral"));
    assert_eq!(t.d.peek_provider("mistral"), None);
}

#[tokio::test]
async fn a_windows_provider_found_by_the_powershell_probe() {
    let t = detector(
        World { files: set(&["C:\\tools\\gemini.cmd"]), ..win() },
        sync_exec(|r| {
            if is_win_probe(r) {
                res(true, "Loading personal profile...\r\n__AJZ_BIN__=Application|C:\\tools\\gemini.cmd\r\n", false)
            } else {
                version_ok()
            }
        }),
    );
    let s = t.d.get_provider(&pid("gemini"), GetOptions::default()).await;
    assert_eq!((s.state, s.path.as_deref(), s.source), (CliState::Found, Some("C:\\tools\\gemini.cmd"), Some(CliSource::Shell)));
    let env = t.d.apply_env_for(env(&[("Path", "C:\\Windows")]), Some(&pid("gemini"))).await;
    assert_eq!(get_path(&env, Os::Windows), "C:\\tools;C:\\Windows");
}

#[tokio::test]
async fn disabled_provider_is_never_probed() {
    let t = plain(World { files: set(&["/Users/a/.local/bin/gemini"]), ..world() });
    t.d.set_enabled_providers(BTreeSet::new());
    let s = t.d.get_provider(&pid("gemini"), GetOptions::default()).await;
    assert_eq!((s.state, s.reason), (CliState::Unknown, Some(CliReason::Disabled)));
    assert!(t.calls().is_empty());
}

#[tokio::test]
async fn new_provider_probes_wait_for_first_paint_and_run_three_at_a_time() {
    let ids = ["opencode", "gemini", "copilot", "cline", "qwen"];
    let files: Vec<String> = ids.iter().map(|b| format!("/Users/a/.local/bin/{b}")).collect();
    let live = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let peak = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let (l, p) = (live.clone(), peak.clone());
    let exec: ExecFn = Arc::new(move |_| {
        let (l, p) = (l.clone(), p.clone());
        async move {
            let n = l.fetch_add(1, SeqCst) + 1;
            p.fetch_max(n, SeqCst);
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            l.fetch_sub(1, SeqCst);
            version_ok()
        }
        .boxed()
    });
    let refs: Vec<&str> = files.iter().map(String::as_str).collect();
    let t = detector(World { files: set(&refs), paint: tokio::sync::watch::channel(false).0, ..world() }, exec);
    t.d.set_enabled_providers(ids.iter().map(|s| s.to_string()).collect());
    let d = t.d.clone();
    let all = tokio::spawn(async move {
        let pids: Vec<unimux_providers::ProviderId> = ids.iter().map(|id| pid(id)).collect();
        futures::future::join_all(pids.iter().map(|id| d.get_provider(id, GetOptions::default()))).await
    });
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    assert!(t.calls().is_empty(), "nothing runs before the first paint");
    t.fake.w.lock().paint.send_replace(true);
    let out = all.await.unwrap();
    assert!(out.iter().all(|s| s.state == CliState::Found));
    assert_eq!(peak.load(SeqCst), 3);
}

#[tokio::test]
async fn cmd_shim_without_a_version_falls_back_to_package_json() {
    let npm = "C:\\Users\\a\\AppData\\Roaming\\npm";
    let mut w = win();
    w.env = env(&[
        ("Path", npm),
        ("PATHEXT", ".COM;.EXE;.BAT;.CMD"),
        ("USERPROFILE", "C:\\Users\\a"),
        ("APPDATA", "C:\\Users\\a\\AppData\\Roaming"),
        ("ComSpec", "C:\\Windows\\System32\\cmd.exe"),
    ]);
    w.files = set(&[&format!("{npm}\\gemini.cmd")]);
    w.texts.insert(format!("{npm}\\node_modules\\@google\\gemini-cli\\package.json"), r#"{"version":"0.9.1"}"#.into());
    let t = detector(w, sync_exec(|_| res(false, "", true)));
    t.d.set_enabled_providers(["gemini".to_string()].into());
    let s = t.d.get_provider(&pid("gemini"), GetOptions::default()).await;
    assert_eq!((s.state, s.version.as_deref()), (CliState::Found, Some("0.9.1")));
}

/// OpenCode 1 and 2 are two npm packages, and only 2.x prints its version with a `v`.
#[tokio::test]
async fn both_lines_of_opencode_are_told_apart_for_the_endpoints_too() {
    let npm = "C:\\Users\\a\\AppData\\Roaming\\npm";
    let endpoint = serde_json::json!({ "id": "endpoint-lab", "name": "Lab", "baseUrl": "http://127.0.0.1:1/v1", "api": "openai", "model": "m", "secretEnv": [] });
    let world = |package: Option<&str>| {
        let mut w = win();
        w.env = env(&[
            ("Path", npm),
            ("PATHEXT", ".COM;.EXE;.BAT;.CMD"),
            ("USERPROFILE", "C:\\Users\\a"),
            ("ComSpec", "C:\\Windows\\System32\\cmd.exe"),
        ]);
        w.files = set(&[&format!("{npm}\\opencode.cmd")]);
        if let Some(package) = package {
            w.texts.insert(format!("{npm}\\node_modules\\{package}\\package.json"), r#"{"version":"1.19.6"}"#.into());
        }
        w
    };
    let version = async |t: &T| {
        let d = unimux_providers::custom::descriptor_for_endpoint(&endpoint).unwrap();
        t.d.set_custom_descriptors([("endpoint-lab".to_string(), d)].into());
        t.d.set_enabled_providers(["opencode".to_string(), "endpoint-lab".to_string()].into());
        let own = t.d.get_provider(&pid("opencode"), GetOptions::default()).await.version;
        assert_eq!(t.d.get_provider(&pid("endpoint-lab"), GetOptions::default()).await.version, own);
        own
    };
    for (printed, expected) in [("opencode v2.6.7\n", "2.6.7"), ("1.19.6\n", "1.19.6")] {
        assert_eq!(
            version(&detector(world(None), sync_exec(move |_| res(true, printed, false)))).await.as_deref(),
            Some(expected)
        );
    }
    let silent = detector(world(Some("opencode-ai")), sync_exec(|_| res(false, "", true)));
    assert_eq!(version(&silent).await.as_deref(), Some("1.19.6"));
}

/// `opencode upgrade --major` in a terminal keeps the path: only the program itself tells its version.
#[tokio::test]
async fn an_endpoint_that_starts_asks_its_program_for_the_version_again() {
    let endpoint = serde_json::json!({ "id": "endpoint-lab", "name": "Lab", "baseUrl": "http://127.0.0.1:1/v1", "api": "openai", "model": "m", "secretEnv": [] });
    let printed = Arc::new(Mutex::new(res(true, "1.19.6\n", false)));
    let now = printed.clone();
    let world = World { files: set(&["/usr/local/bin/opencode", "/usr/local/bin/gemini"]), ..world() };
    let t = detector(world, sync_exec(move |_| now.lock().clone()));
    let d = unimux_providers::custom::descriptor_for_endpoint(&endpoint).unwrap();
    t.d.set_custom_descriptors([("endpoint-lab".to_string(), d)].into());
    let version = async |id: &str| t.d.get_for_start(&pid(id), 7000).await.version;
    assert_eq!(version("endpoint-lab").await.as_deref(), Some("1.19.6"));
    assert_eq!(version("gemini").await.as_deref(), Some("1.19.6"));
    *printed.lock() = res(false, "", true);
    assert_eq!(version("endpoint-lab").await.as_deref(), Some("1.19.6"), "the same file, only slow");
    assert_eq!(t.d.peek_provider("endpoint-lab").unwrap().version.as_deref(), Some("1.19.6"));
    *printed.lock() = res(true, "opencode v2.6.7\n", false);
    assert_eq!(version("endpoint-lab").await.as_deref(), Some("2.6.7"), "the last version is only for a slow program");
    assert_eq!(t.d.peek_provider("endpoint-lab").unwrap().version.as_deref(), Some("2.6.7"));
    assert_eq!(version("gemini").await.as_deref(), Some("1.19.6"), "nothing depends on the version of the others");
}

/// `--version` over the limit, on a busy computer or with an antivirus scan.
#[tokio::test]
async fn an_opencode_too_slow_to_answer_has_the_version_it_told_before_while_its_file_is_the_same() {
    let endpoint = serde_json::json!({ "id": "endpoint-lab", "name": "Lab", "baseUrl": "http://127.0.0.1:1/v1", "api": "openai", "model": "m", "secretEnv": [] });
    let dir = tempfile::tempdir().unwrap();
    let slow = || res(false, "", true);
    // One run of the app: another detector over the same data folder.
    let run = async |ids: &[&str], stamp: &str, folder: &str, answer: ExecResult| {
        let files = [format!("{folder}/opencode"), format!("{folder}/gemini")];
        let w = World {
            files: files.into(),
            env: env(&[("PATH", folder), ("SHELL", "/bin/zsh")]),
            stamp: stamp.into(),
            versions_file: Some(dir.path().join("program-versions.json")),
            ..world()
        };
        let t = detector(w, sync_exec(move |_| answer.clone()));
        let d = unimux_providers::custom::descriptor_for_endpoint(&endpoint).unwrap();
        t.d.set_custom_descriptors([("endpoint-lab".to_string(), d)].into());
        let mut out = Vec::new();
        for id in ids {
            let s = t.d.get_for_start(&pid(id), 7000).await;
            assert_eq!(s.state, CliState::Found);
            out.push(s.version);
        }
        out
    };
    assert_eq!(run(&["endpoint-lab"], "1", "/opt/a", slow()).await, [None], "nothing is known yet");
    let told = Some("1.19.6".to_string());
    // What OpenCode itself told holds for the endpoints too.
    assert_eq!(run(&["opencode", "gemini"], "1", "/opt/a", res(true, "1.19.6\n", false)).await, [told.clone(), told.clone()]);
    assert_eq!(run(&["endpoint-lab", "gemini"], "1", "/opt/a", slow()).await, [told, None], "only OpenCode needs it");
    assert_eq!(run(&["endpoint-lab"], "2", "/opt/a", slow()).await, [None], "another file under the same path");
    assert_eq!(run(&["endpoint-lab"], "1", "/opt/b", slow()).await, [None], "another program");
    assert_eq!(run(&["endpoint-lab"], "1", "/opt/a", res(false, "", false)).await, [None], "it did not run at all");
}

/// Only the arguments of an endpoint follow the version, so only its start waits longer for a slow program.
#[tokio::test(start_paused = true)]
async fn the_start_of_an_endpoint_waits_longer_for_the_version() {
    let endpoint = serde_json::json!({ "id": "endpoint-lab", "name": "Lab", "baseUrl": "http://127.0.0.1:1/v1", "api": "openai", "model": "m", "secretEnv": [] });
    // Answers after 12 s unless its limit comes first.
    let exec: ExecFn = Arc::new(|r| {
        let limit = r.timeout_ms;
        async move {
            tokio::time::sleep(Duration::from_millis(limit.min(12_000))).await;
            if limit < 12_000 { res(false, "", true) } else { res(true, "1.19.6\n", false) }
        }
        .boxed()
    });
    let t = detector(World { files: set(&["/usr/local/bin/opencode", "/usr/local/bin/gemini"]), ..world() }, exec);
    // Many of them start together, as at the start of the app: the program runs once for all.
    let ids: Vec<ProviderId> = (0..9).map(|n| pid(&format!("endpoint-{n}"))).collect();
    let d = unimux_providers::custom::descriptor_for_endpoint(&endpoint).unwrap();
    t.d.set_custom_descriptors(ids.iter().map(|id| (id.as_str().to_string(), d.clone())).collect());
    let all = futures::future::join_all(ids.iter().map(|id| t.d.get_for_start(id, 7000))).await;
    assert!(all.iter().all(|s| s.version.as_deref() == Some("1.19.6")), "{all:?}");
    // From now on its version is known, and nobody waits so long to hear nothing new.
    assert_eq!(t.d.get_for_start(&ids[0], 7000).await.version.as_deref(), Some("1.19.6"));
    let gemini = t.d.get_for_start(&pid("gemini"), 7000).await;
    assert_eq!((gemini.state, gemini.version), (CliState::Found, None));
    assert_eq!(t.calls().iter().map(|c| c.timeout_ms).collect::<Vec<_>>(), [FORM_TIMEOUT_MS, EXEC_TIMEOUT_MS, EXEC_TIMEOUT_MS]);
}

/// Endpoints whose OpenCode only the login shell of a Mac knows.
fn endpoints_by_shell(ids: &[&str], versions_file: Option<PathBuf>, exec: ExecFn) -> T {
    let endpoint = serde_json::json!({ "id": "endpoint-lab", "name": "Lab", "baseUrl": "http://127.0.0.1:1/v1", "api": "openai", "model": "m", "secretEnv": [] });
    let t = detector(World { files: set(&[BY_SHELL]), versions_file, ..world() }, exec);
    let d = unimux_providers::custom::descriptor_for_endpoint(&endpoint).unwrap();
    t.d.set_custom_descriptors(ids.iter().map(|id| (id.to_string(), d.clone())).collect());
    t
}
const BY_SHELL: &str = "/Users/a/.opencode/bin/opencode";

/// The shell answers after `shell_ms`, unless its limit comes first; OpenCode 1 at once.
fn slow_shell(shell_ms: u64) -> ExecFn {
    Arc::new(move |r| {
        let (limit, is_shell) = (r.timeout_ms, is_probe(r));
        let is_one = is_shell && r.args[1].contains("__AJZ_BIN__");
        async move {
            if !is_shell {
                return res(true, "1.19.6\n", false);
            }
            tokio::time::sleep(Duration::from_millis(limit.min(shell_ms))).await;
            match limit < shell_ms {
                true => res(false, "", true),
                false if is_one => res(true, &format!("__AJZ_BIN__={BY_SHELL}\n"), false),
                false => probe_out("/Users/a/.opencode/bin:/usr/bin", "", ""),
            }
        }
        .boxed()
    })
}

#[tokio::test(start_paused = true)]
async fn an_endpoint_keeps_its_opencode_when_the_login_shell_is_too_slow_to_say_where_it_is() {
    let dir = tempfile::tempdir().unwrap();
    let file = Some(dir.path().join("program-versions.json"));
    let lab = pid("endpoint-lab");
    let told = |s: CliStatus| (s.state, s.path, s.version);
    let found = (CliState::Found, Some(BY_SHELL.to_string()), Some("1.19.6".to_string()));
    // The first time nobody knows where to look: the shell gets more time.
    let t = endpoints_by_shell(&["endpoint-lab"], file.clone(), slow_shell(6000));
    assert_eq!(told(t.d.get_for_start(&lab, 7000).await), found);
    // A restart of the cell, then one of the app: a shell that hangs takes nothing away.
    *t.fake.exec.lock() = slow_shell(600_000);
    t.w().clock += MISSING_TTL_MS + 1;
    assert_eq!(told(t.d.get_for_start(&lab, 7000).await), found);
    let t = endpoints_by_shell(&["endpoint-lab"], file, slow_shell(600_000));
    assert_eq!(told(t.d.get_for_start(&lab, 7000).await), found);
    assert_eq!(told(t.d.peek_provider("endpoint-lab").unwrap()), found);
    // The file is gone: nothing is made up.
    t.w().files.clear();
    let s = t.d.get_for_start(&lab, 7000).await;
    assert_eq!((s.state, s.reason, s.version), (CliState::Unknown, Some(CliReason::Timeout), None));
}

#[tokio::test(start_paused = true)]
async fn an_endpoint_that_starts_again_looks_again_for_a_program_it_did_not_find_in_time() {
    let t = endpoints_by_shell(&["endpoint-lab"], None, slow_shell(600_000));
    let start = async || t.d.get_for_start(&pid("endpoint-lab"), 7000).await;
    assert_eq!(start().await.reason, Some(CliReason::Timeout));
    // At once, as the notice says.
    *t.fake.exec.lock() = slow_shell(100);
    assert_eq!(start().await.version.as_deref(), Some("1.19.6"));
}

/// A PowerShell with the user's profile for every endpoint would slow the start of the app down.
#[tokio::test(start_paused = true)]
async fn many_endpoints_ask_the_shell_once_for_their_program() {
    let ids: Vec<String> = (0..12).map(|n| format!("endpoint-{n}")).collect();
    let refs: Vec<&str> = ids.iter().map(String::as_str).collect();
    for os in [Os::Mac, Os::Windows] {
        let exec: ExecFn = Arc::new(|r| {
            let is_one = r.args.iter().any(|a| a.contains("__AJZ_BIN__"));
            async move {
                tokio::time::sleep(Duration::from_secs(1)).await;
                if is_one { res(true, "__AJZ_BIN__=\n", false) } else { probe_out("/usr/bin:/bin", "", "") }
            }
            .boxed()
        });
        let t = endpoints_by_shell(&refs, None, exec);
        if os == Os::Windows {
            *t.w() = win();
        }
        t.d.set_enabled_providers(ids.iter().cloned().collect());
        let all = futures::future::join_all(ids.iter().map(async |id| t.d.get_for_start(&pid(id), 7000).await)).await;
        assert!(all.iter().all(|s| s.state == CliState::Missing), "{all:?}");
        let asks = t.calls().iter().filter(|c| c.args.iter().any(|a| a.contains("__AJZ_BIN__"))).count();
        assert_eq!(asks, 1, "{os:?}");
    }
}

/// OpenCode 1 is updated to 2 while its slow `--version` runs.
#[tokio::test(start_paused = true)]
async fn the_answer_of_a_replaced_opencode_is_not_taken_for_the_new_one() {
    let printed = Arc::new(Mutex::new("1.19.6\n"));
    let now = printed.clone();
    // Tells the version of the file it was started from, late.
    let exec: ExecFn = Arc::new(move |_| {
        let version = *now.lock();
        async move {
            tokio::time::sleep(Duration::from_secs(4)).await;
            res(true, version, false)
        }
        .boxed()
    });
    let t = endpoints_by_shell(&["endpoint-a", "endpoint-b", "endpoint-c"], None, exec);
    let program = "/usr/local/bin/opencode";
    t.w().files = set(&[program]);
    let start = |id: &'static str| {
        let d = t.d.clone();
        tokio::spawn(async move { d.get_for_start(&pid(id), 7000).await.version })
    };
    let a = start("endpoint-a");
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(t.calls().len(), 1);
    *printed.lock() = "opencode v2.6.7\n";
    t.w().stamp = "2".into();
    let b = start("endpoint-b");
    let c = t.d.recheck_provider(Some(&pid("endpoint-c"))).await;
    assert_eq!(c["endpoint-c"].version.as_deref(), Some("2.6.7"));
    for run in [a, b] {
        assert_eq!(run.await.unwrap().as_deref(), Some("2.6.7"));
    }
    assert_eq!(t.d.known.get(program, "2").as_deref(), Some("2.6.7"));
    assert_eq!(t.d.known.get(program, "1"), None);
}

#[tokio::test]
async fn refresh_all_scans_enabled_providers_after_claude_and_codex_and_a_turned_off_one_leaves_the_map() {
    let t = plain(World {
        files: set(&["/Users/a/.local/bin/claude", "/Users/a/.local/bin/gemini", "/Users/a/.local/bin/qwen"]),
        ..world()
    });
    let map = t.d.refresh_all().await;
    assert_eq!(map.keys().map(String::as_str).collect::<Vec<_>>(), vec!["claude", "codex"], "no set given: 1.2.8 scan only");
    t.d.set_enabled_providers(["gemini".to_string()].into());
    let map = t.d.refresh_all().await;
    assert_eq!(map.keys().map(String::as_str).collect::<Vec<_>>(), vec!["claude", "codex", "gemini"]);
    assert!(!t.calls().iter().any(|c| c.file.ends_with("/qwen")), "a provider that is not turned on is never run");
    t.d.set_enabled_providers(BTreeSet::new());
    assert_eq!(t.d.peek_provider("gemini"), None);
    assert!(t.d.peek(Claude).is_some());
}

#[tokio::test]
async fn custom_providers_are_found_by_their_own_command() {
    let custom = |command: &str| {
        let item =
            serde_json::json!({ "id": "custom-gw", "name": "GW", "command": command, "args": [], "env": [], "mode": "cli" });
        BTreeMap::from([("custom-gw".to_string(), unimux_providers::custom::descriptor_for_custom(&item).unwrap())])
    };
    let t = plain(World {
        env: env(&[("PATH", "/usr/bin:/opt/bin"), ("SHELL", "/bin/zsh")]),
        files: set(&["/opt/bin/gw", "/srv/gw2"]),
        ..world()
    });
    let status = |command: &'static str| {
        t.d.set_custom_descriptors(custom(command));
        let d = t.d.clone();
        async move { d.get_provider(&pid("custom-gw"), GetOptions::default()).await }
    };
    assert_eq!(status("gw").await.path.as_deref(), Some("/opt/bin/gw"));
    // Another command drops the earlier result; a path is that file and nothing else.
    let s = status("/srv/gw2").await;
    assert_eq!((s.path.as_deref(), s.source), (Some("/srv/gw2"), Some(CliSource::Override)));
    assert_eq!(status("/srv/none").await.state, CliState::Missing);
    // A path relative to the cell's folder is never called missing.
    assert_eq!(status("./gw").await.state, CliState::Unknown);
}

/// One custom provider as the settings describe it.
fn custom_descriptor(id: &str, name: &str, command: &str) -> (String, ProviderDescriptor) {
    let item = serde_json::json!({ "id": id, "name": name, "command": command, "args": [], "env": [], "mode": "cli" });
    (id.to_string(), unimux_providers::custom::descriptor_for_custom(&item).unwrap())
}

#[tokio::test]
async fn a_custom_provider_edited_without_changing_its_binary_is_announced_again() {
    let t = plain(World {
        env: env(&[("PATH", "/usr/bin:/opt/bin"), ("SHELL", "/bin/zsh")]),
        files: set(&["/opt/bin/gw"]),
        ..world()
    });
    let seen: Arc<Mutex<Vec<bool>>> = Arc::default();
    let s = seen.clone();
    t.d.on_change(move |map| s.lock().push(map.contains_key("custom-gw")));
    let id = pid("custom-gw");
    t.d.set_custom_descriptors(BTreeMap::from([custom_descriptor("custom-gw", "GW", "gw")]));
    let first = t.d.get_provider(&id, GetOptions::default()).await;
    assert_eq!(*seen.lock(), vec![true]);
    // The edit empties the cache, so a list read now shows no status: the same result must be announced once more.
    t.d.set_custom_descriptors(BTreeMap::from([custom_descriptor("custom-gw", "Renamed", "gw")]));
    assert_eq!(t.d.peek_provider("custom-gw"), None);
    let second = t.d.get_provider(&id, GetOptions::default()).await;
    assert!(same_status(Some(&first), Some(&second)));
    assert_eq!(*seen.lock(), vec![true, true]);
    // A plain recheck with an unchanged result stays silent.
    t.d.recheck_provider(Some(&id)).await;
    assert_eq!(seen.lock().len(), 2);
}

#[tokio::test]
async fn changing_one_provider_keeps_the_result_of_another_one_that_is_still_being_detected() {
    let gate = Arc::new(tokio::sync::Semaphore::new(0));
    let g = gate.clone();
    let exec: ExecFn = Arc::new(move |_| {
        let g = g.clone();
        async move {
            g.acquire().await.unwrap().forget();
            version_ok()
        }
        .boxed()
    });
    let w = World {
        env: env(&[("PATH", "/usr/bin:/opt/bin"), ("SHELL", "/bin/zsh")]),
        files: set(&["/opt/bin/gw", "/opt/bin/other"]),
        ..world()
    };
    let t = detector(w, exec);
    let other = custom_descriptor("custom-other", "Other", "other");
    t.d.set_custom_descriptors(BTreeMap::from([custom_descriptor("custom-gw", "GW", "gw"), other.clone()]));
    let start = |id: &'static str| {
        let d = t.d.clone();
        tokio::spawn(async move { d.get_provider(&pid(id), GetOptions::default()).await })
    };
    let runs = [start("custom-gw"), start("custom-other")];
    while t.calls().len() < 2 {
        tokio::task::yield_now().await;
    }
    // Only the edited provider loses its running detection.
    t.d.set_custom_descriptors(BTreeMap::from([custom_descriptor("custom-gw", "Renamed", "gw"), other]));
    gate.add_permits(2);
    for run in runs {
        assert_eq!(run.await.unwrap().state, CliState::Found);
    }
    assert_eq!(t.d.peek_provider("custom-gw"), None, "the result of the old settings is not kept");
    assert_eq!(t.d.peek_provider("custom-other").map(|s| s.state), Some(CliState::Found));
}

// ── programs that no shell of the user starts (Agent mode, scripts) ──────────

fn login_out(path: &str, env: &str) -> ExecResult {
    res(true, &format!("__AJZ_PATH__={path}\n__AJZ_CLAUDE__=\n__AJZ_CODEX__=\n__AJZ_ENV__=\n{env}\n"), false)
}

#[tokio::test]
async fn a_program_without_a_shell_gets_the_login_shell_path_from_one_run() {
    let login = "/Users/a/.volta/bin:/opt/homebrew/bin:/usr/bin";
    let files = set(&["/Users/a/.npm-global/bin/gemini"]);
    let t = detector(
        World { files, env: env(&[("PATH", "/usr/bin:/bin"), ("SHELL", "/bin/zsh"), ("LANG", "C")]), ..world() },
        sync_exec(move |r| {
            if is_probe(r) { login_out(login, "LANG=pl_PL.UTF-8\nHTTPS_PROXY=http://p:1\nGH_TOKEN=t") } else { version_ok() }
        }),
    );
    let gemini = pid("gemini");
    assert_eq!(t.d.get_provider(&gemini, GetOptions::default()).await.state, CliState::Found);
    let vars = t.d.program_vars(Some(&gemini)).await;
    let path = get_path(&vars, Os::Mac);
    assert!(path.starts_with(&format!("{login}:/bin:")), "{path}");
    // The folder of the CLI and the usual ones are there even when the shell does not name them.
    assert!(path.split(':').any(|dir| dir == "/Users/a/.npm-global/bin") && path.contains(":/usr/local/bin"), "{path}");
    assert_eq!(vars[1..], [("HTTPS_PROXY".to_string(), "http://p:1".to_string())], "the app's own LANG stays, no token comes");
    // Everything else asks for it too: the shell does not run again, not even for an answer that got old.
    let probes = || t.calls().iter().filter(|c| is_probe(c)).count();
    for _ in 0..3 {
        t.w().clock += MISSING_TTL_MS + 1;
        assert_eq!(t.d.program_vars(Some(&gemini)).await, vars);
    }
    assert_eq!(probes(), 1);
    t.w().clock += FOUND_TTL_MS;
    assert_eq!(t.d.program_vars(None).await[0], vars[0]);
    wait_until(|| probes() == 2).await;
    let whole = t.d.program_env(env(&[("PATH", "/bin"), ("X", "1")]), None).await;
    assert_eq!(whole, [vars[0].clone(), ("X".into(), "1".into()), vars[1].clone()]);
}

#[tokio::test]
async fn a_login_shell_that_fails_is_waited_for_once() {
    let t = detector(world(), sync_exec(|_| res(false, "", true)));
    let path = get_path(&t.d.program_vars(None).await, Os::Mac);
    assert!(path.starts_with("/usr/bin:/bin:") && path.contains("/opt/homebrew/bin"), "{path}");
    t.w().clock += MISSING_TTL_MS + 1;
    // Now it works: the next program does not wait for it, the ones after it have its PATH.
    *t.fake.exec.lock() = sync_exec(|_| login_out("/Users/a/bin:/usr/bin", ""));
    assert_eq!(get_path(&t.d.program_vars(None).await, Os::Mac), path);
    let start = std::time::Instant::now();
    while !get_path(&t.d.program_vars(None).await, Os::Mac).starts_with("/Users/a/bin:") {
        assert!(start.elapsed() < Duration::from_secs(20));
        tokio::task::yield_now().await;
    }
}

#[tokio::test]
async fn a_relative_command_and_an_alias_are_only_for_a_cell() {
    let t = plain(world());
    let of = |id: &str, binary: &str| {
        let mut d = unimux_providers::registry().get("gemini").unwrap().clone();
        (d.id, d.binary) = (id.into(), binary.into());
        (id.to_string(), d)
    };
    t.d.set_custom_descriptors([of("custom-rel", "~/x"), of("custom-abs", "/opt/x"), of("custom-name", "x")].into());
    assert!(!t.d.only_in_a_cell("custom-rel"), "nobody has looked yet");
    for (id, only) in [("custom-rel", true), ("custom-abs", false), ("custom-name", false)] {
        t.d.get_provider(&pid(id), GetOptions::default()).await;
        assert_eq!(t.d.only_in_a_cell(id), only, "{id}");
    }
    let alias = detector(
        world(),
        sync_exec(|r| {
            if r.args.iter().any(|a| a.contains(PROBE_ONE_MARKER)) {
                return res(true, "__AJZ_BIN__=alias gemini='npx gemini'\n", false);
            }
            login_out("/usr/bin", "")
        }),
    );
    let status = alias.d.get_provider(&pid("gemini"), GetOptions::default()).await;
    assert_eq!(status.reason, Some(CliReason::ShellAlias));
    assert!(alias.d.only_in_a_cell("gemini"));
}

#[tokio::test]
async fn the_last_good_login_path_outlives_a_check_that_fails() {
    let t = detector(world(), sync_exec(|_| login_out("/Users/a/bin:/usr/bin", "")));
    let path = async || get_path(&t.d.program_vars(None).await, Os::Mac);
    let good = path().await;
    assert!(good.starts_with("/Users/a/bin:"), "{good}");
    // "Check again" and an install wait for a new answer, and without one keep the last.
    *t.fake.exec.lock() = sync_exec(|_| res(false, "", true));
    t.d.invalidate(None);
    assert_eq!(path().await, good);
    assert!(t.d.script_env(vec![]).await.1);
    *t.fake.exec.lock() = sync_exec(|_| login_out("/Users/a/new:/usr/bin", ""));
    t.d.invalidate(None);
    assert!(path().await.starts_with("/Users/a/new:"));
}

#[tokio::test]
async fn a_script_waits_for_a_slow_login_shell_again_but_not_forever() {
    for (answers, tries) in [(true, 2), (false, 3)] {
        let t = detector(world(), sync_exec(|_| res(false, "", true)));
        assert!(!t.d.script_env(vec![]).await.1);
        t.w().clock += MISSING_TTL_MS + 1;
        if answers {
            *t.fake.exec.lock() = sync_exec(|_| login_out("/Users/a/bin:/usr/bin", ""));
            let (env, whole) = t.d.script_env(vec![]).await;
            assert!(whole && get_path(&env, Os::Mac).starts_with("/Users/a/bin:"), "{env:?}");
        } else {
            assert!(!t.d.script_env(vec![]).await.1);
            t.w().clock += MISSING_TTL_MS + 1;
            assert!(t.d.script_env(vec![]).await.1, "a shell that never answers has no PATH to wait for");
        }
        assert_eq!(t.calls().iter().filter(|c| is_probe(c)).count(), tries);
    }
}

#[tokio::test]
async fn a_program_without_a_shell_gets_the_registry_path_on_windows() {
    let registry = RegistryPath { machine: Some("C:\\Program Files\\nodejs".into()), user: Some("D:\\tools".into()) };
    let t = plain(World { registry: Some(Some(registry)), ..win() });
    let path = get_path(&t.d.program_vars(None).await, Os::Windows);
    assert!(path.starts_with("C:\\Windows;C:\\Program Files\\nodejs;D:\\tools;"), "{path}");
    assert!(t.calls().is_empty(), "no shell is asked");
}

/// `#!/usr/bin/env node` with a node that only the login shell knows.
#[tokio::test]
async fn the_version_of_a_script_is_read_with_the_login_shell_path() {
    let t = detector(
        World { files: set(&["/Users/a/.npm-global/bin/claude"]), ..world() },
        sync_exec(|r| {
            if is_probe(r) {
                return login_out("/Users/a/.asdf/shims:/usr/bin", "");
            }
            let node = get_path(&r.env, Os::Mac).split(':').any(|dir| dir == "/Users/a/.asdf/shims");
            if node { version_ok() } else { res(false, "", false) }
        }),
    );
    let status = t.get(Claude).await;
    assert_eq!((status.version.as_deref(), status.reason), (Some("2.1.211"), None));
    assert_eq!(t.calls().len(), 3);
}

// ── a look at the disk without starting anything ─────────────────────────────

#[tokio::test]
async fn on_disk_names_the_programs_that_are_there_without_starting_one() {
    let t = plain(World {
        files: set(&[
            "C:\\Users\\a\\AppData\\Roaming\\npm\\gemini.cmd",
            "C:\\Tools\\qwen.exe",
            "C:\\Users\\a\\AppData\\Local\\cursor-agent\\cursor-agent.cmd",
        ]),
        env: env(&[
            ("Path", "C:\\Windows;C:\\Tools"),
            ("PATHEXT", ".COM;.EXE;.BAT;.CMD"),
            ("APPDATA", "C:\\Users\\a\\AppData\\Roaming"),
            ("LOCALAPPDATA", "C:\\Users\\a\\AppData\\Local"),
        ]),
        ..win()
    });
    // Turned off, all of them: they are found all the same.
    t.d.set_enabled_providers(BTreeSet::new());
    assert_eq!(t.d.on_disk().await, ["cursor", "gemini", "qwen"]);
    assert!(t.calls().is_empty());
}

#[tokio::test]
async fn on_disk_looks_only_at_the_file_the_user_named() {
    let t = plain(World { files: set(&["/Users/a/.local/bin/gemini", "/opt/qwen"]), ..world() });
    assert_eq!(t.d.on_disk().await, ["gemini"]);
    t.d.set_binary_overrides(BTreeMap::from([
        ("gemini".to_string(), "/gone/gemini".to_string()),
        ("qwen".to_string(), "/opt/qwen".to_string()),
    ]));
    assert_eq!(t.d.on_disk().await, ["qwen"]);
}
