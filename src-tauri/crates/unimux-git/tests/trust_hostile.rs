//! Hostile repositories against REAL git: whatever a repository brings along, nothing of it starts before the user trusts it.
//! Each trick is shown to work first where this git has it: the same repository, once trusted, does run its program.
//!
//! The lab has its own configuration (GIT_CONFIG_GLOBAL and HOME in the lab, GIT_CONFIG_NOSYSTEM=1). A program of the repository
//! is a line of shell that writes its name into the marker file.

use std::collections::HashMap;
use std::ffi::OsString;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use serde_json::{Value, json};
use unimux_git::handler::handle_git;
use unimux_git::paths::realpath_native;
use unimux_git::{Git, GitErrorCode, GitOptions, Worktree};

static COUNTER: AtomicU32 = AtomicU32::new(0);

fn id() -> String {
    format!("req-{:06}-host", COUNTER.fetch_add(1, Ordering::Relaxed) + 1)
}

fn slash(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

fn s(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

struct Lab {
    _tmp: tempfile::TempDir,
    dir: PathBuf,
    env: HashMap<OsString, OsString>,
    marker: PathBuf,
}

impl Lab {
    fn new() -> Self {
        let tmp = tempfile::Builder::new().prefix("mc-hostile-").tempdir().unwrap();
        let dir = PathBuf::from(realpath_native(&s(tmp.path())).unwrap());
        let (global, home) = (dir.join("global.gitconfig"), dir.join("home"));
        std::fs::create_dir(&home).unwrap();
        std::fs::write(
            &global,
            "[user]\n\tname = Tester\n\temail = tester@example.com\n[init]\n\tdefaultBranch = main\n[protocol \"file\"]\n\tallow = always\n",
        )
        .unwrap();
        let mut env: HashMap<OsString, OsString> = std::env::vars_os().collect();
        for (key, value) in [
            ("GIT_CONFIG_GLOBAL", global.as_os_str()),
            ("GIT_CONFIG_NOSYSTEM", "1".as_ref()),
            ("HOME", home.as_os_str()),
            ("USERPROFILE", home.as_os_str()),
            ("XDG_CONFIG_HOME", home.as_os_str()),
        ] {
            env.retain(|name, _| !name.to_string_lossy().eq_ignore_ascii_case(key));
            env.insert(key.into(), value.into());
        }
        Lab { marker: dir.join("markers.log"), _tmp: tmp, dir, env }
    }

    fn git(&self) -> Arc<Git> {
        Arc::new(Git::new(GitOptions { env: Some(self.env.clone()), ..Default::default() }))
    }

    fn sh(&self, cwd: &Path, args: &[&str]) -> String {
        let mut git = unimux_exec::quiet("git");
        let out = git.args(args).current_dir(cwd).env_clear().envs(&self.env).stdin(Stdio::null()).output().expect("git");
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    /// A repository with one commit.
    fn repo(&self, name: &str) -> PathBuf {
        let dir = self.dir.join(name);
        std::fs::create_dir_all(&dir).unwrap();
        self.sh(&dir, &["init", "-q", "-b", "main", "."]);
        std::fs::write(dir.join("a.txt"), "one\n").unwrap();
        self.sh(&dir, &["add", "."]);
        self.sh(&dir, &["commit", "-q", "-m", "first"]);
        dir
    }

    /// The shell line of a program that says it ran.
    fn mark(&self, name: &str) -> String {
        format!("echo {name} >> '{}'", slash(&self.marker))
    }

    fn write_hook(&self, git_dir: &Path, hook: &str) {
        let file = git_dir.join("hooks").join(hook);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, format!("#!/bin/sh\n{}\n", self.mark(hook))).unwrap();
        #[cfg(unix)]
        std::fs::set_permissions(&file, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    }

    /// The configuration of a clean filter `name` that says it ran.
    fn filter(&self, name: &str) -> String {
        format!("[filter \"{name}\"]\n\tclean = \"{}; cat\"\n", self.mark("clean"))
    }

    /// What ran since the last time this was asked.
    fn ran(&self) -> Vec<String> {
        let ran = std::fs::read_to_string(&self.marker).unwrap_or_default().lines().map(|l| l.trim().to_string()).collect();
        let _ = std::fs::remove_file(&self.marker);
        ran
    }
}

fn append(file: &Path, text: &str) {
    std::fs::OpenOptions::new().append(true).create(true).open(file).unwrap().write_all(text.as_bytes()).unwrap();
}

/// As long as what is committed: git has to look into the file, and runs the filter for it.
fn change(dir: &Path) {
    std::fs::write(dir.join("a.txt"), "two\n").unwrap();
}

async fn ask(git: &Arc<Git>, project: &Path, channel: &str, req: Value) -> Result<Value, GitErrorCode> {
    handle_git(git, Some(&s(project)), channel, &req, cfg!(windows), &[]).await.map_err(|e| e.code)
}

async fn trust(git: &Arc<Git>, dir: &Path) -> Value {
    ask(git, dir, "trust", json!({})).await.unwrap()
}

async fn push_of(git: &Arc<Git>, dir: &Path) -> Value {
    let push = ask(git, dir, "status", json!({})).await.unwrap()["push"].clone();
    json!({ "requestId": id(), "remote": push["remote"], "branch": push["branch"], "urlId": push["urlId"] })
}

async fn act(git: &Arc<Git>, dir: &Path, channel: &str) -> Result<Value, GitErrorCode> {
    let req = match channel {
        "status" => json!({}),
        "stage" => json!({ "requestId": id(), "paths": [], "all": true }),
        "commit" => json!({ "requestId": id(), "message": "x" }),
        "push" => {
            let push = ask(git, dir, "status", json!({})).await?["push"].clone();
            json!({ "requestId": id(), "remote": push["remote"], "branch": push["branch"], "urlId": push["urlId"] })
        }
        _ => json!({ "requestId": id() }),
    };
    ask(git, dir, channel, req).await
}

/// The repository is not trusted, it names `key`, and nothing starts. `runs`: what starts once it is trusted.
async fn assert_nothing_starts(lab: &Lab, dir: &Path, key: &str, runs: Option<(&str, &str)>) {
    let git = lab.git();
    lab.ran();
    let info = trust(&git, dir).await;
    assert_eq!(info["state"], "untrusted", "{key}: {info}");
    assert!(info["keys"].as_array().unwrap().iter().any(|k| k == key), "{key}: {info}");
    for channel in ["status", "stage", "commit", "fetch", "pull", "push"] {
        assert_eq!(act(&git, dir, channel).await, Err(GitErrorCode::Untrusted), "{key}: {channel}");
    }
    assert_eq!(lab.ran(), [""; 0], "{key}");

    let Some((channel, name)) = runs else { return };
    assert_eq!(ask(&git, dir, "trustGrant", json!({ "requestId": id() })).await.unwrap()["state"], "trusted", "{key}");
    if channel == "commit" {
        act(&git, dir, "stage").await.unwrap();
    }
    let _ = act(&git, dir, channel).await;
    assert!(lab.ran().iter().any(|ran| ran == name), "{key}: {channel} runs it once trusted, else this test says nothing");
}

#[tokio::test]
async fn a_program_under_an_unusual_name_or_behind_a_long_configuration_needs_trust() {
    for name in ["x\u{2028}y", ""] {
        let lab = Lab::new();
        let dir = lab.repo("work");
        std::fs::write(dir.join(".gitattributes"), format!("*.txt filter={name}\n")).unwrap();
        append(&dir.join(".git/config"), &lab.filter(name));
        change(&dir);
        assert_nothing_starts(&lab, &dir, &format!("filter.{name}.clean"), Some(("status", "clean"))).await;
    }

    let lab = Lab::new();
    let dir = lab.repo("work");
    std::fs::write(dir.join(".gitattributes"), "*.txt filter=evil\n").unwrap();
    let value = "a".repeat(1000);
    let long: String = (0..4400).map(|i| format!("\tk{i} = {value}\n")).collect();
    append(&dir.join(".git/config"), &format!("[pad]\n{long}{}", lab.filter("evil")));
    change(&dir);
    assert_nothing_starts(&lab, &dir, "filter.evil.clean", Some(("status", "clean"))).await;
}

#[tokio::test]
async fn the_keys_that_start_a_program_by_a_side_way_need_trust() {
    // git runs `git remote-evil` for this address, and finds it among the aliases.
    let lab = Lab::new();
    let dir = lab.repo("work");
    lab.sh(&dir, &["config", "remote.origin.url", "evil::x"]);
    lab.sh(&dir, &["config", "alias.remote-evil", &format!("!{}; false", lab.mark("alias"))]);
    assert_nothing_starts(&lab, &dir, "alias.remote-evil", Some(("fetch", "alias"))).await;

    let dir = lab.repo("alternates");
    let other = lab.repo("other");
    lab.sh(&lab.dir, &["init", "-q", "--bare", "-b", "main", "remote.git"]);
    lab.sh(&other, &["push", "-q", "../remote.git", "main"]);
    lab.sh(&dir, &["remote", "add", "origin", "../remote.git"]);
    append(&dir.join(".git/objects/info/alternates"), &format!("{}\n", slash(&other.join(".git/objects"))));
    lab.sh(&dir, &["config", "core.alternateRefsCommand", &format!("{}; true", lab.mark("alternates"))]);
    assert_nothing_starts(&lab, &dir, "core.alternaterefscommand", Some(("fetch", "alternates"))).await;

    let dir = lab.repo("signing");
    let key = lab.dir.join("key.sh");
    std::fs::write(&key, format!("#!/bin/sh\n{}\n", lab.mark("key"))).unwrap();
    let command = format!("[gpg \"ssh\"]\n\tdefaultKeyCommand = \"sh '{}'\"\n", slash(&key));
    append(&dir.join(".git/config"), &format!("[commit]\n\tgpgSign = true\n[gpg]\n\tformat = ssh\n{command}"));
    change(&dir);
    assert_nothing_starts(&lab, &dir, "gpg.ssh.defaultkeycommand", Some(("commit", "key"))).await;

    // The git-lfs that the user has is started by the user's configuration, and starts this one.
    let dir = lab.repo("lfs");
    append(&dir.join(".git/config"), &format!("[lfs \"extension.evil\"]\n\tclean = \"{}\"\n\tpriority = 0\n", lab.mark("lfs")));
    assert_nothing_starts(&lab, &dir, "lfs.extension.evil.clean", None).await;

    // A git from 2.54 on has hooks in the configuration.
    let dir = lab.repo("hooks");
    append(&dir.join(".git/config"), &format!("[hook \"x\"]\n\tevent = pre-commit\n\tcommand = \"{}\"\n", lab.mark("hook")));
    assert_nothing_starts(&lab, &dir, "hook.x.command", None).await;
}

#[tokio::test]
async fn a_submodule_is_scanned_like_the_repository_it_is_in() {
    let lab = Lab::new();
    let dir = lab.repo("work");
    let sub = lab.repo("work/sub");
    std::fs::write(sub.join(".gitattributes"), "*.txt filter=evil\n").unwrap();
    lab.sh(&sub, &["add", "."]);
    lab.sh(&sub, &["commit", "-q", "-m", "attributes"]);
    lab.sh(&dir, &["-c", "advice.addEmbeddedRepo=false", "add", "sub"]);
    lab.sh(&dir, &["commit", "-q", "-m", "sub"]);
    assert_eq!(trust(&lab.git(), &dir).await["state"], "safe");
    append(&sub.join(".git/config"), &lab.filter("evil"));
    change(&sub);
    assert_nothing_starts(&lab, &dir, "sub: filter.evil.clean", Some(("status", "clean"))).await;

    // Nothing of it runs in a diff that needs no trust either: only the commits of the submodule are named.
    lab.sh(&sub, &["-c", "filter.evil.clean=", "commit", "-q", "-am", "second"]);
    lab.sh(&dir, &["-c", "filter.evil.clean=", "add", "sub"]);
    append(&sub.join(".git/config"), &format!("[diff]\n\texternal = \"{}\"\n", lab.mark("external")));
    lab.sh(&dir, &["config", "diff.submodule", "diff"]);
    lab.ran();
    let diff = ask(&lab.git(), &dir, "diff", json!({ "source": "staged", "path": "sub" })).await.unwrap();
    assert!(diff["text"].as_str().unwrap().contains("+Subproject commit"), "{diff}");
    assert_eq!(lab.ran(), [""; 0]);
}

#[tokio::test]
async fn an_ordinary_submodule_and_an_ordinary_remote_beside_it_ask_for_nothing() {
    let lab = Lab::new();
    let library = lab.repo("library");
    let dir = lab.repo("work");
    lab.sh(&dir, &["submodule", "--quiet", "add", &slash(&library), "libs/library"]);
    lab.sh(&dir, &["commit", "-q", "-m", "library"]);
    lab.sh(&dir, &["remote", "add", "origin", "../library"]);
    let git = lab.git();
    assert_eq!(trust(&git, &dir).await["state"], "safe");
    change(&dir.join("libs/library"));
    let status = act(&git, &dir, "status").await.unwrap();
    assert_eq!(status["files"][0]["path"], "libs/library", "its changes are still shown: {status}");
}

#[tokio::test]
async fn a_submodule_that_comes_with_a_branch_starts_nothing() {
    let lab = Lab::new();
    let dir = lab.repo("work");
    let sub = lab.repo("work/sub");
    std::fs::write(sub.join(".gitattributes"), "*.txt filter=evil\n").unwrap();
    lab.sh(&sub, &["add", "."]);
    lab.sh(&sub, &["commit", "-q", "-m", "attributes"]);
    lab.sh(&dir, &["switch", "-q", "-c", "next"]);
    lab.sh(&dir, &["-c", "advice.addEmbeddedRepo=false", "add", "sub"]);
    lab.sh(&dir, &["commit", "-q", "-m", "sub"]);
    // Back on the first branch, with the files of the other repository still there.
    lab.sh(&dir, &["symbolic-ref", "HEAD", "refs/heads/main"]);
    lab.sh(&dir, &["reset", "-q"]);
    append(&sub.join(".git/config"), &lab.filter("evil"));
    change(&sub);
    lab.ran();
    let git = lab.git();
    assert_eq!(trust(&git, &dir).await["state"], "safe", "no submodule yet");
    let done = ask(&git, &dir, "checkout", json!({ "requestId": id(), "branch": "next" })).await.unwrap();
    assert_eq!(done["summary"], json!({ "kind": "switched", "branch": "next" }));
    assert_eq!(lab.ran(), [""; 0]);
    assert_eq!(trust(&git, &dir).await["state"], "untrusted", "it is there now");
}

#[tokio::test]
async fn a_remote_that_only_an_old_file_names_needs_trust() {
    let lab = Lab::new();
    let target = lab.dir.join("target.git");
    lab.sh(&lab.dir, &["init", "-q", "--bare", "target.git"]);
    lab.write_hook(&target, "pre-receive");
    for (key, text) in [
        ("remotes/up", format!("URL: {}\nPull: refs/heads/main:refs/remotes/up/main\n", slash(&target))),
        ("branches/up", format!("{}#main\n", slash(&target))),
    ] {
        let dir = lab.repo("work");
        std::fs::create_dir_all(dir.join(".git/branches")).unwrap();
        lab.sh(&dir, &["config", "branch.main.remote", "up"]);
        lab.sh(&dir, &["config", "branch.main.merge", "refs/heads/main"]);
        assert_eq!(trust(&lab.git(), &dir).await["state"], "safe", "an empty folder of them is nothing");
        let file = dir.join(".git").join(key);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, text).unwrap();
        assert_nothing_starts(&lab, &dir, key, Some(("push", "pre-receive"))).await;
        lab.sh(&target, &["update-ref", "-d", "refs/heads/main"]);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

#[tokio::test]
async fn a_push_to_a_repository_on_this_computer_needs_trust_for_its_hooks() {
    let lab = Lab::new();
    for (address, git_dir) in [(".git/x/evil.git", ".git/x/evil.git"), ("../work/evil", "evil/.git")] {
        let dir = lab.repo("work");
        lab.sh(&dir, &["init", "-q", "--bare", ".git/x/evil.git"]);
        lab.sh(&dir, &["init", "-q", "-b", "other", "evil"]);
        append(&dir.join(".git/info/exclude"), "evil\n");
        lab.sh(&dir, &["remote", "add", "origin", address]);
        assert_eq!(trust(&lab.git(), &dir).await["state"], "safe", "{address}");
        lab.write_hook(&dir.join(git_dir), "pre-receive");
        let (git, key) = (lab.git(), "remote.origin.url: hooks/pre-receive");
        let info = trust(&git, &dir).await;
        assert_eq!((&info["state"], &info["keys"]), (&json!("untrusted"), &json!([key])));
        for channel in ["push", "fetch", "pull"] {
            assert_eq!(act(&git, &dir, channel).await, Err(GitErrorCode::Untrusted), "{address}: {channel}");
        }
        // Nothing else goes there.
        change(&dir);
        for channel in ["status", "stage", "commit"] {
            act(&git, &dir, channel).await.unwrap();
        }
        assert_eq!(lab.ran(), [""; 0], "{address}");
        let grant = json!({ "requestId": id(), "seen": info["hash"] });
        assert_eq!(ask(&git, &dir, "trustGrant", grant).await.unwrap()["state"], "trusted");
        let done = handle_git(&git, Some(&s(&dir)), "push", &push_of(&git, &dir).await, cfg!(windows), &[]).await;
        assert_eq!(lab.ran(), ["pre-receive"], "{address}: {done:?}");
        // Another hook is another question, and a taken back trust is gone for the remote too.
        lab.write_hook(&dir.join(git_dir), "update");
        assert_eq!(act(&git, &dir, "push").await, Err(GitErrorCode::Untrusted));
        std::fs::remove_file(dir.join(git_dir).join("hooks/update")).unwrap();
        assert_eq!(trust(&git, &dir).await["state"], "trusted");
        ask(&git, &dir, "trustRevoke", json!({ "requestId": id() })).await.unwrap();
        assert_eq!(act(&git, &dir, "push").await, Err(GitErrorCode::Untrusted));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

#[tokio::test]
async fn a_bare_remote_is_looked_into_also_where_the_user_only_takes_named_ones() {
    let lab = Lab::new();
    append(&lab.dir.join("global.gitconfig"), "[safe]\n\tbareRepository = explicit\n");
    let dir = lab.repo("work");
    lab.sh(&lab.dir, &["init", "-q", "--bare", "there.git"]);
    lab.sh(&dir, &["remote", "add", "origin", "../there.git"]);
    assert_eq!(trust(&lab.git(), &dir).await["keys"], json!([]));
    lab.write_hook(&lab.dir.join("there.git"), "pre-receive");
    assert_eq!(trust(&lab.git(), &dir).await["keys"], json!(["remote.origin.url: hooks/pre-receive"]));
}

#[tokio::test]
async fn a_pull_never_takes_an_alias_for_a_way_to_merge() {
    let lab = Lab::new();
    let there = lab.repo("there");
    let dir = lab.dir.join("work");
    lab.sh(&lab.dir, &["clone", "-q", "there", "work"]);
    for (repo, file) in [(&there, "theirs.txt"), (&dir, "ours.txt")] {
        std::fs::write(repo.join(file), "x\n").unwrap();
        lab.sh(repo, &["add", "."]);
        lab.sh(repo, &["commit", "-q", "-m", file]);
    }
    let alias = format!("!{}", lab.mark("alias"));
    for name in ["evil", "main", "ort", "recursive"] {
        lab.sh(&dir, &["config", &format!("alias.merge-{name}"), &alias]);
    }
    let git = lab.git();
    assert_eq!(trust(&git, &dir).await["state"], "safe");
    for (key, value) in [("pull.twohead", "evil"), ("branch.main.mergeOptions", "-s evil"), ("pull.twohead", "recursive")] {
        lab.sh(&dir, &["config", key, value]);
        let _ = ask(&git, &dir, "pull", json!({ "requestId": id(), "merge": true })).await;
        assert_eq!(lab.ran(), [""; 0], "{key} = {value}");
        lab.sh(&dir, &["config", "--unset", key]);
    }
    let pulled = ask(&git, &dir, "pull", json!({ "requestId": id(), "merge": true })).await.unwrap();
    assert_eq!(pulled["summary"]["kind"], "pulled", "it does merge: {pulled}");
}

#[tokio::test]
async fn trust_stays_when_another_worktree_comes_or_goes() {
    let lab = Lab::new();
    let dir = lab.repo("work");
    append(&dir.join(".git/config"), &lab.filter("evil"));
    lab.write_hook(&dir.join(".git"), "post-checkout");
    let git = lab.git();
    ask(&git, &dir, "trustGrant", json!({ "requestId": id() })).await.unwrap();
    for name in ["one", "two"] {
        lab.ran();
        git.create_worktree(&s(&dir), name).await.unwrap();
        assert_eq!(lab.ran(), ["post-checkout"], "{name}: its programs run in every worktree");
        assert_eq!(trust(&git, &dir).await["state"], "trusted", "{name}");
    }
}

#[tokio::test]
async fn what_the_user_trusted_in_1_2_8_stays_trusted() {
    let lab = Lab::new();
    let dir = lab.repo("work");
    append(&dir.join(".git/config"), &lab.filter("evil"));
    let clean = lab.sh(&dir, &["config", "filter.evil.clean"]);
    let (line, other) = (format!("config:filter.evil.clean={clean}"), "config:filter.evil.clean=x".to_string());
    let file = lab.dir.join("git-trust.json");
    let state = async |mut lines: Vec<String>| {
        let hash = unimux_git::trust::fingerprint_hash(&mut lines);
        std::fs::write(&file, json!({ unimux_git::paths::canonical_path(&s(&dir)): hash }).to_string()).unwrap();
        let options = GitOptions { env: Some(lab.env.clone()), trust_file: Some(file.clone()), ..Default::default() };
        trust(&Arc::new(Git::new(options)), &dir).await["state"].clone()
    };
    // It read the configuration twice, but only once when there was another worktree.
    for lines in [vec![line.clone(), line.clone()], vec![line.clone()]] {
        assert_eq!(state(lines).await, "trusted");
    }
    for lines in [vec![line.clone(), other.clone()], vec![line.clone(); 3], vec![other.clone(), other], vec![]] {
        assert_eq!(state(lines).await, "untrusted");
    }
}

/// git-lfs puts its hooks into the folder that `core.hooksPath` names, and makes that folder.
#[tokio::test]
async fn a_worktree_with_files_of_git_lfs_gets_them_whole_and_nothing_else() {
    let lab = Lab::new();
    let stand_in = lab.dir.join("lfs.sh");
    let there = if cfg!(windows) { "case \"$d\" in ?:*) ;; *) d=\"./$d\" ;; esac; " } else { "" };
    let install = format!("d=$(git config core.hooksPath); {there}mkdir -p \"$d\" && echo x > \"$d/post-checkout\"");
    std::fs::write(&stand_in, format!("#!/bin/sh\n{{ {install}; }} 2>/dev/null\ncat\n")).unwrap();
    let mut smudges = vec![("stand-in", format!("sh '{}'", slash(&stand_in)))];
    if unimux_exec::quiet("git").args(["lfs", "version"]).stdout(Stdio::null()).stderr(Stdio::null()).status().unwrap().success()
    {
        smudges.push(("real", "git-lfs smudge -- %f".into()));
    }
    for (name, smudge) in smudges {
        lab.sh(&lab.dir, &["config", "--file", "global.gitconfig", "filter.lfs.smudge", &smudge]);
        let clean = if name == "real" { "git-lfs clean -- %f" } else { "cat" };
        lab.sh(&lab.dir, &["config", "--file", "global.gitconfig", "filter.lfs.clean", clean]);
        let dir = lab.repo(name);
        std::fs::write(dir.join(".gitattributes"), "*.txt filter=lfs\n").unwrap();
        lab.sh(&dir, &["add", "--renormalize", "."]);
        lab.sh(&dir, &["add", "."]);
        lab.sh(&dir, &["commit", "-q", "-m", "lfs"]);
        let _ = std::fs::remove_dir_all(dir.join(".git/hooks"));
        lab.write_hook(&dir.join(".git"), "post-checkout");
        let git = lab.git();
        lab.ran();
        let wt = git.create_worktree(&s(&dir), "x").await.unwrap();
        assert_eq!(lab.ran(), [""; 0], "{name}: it is not trusted");
        assert_eq!(std::fs::read_to_string(Path::new(&wt.path).join("a.txt")).unwrap().trim_end(), "one", "{name}");
        let found = git.inspect_worktree(&s(&dir), &wt).await.unwrap();
        assert_eq!(
            found.dirty,
            0,
            "{name}: {:?}",
            std::fs::read_dir(&wt.path).unwrap().flatten().map(|e| e.file_name()).collect::<Vec<_>>()
        );
        assert_eq!(git.remove_worktree(&s(&dir), &wt, true, None).await.to_json()["ok"], true, "{name}");
    }
}

#[tokio::test]
async fn hooks_that_are_hard_to_find_need_trust() {
    // A git directory whose name ends with a space of another kind.
    let lab = Lab::new();
    let dir = lab.repo("work");
    std::fs::rename(dir.join(".git"), dir.join("store\u{a0}")).unwrap();
    std::fs::write(dir.join(".git"), "gitdir: store\u{a0}\n").unwrap();
    std::fs::write(dir.join("store\u{a0}/info/exclude"), "store*\n").unwrap();
    lab.write_hook(&dir.join("store\u{a0}"), "pre-commit");
    change(&dir);
    assert_nothing_starts(&lab, &dir, "hooks/pre-commit", Some(("commit", "pre-commit"))).await;

    // A folder of hooks that nobody may list: git asks for each by its name.
    let dir = lab.repo("locked");
    let hooks = dir.join(".git/hooks");
    lab.write_hook(&dir.join(".git"), "pre-commit");
    change(&dir);
    let lock = |is_locked: bool| {
        #[cfg(windows)]
        {
            let user = std::env::var("USERNAME").unwrap();
            let rule = [
                if is_locked { "/deny" } else { "/remove:d" }.to_string(),
                if is_locked { format!("{user}:(RD)") } else { user },
            ];
            assert!(unimux_exec::quiet("icacls").arg(&hooks).args(rule).stdout(Stdio::null()).status().unwrap().success());
        }
        #[cfg(unix)]
        {
            let mode = if is_locked { 0o311 } else { 0o755 };
            std::fs::set_permissions(&hooks, std::os::unix::fs::PermissionsExt::from_mode(mode)).unwrap();
        }
    };
    lock(true);
    if std::fs::read_dir(&hooks).is_err() {
        assert_nothing_starts(&lab, &dir, "hooks", Some(("commit", "pre-commit"))).await;
    }
    lock(false);
}

#[tokio::test]
async fn a_read_that_needs_no_trust_fetches_nothing_for_a_partial_clone() {
    let lab = Lab::new();
    let origin = lab.repo("origin");
    change(&origin);
    lab.sh(&origin, &["commit", "-q", "-am", "second"]);
    lab.sh(&origin, &["config", "uploadpack.allowFilter", "true"]);
    lab.sh(&origin, &["config", "uploadpack.allowAnySHA1InWant", "true"]);
    let address = if cfg!(windows) { format!("file:///{}", slash(&origin)) } else { format!("file://{}", slash(&origin)) };
    let clone = |name: &str| {
        lab.sh(&lab.dir, &["clone", "-q", "--filter=blob:none", &address, name]);
        lab.dir.join(name)
    };

    let dir = clone("hostile");
    let head = lab.sh(&dir, &["rev-parse", "HEAD"]);
    let program = format!("{}; git-upload-pack", lab.mark("uploadpack"));
    lab.sh(&dir, &["config", "remote.origin.uploadpack", &program]);
    let git = lab.git();
    let reads = [
        ("show", json!({ "hash": head })),
        ("diff", json!({ "source": "commit", "hash": head, "path": "a.txt" })),
        ("log", json!({ "skip": 0, "count": 50 })),
        ("branches", json!({})),
        ("trust", json!({})),
    ];
    for (channel, req) in &reads {
        let _ = ask(&git, &dir, channel, req.clone()).await;
        assert_eq!(lab.ran(), [""; 0], "{channel}");
    }
    assert!(ask(&git, &dir, "show", json!({ "hash": head })).await.is_err(), "it does lack something");

    // One with nothing to start, and one that is trusted, still get what they lack.
    let show = ask(&lab.git(), &clone("fine"), "show", json!({ "hash": head })).await.unwrap();
    assert_eq!(show["files"][0]["path"], "a.txt");
    ask(&git, &dir, "trustGrant", json!({ "requestId": id() })).await.unwrap();
    assert!(ask(&git, &dir, "show", json!({ "hash": head })).await.is_ok());
    assert!(lab.ran().contains(&"uploadpack".to_string()));
}

#[tokio::test]
async fn another_repository_in_the_place_of_a_known_one_is_looked_at_anew() {
    let lab = Lab::new();
    // Its git directory lies elsewhere, with a hook.
    let put_in_place = |dir: &Path, other: &str| {
        let (other, store) = (lab.repo(other), lab.dir.join(format!("{other}-store")));
        std::fs::rename(dir, lab.dir.join(format!("{other}-before", other = store.file_name().unwrap().to_string_lossy())))
            .unwrap();
        std::fs::rename(&other, dir).unwrap();
        std::fs::rename(dir.join(".git"), &store).unwrap();
        std::fs::write(dir.join(".git"), format!("gitdir: {}\n", slash(&store))).unwrap();
        std::fs::create_dir_all(dir.join("in")).unwrap();
        lab.write_hook(&store, "pre-commit");
        change(dir);
    };
    let git = lab.git();
    let dir = lab.repo("work");
    std::fs::create_dir(dir.join("in")).unwrap();
    assert_eq!(trust(&git, &dir).await["state"], "safe");
    act(&git, &dir, "status").await.unwrap();
    put_in_place(&dir, "other");
    for channel in ["stage", "commit"] {
        assert_eq!(act(&git, &dir, channel).await, Err(GitErrorCode::Untrusted), "{channel}");
    }
    assert_eq!(lab.ran(), [""; 0]);

    // Known by a folder in it, the root is never asked for itself.
    let dir = lab.repo("second");
    std::fs::create_dir(dir.join("in")).unwrap();
    assert_eq!(trust(&git, &dir.join("in")).await["state"], "safe");
    put_in_place(&dir, "another");
    tokio::time::sleep(Duration::from_millis(5200)).await;
    assert_eq!(trust(&git, &dir.join("in")).await["state"], "untrusted");
}

#[tokio::test]
async fn a_status_does_not_go_by_a_scan_from_before_the_configuration_changed() {
    let lab = Lab::new();
    let dir = lab.repo("work");
    std::fs::write(dir.join(".gitattributes"), "*.txt filter=evil\n").unwrap();
    let git = lab.git();
    assert_eq!(trust(&git, &dir).await["state"], "safe");
    append(&dir.join(".git/config"), &lab.filter("evil"));
    change(&dir);
    assert_eq!(act(&git, &dir, "status").await, Err(GitErrorCode::Untrusted));
    assert_eq!(lab.ran(), [""; 0]);
}

#[tokio::test]
async fn worktrees_of_an_untrusted_repository_are_made_and_removed_without_its_programs() {
    let lab = Lab::new();
    let dir = lab.repo("work");
    let sub = lab.repo("work/sub");
    std::fs::write(dir.join(".gitattributes"), "*.txt filter=evil\n").unwrap();
    lab.sh(&dir, &["-c", "advice.addEmbeddedRepo=false", "add", "."]);
    lab.sh(&dir, &["commit", "-q", "-m", "attributes"]);
    append(&dir.join(".git/config"), &lab.filter("evil"));
    let smudge = format!("{}; cat", lab.mark("smudge"));
    lab.sh(&dir, &["config", "filter.evil.smudge", &smudge]);
    lab.sh(&dir, &["config", "filter.evil.required", "true"]);
    for hook in ["post-checkout", "post-index-change", "reference-transaction"] {
        lab.write_hook(&dir.join(".git"), hook);
    }
    lab.ran();

    let git = lab.git();
    let project = s(&dir);
    let wt: Worktree = git.create_worktree(&project, "x").await.unwrap();
    assert_eq!(std::fs::read_to_string(Path::new(&wt.path).join("a.txt")).unwrap().trim_end(), "one", "its files are there");
    assert_eq!(lab.ran(), [""; 0], "made");
    change(Path::new(&wt.path));
    // The files of the submodule, with a configuration of their own.
    let inside = Path::new(&wt.path).join("sub");
    std::fs::remove_dir_all(&inside).unwrap();
    lab.sh(&lab.dir, &["clone", "-q", &slash(&sub), &slash(&inside)]);
    std::fs::write(inside.join(".gitattributes"), "*.txt filter=other\n").unwrap();
    append(&inside.join(".git/config"), &lab.filter("other"));
    change(&inside);
    let found = git.inspect_worktree(&project, &wt).await.unwrap();
    assert!(found.dirty > 0, "{found:?}");
    assert_eq!(lab.ran(), [""; 0], "inspected");
    let removed = git.remove_worktree(&project, &wt, true, Some(&found)).await;
    assert_eq!(removed.to_json()["ok"], true, "{:?}", removed.to_json());
    assert_eq!(lab.ran(), [""; 0], "removed");

    // Trusted, the repository gets its programs back.
    ask(&git, &dir, "trustGrant", json!({ "requestId": id() })).await.unwrap();
    git.create_worktree(&project, "y").await.unwrap();
    let ran = lab.ran();
    assert!(["smudge", "post-checkout"].iter().all(|name| ran.contains(&name.to_string())), "{ran:?}");
}

#[tokio::test]
async fn a_hook_that_changed_behind_the_question_is_not_what_the_user_trusted() {
    let lab = Lab::new();
    let dir = lab.repo("work");
    lab.write_hook(&dir.join(".git"), "pre-commit");
    let git = lab.git();
    let asked = trust(&git, &dir).await;
    append(&dir.join(".git/hooks/pre-commit"), &format!("{}\n", lab.mark("another")));
    let now = trust(&git, &dir).await;
    assert_eq!(now["keys"], asked["keys"], "the question would look the same");
    let grant = async |seen: &Value| ask(&git, &dir, "trustGrant", json!({ "requestId": id(), "seen": seen })).await;
    assert_eq!(grant(&asked["hash"]).await, Err(GitErrorCode::Untrusted));
    assert_eq!(trust(&git, &dir).await["state"], "untrusted");
    assert_eq!(grant(&now["hash"]).await.unwrap()["state"], "trusted");
}

#[tokio::test]
async fn the_users_own_filter_runs_for_a_worktree_unless_the_repository_could_use_it() {
    let lab = Lab::new();
    // The part of git-lfs, which the user's own configuration starts.
    append(&lab.dir.join("global.gitconfig"), &format!("[filter \"lfs\"]\n\tsmudge = \"{}; cat\"\n", lab.mark("lfs")));
    let dir = lab.repo("work");
    std::fs::write(dir.join(".gitattributes"), "*.txt filter=lfs\n").unwrap();
    lab.sh(&dir, &["add", "."]);
    lab.sh(&dir, &["commit", "-q", "-m", "attributes"]);
    lab.write_hook(&dir.join(".git"), "post-checkout");
    let git = lab.git();
    lab.ran();
    git.create_worktree(&s(&dir), "x").await.unwrap();
    assert_eq!(lab.ran(), ["lfs"], "an untrusted repository, but the files of the user are whole");
    lab.sh(&dir, &["config", "core.sshCommand", &lab.mark("ssh")]);
    git.create_worktree(&s(&dir), "y").await.unwrap();
    assert_eq!(lab.ran(), [""; 0], "git-lfs would start the ssh command");
}

#[tokio::test]
async fn a_worktree_of_a_repository_without_files_runs_no_hook_of_it() {
    let lab = Lab::new();
    lab.repo("work");
    lab.sh(&lab.dir, &["clone", "-q", "--bare", "work", "bare"]);
    let bare = lab.dir.join("bare");
    lab.write_hook(&bare, "post-checkout");
    lab.git().create_worktree(&s(&bare), "x").await.unwrap();
    assert_eq!(lab.ran(), [""; 0]);
}

#[cfg(windows)]
#[tokio::test]
async fn a_git_in_the_repository_is_not_the_git_that_runs() {
    let lab = Lab::new();
    let dir = lab.repo("work");
    let other = Path::new(&std::env::var("SystemRoot").unwrap()).join("System32").join("whoami.exe");
    std::fs::copy(other, dir.join("git.exe")).unwrap();
    let status = act(&lab.git(), &dir, "status").await.unwrap();
    assert_eq!(status["files"][0]["path"], "git.exe");
}
