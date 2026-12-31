//! Safe worktree removal against a real temporary repository (port of test/worktree-safety.test.ts, PLAN G4): what would be
//! lost is counted, an unforced removal refuses (and removes nothing), a forced one removes the worktree and the unmerged
//! branch. The lab has its own git configuration (GIT_CONFIG_GLOBAL in the lab, no system configuration).

use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use unimux_git::paths::realpath_native;
use unimux_git::{Git, GitOptions, Worktree, WorktreeInspection, WorktreeRemoveResult};

struct Lab {
    _tmp: tempfile::TempDir,
    dir: PathBuf,
    env: HashMap<OsString, OsString>,
}

impl Lab {
    fn new() -> Self {
        let tmp = tempfile::Builder::new().prefix("mc-wt-safety-").tempdir().unwrap();
        let dir = PathBuf::from(realpath_native(&tmp.path().to_string_lossy()).unwrap());
        let global = dir.join("global.gitconfig");
        std::fs::write(&global, "[user]\n\tname = Test\n\temail = test@example.com\n[commit]\n\tgpgsign = false\n").unwrap();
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
        Lab { _tmp: tmp, dir, env }
    }

    fn git(&self) -> Git {
        Git::new(GitOptions { env: Some(self.env.clone()), ..Default::default() })
    }

    fn try_sh(&self, cwd: &Path, args: &[&str]) -> Result<String, String> {
        let out = unimux_exec::quiet("git")
            .args(args)
            .current_dir(cwd)
            .env_clear()
            .envs(&self.env)
            .stdin(Stdio::null())
            .output()
            .expect("git");
        if out.status.success() {
            Ok(String::from_utf8_lossy(&out.stdout).into_owned())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).into_owned())
        }
    }

    fn sh(&self, cwd: &Path, args: &[&str]) -> String {
        self.try_sh(cwd, args).unwrap_or_else(|e| panic!("git {args:?}: {e}"))
    }

    fn repo(&self) -> PathBuf {
        let repo = self.dir.join("proj");
        std::fs::create_dir_all(&repo).unwrap();
        self.sh(&repo, &["init", "-q", "-b", "main", "."]);
        std::fs::write(repo.join("a.txt"), "one\n").unwrap();
        self.sh(&repo, &["add", "."]);
        self.sh(&repo, &["commit", "-q", "-m", "first"]);
        repo
    }

    fn branch_exists(&self, repo: &Path, name: &str) -> bool {
        self.try_sh(repo, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{name}")]).is_ok()
    }
}

fn s(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

fn rt() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap()
}

fn unsafe_inspection(r: WorktreeRemoveResult) -> WorktreeInspection {
    match r {
        WorktreeRemoveResult::Unsafe(i) => i,
        other => panic!("expected unsafe, got {other:?}"),
    }
}

#[test]
fn a_fresh_worktree_is_clean_removed_without_force_its_branch_deleted_with_d() {
    let lab = Lab::new();
    let repo = lab.repo();
    let git = lab.git();
    rt().block_on(async {
        let wt = git.create_worktree(&s(&repo), "clean").await.unwrap();
        assert_eq!(wt.path, s(&lab.dir.join("proj-wt-clean")));
        assert_eq!(wt.branch, "mc/clean");
        assert_eq!(git.current_branch(&wt.path).await.as_deref(), Some("mc/clean"));
        let i = git.inspect_worktree(&s(&repo), &wt).await.unwrap();
        assert!(i.exists);
        assert_eq!((i.dirty, i.unmerged, i.detached, i.base.as_str()), (0, 0, 0, "main"));
        assert_eq!(git.remove_worktree(&s(&repo), &wt, true, None).await, WorktreeRemoveResult::Ok);
        assert!(!Path::new(&wt.path).exists());
        assert!(!lab.branch_exists(&repo, "mc/clean"));
        assert!(git.is_git_repo(&s(&repo)).await);
        assert!(!git.is_git_repo(&s(&lab.dir.join("home"))).await);
        assert!(!git.is_git_repo(&s(&lab.dir.join("missing"))).await);
    });
}

/// Whoever asks may be gone by the time Git is done, so it knows the place before there is anything.
#[test]
fn the_place_of_a_worktree_is_told_before_git_makes_it() {
    let lab = Lab::new();
    let repo = lab.repo();
    let git = lab.git();
    rt().block_on(async {
        let mut told = None;
        let hear = |wt: &Worktree| told = Some((wt.clone(), Path::new(&wt.path).exists(), lab.branch_exists(&repo, &wt.branch)));
        let wt = git.create_chosen_worktree(&s(&repo), "told", hear).await.unwrap();
        assert_eq!(told, Some((wt.clone(), false, false)));
        assert!(Path::new(&wt.path).exists());

        // A quit before Git began leaves only the place: there is nothing to keep.
        let never = Worktree { path: s(&lab.dir.join("proj-wt-never")), branch: "mc/never".into(), adopted: None };
        assert_eq!(git.remove_worktree(&s(&repo), &never, true, None).await, WorktreeRemoveResult::Ok);
    });
}

