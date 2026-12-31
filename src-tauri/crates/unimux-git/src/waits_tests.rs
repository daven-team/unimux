//! What a request of the Git panel waits for: what is remembered between two of them, what runs side by side and what never
//! does. The numbers come from `examples/panel_waits.rs`.

use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use crate::handler::handle_git;
use crate::paths::realpath_native;
use crate::{Git, GitErrorCode, GitOptions, STATUS_SHARE, WORKTREES_TTL, paths};

struct Lab {
    _tmp: tempfile::TempDir,
    dir: PathBuf,
    env: HashMap<OsString, OsString>,
}

impl Lab {
    fn new() -> Self {
        let tmp = tempfile::Builder::new().prefix("mc-git-waits-").tempdir().unwrap();
        let dir = PathBuf::from(realpath_native(&tmp.path().to_string_lossy()).unwrap());
        let global = dir.join("global.gitconfig");
        std::fs::write(&global, "[user]\n\tname = T\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n").unwrap();
        let mut env: HashMap<OsString, OsString> = std::env::vars_os().collect();
        env.insert("GIT_CONFIG_GLOBAL".into(), global.into());
        env.insert("GIT_CONFIG_NOSYSTEM".into(), "1".into());
        Self { _tmp: tmp, dir, env }
    }

    fn git(&self) -> Arc<Git> {
        Arc::new(Git::new(GitOptions { env: Some(self.env.clone()), ..Default::default() }))
    }

    /// Runs `script` with Node where git would run; the file it may write to is its NOTES.
    fn stand_in(&self, script: &str) -> (Arc<Git>, PathBuf) {
        let (file, notes) = (self.dir.join("stand-in-git.cjs"), self.dir.join("notes.txt"));
        std::fs::write(&file, script).unwrap();
        let mut env = self.env.clone();
        env.insert("NOTES".into(), notes.clone().into());
        let options = GitOptions {
            bin: "node".into(),
            prefix_args: vec![file.into()],
            env: Some(env),
            read_timeout: Duration::from_secs(60),
            ..Default::default()
        };
        (Arc::new(Git::new(options)), notes)
    }

    fn sh(&self, cwd: &Path, args: &[&str]) {
        let git = unimux_exec::quiet("git").args(args).current_dir(cwd).env_clear().envs(&self.env).stdin(Stdio::null()).output();
        let out = git.unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    }

    /// A repository with a remote and `commits` commits.
    fn repo(&self, name: &str, commits: usize) -> PathBuf {
        let dir = self.dir.join(name);
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("sub").join("a.txt"), "a\n").unwrap();
        self.sh(&dir, &["init", "-q", "-b", "main", "."]);
        self.sh(&dir, &["remote", "add", "origin", "https://example.com/r.git"]);
        for i in 0..commits {
            self.commit(&dir, &format!("commit {i}"));
        }
        dir
    }

    fn commit(&self, dir: &Path, message: &str) {
        self.sh(dir, &["add", "."]);
        self.sh(dir, &["commit", "-q", "--allow-empty", "-m", message]);
    }
}

fn has_node() -> bool {
    let found = unimux_exec::quiet("node").arg("--version").stdin(Stdio::null()).output().is_ok_and(|out| out.status.success());
    if !found {
        eprintln!("Node is missing: the stand-in git case is skipped");
    }
    found
}

