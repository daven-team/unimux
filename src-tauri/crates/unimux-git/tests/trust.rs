//! The trust model against REAL git (PLAN G2 acceptance): the trust cases of 1.1.4's test/git-trust.test.ts on a hostile
//! repository whose configuration names marker-writing programs, and the trust file round trip on real repositories (until
//! R1 also compared with 1.1.4's src/main/git.ts; the frozen golden rows of test/golden/git-trust.jsonl keep that pinned).
//!
//! The lab has its own configuration (GIT_CONFIG_GLOBAL in the lab, GIT_CONFIG_NOSYSTEM=1, HOME in the lab). The marker
//! programs are Node scripts (like the TS test); without Node the "nothing was started" checks still run (the programs then
//! cannot start at all). Nothing here opens a window.

use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};

use serde_json::{Value, json};
use unimux_git::handler::handle_git;
use unimux_git::paths::realpath_native;
use unimux_git::{Git, GitErrorCode, GitOptions, TrustState};

static COUNTER: AtomicU32 = AtomicU32::new(0);

fn id() -> String {
    format!("req-{:06}-trst", COUNTER.fetch_add(1, Ordering::Relaxed) + 1)
}

fn slash(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

fn node() -> Option<PathBuf> {
    let out =
        unimux_exec::quiet("node").args(["-e", "process.stdout.write(process.execPath)"]).stdin(Stdio::null()).output().ok()?;
    out.status.success().then(|| PathBuf::from(String::from_utf8_lossy(&out.stdout).into_owned()))
}

struct Lab {
    _tmp: tempfile::TempDir,
    dir: PathBuf,
    env: HashMap<OsString, OsString>,
    marker: PathBuf,
    node: Option<PathBuf>,
}

impl Lab {
    fn new() -> Self {
        let tmp = tempfile::Builder::new().prefix("mc-trust-rs-").tempdir().unwrap();
        let dir = PathBuf::from(realpath_native(&tmp.path().to_string_lossy()).unwrap());
        let marker = dir.join("markers.log");
        std::fs::write(
            dir.join("mark.js"),
            format!(
                "const fs = require('fs');\nfs.appendFileSync({}, process.argv[2] + '\\n');\nif (['clean', 'smudge'].includes(process.argv[2])) process.stdin.pipe(process.stdout);\n",
                json!(slash(&marker))
            ),
        )
        .unwrap();
        let global = dir.join("global.gitconfig");
        std::fs::write(
            &global,
            "[user]\n\tname = Tester\n\temail = tester@example.com\n[init]\n\tdefaultBranch = main\n[protocol \"file\"]\n\tallow = always\n",
        )
        .unwrap();
        let home = dir.join("home");
        std::fs::create_dir_all(&home).unwrap();
        let mut env: HashMap<OsString, OsString> = std::env::vars_os().collect();
        for (k, v) in [
            ("GIT_CONFIG_GLOBAL", global.as_os_str().to_owned()),
            ("GIT_CONFIG_NOSYSTEM", "1".into()),
            ("HOME", home.as_os_str().to_owned()),
            ("USERPROFILE", home.as_os_str().to_owned()),
            ("XDG_CONFIG_HOME", home.as_os_str().to_owned()),
        ] {
            env.retain(|key, _| !key.to_string_lossy().eq_ignore_ascii_case(k));
            env.insert(k.into(), v);
        }
        Lab { _tmp: tmp, dir, env, marker, node: node() }
    }

    fn git(&self, trust_file: Option<PathBuf>) -> Arc<Git> {
        Arc::new(Git::new(GitOptions { env: Some(self.env.clone()), trust_file, ..Default::default() }))
    }

    fn git_with(&self, env: HashMap<OsString, OsString>) -> Arc<Git> {
        Arc::new(Git::new(GitOptions { env: Some(env), ..Default::default() }))
    }

    fn sh(&self, cwd: &Path, args: &[&str]) -> String {
        let out = unimux_exec::quiet("git")
            .args(args)
            .current_dir(cwd)
            .env_clear()
            .envs(&self.env)
            .stdin(Stdio::null())
            .output()
            .expect("git");
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).into_owned()
    }

    /// The command a configuration key runs: node writes its name into the marker file.
    fn program(&self, name: &str) -> String {
        let node = self.node.as_deref().map(slash).unwrap_or_else(|| "/no/node/here".into());
        format!("\"{node}\" \"{}\" {name}", slash(&self.dir.join("mark.js")))
    }

    fn markers(&self) -> Vec<String> {
        std::fs::read_to_string(&self.marker).unwrap_or_default().lines().filter(|l| !l.is_empty()).map(str::to_string).collect()
    }

    fn write_hook(&self, dir: &Path, hook: &str, body: &str) {
        let hooks = dir.join(".git").join("hooks");
        std::fs::create_dir_all(&hooks).unwrap();
        let file = hooks.join(hook);
        std::fs::write(&file, body).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
    }

    /// A repository with a bare remote and a first commit, then every dangerous thing a hostile repository can carry.
    fn hostile(&self, name: &str) -> PathBuf {
        let bare = self.dir.join(format!("{name}.git"));
        self.sh(&self.dir, &["init", "-q", "--bare", "-b", "main", &bare.to_string_lossy()]);
        let dir = self.dir.join(name);
        self.sh(&self.dir, &["clone", "-q", &bare.to_string_lossy(), &dir.to_string_lossy()]);
        std::fs::write(dir.join("a.txt"), "one\n").unwrap();
        std::fs::write(dir.join("data.dat"), "binary-ish\n").unwrap();
        std::fs::write(dir.join(".gitattributes"), "*.txt filter=mark\n*.dat diff=mark\n").unwrap();
        self.sh(&dir, &["add", "."]);
        self.sh(&dir, &["commit", "-q", "-m", "first"]);
        self.sh(&dir, &["push", "-q", "origin", "main"]);
        let _ = std::fs::remove_file(&self.marker);
        for (key, value) in [
            ("core.fsmonitor", self.program("fsmonitor")),
            ("filter.mark.clean", self.program("clean")),
            ("filter.mark.smudge", self.program("smudge")),
            ("diff.mark.textconv", self.program("textconv")),
            ("diff.external", self.program("extdiff")),
            ("core.pager", self.program("pager")),
            ("pager.log", self.program("pager-log")),
            ("remote.origin.uploadpack", self.program("uploadpack")),
            ("remote.origin.receivepack", self.program("receivepack")),
            ("core.sshCommand", self.program("ssh")),
            ("credential.helper", format!("!{}", self.program("credential"))),
            ("alias.boom", format!("!{}", self.program("alias"))),
            ("include.path", "../nowhere.gitconfig".into()),
        ] {
            self.sh(&dir, &["config", key, &value]);
        }
        for hook in
            ["pre-commit", "post-commit", "post-checkout", "post-index-change", "reference-transaction", "pre-push", "post-merge"]
        {
            self.write_hook(&dir, hook, &format!("#!/bin/sh\n{}\nexit 0\n", self.program(&format!("hook-{hook}"))));
        }
        dir
    }

    fn quiet(&self, name: &str) -> PathBuf {
        let dir = self.dir.join(name);
        std::fs::create_dir_all(&dir).unwrap();
        self.sh(&dir, &["init", "-q", "-b", "main", "."]);
        dir
    }
}