/// Git killed in the middle of the checkout, by the quit of unimux or by the time limit: its lock stays and most files count
/// as deleted, so the safety check would keep it for good.
#[test]
fn a_worktree_whose_checkout_was_cut_goes_with_its_branch() {
    let lab = Lab::new();
    let repo = lab.repo();
    std::fs::write(repo.join(".gitattributes"), "slow.txt filter=slow\n").unwrap();
    std::fs::write(repo.join("slow.txt"), "two\n").unwrap();
    lab.sh(&repo, &["add", "."]);
    lab.sh(&repo, &["commit", "-q", "-m", "second"]);
    lab.sh(&repo, &["config", "filter.slow.smudge", "sleep 60; cat"]);
    let git = lab.git();
    rt().block_on(async {
        let wt = Worktree { path: s(&lab.dir.join("proj-wt-cut")), branch: "mc/cut".into(), adopted: None };
        let add = ["worktree", "add", "-b", "mc/cut", &wt.path, "HEAD"].map(OsString::from).to_vec();
        #[cfg(windows)]
        {
            use unimux_exec::{ExecOptions, Program};
            let options = ExecOptions {
                env: Some(lab.env.clone()),
                cwd: Some(repo.clone()),
                timeout: Duration::from_secs(5),
                ..ExecOptions::default()
            };
            let cut = unimux_exec::run_async(Program::Args { program: "git".into(), args: add }, options).await;
            assert!(cut.unwrap().timed_out);
        }
        // Elsewhere Git is asked to stop first and clears up by itself: this one gets no time for that.
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            let mut git = unimux_exec::quiet("git");
            let mut git = git.args(add).env_clear().envs(&lab.env).current_dir(&repo).process_group(0).spawn().unwrap();
            std::thread::sleep(Duration::from_secs(5));
            assert!(
                std::process::Command::new("/bin/sh")
                    .args(["-c", &format!("kill -KILL -{}", git.id())])
                    .status()
                    .unwrap()
                    .success()
            );
            git.wait().unwrap();
        }
        assert!(lab.sh(&repo, &["worktree", "list", "--porcelain"]).contains("locked initializing"));
        assert!(Path::new(&wt.path).join(".git").exists() && !Path::new(&wt.path).join("slow.txt").exists());
        let kept = git.remove_worktree(&s(&repo), &wt, true, None).await;
        assert!(unsafe_inspection(kept).dirty > 0);

        // The project went on elsewhere: its HEAD does not have the commit any more, `main` does.
        lab.sh(&repo, &["checkout", "-q", "--orphan", "other"]);
        lab.sh(&repo, &["commit", "-q", "-m", "elsewhere"]);
        assert_eq!(git.remove_unfinished_worktree(&s(&repo), &wt).await, Some(WorktreeRemoveResult::Ok));
        assert!(!Path::new(&wt.path).exists() && !lab.branch_exists(&repo, "mc/cut"));
        assert_eq!(lab.sh(&repo, &["worktree", "list"]).lines().count(), 1);
        lab.sh(&repo, &["checkout", "-q", "-f", "main"]);
        lab.sh(&repo, &["config", "--unset", "filter.slow.smudge"]);

        // Anything else is not for this removal, locked by the user or not.
        let whole = git.create_worktree(&s(&repo), "whole").await.unwrap();
        assert_eq!(git.remove_unfinished_worktree(&s(&repo), &whole).await, None);
        lab.sh(&repo, &["worktree", "lock", &whole.path]);
        assert_eq!(git.remove_unfinished_worktree(&s(&repo), &whole).await, None);
        assert_eq!(git.remove_unfinished_worktree(&s(&repo), &wt).await, None);
        assert!(Path::new(&whole.path).join("slow.txt").exists());
    });
}

#[test]
fn collisions_with_a_folder_or_a_branch_get_a_number() {
    let lab = Lab::new();
    let repo = lab.repo();
    let git = lab.git();
    std::fs::create_dir_all(lab.dir.join("proj-wt-taken")).unwrap();
    lab.sh(&repo, &["branch", "mc/taken-2"]);
    rt().block_on(async {
        let wt = git.create_worktree(&s(&repo), "Taken").await.unwrap();
        assert_eq!(wt.path, s(&lab.dir.join("proj-wt-taken-3")));
        assert_eq!(wt.branch, "mc/taken-3");
    });
}

#[test]
fn counts_uncommitted_files_and_commits_the_project_branch_lacks_unforced_removal_refuses_and_keeps_everything() {
    let lab = Lab::new();
    let repo = lab.repo();
    let git = lab.git();
    rt().block_on(async {
        let wt = git.create_worktree(&s(&repo), "busy").await.unwrap();
        let p = PathBuf::from(&wt.path);
        std::fs::write(p.join("b.txt"), "two\n").unwrap();
        lab.sh(&p, &["add", "b.txt"]);
        lab.sh(&p, &["commit", "-q", "-m", "unmerged work"]);
        std::fs::write(p.join("a.txt"), "changed\n").unwrap(); // unstaged
        std::fs::write(p.join("c.txt"), "staged\n").unwrap();
        lab.sh(&p, &["add", "c.txt"]); // staged
        std::fs::write(p.join("d.txt"), "untracked\n").unwrap();
        std::fs::write(p.join("e.txt"), "untracked\n").unwrap();
        let info = git.inspect_worktree(&s(&repo), &wt).await.unwrap();
        assert_eq!((info.exists, info.dirty, info.unmerged, info.detached, info.base.as_str()), (true, 4, 1, 0, "main"));

        let refused = unsafe_inspection(git.remove_worktree(&s(&repo), &wt, true, None).await);
        assert_eq!(refused, info);
        assert!(p.join("d.txt").exists());
        assert!(lab.branch_exists(&repo, "mc/busy"));

        // Committed and merged into main: nothing is lost any more.
        lab.sh(&p, &["add", "-A"]);
        lab.sh(&p, &["commit", "-q", "-m", "rest"]);
        let i = git.inspect_worktree(&s(&repo), &wt).await.unwrap();
        assert_eq!((i.dirty, i.unmerged), (0, 2));
        lab.sh(&repo, &["merge", "-q", "--ff-only", "mc/busy"]);
        let i = git.inspect_worktree(&s(&repo), &wt).await.unwrap();
        assert_eq!((i.dirty, i.unmerged), (0, 0));
        assert_eq!(git.remove_worktree(&s(&repo), &wt, true, None).await, WorktreeRemoveResult::Ok);
        assert!(!lab.branch_exists(&repo, "mc/busy"));
    });
}

#[test]
fn a_forced_removal_drops_the_dirty_worktree_and_the_unmerged_branch() {
    let lab = Lab::new();
    let repo = lab.repo();
    let git = lab.git();
    rt().block_on(async {
        let wt = git.create_worktree(&s(&repo), "lost").await.unwrap();
        let p = PathBuf::from(&wt.path);
        std::fs::write(p.join("x.txt"), "x\n").unwrap();
        lab.sh(&p, &["add", "x.txt"]);
        lab.sh(&p, &["commit", "-q", "-m", "only here"]);
        std::fs::write(p.join("y.txt"), "y\n").unwrap();
        let confirmed = git.inspect_worktree(&s(&repo), &wt).await.unwrap();
        assert_eq!((confirmed.dirty, confirmed.unmerged), (1, 1));
        assert_eq!(git.remove_worktree(&s(&repo), &wt, true, Some(&confirmed)).await, WorktreeRemoveResult::Ok);
        assert!(!p.exists());
        assert!(!lab.branch_exists(&repo, "mc/lost"));
    });
}

#[test]
fn work_that_grew_after_the_confirmation_refuses_the_forced_removal_with_the_new_numbers() {
    let lab = Lab::new();
    let repo = lab.repo();
    let git = lab.git();
    rt().block_on(async {
        let wt = git.create_worktree(&s(&repo), "grow").await.unwrap();
        let p = PathBuf::from(&wt.path);
        std::fs::write(p.join("one.txt"), "1\n").unwrap();
        let confirmed = git.inspect_worktree(&s(&repo), &wt).await.unwrap();
        assert_eq!((confirmed.dirty, confirmed.unmerged), (1, 0));
        std::fs::write(p.join("two.txt"), "2\n").unwrap(); // the agent kept writing while the dialog was open
        let more = unsafe_inspection(git.remove_worktree(&s(&repo), &wt, true, Some(&confirmed)).await);
        assert_eq!((more.dirty, more.unmerged), (2, 0));
        assert!(p.join("two.txt").exists());

        // Same counts but a new commit: the branch tip moved, so it asks again too.
        lab.sh(&p, &["add", "one.txt"]);
        lab.sh(&p, &["commit", "-q", "-m", "agent commit"]);
        std::fs::write(p.join("three.txt"), "3\n").unwrap();
        let moved = unsafe_inspection(git.remove_worktree(&s(&repo), &wt, true, Some(&more)).await);
        assert_eq!((moved.dirty, moved.unmerged), (2, 1));
        assert!(lab.branch_exists(&repo, "mc/grow"));

        // Accepting exactly what is there now removes it.
        assert_eq!(git.remove_worktree(&s(&repo), &wt, true, Some(&moved)).await, WorktreeRemoveResult::Ok);
        assert!(!p.exists());
        assert!(!lab.branch_exists(&repo, "mc/grow"));
    });
}