fn s(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn id() -> String {
    static IDS: AtomicUsize = AtomicUsize::new(0);
    format!("req-{:06}-waits", IDS.fetch_add(1, Ordering::SeqCst))
}

async fn ask(git: &Arc<Git>, project: &Path, channel: &str, req: Value) -> Result<Value, GitErrorCode> {
    handle_git(git, Some(&s(project)), channel, &req, cfg!(windows), &[]).await.map_err(|e| e.code)
}

#[tokio::test]
async fn a_change_of_the_index_forgets_the_scan_only_and_a_commit_everything() {
    let lab = Lab::new();
    let dir = lab.repo("work", 1);
    let git = lab.git();
    let known = |git: &Git| {
        [git.scans.lock().is_empty(), git.roots.lock().is_empty(), git.push_targets.lock().is_empty()].map(|is_empty| !is_empty)
    };
    std::fs::write(dir.join("new.txt"), "new\n").unwrap();
    ask(&git, &dir, "status", json!({})).await.unwrap();
    assert_eq!(known(&git), [true, true, true]);
    for channel in ["stage", "unstage", "stage"] {
        let before = git.generation();
        ask(&git, &dir, channel, json!({ "requestId": id(), "paths": ["new.txt"] })).await.unwrap();
        assert_eq!(known(&git), [false, true, true], "after {channel}");
        assert!(git.generation() > before, "a read from before {channel} answers nobody after it");
    }
    ask(&git, &dir, "commit", json!({ "requestId": id(), "message": "new" })).await.unwrap();
    assert_eq!(known(&git), [false, false, false]);
}

#[tokio::test]
async fn what_stays_known_after_a_stage_follows_the_configuration_file() {
    let lab = Lab::new();
    let dir = lab.repo("work", 1);
    let git = lab.git();
    std::fs::write(dir.join("new.txt"), "new\n").unwrap();
    let url = async |git: &Arc<Git>| ask(git, &dir, "status", json!({})).await.map(|status| status["push"]["url"].clone());
    assert_eq!(url(&git).await, Ok(json!("https://example.com/r.git")));
    ask(&git, &dir, "stage", json!({ "requestId": id(), "paths": ["new.txt"] })).await.unwrap();
    lab.sh(&dir, &["remote", "set-url", "origin", "https://example.com/another.git"]);
    assert_eq!(url(&git).await, Ok(json!("https://example.com/another.git")));
    // A program in the configuration stops the next change and the status after it, whatever was scanned a moment ago.
    lab.sh(&dir, &["config", "core.sshCommand", "evil"]);
    let stage = ask(&git, &dir, "stage", json!({ "requestId": id(), "paths": ["new.txt"] })).await;
    assert_eq!(stage, Err(GitErrorCode::Untrusted));
    assert_eq!(url(&git).await, Err(GitErrorCode::Untrusted));
}

/// Before the first commit git says nothing of the upstream of a branch: that answer must not outlive the first commit.
#[tokio::test]
async fn the_push_target_of_a_branch_without_a_commit_is_not_remembered() {
    let lab = Lab::new();
    let dir = lab.repo("unborn", 0);
    lab.sh(&dir, &["config", "branch.main.remote", "origin"]);
    lab.sh(&dir, &["config", "branch.main.merge", "refs/heads/main"]);
    let git = lab.git();
    let status = ask(&git, &dir, "status", json!({})).await.unwrap();
    assert_eq!([&status["initial"], &status["push"]], [&json!(true), &Value::Null]);
    lab.commit(&dir, "first");
    let status = ask(&git, &dir, "status", json!({})).await.unwrap();
    assert_eq!([&status["push"]["branch"], &status["push"]["setUpstream"]], [&json!("main"), &json!(false)]);
}

#[tokio::test]
async fn the_answer_about_the_root_brings_the_git_directories_of_every_kind_of_checkout() {
    let lab = Lab::new();
    let dir = lab.repo("work", 1);
    let linked = lab.dir.join("work-wt-a");
    lab.sh(&dir, &["worktree", "add", "-q", "-b", "a", &s(&linked)]);
    // `core.worktree` puts the files elsewhere: into a folder of the repository, and into another repository.
    let (moved, away, other) = (lab.repo("moved", 1), lab.dir.join("work-wt-away"), lab.repo("other", 1));
    lab.sh(&moved, &["config", "core.worktree", "../sub"]);
    lab.sh(&dir, &["worktree", "add", "-q", "-b", "away", &s(&away)]);
    lab.sh(&dir, &["config", "extensions.worktreeConfig", "true"]);
    lab.sh(&away, &["config", "--worktree", "core.worktree", &s(&other)]);
    assert!(paths::same_path(&lab.git().root(&s(&moved)).await.unwrap(), &s(&moved.join("sub"))));
    assert!(paths::same_path(&lab.git().root(&s(&away)).await.unwrap(), &s(&other)));
    let in_root = [&dir, &linked].map(|place| (place.clone(), true));
    let elsewhere = [dir.join("sub"), linked.join("sub"), moved, away].map(|place| (place, false));
    for (place, is_known) in in_root.into_iter().chain(elsewhere) {
        let git = lab.git();
        let root = git.root(&s(&place)).await.unwrap();
        assert_eq!(git.dirs.lock().get(&root).is_some(), is_known, "{place:?}");
        // The answer of git in the root itself, as it was always asked for.
        let asked = lab.git().git_dirs(&root).await.unwrap();
        assert_eq!(git.git_dirs(&root).await.unwrap(), asked, "{place:?}");
    }
}

/// A hook that the banner never named, or one put there after the user said yes, must not run.
#[tokio::test]
async fn the_hooks_of_a_repository_with_its_files_elsewhere_are_asked_about_too() {
    let lab = Lab::new();
    let dir = lab.repo("moved", 1);
    lab.sh(&dir, &["config", "core.worktree", "../sub"]);
    let hook = dir.join(".git").join("hooks").join("pre-commit");
    let write_hook = |text: &str| {
        std::fs::create_dir_all(hook.parent().unwrap()).unwrap();
        std::fs::write(&hook, text).unwrap();
    };
    write_hook("#!/bin/sh\nexit 0\n");
    #[cfg(unix)]
    std::fs::set_permissions(&hook, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let git = lab.git();
    let info = ask(&git, &dir, "trust", json!({})).await.unwrap();
    assert_eq!(info["keys"], json!(["core.worktree", "hooks/pre-commit"]));
    ask(&git, &dir, "trustGrant", json!({ "requestId": id() })).await.unwrap();
    assert_eq!(ask(&git, &dir, "trust", json!({})).await.unwrap()["state"], "trusted");
    write_hook("#!/bin/sh\necho another\n");
    assert_eq!(ask(&git, &dir, "trust", json!({})).await.unwrap()["state"], "untrusted");
    let commit = ask(&git, &dir, "commit", json!({ "requestId": id(), "message": "no" })).await;
    assert_eq!(commit, Err(GitErrorCode::Untrusted));
}

#[tokio::test]
async fn a_read_takes_the_worktree_from_the_last_list_and_a_change_from_git() {
    let lab = Lab::new();
    let dir = lab.repo("work", 1);
    let git = lab.git();
    let project = s(&dir);
    // A worktree that was there a moment ago: git does not list it any more, the list of the panel still has it.
    let (gone, elsewhere) = (s(&lab.dir.join("work-wt-gone")), s(&lab.dir.join("elsewhere")));
    let remember = |age| {
        let list = (vec![gone.clone(), elsewhere.clone()], Instant::now().checked_sub(age).unwrap());
        git.worktree_lists.lock().remember(project.clone(), list);
    };
    let log = |worktree: &str| json!({ "skip": 0, "count": 5, "worktree": worktree });
    let stage = || json!({ "requestId": id(), "all": true, "paths": [], "worktree": gone });
    remember(Default::default());
    assert_eq!(ask(&git, &dir, "log", log(&gone)).await, Err(GitErrorCode::Gone), "nothing asked git for the list");
    assert_eq!(ask(&git, &dir, "log", log(&elsewhere)).await, Err(GitErrorCode::Invalid), "not one of this project");
    remember(Default::default());
    assert_eq!(ask(&git, &dir, "stage", stage()).await, Err(GitErrorCode::Invalid));
    // That list is the newest one now, for reads too.
    assert_eq!(ask(&git, &dir, "log", log(&gone)).await, Err(GitErrorCode::Invalid));
    remember(WORKTREES_TTL);
    assert_eq!(ask(&git, &dir, "log", log(&gone)).await, Err(GitErrorCode::Invalid));
    // A worktree that is new since the list is found all the same.
    let new = lab.dir.join("work-wt-new");
    lab.sh(&dir, &["worktree", "add", "-q", "-b", "new", &s(&new)]);
    remember(Default::default());
    assert!(ask(&git, &dir, "log", log(&s(&new))).await.is_ok());
    remember(Default::default());
    git.create_worktree(&project, "made").await.unwrap();
    assert!(git.worktree_lists.lock().is_empty(), "a worktree made here is a new list");
}

/// Notes when each command begins and ends. A command that must run beside another one waits for it to begin.
const NOTING_GIT: &str = r#"const fs = require('fs'); const args = process.argv.slice(2);
const log = process.env.NOTES; const has = (word) => args.includes(word);
const name = ['config', 'status', 'for-each-ref', 'rev-parse', 'log', 'ls-files'].find(has) ?? 'other';
const note = (what) => fs.appendFileSync(log, `${what} ${name}\n`);
note('begin');
const partner = { status: 'for-each-ref' }[name];
const from = Date.now();
while (partner && process.env.BESIDE && !fs.readFileSync(log, 'utf8').includes(`begin ${partner}\n`)) {
  if (Date.now() - from > 15000) { console.error(`${partner} did not run beside ${name}`); process.exit(9); }
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
}
const done = require('child_process').spawnSync('git', args, { stdio: 'inherit', windowsHide: true });
note('end');
process.exit(done.status ?? 1);
"#;

#[tokio::test]
async fn a_first_status_checks_the_trust_first_and_reads_the_rest_side_by_side() {
    if !has_node() {
        return;
    }
    let mut lab = Lab::new();
    let dir = lab.repo("work", 1);
    lab.env.insert("BESIDE".into(), "1".into());
    let (git, notes) = lab.stand_in(NOTING_GIT);
    let status = ask(&git, &dir, "status", json!({})).await.unwrap();
    assert_eq!(status["push"]["url"], "https://example.com/r.git");
    let notes = std::fs::read_to_string(&notes).unwrap();
    let at = |note: &str| notes.lines().position(|line| line == note).unwrap_or_else(|| panic!("no {note:?} in {notes}"));
    assert!(at("end config") < at("begin status"), "{notes}");
    for once in ["begin rev-parse", "begin config"] {
        assert_eq!(notes.lines().filter(|line| *line == once).count(), 1, "{notes}");
    }
}

/// The commands that ran since the last time this was asked, by their names.
fn ran(notes: &Path) -> Vec<String> {
    let text = std::fs::read_to_string(notes).unwrap_or_default();
    let _ = std::fs::remove_file(notes);
    let mut ran: Vec<String> = text.lines().filter_map(|line| line.strip_prefix("begin ")).map(str::to_string).collect();
    ran.sort();
    ran
}

#[tokio::test]
async fn a_repository_with_submodules_or_a_remote_here_costs_a_click_no_more_than_another() {
    if !has_node() {
        return;
    }
    let lab = Lab::new();
    let sub = lab.repo("sub", 1);
    let with_submodules = |dir: &Path| {
        for name in ["one", "two", "three"] {
            lab.sh(dir, &["-c", "protocol.file.allow=always", "submodule", "--quiet", "add", &s(&sub).replace('\\', "/"), name]);
        }
    };
    let with_remote = |dir: &Path| {
        lab.sh(&lab.dir, &["init", "-q", "--bare", "there.git"]);
        lab.sh(dir, &["remote", "set-url", "origin", "../there.git"]);
    };
    // The word "link" in the name of a file says nothing about submodules.
    let ordinary = |dir: &Path| {
        std::fs::write(dir.join("link.txt"), "x").unwrap();
        lab.sh(dir, &["add", "."]);
    };
    let (git, notes) = lab.stand_in(NOTING_GIT);
    let (mut counts, mut opened) = (Vec::new(), Vec::new());
    for (name, prepare) in [("a", &ordinary as &dyn Fn(&Path)), ("b", &with_submodules), ("c", &with_remote)] {
        let dir = lab.repo(name, 1);
        prepare(&dir);
        assert_eq!(ask(&git, &dir, "trust", json!({})).await.unwrap()["state"], "safe", "{name}");
        let open = ran(&notes);
        ask(&git, &dir, "stage", json!({ "requestId": id(), "paths": [], "all": true })).await.unwrap();
        counts.push((open.len(), ran(&notes)));
        assert!(!open.contains(&"ls-files".to_string()), "{name}: {open:?}");
        opened.push(open);
    }
    let [(ordinary, stage), (submodules, stage_submodules), (remote, stage_remote)] = &counts[..] else { panic!() };
    assert_eq!((stage_submodules, stage_remote), (stage, stage));
    // Each submodule is found and read once, and the one folder they all come from.
    assert_eq!((*submodules, *remote), (ordinary + 7, ordinary + 1), "{opened:?}");
}

#[tokio::test]
async fn a_change_in_a_submodule_is_seen_though_its_configuration_is_remembered() {
    let lab = Lab::new();
    let (dir, sub) = (lab.repo("work", 1), lab.repo("work/lib", 1));
    lab.sh(&dir, &["-c", "advice.addEmbeddedRepo=false", "add", "lib"]);
    let git = lab.git();
    let state = async || ask(&git, &dir, "trust", json!({})).await.unwrap()["state"].clone();
    assert_eq!((state().await, state().await), (json!("safe"), json!("safe")));
    let config = sub.join(".git/config");
    let (text, info) = (std::fs::read_to_string(&config).unwrap(), std::fs::metadata(&config).unwrap());
    // As long as before, and with the time of before.
    let line = "[core]\n\tpager = x\n#";
    let changed = format!("{line}{}", text[line.len()..].replace('\n', " "));
    std::fs::write(&config, &changed).unwrap();
    std::fs::File::options().write(true).open(&config).unwrap().set_modified(info.modified().unwrap()).unwrap();
    assert_eq!(std::fs::metadata(&config).unwrap().len(), info.len());
    assert_eq!(state().await, "untrusted");
}

#[tokio::test]
async fn a_log_of_a_repository_without_a_commit_is_asked_for_once() {
    if !has_node() {
        return;
    }
    let lab = Lab::new();
    let dir = lab.dir.join("empty");
    std::fs::create_dir(&dir).unwrap();
    lab.sh(&dir, &["init", "-q", "."]);
    let (git, notes) = lab.stand_in(NOTING_GIT);
    let _ = ask(&git, &dir, "log", json!({ "skip": 0, "count": 5 })).await;
    assert_eq!(ran(&notes).iter().filter(|name| *name == "log").count(), 1);
}

#[tokio::test]
async fn a_remote_on_a_drive_that_does_not_answer_holds_up_nothing_but_a_push_to_it() {
    let lab = Lab::new();
    let dir = lab.repo("work", 1);
    lab.sh(&lab.dir, &["init", "-q", "--bare", "there.git"]);
    lab.sh(&dir, &["remote", "add", "backup", "../there.git"]);
    let hook = lab.dir.join("there.git/hooks/pre-receive");
    std::fs::write(&hook, "#!/bin/sh\n").unwrap();
    #[cfg(unix)]
    std::fs::set_permissions(&hook, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let git = lab.git();
    let root = git.root(&s(&dir)).await.unwrap();
    let folder = git.scan(&root, true).await.unwrap().remotes.pop().unwrap().folder;
    git.remote_looks.lock().remember(folder, (None, Instant::now()));
    assert_eq!(ask(&git, &dir, "trust", json!({})).await.unwrap()["state"], "safe", "it is not asked again so soon");
    ask(&git, &dir, "status", json!({})).await.unwrap();
    let pushed = git.require_trusted_remotes(&root, crate::Remotes::Pushed("backup")).await;
    assert_eq!(pushed.unwrap_err().code, GitErrorCode::Untrusted, "a push does not go by that");
    git.require_trusted_remotes(&root, crate::Remotes::Pushed("origin")).await.unwrap();
}

#[test]
fn the_submodules_of_an_index_are_the_ones_git_lists() {
    let lab = Lab::new();
    for (name, format, version, split) in [
        ("v2", "sha1", "2", false),
        ("v3", "sha1", "3", false),
        ("v4", "sha1", "4", false),
        ("long", "sha256", "4", false),
        ("split", "sha1", "2", true),
    ] {
        let dir = lab.dir.join(name);
        std::fs::create_dir(&dir).unwrap();
        lab.sh(&dir, &["init", "-q", &format!("--object-format={format}"), "."]);
        for i in 0..30 {
            std::fs::write(dir.join(format!("{}link{i}.txt", "a".repeat(i))), "x").unwrap();
        }
        lab.sh(&dir, &["add", "."]);
        lab.sh(&dir, &["commit", "-q", "-m", "one"]);
        let head = unimux_exec::quiet("git").args(["rev-parse", "HEAD"]).current_dir(&dir).output().unwrap().stdout;
        let head = String::from_utf8(head).unwrap();
        let add = |name: &str| lab.sh(&dir, &["update-index", "--add", "--cacheinfo", &format!("160000,{},{name}", head.trim())]);
        let names = ["aaalib", "deep/er/lib b", "zlib\u{17c}"];
        add(names[0]);
        // An extended entry, and one in the other file of a split index.
        lab.sh(&dir, &["update-index", "--skip-worktree", "link0.txt"]);
        lab.sh(&dir, &["update-index", "--index-version", if version == "3" { "2" } else { version }]);
        if split {
            lab.sh(&dir, &["update-index", "--split-index"]);
        }
        add(names[1]);
        add(names[2]);
        let hash_len = if format == "sha256" { 32 } else { 20 };
        assert_eq!(crate::trust::submodules_in_index(&dir.join(".git"), hash_len).unwrap(), names, "{name}");
        // Cut off anywhere it is no index: nobody says that there are none.
        let index = std::fs::read(dir.join(".git/index")).unwrap();
        for cut in [3, 40, index.len() / 2, index.len() - 1] {
            std::fs::write(dir.join(".git/index"), &index[..cut]).unwrap();
            assert_eq!(crate::trust::submodules_in_index(&dir.join(".git"), hash_len), None, "{name}: {cut}");
        }
    }
}

/// Its status reads the files, says so in NOTES, and answers only once there is a file NOTES.go.
const SLOW_GIT: &str = r#"const fs = require('fs'); const args = process.argv.slice(2);
const done = require('child_process').spawnSync('git', args, { windowsHide: true });
if (args.includes('status')) {
  fs.appendFileSync(process.env.NOTES, 'read\n');
  const from = Date.now();
  while (!fs.existsSync(`${process.env.NOTES}.go`) && Date.now() - from < 30000) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  }
}
fs.writeSync(2, done.stderr);
fs.writeSync(1, done.stdout);
process.exit(done.status ?? 1);
"#;

/// The first look after a turn can take longer than the wait until the second one.
#[tokio::test]
async fn a_status_asked_for_while_a_slow_one_runs_sees_what_was_written_in_between() {
    if !has_node() {
        return;
    }
    let lab = Lab::new();
    let dir = lab.repo("work", 1);
    std::fs::write(dir.join("early.txt"), "early\n").unwrap();
    let (git, notes) = lab.stand_in(SLOW_GIT);
    let files = |status: crate::GitResult<crate::shared::GitStatus>| {
        status.unwrap().files.into_iter().map(|file| file.path).collect::<Vec<_>>()
    };
    let first = [git.status(&s(&dir), None), git.status(&s(&dir), None)];
    while std::fs::read_to_string(&notes).is_err() {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    tokio::time::sleep(STATUS_SHARE * 2).await;
    std::fs::write(dir.join("late.txt"), "late\n").unwrap();
    let second = git.status(&s(&dir), None);
    std::fs::write(notes.with_extension("txt.go"), "").unwrap();
    for shared in first {
        assert_eq!(files(shared.await), ["early.txt"]);
    }
    assert_eq!(files(second.await), ["early.txt", "late.txt"]);
    let reads = std::fs::read_to_string(&notes).unwrap().lines().count();
    assert_eq!(reads, 2, "two requests at once still share one read");
}