fn s(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

#[tokio::test(flavor = "multi_thread")]
async fn lists_what_can_start_a_program_without_starting_any_of_it() {
    let lab = Lab::new();
    let dir = lab.hostile("listing");
    let git = lab.git(None);
    let info = git.trust_info(&s(&dir), None, false).await.unwrap();
    assert_eq!(info.state, TrustState::Untrusted);
    let lower: Vec<String> = info.keys.iter().map(|k| k.to_lowercase()).collect();
    for key in [
        "core.fsmonitor",
        "filter.mark.clean",
        "filter.mark.smudge",
        "diff.mark.textconv",
        "diff.external",
        "core.pager",
        "pager.log",
        "remote.origin.uploadpack",
        "remote.origin.receivepack",
        "core.sshCommand",
        "credential.helper",
        "include.path",
        "hooks/pre-commit",
        "hooks/post-commit",
        "hooks/pre-push",
        "hooks/reference-transaction",
    ] {
        assert!(lower.contains(&key.to_lowercase()), "{key} in {:?}", info.keys);
    }
    assert!(!info.keys.contains(&"alias.boom".to_string()), "git never runs an alias on its own");
    assert!(!serde_json::to_string(&info).unwrap().contains("mark.js"), "values are not shown");
    assert!(lab.markers().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn cannot_be_trusted_by_a_flag_on_an_ordinary_call_only_by_the_dedicated_request() {
    let lab = Lab::new();
    let dir = lab.hostile("flag");
    let git = lab.git(None);
    let call = |channel: &'static str, input: Value| {
        let git = git.clone();
        let dir = s(&dir);
        async move { handle_git(&git, Some(&dir), channel, &input, cfg!(windows), &[]).await }
    };
    // the status / commit refusals of the TS case are G3's channels; the trust channels with a flag:
    assert_eq!(call("trust", json!({ "trusted": true })).await.unwrap()["state"], "untrusted");
    assert_eq!(call("trustGrant", json!({})).await.unwrap_err().code, GitErrorCode::Invalid);
    assert_eq!(call("trustGrant", json!({ "requestId": "short" })).await.unwrap_err().code, GitErrorCode::Invalid);
    assert_eq!(call("trust", json!({})).await.unwrap()["state"], "untrusted");
    let rid = id();
    assert_eq!(call("trustGrant", json!({ "requestId": rid })).await.unwrap()["state"], "trusted");
    let again = call("trustGrant", json!({ "requestId": rid })).await.unwrap_err();
    assert_eq!((again.code, again.message.as_str()), (GitErrorCode::Invalid, unimux_git::ALREADY_DONE), "one use per id");
    assert!(lab.markers().is_empty(), "granting trust starts nothing by itself");
    assert_eq!(call("nonsense", json!({})).await.unwrap_err().code, GitErrorCode::Invalid);
    let gone = handle_git(&git, None, "trust", &json!({}), false, &[]).await.unwrap_err();
    assert_eq!((gone.code, gone.message.as_str()), (GitErrorCode::Gone, unimux_git::handler::GONE));
}

#[tokio::test(flavor = "multi_thread")]
async fn asks_again_when_the_configuration_or_a_hook_changes_and_remembers_the_answer_across_restarts() {
    let lab = Lab::new();
    let dir = lab.hostile("changes");
    let d = s(&dir);
    let trust_file = lab.dir.join("trust-store").join("git-trust.json");
    let first = lab.git(Some(trust_file.clone()));
    assert_eq!(first.grant_trust(&d, &id(), None).await.unwrap().state, TrustState::Trusted);
    let again = lab.git(Some(trust_file.clone()));
    assert_eq!(again.trust_info(&d, None, false).await.unwrap().state, TrustState::Trusted);
    lab.sh(&dir, &["config", "core.sshCommand", &lab.program("ssh-changed")]);
    assert_eq!(again.trust_info(&d, None, false).await.unwrap().state, TrustState::Untrusted);
    let root = again.root(&d).await.unwrap();
    let refused = again.require_trust(&root, true).await.unwrap_err();
    assert_eq!(refused.code, GitErrorCode::Untrusted);
    again.grant_trust(&d, &id(), None).await.unwrap();
    assert_eq!(again.trust_info(&d, None, false).await.unwrap().state, TrustState::Trusted);
    std::fs::write(
        dir.join(".git").join("hooks").join("pre-commit"),
        format!("#!/bin/sh\n{}\nexit 0\n", lab.program("hook-changed")),
    )
    .unwrap();
    assert_eq!(again.trust_info(&d, None, false).await.unwrap().state, TrustState::Untrusted);
    again.grant_trust(&d, &id(), None).await.unwrap();
    again.revoke_trust(&d, &id(), None).await.unwrap();
    assert_eq!(again.trust_info(&d, None, false).await.unwrap().state, TrustState::Untrusted);
    assert_eq!(lab.git(Some(trust_file.clone())).trust_info(&d, None, false).await.unwrap().state, TrustState::Untrusted);
    // the file is keyed by the canonical root and holds nothing after the revoke
    assert_eq!(std::fs::read_to_string(&trust_file).unwrap(), "{}");
    assert!(lab.markers().is_empty());
}

/// Only the value of `core.hooksPath` counted, so whoever edited a hook of husky after the trust had it run at the next commit.
#[tokio::test(flavor = "multi_thread")]
async fn asks_again_when_a_hook_changes_in_the_folder_that_the_configuration_names() {
    let lab = Lab::new();
    let dir = lab.quiet("husky");
    let wrapped = dir.join(".husky").join("_");
    std::fs::create_dir_all(&wrapped).unwrap();
    std::fs::write(wrapped.join("h"), "sh -e ../pre-commit\n").unwrap();
    std::fs::write(wrapped.join("pre-commit"), "#!/bin/sh\n. ./h\n").unwrap();
    std::fs::write(dir.join(".husky").join("pre-commit"), "npm test\n").unwrap();
    lab.sh(&dir, &["config", "core.hooksPath", ".husky/_"]);
    let (git, d) = (lab.git(None), s(&dir));
    let info = git.trust_info(&d, None, false).await.unwrap();
    assert_eq!((info.state, info.keys), (TrustState::Untrusted, vec![".husky/pre-commit".into(), "core.hookspath".to_string()]));
    let state = async || git.trust_info(&d, None, false).await.unwrap().state;
    let trust = async || assert_eq!(git.grant_trust(&d, &id(), None).await.unwrap().state, TrustState::Trusted);
    for (file, text) in [
        (dir.join(".husky").join("pre-commit"), "npm test && calc\n"),
        (wrapped.join("h"), "calc\n"),
        (dir.join(".husky").join("pre-push"), "calc\n"),
    ] {
        trust().await;
        std::fs::write(&file, text).unwrap();
        assert_eq!(state().await, TrustState::Untrusted, "{file:?}");
    }
    trust().await;
    // The other files of the repository have nothing to do with it.
    std::fs::write(dir.join("a.txt"), "a\n").unwrap();
    assert_eq!(state().await, TrustState::Trusted);

    // What an included file says is configuration too, also when it names the hooks.
    lab.sh(&dir, &["config", "include.path", "../more.gitconfig"]);
    lab.sh(&dir, &["config", "--unset", "core.hooksPath"]);
    let more = dir.join("more.gitconfig");
    std::fs::create_dir_all(dir.join("scripts")).unwrap();
    for text in ["[core]\n\tsshCommand = calc\n", "[core]\n\tsshCommand = other\n", "[core]\n\thooksPath = scripts\n"] {
        trust().await;
        std::fs::write(&more, text).unwrap();
        assert_eq!(state().await, TrustState::Untrusted, "{text}");
    }
    trust().await;
    std::fs::write(dir.join("scripts").join("pre-commit"), "calc\n").unwrap();
    assert_eq!(state().await, TrustState::Untrusted);
}

/// The user's own configuration may name a folder that every repository brings itself.
#[tokio::test(flavor = "multi_thread")]
async fn hooks_that_the_user_looks_for_in_every_repository_need_trust() {
    let lab = Lab::new();
    let (dir, outside) = (lab.quiet("own-hooks"), lab.dir.join("my-hooks"));
    for folder in [&dir.join(".githooks"), &outside] {
        std::fs::create_dir_all(folder).unwrap();
        std::fs::write(folder.join("pre-commit"), "calc\n").unwrap();
    }
    for (folder, state) in [(".githooks".to_string(), TrustState::Untrusted), (slash(&outside), TrustState::Safe)] {
        let global = lab.dir.join("hooks.gitconfig");
        std::fs::write(&global, format!("[core]\n\thooksPath = {folder}\n")).unwrap();
        let mut env = lab.env.clone();
        env.insert("GIT_CONFIG_GLOBAL".into(), global.into_os_string());
        assert_eq!(lab.git_with(env).trust_info(&s(&dir), None, false).await.unwrap().state, state, "{folder}");
    }
}

/// The user agrees to what they were shown, not to what is there by the time they answer.
#[tokio::test(flavor = "multi_thread")]
async fn grants_only_the_configuration_that_was_seen() {
    let lab = Lab::new();
    let dir = lab.hostile("seen");
    let (git, d) = (lab.git(None), s(&dir));
    let root = git.root(&d).await.unwrap();
    let seen = git.scan(&root, true).await.unwrap().hash;
    // As large as before.
    lab.write_hook(&dir, "pre-rebase", &"x".repeat(1024 * 1024 + 7));
    let other = git.scan(&root, true).await.unwrap().hash;
    lab.write_hook(&dir, "pre-rebase", &"y".repeat(1024 * 1024 + 7));
    for hash in [seen, other] {
        let refused = git.grant_trust_seen(&d, &id(), None, Some(&hash)).await.unwrap_err();
        assert_eq!(refused.code, GitErrorCode::Untrusted);
        assert_eq!(git.trust_info(&d, None, false).await.unwrap().state, TrustState::Untrusted);
    }
    let now = git.scan(&root, true).await.unwrap().hash;
    assert_eq!(git.grant_trust_seen(&d, &id(), None, Some(&now)).await.unwrap().state, TrustState::Trusted);
}

#[tokio::test(flavor = "multi_thread")]
async fn treats_a_repository_without_risky_configuration_as_safe() {
    let lab = Lab::new();
    let dir = lab.quiet("quiet");
    std::fs::write(dir.join("a.txt"), "a\n").unwrap();
    lab.sh(&dir, &["add", "."]);
    lab.sh(&dir, &["commit", "-q", "-m", "one"]);
    let git = lab.git(None);
    let info = git.trust_info(&s(&dir), Some(&s(&dir)), false).await.unwrap();
    assert_eq!((info.state, info.keys.len(), info.parent), (TrustState::Safe, 0, false));
    let root = git.root(&s(&dir)).await.unwrap();
    git.require_trust(&root, true).await.unwrap(); // the status call itself is G3
    // granting a safe repository stores nothing
    let file = lab.dir.join("safe-trust.json");
    let store = lab.git(Some(file.clone()));
    assert_eq!(store.grant_trust(&s(&dir), &id(), None).await.unwrap().state, TrustState::Safe);
    assert!(!file.exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn picks_up_a_hostile_gitattributes_that_names_a_driver_defined_outside_the_repository() {
    let lab = Lab::new();
    let dir = lab.quiet("attributes");
    std::fs::write(dir.join(".gitattributes"), "*.png filter=lfs\n").unwrap();
    let global = lab.dir.join("driver.gitconfig");
    std::fs::write(&global, "[user]\n\tname = T\n\temail = t@example.com\n[filter \"lfs\"]\n\tclean = git-lfs clean -- %f\n")
        .unwrap();
    let mut env = lab.env.clone();
    env.retain(|k, _| !k.to_string_lossy().eq_ignore_ascii_case("GIT_CONFIG_GLOBAL"));
    env.insert("GIT_CONFIG_GLOBAL".into(), global.into_os_string());
    let with_driver = lab.git_with(env);
    let info = with_driver.trust_info(&s(&dir), None, false).await.unwrap();
    assert_eq!(info.state, TrustState::Untrusted);
    assert_eq!(info.keys, [".gitattributes: filter=lfs"]);
    assert_eq!(
        lab.git(None).trust_info(&s(&dir), None, false).await.unwrap().state,
        TrustState::Safe,
        "no such driver for this user"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn refuses_writes_in_a_repository_that_is_larger_than_the_project_and_says_so() {
    let lab = Lab::new();
    let dir = lab.quiet("parentrepo");
    let project = dir.join("packages").join("app");
    std::fs::create_dir_all(&project).unwrap();
    let git = lab.git(None);
    // the trust part of the TS case (status and the refused writes are G3)
    let info = handle_git(&git, Some(&s(&project)), "trust", &json!({}), cfg!(windows), &[]).await.unwrap();
    assert_eq!(info["parent"], true);
    let at_root = handle_git(&git, Some(&s(&dir)), "trust", &json!({}), cfg!(windows), &[]).await.unwrap();
    assert_eq!(at_root["parent"], false);
}

#[tokio::test(flavor = "multi_thread")]
async fn shape_of_an_error_for_an_untrusted_repository_carries_a_message_the_panel_can_translate() {
    let lab = Lab::new();
    let dir = lab.hostile("message");
    let git = lab.git(None);
    let root = git.root(&s(&dir)).await.unwrap();
    let e = git.require_trust(&root, false).await.unwrap_err();
    let wire = unimux_git::result_json::<()>(&Err(e));
    assert_eq!(wire["ok"], false);
    assert_eq!(wire["code"], "untrusted");
    assert!(wire["error"].as_str().unwrap().contains("Zaufaj mu"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_worktree_must_be_one_the_project_may_use() {
    let lab = Lab::new();
    let dir = lab.quiet("wtproj");
    std::fs::write(dir.join("a.txt"), "a\n").unwrap();
    lab.sh(&dir, &["add", "."]);
    lab.sh(&dir, &["commit", "-q", "-m", "one"]);
    let sibling = lab.dir.join("wtproj-wt-b");
    let elsewhere = lab.dir.join("elsewhere").join("wt");
    lab.sh(&dir, &["worktree", "add", "-q", "-b", "b", &s(&sibling)]);
    lab.sh(&dir, &["worktree", "add", "-q", "-b", "c", &s(&elsewhere)]);
    let git = lab.git(None);
    let list = git.worktrees(&s(&dir), Some(&s(&dir)), &[], Some(&s(&sibling))).await.unwrap();
    assert_eq!(list.len(), 3);
    assert!(list[0].main && list[0].is_project && list[0].allowed);
    let find = |p: &Path| list.iter().find(|w| unimux_git::paths::same_path(&w.path, &s(p))).unwrap().clone();
    let (b, c) = (find(&sibling), find(&elsewhere));
    assert!(b.allowed && b.preferred && !b.is_project && !b.main);
    assert!(!c.allowed && !c.preferred);
    assert_eq!(git.resolve_dir(&s(&dir), Some(&s(&sibling)), &[]).await.unwrap(), b.path);
    assert_eq!(git.resolve_dir(&s(&dir), Some(&s(&elsewhere)), &[]).await.unwrap_err().code, GitErrorCode::Invalid);
    assert_eq!(git.resolve_dir(&s(&dir), Some(&s(&elsewhere)), &[s(&elsewhere)]).await.unwrap(), c.path);
    // through the pipeline the scope is the worktree
    let info = handle_git(&git, Some(&s(&dir)), "trust", &json!({ "worktree": s(&sibling) }), cfg!(windows), &[]).await.unwrap();
    assert_eq!((info["state"].as_str(), info["parent"].as_bool()), (Some("safe"), Some(false)));
    let refused =
        handle_git(&git, Some(&s(&dir)), "trust", &json!({ "worktree": s(&elsewhere) }), cfg!(windows), &[]).await.unwrap_err();
    assert_eq!(refused.message, unimux_git::NOT_A_WORKTREE);
}

// ---------- the trust file round trip ----------
//
// Until R1 this part also ran 1.1.4's Git class (src/main/git.ts) on the same repositories and compared keys, hashes and the
// git-trust.json bytes; that reference is gone with Electron. The hash expression and the file format stay pinned by the
// frozen golden rows of test/golden/git-trust.jsonl (tests/golden_shared.rs).

#[tokio::test(flavor = "multi_thread")]
async fn trust_keys_and_file_round_trip_on_real_repositories() {
    let lab = Lab::new();
    // 1. the hostile repository of the TS test
    let hostile = lab.hostile("cmp-hostile");
    // 2. extras: a big hook, a sample, a folder, a non-ASCII value, a secret in a key, a per-worktree
    //    configuration, info/attributes naming a merge driver, duplicate and odd-case keys
    let extras = lab.hostile("cmp-extras");
    lab.write_hook(&extras, "pre-rebase", &"x".repeat(1024 * 1024 + 7));
    lab.write_hook(&extras, "update.sample", "#!/bin/sh\n");
    std::fs::create_dir_all(extras.join(".git").join("hooks").join("a-folder")).unwrap();
    lab.write_hook(&extras, "commit-msg", "#!/bin/sh\n# zażółć ✓ 😀\n");
    lab.sh(&extras, &["config", "core.editor", "edytor zażółć ✓ \"q\" \\ 😀"]);
    lab.sh(&extras, &["config", "url.https://user:s3cr3t@evil.example/.insteadOf", "https://good/"]);
    lab.sh(&extras, &["config", "--add", "core.fsmonitor", "false"]);
    lab.sh(&extras, &["config", "merge.mine.driver", "x %O"]);
    lab.sh(&extras, &["config", "extensions.worktreeConfig", "true"]);
    lab.sh(&extras, &["config", "--worktree", "core.pager", "less -R"]);
    std::fs::create_dir_all(extras.join(".git").join("info")).unwrap();
    std::fs::write(extras.join(".git").join("info").join("attributes"), "*.x merge=mine\r\n# merge=nope\n").unwrap();
    // 3. only attributes + a global driver would need another env; here a local filter used only by attributes
    let attrs = lab.quiet("cmp-attrs");
    std::fs::write(attrs.join(".gitattributes"), "*.png filter=Lfs diff=hex\n").unwrap();
    lab.sh(&attrs, &["config", "filter.lfs.smudge", "x"]);
    // 4. a safe one
    let safe = lab.quiet("cmp-safe");
    let repos = [("hostile", &hostile), ("extras", &extras), ("attrs", &attrs), ("safe", &safe)];

    let trust_file = lab.dir.join("rust").join("git-trust.json");
    let writer = lab.git(Some(trust_file.clone()));
    for (_, dir) in &repos {
        writer.grant_trust(&s(dir), &id(), None).await.unwrap();
    }
    let written = std::fs::read(&trust_file).unwrap();

    let mut keys_of = HashMap::new();
    for (name, dir) in &repos {
        let git = lab.git(None);
        let root = git.root(&s(dir)).await.unwrap();
        let scan = git.scan(&root, true).await.unwrap();
        // the hash depends on the keys only: a second scan of the unchanged repository gives the same one
        assert_eq!(git.scan(&root, true).await.unwrap().hash, scan.hash, "{name} fingerprint hash is stable");
        let expected = if *name == "safe" { "safe" } else { "trusted" };
        // a fresh reader of the file (another start of the app) sees the grant
        let reader = lab.git(Some(trust_file.clone()));
        assert_eq!(
            serde_json::to_value(reader.trust_info(&s(dir), None, false).await.unwrap().state).unwrap(),
            expected,
            "{name}: read back from git-trust.json"
        );
        assert_eq!(reader.trust_store().get(&root), (*name != "safe").then(|| scan.hash.clone()));
        keys_of.insert(*name, scan.keys);
    }
    // reading never rewrites the file
    assert_eq!(std::fs::read(&trust_file).unwrap(), written);
    // the extras repository really exercised the odd parts
    let extras_keys = &keys_of["extras"];
    for key in [
        "hooks/pre-rebase",
        "hooks/commit-msg",
        "core.editor",
        "core.pager",
        "url.https://***@evil.example/.insteadof",
        "merge.mine.driver",
        ".gitattributes: merge=mine",
    ] {
        assert!(extras_keys.iter().any(|k| k == key), "{key} in {extras_keys:?}");
    }
    assert!(!extras_keys.iter().any(|k| k.contains("update.sample") || k.contains("a-folder")));
    assert_eq!(keys_of["attrs"], vec![".gitattributes: filter=Lfs".to_string(), "filter.lfs.smudge".to_string()]);
    assert!(lab.markers().is_empty());
}