#[test]
fn commits_on_a_detached_head_count_as_lost_work_the_unforced_removal_refuses() {
    let lab = Lab::new();
    let repo = lab.repo();
    let git = lab.git();
    rt().block_on(async {
        let wt = git.create_worktree(&s(&repo), "detached").await.unwrap();
        let p = PathBuf::from(&wt.path);
        lab.sh(&p, &["checkout", "-q", "--detach"]);
        std::fs::write(p.join("det.txt"), "detached\n").unwrap();
        lab.sh(&p, &["add", "det.txt"]);
        lab.sh(&p, &["commit", "-q", "-m", "on no branch"]);
        let lost_head = lab.sh(&p, &["rev-parse", "HEAD"]).trim().to_string();
        let info = git.inspect_worktree(&s(&repo), &wt).await.unwrap();
        assert_eq!((info.dirty, info.unmerged, info.detached), (0, 0, 1));
        assert_eq!(info.head, lost_head);
        assert_eq!(unsafe_inspection(git.remove_worktree(&s(&repo), &wt, true, None).await).detached, 1);
        assert!(p.exists());
        assert_eq!(git.remove_worktree(&s(&repo), &wt, true, Some(&info)).await, WorktreeRemoveResult::Ok);
        assert!(!p.exists());
    });
}

#[test]
fn never_deletes_a_branch_unimux_did_not_create_an_adopted_worktree_or_a_branch_outside_mc() {
    let lab = Lab::new();
    let repo = lab.repo();
    let git = lab.git();
    rt().block_on(async {
        let adopted = lab.dir.join("proj-wt-feature");
        lab.sh(&repo, &["worktree", "add", "-q", "-b", "feature-x", &s(&adopted), "HEAD"]);
        lab.sh(&adopted, &["commit", "-q", "--allow-empty", "-m", "user work"]);
        // Its commit is on feature-x, which stays: nothing is lost, so no confirmation is needed.
        let wt = Worktree { path: s(&adopted), branch: "feature-x".into(), adopted: Some(true) };
        assert_eq!(git.remove_worktree(&s(&repo), &wt, true, None).await, WorktreeRemoveResult::Ok);
        assert!(!adopted.exists());
        assert!(lab.branch_exists(&repo, "feature-x"));

        let cell = git.create_worktree(&s(&repo), "joined").await.unwrap();
        let joined = Worktree { adopted: Some(true), ..cell };
        assert_eq!(git.remove_worktree(&s(&repo), &joined, true, None).await, WorktreeRemoveResult::Ok);
        assert!(lab.branch_exists(&repo, "mc/joined"));
        let plain = lab.dir.join("proj-wt-plain");
        lab.sh(&repo, &["worktree", "add", "-q", "-b", "plain", &s(&plain), "HEAD"]);
        let wt = Worktree { path: s(&plain), branch: "plain".into(), adopted: None };
        assert_eq!(git.remove_worktree(&s(&repo), &wt, true, None).await, WorktreeRemoveResult::Ok);
        assert!(lab.branch_exists(&repo, "plain"));
    });
}

#[test]
fn keeping_the_branch_only_refuses_for_uncommitted_files_a_folder_deleted_by_hand_drops_only_its_own_registration() {
    let lab = Lab::new();
    let repo = lab.repo();
    let git = lab.git();
    rt().block_on(async {
        let wt = git.create_worktree(&s(&repo), "keep").await.unwrap();
        lab.sh(Path::new(&wt.path), &["commit", "-q", "--allow-empty", "-m", "kept commit"]);
        assert_eq!(git.remove_worktree(&s(&repo), &wt, false, None).await, WorktreeRemoveResult::Ok);
        assert!(lab.branch_exists(&repo, "mc/keep"));

        let gone = git.create_worktree(&s(&repo), "gone").await.unwrap();
        let other = git.create_worktree(&s(&repo), "unplugged").await.unwrap(); // a folder only temporarily away
        std::fs::remove_dir_all(&gone.path).unwrap();
        std::fs::remove_dir_all(&other.path).unwrap();
        let i = git.inspect_worktree(&s(&repo), &gone).await.unwrap();
        assert_eq!((i.exists, i.dirty, i.unmerged, i.detached), (false, 0, 0, 0));
        assert_eq!(git.remove_worktree(&s(&repo), &gone, true, None).await, WorktreeRemoveResult::Ok);
        assert!(!lab.branch_exists(&repo, "mc/gone"));
        let list = lab.sh(&repo, &["worktree", "list"]);
        assert!(!list.contains("proj-wt-gone"), "{list}");
        assert!(list.contains("proj-wt-unplugged"), "{list}");
    });
}

#[test]
fn a_failed_inspection_is_failed_and_a_failed_creation_says_why() {
    let lab = Lab::new();
    let git = lab.git();
    let not_repo = lab.dir.join("home");
    rt().block_on(async {
        let wt = Worktree { path: s(&not_repo), branch: "mc/x".into(), adopted: None };
        assert!(matches!(git.remove_worktree(&s(&not_repo), &wt, true, None).await, WorktreeRemoveResult::Failed(_)));
        let err = git.create_worktree(&s(&not_repo), "x").await.unwrap_err();
        assert!(!err.is_empty() && !err.contains('\u{2014}'), "{err}");
    });
}

fn link(target: &Path, at: &Path) {
    #[cfg(windows)]
    junction::create(target, at).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, at).unwrap();
}

/// git for Windows takes a junction for a folder and would empty what it points to.
#[test]
fn removing_a_worktree_never_deletes_through_a_linked_folder() {
    let lab = Lab::new();
    let repo = lab.repo();
    std::fs::write(repo.join(".gitignore"), "node_modules\n").unwrap();
    lab.sh(&repo, &["add", "."]);
    lab.sh(&repo, &["commit", "-q", "-m", "ignore"]);
    let modules = lab.dir.join("shared-modules");
    std::fs::create_dir_all(modules.join("pkg")).unwrap();
    std::fs::write(modules.join("pkg").join("index.js"), "1\n").unwrap();
    let git = lab.git();
    rt().block_on(async {
        for forced in [false, true] {
            let wt = git.create_worktree(&s(&repo), "linked").await.unwrap();
            let p = PathBuf::from(&wt.path);
            let deep = p.join("node_modules/a/b/c/d");
            std::fs::create_dir_all(&deep).unwrap();
            link(&modules, &deep.join("node_modules"));
            if forced {
                std::fs::write(p.join("b.txt"), "lost\n").unwrap();
            }
            let seen = git.inspect_worktree(&s(&repo), &wt).await.unwrap();
            assert_eq!(seen.dirty, u64::from(forced));
            if forced {
                unsafe_inspection(git.remove_worktree(&s(&repo), &wt, true, None).await);
                assert!(deep.join("node_modules/pkg/index.js").exists(), "a worktree that stays keeps its links");
            }
            assert_eq!(git.remove_worktree(&s(&repo), &wt, true, forced.then_some(&seen)).await, WorktreeRemoveResult::Ok);
            assert!(!p.exists());
            assert!(modules.join("pkg/index.js").is_file(), "the linked folder must survive (forced: {forced})");
        }
    });
}

/// An untracked link to a folder is no work of its own; a link in the repository goes with the worktree, unforced.
#[test]
fn folder_symlinks_do_not_keep_a_worktree() {
    let lab = Lab::new();
    let repo = lab.repo();
    let target = lab.dir.join("target");
    std::fs::create_dir_all(&target).unwrap();
    std::fs::write(target.join("x.txt"), "x\n").unwrap();
    let symlink = |at: &Path| {
        #[cfg(windows)]
        return std::os::windows::fs::symlink_dir(&target, at).is_ok(); // needs the developer mode or an elevated process
        #[cfg(unix)]
        return std::os::unix::fs::symlink(&target, at).is_ok();
    };
    lab.sh(&repo, &["config", "core.symlinks", "true"]);
    if !symlink(&repo.join("tracked")) {
        return;
    }
    lab.sh(&repo, &["add", "."]);
    lab.sh(&repo, &["commit", "-q", "-m", "a link"]);
    let git = lab.git();
    rt().block_on(async {
        let wt = git.create_worktree(&s(&repo), "symlinks").await.unwrap();
        let p = PathBuf::from(&wt.path);
        assert!(p.join("tracked").symlink_metadata().unwrap().file_type().is_symlink());
        assert!(symlink(&p.join("untracked")));
        assert_eq!(git.inspect_worktree(&s(&repo), &wt).await.unwrap().dirty, 0);
        assert_eq!(git.remove_worktree(&s(&repo), &wt, true, None).await, WorktreeRemoveResult::Ok);
        assert!(!p.exists());
        assert!(target.join("x.txt").is_file());
    });
}

/// The repository of [`Lab::repo`] that ignores `patterns`.
fn ignoring(lab: &Lab, patterns: &str) -> PathBuf {
    let repo = lab.repo();
    std::fs::write(repo.join(".gitignore"), patterns).unwrap();
    lab.sh(&repo, &["add", "."]);
    lab.sh(&repo, &["commit", "-q", "-m", "ignore"]);
    repo
}

fn write(file: &Path) {
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(file, "x\n").unwrap();
}

#[test]
fn ignored_files_count_as_work_except_what_a_build_makes_again() {
    let lab = Lab::new();
    let repo = ignoring(&lab, "node_modules\nbuild\nout/\n.env\n");
    let git = lab.git();
    rt().block_on(async {
        let wt = git.create_worktree(&s(&repo), "ignored").await.unwrap();
        let p = PathBuf::from(&wt.path);
        write(&p.join("node_modules/pkg/index.js"));
        write(&p.join("app/build/app.js"));
        std::fs::create_dir_all(p.join("out/empty")).unwrap();
        let clean = git.inspect_worktree(&s(&repo), &wt).await.unwrap();
        assert_eq!((clean.dirty, clean.ignored), (0, 0), "{clean:?}");

        write(&p.join("out/report.txt"));
        write(&p.join(".env"));
        write(&p.join("build/clone/.git/HEAD"));
        let info = unsafe_inspection(git.remove_worktree(&s(&repo), &wt, true, None).await);
        let mut names = info.ignored_names.clone();
        names.sort();
        assert_eq!((info.dirty, info.ignored, names), (0, 3, vec![".env".to_string(), "build".into(), "out".into()]));
        // A confirmation from before they were there does not cover them.
        unsafe_inspection(git.remove_worktree(&s(&repo), &wt, true, Some(&clean)).await);
        assert!(p.join("out/report.txt").is_file() && p.join(".env").is_file());
        assert_eq!(git.remove_worktree(&s(&repo), &wt, true, Some(&info)).await, WorktreeRemoveResult::Ok);
        assert!(!p.exists());
        assert!(!lab.branch_exists(&repo, "mc/ignored"));
    });
}

/// With such patterns git names what is in the folder, not the folder.
#[test]
fn what_a_build_makes_again_is_no_work_when_the_pattern_names_its_contents() {
    let lab = Lab::new();
    let repo = ignoring(&lab, "node_modules/*\n/dist/*\n!/dist/.gitkeep\n*.pyc\n.env\n");
    let git = lab.git();
    rt().block_on(async {
        let wt = git.create_worktree(&s(&repo), "contents").await.unwrap();
        let p = PathBuf::from(&wt.path);
        for file in ["node_modules/pkg/index.js", "node_modules/.package-lock.json", "dist/app.js", "src/__pycache__/a.pyc"] {
            write(&p.join(file));
        }
        let clean = git.inspect_worktree(&s(&repo), &wt).await.unwrap();
        assert_eq!((clean.dirty, clean.ignored), (0, 0), "{clean:?}");
        write(&p.join("src/.env"));
        write(&p.join("node_modules/clone/.git/HEAD"));
        // A file with the name of such a folder is no folder.
        std::fs::write(repo.join(".git/info/exclude"), "/target\n").unwrap();
        write(&p.join("target"));
        let mut names = unsafe_inspection(git.remove_worktree(&s(&repo), &wt, true, None).await).ignored_names;
        names.sort();
        assert_eq!(names, ["node_modules/clone", "src/.env", "target"]);
    });
}

/// A project may keep its own files in a folder named like build output: an ignored one there may be nowhere else.
#[test]
fn an_ignored_file_in_a_folder_with_files_of_the_project_is_work() {
    let lab = Lab::new();
    let repo = ignoring(&lab, ".env\n*.pfx\n**/node_modules/*\n/dist/*\n!/dist/.gitkeep\n/tools/target/*\n");
    for file in ["build/icon.txt", "dist/.gitkeep", "build/scripts/dist/run.js"] {
        write(&repo.join(file));
    }
    lab.sh(&repo, &["add", "."]);
    lab.sh(&repo, &["commit", "-q", "-m", "resources"]);
    let git = lab.git();
    rt().block_on(async {
        let wt = git.create_worktree(&s(&repo), "resources").await.unwrap();
        let p = PathBuf::from(&wt.path);
        // Output next to a placeholder, and in a folder of its own inside the one of the project.
        for file in ["dist/app.js", "build/node_modules/pkg/index.js", "tools/target/app.exe"] {
            write(&p.join(file));
        }
        let clean = git.inspect_worktree(&s(&repo), &wt).await.unwrap();
        assert_eq!((clean.dirty, clean.ignored), (0, 0), "{clean:?}");

        for file in ["build/.env", "build/certs/cert.pfx", "build/scripts/dist/.env"] {
            write(&p.join(file));
        }
        let info = unsafe_inspection(git.remove_worktree(&s(&repo), &wt, true, None).await);
        let mut names = info.ignored_names;
        names.sort();
        assert_eq!(
            (info.dirty, names),
            (0, ["build/.env", "build/certs/cert.pfx", "build/scripts/dist/.env"].map(String::from).into())
        );
        assert!(p.join("build/.env").is_file());

        // A new file of the user makes it a folder of the project too.
        write(&p.join("tools/target/.env"));
        std::fs::write(p.join(".gitignore"), ".env\n*.pfx\n/tools/target/*\n!/tools/target/notes.txt\n").unwrap();
        write(&p.join("tools/target/notes.txt"));
        let info = git.inspect_worktree(&s(&repo), &wt).await.unwrap();
        assert!(info.ignored_names.contains(&"tools/target/.env".to_string()), "{info:?}");
    });
}

/// A placeholder does not say whether a build or the user fills the folder; a pattern for all its contents does.
#[test]
fn an_ignored_file_beside_a_placeholder_is_work_unless_the_pattern_clears_the_folder() {
    let lab = Lab::new();
    let repo = ignoring(&lab, ".env\n*.pfx\n/dist/*\n!/dist/.gitkeep\n**/target/**\n!**/target/.keep\n*.map\n");
    for file in ["dist/.gitkeep", "build/certs/.gitkeep", "app/target/.keep"] {
        write(&repo.join(file));
    }
    // It ignores what is beside it.
    std::fs::create_dir_all(repo.join("obj")).unwrap();
    std::fs::write(repo.join("obj/.gitignore"), "*\n!.gitignore\n").unwrap();
    lab.sh(&repo, &["add", "."]);
    lab.sh(&repo, &["commit", "-q", "-m", "placeholders"]);
    let git = lab.git();
    rt().block_on(async {
        let wt = git.create_worktree(&s(&repo), "beside").await.unwrap();
        let p = PathBuf::from(&wt.path);
        for file in
            ["dist/app.js", "dist/app.js.map", "dist/assets/a \u{105}.css", "app/target/app.exe", "app/target/debug/x", "obj/a.o"]
        {
            write(&p.join(file));
        }
        // A folder that nothing of the project keeps is the build's.
        write(&p.join("app/build/.env"));
        let clean = git.inspect_worktree(&s(&repo), &wt).await.unwrap();
        assert_eq!((clean.dirty, clean.ignored), (0, 0), "{clean:?}");

        for file in ["build/.env", "build/certs/cert.pfx", "build/node_modules/pkg/.env"] {
            write(&p.join(file));
        }
        let mut names = unsafe_inspection(git.remove_worktree(&s(&repo), &wt, true, None).await).ignored_names;
        names.sort();
        assert_eq!(names, ["build/.env", "build/certs/cert.pfx"]);
        assert!(p.join("build/.env").is_file());
    });
}

/// A pattern for a part of what is in a folder says nothing about the other files there.
#[test]
fn a_pattern_for_a_part_of_a_folder_does_not_clear_it() {
    for (pattern, output) in [
        ("dist/*/", "dist/sub/a.js"),
        ("dist/*/*", "dist/sub/a.js"),
        ("dist/**/", "dist/sub/a.js"),
        ("dist/*/**", "dist/sub/a.js"),
        ("/dist/x/dist/*", "dist/x/dist/a.js"),
    ] {
        let lab = Lab::new();
        let repo = ignoring(&lab, &format!("{pattern}\n!.gitkeep\n*.pfx\n"));
        for file in ["dist/.gitkeep", "dist/x/dist/.gitkeep"] {
            write(&repo.join(file));
        }
        lab.sh(&repo, &["add", "-f", "."]);
        lab.sh(&repo, &["commit", "-q", "-m", "placeholders"]);
        let git = lab.git();
        rt().block_on(async {
            let wt = git.create_worktree(&s(&repo), "part").await.unwrap();
            let p = PathBuf::from(&wt.path);
            write(&p.join(output));
            write(&p.join("dist/cert.pfx"));
            let names = unsafe_inspection(git.remove_worktree(&s(&repo), &wt, true, None).await).ignored_names;
            assert!(names.contains(&"dist/cert.pfx".to_string()), "{pattern}: {names:?}");
            assert!(p.join("dist/cert.pfx").is_file());
        });
    }
}

#[test]
fn a_worktree_with_another_one_inside_is_never_removed() {
    let lab = Lab::new();
    let repo = ignoring(&lab, ".claude/\n");
    let git = lab.git();
    rt().block_on(async {
        let wt = git.create_worktree(&s(&repo), "outer").await.unwrap();
        let p = PathBuf::from(&wt.path);
        let inner = p.join(".claude").join("worktrees").join("x");
        lab.sh(&p, &["worktree", "add", "-q", "--detach", &s(&inner)]);
        write(&inner.join("new.txt"));
        let info = git.inspect_worktree(&s(&repo), &wt).await.unwrap();
        assert_eq!(info.worktrees.len(), 1, "{info:?}");
        for confirmed in [None, Some(&info)] {
            let result = git.remove_worktree(&s(&repo), &wt, true, confirmed).await;
            assert_eq!(result, WorktreeRemoveResult::Failed(unimux_git::worktree::HOLDS_WORKTREES.into()));
        }
        assert!(inner.join("new.txt").is_file());
    });
}

/// git refuses a worktree with submodules without --force, and their repositories go with it.
#[test]
fn a_worktree_with_submodules_goes_unless_a_commit_or_a_file_is_only_there() {
    let lab = Lab::new();
    let library = lab.dir.join("library");
    std::fs::create_dir_all(&library).unwrap();
    lab.sh(&library, &["init", "-q", "-b", "main", "."]);
    std::fs::write(library.join(".gitignore"), "*.db\n").unwrap();
    lab.sh(&library, &["add", "."]);
    lab.sh(&library, &["commit", "-q", "-m", "library"]);
    let repo = ignoring(&lab, "node_modules\n");
    lab.sh(&repo, &["-c", "protocol.file.allow=always", "submodule", "--quiet", "add", &s(&library), "lib"]);
    lab.sh(&repo, &["commit", "-q", "-m", "submodule"]);
    let modules = lab.dir.join("modules");
    write(&modules.join("index.js"));
    let git = lab.git();
    rt().block_on(async {
        let make = async |name: &str| {
            let wt = git.create_worktree(&s(&repo), name).await.unwrap();
            let p = PathBuf::from(&wt.path);
            lab.sh(&p, &["-c", "protocol.file.allow=always", "submodule", "--quiet", "update", "--init"]);
            link(&modules, &p.join("node_modules"));
            (wt, p)
        };
        let (wt, p) = make("clean").await;
        assert_eq!(git.remove_worktree(&s(&repo), &wt, true, None).await, WorktreeRemoveResult::Ok);
        assert!(!p.exists() && !lab.branch_exists(&repo, "mc/clean"));

        let (wt, p) = make("work").await;
        let lib = p.join("lib");
        lab.sh(&lib, &["checkout", "-q", "-b", "fix"]);
        lab.sh(&lib, &["commit", "-q", "--allow-empty", "-m", "only here"]);
        lab.sh(&lib, &["checkout", "-q", "--detach", "origin/main"]);
        write(&lib.join("local.db"));
        let info = unsafe_inspection(git.remove_worktree(&s(&repo), &wt, true, None).await);
        assert_eq!((info.dirty, info.submodule_commits, info.ignored_names.clone()), (0, 1, vec!["lib/local.db".to_string()]));
        assert!(p.join("node_modules/index.js").is_file(), "a worktree that stays keeps its links");
        assert_eq!(git.remove_worktree(&s(&repo), &wt, true, Some(&info)).await, WorktreeRemoveResult::Ok);
        assert!(!p.exists());
        assert!(modules.join("index.js").is_file(), "the linked folder survives");
    });
}

/// The library of [`with_submodule`]: its first commit has the tag `v1` and is on no branch.
fn library(lab: &Lab) -> PathBuf {
    let library = lab.dir.join("library");
    std::fs::create_dir_all(&library).unwrap();
    lab.sh(&library, &["init", "-q", "-b", "main", "."]);
    for message in ["base", "release"] {
        lab.sh(&library, &["commit", "-q", "--allow-empty", "-m", message]);
    }
    lab.sh(&library, &["tag", "v1"]);
    lab.sh(&library, &["reset", "-q", "--hard", "HEAD~1"]);
    for message in ["two", "three", "four"] {
        lab.sh(&library, &["commit", "-q", "--allow-empty", "-m", message]);
    }
    library
}

/// A repository with the submodule `lib` at `commit`.
fn with_submodule(lab: &Lab, library: &Path, commit: &str) -> PathBuf {
    let repo = lab.repo();
    // Only over a protocol is a clone shallow.
    let url = format!("file://{}{}", if cfg!(windows) { "/" } else { "" }, s(library).replace('\\', "/"));
    lab.sh(&repo, &["-c", "protocol.file.allow=always", "submodule", "--quiet", "add", &url, "lib"]);
    lab.sh(&repo.join("lib"), &["checkout", "-q", commit]);
    lab.sh(&repo, &["add", "."]);
    lab.sh(&repo, &["commit", "-q", "-m", "submodule"]);
    repo
}

const INIT_SUBMODULE: [&str; 6] = ["-c", "protocol.file.allow=always", "submodule", "--quiet", "update", "--init"];

#[test]
fn a_submodule_commit_from_the_server_that_no_branch_has_is_no_work() {
    for (commit, shallow) in [("v1", false), ("origin/main~1", true)] {
        let lab = Lab::new();
        let library = library(&lab);
        let repo = with_submodule(&lab, &library, commit);
        if shallow {
            lab.sh(&repo, &["config", "-f", ".gitmodules", "submodule.lib.shallow", "true"]);
            lab.sh(&repo, &["commit", "-q", "-a", "-m", "shallow"]);
        }
        let git = lab.git();
        rt().block_on(async {
            let wt = git.create_worktree(&s(&repo), "pinned").await.unwrap();
            let p = PathBuf::from(&wt.path);
            let lib = p.join("lib");
            lab.sh(&p, &INIT_SUBMODULE);
            assert_eq!(lab.sh(&lib, &["rev-parse", "--is-shallow-repository"]).trim(), shallow.to_string());
            assert_eq!(git.inspect_worktree(&s(&repo), &wt).await.unwrap().submodule_commits, 0, "{commit}");

            // One made here counts, also with a tag.
            lab.sh(&lib, &["commit", "-q", "--allow-empty", "-m", "only here"]);
            lab.sh(&lib, &["tag", "local"]);
            lab.sh(&lib, &["checkout", "-q", "-b", "fix"]);
            assert_eq!(git.inspect_worktree(&s(&repo), &wt).await.unwrap().submodule_commits, 1, "{commit}");
            lab.sh(&lib, &["checkout", "-q", "--detach", "HEAD~1"]);
            lab.sh(&lib, &["branch", "-q", "-D", "fix"]);
            assert_eq!(git.remove_worktree(&s(&repo), &wt, true, None).await, WorktreeRemoveResult::Ok);
            assert!(!p.exists());
        });
    }
}

/// git keeps the repository of a submodule the worktree no longer uses, and refuses to remove the worktree because of it.
#[test]
fn the_repository_of_a_former_submodule_counts_too() {
    let lab = Lab::new();
    let library = library(&lab);
    let repo = with_submodule(&lab, &library, "main");
    let git = lab.git();
    rt().block_on(async {
        for own in [0, 1] {
            let wt = git.create_worktree(&s(&repo), "former").await.unwrap();
            let p = PathBuf::from(&wt.path);
            lab.sh(&p, &INIT_SUBMODULE);
            if own > 0 {
                lab.sh(&p.join("lib"), &["checkout", "-q", "-b", "fix"]);
                lab.sh(&p.join("lib"), &["commit", "-q", "--allow-empty", "-m", "only here"]);
            }
            lab.sh(&p, &["submodule", "--quiet", "deinit", "-f", "lib"]);
            let info = git.inspect_worktree(&s(&repo), &wt).await.unwrap();
            assert_eq!((info.dirty, info.submodule_commits), (0, own), "{info:?}");
            if own > 0 {
                unsafe_inspection(git.remove_worktree(&s(&repo), &wt, true, None).await);
                std::fs::remove_dir(p.join("lib")).unwrap();
                let gone = git.inspect_worktree(&s(&repo), &wt).await.unwrap();
                assert_eq!(gone.submodule_commits, own, "also without its folder");
                std::fs::create_dir(p.join("lib")).unwrap();
            }
            assert_eq!(git.remove_worktree(&s(&repo), &wt, true, Some(&info)).await, WorktreeRemoveResult::Ok);
            assert!(!p.exists());
        }
    });
}

/// What a removal of an earlier version left: no `.git`, and git does not know it.
#[test]
fn the_rest_of_an_interrupted_removal_can_be_removed() {
    let lab = Lab::new();
    let repo = lab.repo();
    let git = lab.git();
    rt().block_on(async {
        let wt = git.create_worktree(&s(&repo), "wreck").await.unwrap();
        let p = PathBuf::from(&wt.path);
        lab.sh(&repo, &["worktree", "remove", &wt.path]);
        write(&p.join("node_modules/a/index.js"));
        assert_eq!(git.remove_worktree(&s(&repo), &wt, true, None).await, WorktreeRemoveResult::Ok);
        assert!(!p.exists());
        assert!(!lab.branch_exists(&repo, "mc/wreck"));

        // Anything else in it is asked about: the folder may be a new one of the user.
        write(&p.join("notes.txt"));
        let info = unsafe_inspection(git.remove_worktree(&s(&repo), &wt, true, None).await);
        assert_eq!(info.dirty, 1);
        assert!(p.join("notes.txt").is_file());
        assert_eq!(git.remove_worktree(&s(&repo), &wt, true, Some(&info)).await, WorktreeRemoveResult::Ok);
        assert!(!p.exists());
    });
}

/// The same when git stopped before it came to `.git`, which then leads nowhere.
#[test]
fn a_worktree_whose_repository_entry_is_gone_can_be_removed_or_left() {
    let lab = Lab::new();
    let repo = lab.repo();
    let git = lab.git();
    rt().block_on(async {
        let wt = git.create_worktree(&s(&repo), "wreck").await.unwrap();
        let p = PathBuf::from(&wt.path);
        assert!(!git.is_lost_worktree(&s(&repo), &wt.path).await);
        assert_eq!(git.leave_wreck(&s(&repo), &wt).await, Ok(false));

        // One git still lists (its project was moved) can be repaired: nothing in it is touched.
        let link = std::fs::read(p.join(".git")).unwrap();
        std::fs::write(p.join(".git"), format!("gitdir: {}\n", s(&lab.dir.join("moved/.git/worktrees/wreck")))).unwrap();
        assert!(!git.is_lost_worktree(&s(&repo), &wt.path).await);
        assert!(matches!(git.remove_worktree(&s(&repo), &wt, true, None).await, WorktreeRemoveResult::Failed(_)));
        assert_eq!(git.leave_wreck(&s(&repo), &wt).await.ok(), None);
        std::fs::write(p.join(".git"), link).unwrap();

        std::fs::remove_dir_all(repo.join(".git/worktrees/proj-wt-wreck")).unwrap();
        assert!(git.is_lost_worktree(&s(&repo), &wt.path).await);
        let info = unsafe_inspection(git.remove_worktree(&s(&repo), &wt, true, None).await);
        assert_eq!(info.dirty, 1, "a.txt, not .git");
        assert_eq!(git.leave_wreck(&s(&repo), &wt).await, Ok(true));
        assert!(p.join("a.txt").is_file());
        assert!(!lab.branch_exists(&repo, "mc/wreck"));
        let info = git.inspect_worktree(&s(&repo), &wt).await.unwrap();
        assert_eq!(git.remove_worktree(&s(&repo), &wt, true, Some(&info)).await, WorktreeRemoveResult::Ok);
        assert!(!p.exists());
    });
}

/// Git that is told to stop (macOS) drops its entry first and is killed among the files: they are nobody's work.
#[test]
fn what_git_left_of_a_worktree_it_never_finished_goes_with_its_branch() {
    let lab = Lab::new();
    let repo = lab.repo();
    let git = lab.git();
    rt().block_on(async {
        for has_link in [true, false] {
            let wt = git.create_worktree(&s(&repo), "cut").await.unwrap();
            let p = PathBuf::from(&wt.path);
            assert_eq!(git.remove_unfinished_wreck(&s(&repo), &wt).await, None, "git knows it");
            std::fs::remove_dir_all(repo.join(".git/worktrees/proj-wt-cut")).unwrap();
            if !has_link {
                std::fs::remove_file(p.join(".git")).unwrap();
            }
            assert_eq!(git.remove_unfinished_worktree(&s(&repo), &wt).await, None, "its lock is gone too");
            assert_eq!(git.remove_unfinished_wreck(&s(&repo), &wt).await, Some(WorktreeRemoveResult::Ok));
            assert!(!p.exists() && !lab.branch_exists(&repo, "mc/cut"), "link: {has_link}");
            assert_eq!(git.remove_unfinished_wreck(&s(&repo), &wt).await, None);
        }

        // A repository of its own at that place is not what git left.
        let other = Worktree { path: s(&lab.dir.join("proj-wt-other")), branch: "mc/other".into(), adopted: None };
        std::fs::create_dir_all(&other.path).unwrap();
        lab.sh(Path::new(&other.path), &["init", "-q", "."]);
        assert_eq!(git.remove_unfinished_wreck(&s(&repo), &other).await, None);
        assert!(Path::new(&other.path).join(".git").is_dir());
    });
}

/// Commits of its branch are work: the thread keeps the worktree and its card.
#[test]
fn a_wreck_with_commits_of_its_own_is_not_left() {
    let lab = Lab::new();
    let repo = lab.repo();
    let git = lab.git();
    rt().block_on(async {
        let wt = git.create_worktree(&s(&repo), "wreck").await.unwrap();
        lab.sh(Path::new(&wt.path), &["commit", "-q", "--allow-empty", "-m", "only here"]);
        std::fs::remove_dir_all(repo.join(".git/worktrees/proj-wt-wreck")).unwrap();
        assert_eq!(git.leave_wreck(&s(&repo), &wt).await, Ok(false));
        assert!(lab.branch_exists(&repo, "mc/wreck"));
    });
}

/// A folder of the project itself is no worktree, whatever the caller says: nothing in it is touched.
#[test]
fn a_folder_git_does_not_know_as_a_worktree_stays() {
    let lab = Lab::new();
    let repo = ignoring(&lab, "node_modules\n");
    let target = lab.dir.join("modules");
    write(&target.join("index.js"));
    std::fs::create_dir_all(repo.join("sub")).unwrap();
    link(&target, &repo.join("sub").join("node_modules"));
    let git = lab.git();
    rt().block_on(async {
        let wt = Worktree { path: s(&repo.join("sub")), branch: String::new(), adopted: Some(true) };
        assert!(matches!(git.remove_worktree(&s(&repo), &wt, true, None).await, WorktreeRemoveResult::Failed(_)));
        assert!(repo.join("sub/node_modules/index.js").is_file());
    });
}

/// git stops at a file a program holds, but has forgotten the worktree by then.
#[cfg(windows)]
#[test]
fn a_file_in_use_does_not_leave_a_worktree_nobody_can_remove() {
    use std::os::windows::fs::OpenOptionsExt;
    let lab = Lab::new();
    let repo = ignoring(&lab, "node_modules\n");
    let git = lab.git();
    rt().block_on(async {
        let wt = git.create_worktree(&s(&repo), "held").await.unwrap();
        let p = PathBuf::from(&wt.path);
        let file = p.join("node_modules/held.txt");
        write(&file);
        // Shared for reading only: nobody can delete it.
        let held = std::fs::OpenOptions::new().read(true).share_mode(1).open(&file).unwrap();
        let result = git.remove_worktree(&s(&repo), &wt, true, None).await;
        assert!(matches!(result, WorktreeRemoveResult::Folder(_)), "{result:?}");
        assert!(!lab.branch_exists(&repo, "mc/held"));
        assert!(!lab.sh(&repo, &["worktree", "list"]).contains("proj-wt-held"));
        drop(held);
        assert_eq!(git.remove_worktree(&s(&repo), &wt, true, None).await, WorktreeRemoveResult::Ok);
        assert!(!p.exists());
    });
}

/// The same with a file git comes to before `.git`.
#[cfg(windows)]
#[test]
fn a_file_in_use_before_the_repository_entry_does_not_leave_a_stuck_worktree() {
    use std::os::windows::fs::OpenOptionsExt;
    let lab = Lab::new();
    let repo = ignoring(&lab, ".claude/\n");
    let git = lab.git();
    rt().block_on(async {
        let wt = git.create_worktree(&s(&repo), "held").await.unwrap();
        let p = PathBuf::from(&wt.path);
        let file = p.join(".claude/settings.local.json");
        write(&file);
        write(&p.join(".claude/agents/a.md"));
        let held = std::fs::OpenOptions::new().read(true).share_mode(1).open(&file).unwrap();
        let info = unsafe_inspection(git.remove_worktree(&s(&repo), &wt, true, None).await);
        let result = git.remove_worktree(&s(&repo), &wt, true, Some(&info)).await;
        assert!(matches!(result, WorktreeRemoveResult::Folder(_)), "{result:?}");
        assert!(!lab.branch_exists(&repo, "mc/held"));
        assert!(!p.join("a.txt").exists() && !p.join(".claude/agents").exists(), "only what is in use stays");
        assert_eq!(git.leave_wreck(&s(&repo), &wt).await, Ok(true));
        drop(held);
        let info = unsafe_inspection(git.remove_worktree(&s(&repo), &wt, true, None).await);
        assert_eq!(info.dirty, 1);
        assert_eq!(git.remove_worktree(&s(&repo), &wt, true, Some(&info)).await, WorktreeRemoveResult::Ok);
        assert!(!p.exists());
    });
}

#[cfg(windows)]
#[test]
fn paths_over_260_characters_go_with_the_worktree() {
    let lab = Lab::new();
    let repo = ignoring(&lab, "node_modules\n");
    let git = lab.git();
    rt().block_on(async {
        let wt = git.create_worktree(&s(&repo), "long").await.unwrap();
        let p = PathBuf::from(&wt.path);
        let deep = (0..6).fold(p.join("node_modules"), |dir, _| dir.join("d".repeat(50)));
        write(&deep.join("index.js"));
        assert_eq!(git.remove_worktree(&s(&repo), &wt, true, None).await, WorktreeRemoveResult::Ok);
        assert!(!p.exists());
    });
}

#[test]
fn only_the_top_folder_is_the_root_of_a_repository() {
    let lab = Lab::new();
    let repo = lab.repo();
    std::fs::create_dir_all(repo.join("apps/web")).unwrap();
    let git = lab.git();
    rt().block_on(async {
        assert!(git.is_repo_root(&s(&repo)).await);
        assert!(!git.is_repo_root(&s(&repo.join("apps/web"))).await);
        assert!(!git.is_repo_root(&s(&lab.dir.join("home"))).await);
    });
}

#[test]
fn has_commits_needs_a_first_commit() {
    let lab = Lab::new();
    let git = lab.git();
    let empty = lab.dir.join("empty");
    std::fs::create_dir_all(&empty).unwrap();
    lab.sh(&empty, &["init", "-q", "."]);
    let repo = lab.repo();
    rt().block_on(async {
        assert!(git.has_commits(&s(&repo)).await);
        assert!(!git.has_commits(&s(&empty)).await);
        assert!(!git.has_commits(&s(&lab.dir.join("home"))).await);
    });
}

#[test]
fn init_makes_a_repository_on_main() {
    let lab = Lab::new();
    let git = lab.git();
    let folder = lab.dir.join("fresh");
    std::fs::create_dir_all(&folder).unwrap();
    rt().block_on(async {
        assert_eq!(git.probe(&s(&folder)).await, unimux_git::GitProbe::NoRepo);
        let message = git.init_repo(&s(&folder)).await.unwrap();
        assert!(message.contains("Initialized"), "{message}");
        assert_eq!(git.probe(&s(&folder)).await, unimux_git::GitProbe::Repo);
        assert_eq!(lab.sh(&folder, &["symbolic-ref", "--short", "HEAD"]).trim(), "main");
    });
}

/// Windows: a project reached through a short (8.3) path. git lists its worktrees under the long name, so a folder deleted
/// by hand must still be found and only its registration dropped.
#[cfg(windows)]
#[test]
fn finds_a_removed_folder_under_its_long_name_when_the_project_path_is_a_short_8_3_path() {
    let lab = Lab::new();
    let long_lab = lab.dir.join("mc wt long name folder");
    std::fs::create_dir_all(&long_lab).unwrap();
    let Some(short) = short_path(&long_lab) else { return };
    if short.eq_ignore_ascii_case(&s(&long_lab)) {
        return; // 8.3 names are off on this volume
    }
    let long_repo = long_lab.join("proj");
    std::fs::create_dir_all(&long_repo).unwrap();
    lab.sh(&long_repo, &["init", "-q", "-b", "main", "."]);
    std::fs::write(long_repo.join("a.txt"), "one\n").unwrap();
    lab.sh(&long_repo, &["add", "."]);
    lab.sh(&long_repo, &["commit", "-q", "-m", "first"]);
    let short_repo = format!("{short}\\proj");
    let git = lab.git();
    rt().block_on(async {
        let wt = git.create_worktree(&short_repo, "gone").await.unwrap();
        std::fs::remove_dir_all(&wt.path).unwrap();
        assert_eq!(git.remove_worktree(&short_repo, &wt, true, None).await, WorktreeRemoveResult::Ok);
        assert!(!lab.sh(&long_repo, &["worktree", "list"]).contains("proj-wt-gone"));
    });
}

#[cfg(windows)]
fn short_path(path: &Path) -> Option<String> {
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetShortPathNameW(long: *const u16, short: *mut u16, len: u32) -> u32;
    }
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let mut buf = vec![0u16; 1024];
    // SAFETY: `wide` is NUL-terminated, `buf` holds `buf.len()` units.
    let n = unsafe { GetShortPathNameW(wide.as_ptr(), buf.as_mut_ptr(), buf.len() as u32) } as usize;
    (n > 0 && n < buf.len()).then(|| OsString::from_wide(&buf[..n]).to_string_lossy().into_owned())
}
