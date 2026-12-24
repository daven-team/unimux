use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::json;
use unimux_chat::ChatDeps;
use unimux_core::dev_overrides::DevOverrides;

use super::*;
use crate::chat_wiring::AppChatDeps;
use crate::chat_wiring::tests::{TestContext, test_context_with};

pub(crate) fn git(cwd: &Path, args: &[&str]) {
    let config = ["user.name=Test", "user.email=test@example.com", "commit.gpgsign=false"].map(|c| ["-c", c]);
    let out = Command::new("git").args(config.as_flattened()).args(args).current_dir(cwd).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
}

/// The project `p1` in an own folder of `lab`, a repository without a commit.
fn project(lab: &Path, settings: Value, cells: Value) -> (TestContext, PathBuf) {
    let root = lab.join("proj");
    std::fs::create_dir_all(&root).unwrap();
    git(&root, &["init", "-q", "."]);
    let state = json!({ "version": 1, "settings": settings, "projects": [
        { "id": "p1", "name": "p1", "path": root, "tabs": [], "archive": [{ "id": "g", "cells": cells }] },
    ] });
    (test_context_with(DevOverrides::default(), state), root)
}

pub(crate) fn commit(root: &Path) {
    std::fs::write(root.join(".gitignore"), "node_modules\n").unwrap();
    git(root, &["add", "."]);
    git(root, &["commit", "-q", "-m", "first"]);
}

#[test]
fn policy_of_spec_12_3() {
    let on = json!({});
    let off = json!({ "memberWorktrees": false });
    assert!(!wants_worktree(&on, HelperKind::UserThread, true));
    assert!(wants_worktree(&on, HelperKind::ConductorMember, true));
    assert!(!wants_worktree(&off, HelperKind::ParallelWorkflowStep, true));
    assert!(!wants_worktree(&on, HelperKind::AgentHelper, false));
}

#[tokio::test]
async fn a_member_gets_a_worktree_in_a_repository_with_a_commit() {
    let lab = tempfile::tempdir().unwrap();
    let (ctx, root) = project(lab.path(), json!({}), json!([]));
    let wants = async |project: &str| helper_worktree(&ctx, HelperKind::ConductorMember, project).await;
    assert!(!wants("p1").await, "no commit yet");
    commit(&root);
    assert!(wants("p1").await);
    assert!(!wants("gone").await);

    // A worktree holds the whole repository: for a package of it the helper would start in the wrong folder.
    let package = tempfile::tempdir().unwrap();
    let (ctx, root) = project(package.path(), json!({}), json!([]));
    std::fs::remove_dir_all(root.join(".git")).unwrap();
    git(package.path(), &["init", "-q", "."]);
    commit(package.path());
    assert!(engine(&ctx).is_git_repo(&root.to_string_lossy()).await);
    assert!(!helper_worktree(&ctx, HelperKind::ConductorMember, "p1").await);

    let off = tempfile::tempdir().unwrap();
    let (ctx, root) = project(off.path(), json!({ "memberWorktrees": false }), json!([]));
    commit(&root);
    assert!(!helper_worktree(&ctx, HelperKind::ConductorMember, "p1").await);
}

#[tokio::test]
async fn a_worktree_goes_without_what_it_links_to_and_stays_with_work_or_a_cell_in_it() {
    let lab = tempfile::tempdir().unwrap();
    let used = lab.path().join("proj-wt-used");
    let (ctx, root) = project(lab.path(), json!({}), json!([{ "id": "c", "dir": used.join("src") }]));
    commit(&root);
    let modules = lab.path().join("modules");
    std::fs::create_dir_all(modules.join("pkg")).unwrap();
    let deps = AppChatDeps::new(&ctx);

    let wt = deps.create_worktree(&root, "used", Box::new(|_| ())).await.unwrap();
    assert_eq!(deps.remove_worktree(&root, &wt).await, Ok(WorktreeRemoval::KeptInUse));
    assert!(used.is_dir());

    // A cell that only a kept copy of the damaged state still has.
    let wt = deps.create_worktree(&root, "of-a-lost-cell", Box::new(|_| ())).await.unwrap();
    let copy = ctx.data_dir.join("state.json.bak-2026");
    std::fs::write(&copy, json!({ "dir": Path::new(&wt.path).join("src") }).to_string()).unwrap();
    ctx.saved_ids.set_may_lack();
    assert_eq!(deps.remove_worktree(&root, &wt).await, Ok(WorktreeRemoval::KeptInUse));
    std::fs::remove_file(&copy).unwrap();
    assert_eq!(deps.remove_worktree(&root, &wt).await, Ok(WorktreeRemoval::Removed));

    let wt = deps.create_worktree(&root, "member", Box::new(|_| ())).await.unwrap();
    let folder = PathBuf::from(&wt.path);
    let link = folder.join("node_modules");
    #[cfg(windows)]
    junction::create(&modules, &link).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&modules, &link).unwrap();
    std::fs::write(folder.join("new.txt"), "work").unwrap();
    assert_eq!(deps.remove_worktree(&root, &wt).await, Ok(WorktreeRemoval::KeptUnsafe));
    assert!(link.join("pkg").is_dir(), "a worktree that stays keeps its links");
    std::fs::remove_file(folder.join("new.txt")).unwrap();
    assert_eq!(deps.remove_worktree(&root, &wt).await, Ok(WorktreeRemoval::Removed));
    assert!(!folder.exists());
    assert!(modules.join("pkg").is_dir(), "the linked folder survives");
}

/// Else an agent could remove the worktree of a thread that is only missing.
#[tokio::test]
async fn the_threads_are_not_known_after_a_start_with_a_damaged_list() {
    for is_damaged in [false, true] {
        let ctx = test_context_with(DevOverrides::default(), json!({ "version": 1, "projects": [] }));
        let index = ChatDirs::in_data_dir(&ctx.data_dir).threads_json();
        std::fs::create_dir_all(index.parent().unwrap()).unwrap();
        std::fs::write(&index, if is_damaged { "{ half" } else { r#"{"version":1,"threads":[]}"# }).unwrap();
        crate::chat_wiring::ensure_chat(&ctx);
        assert_eq!(user_of(&ctx, "C:/wt").await.is_err(), is_damaged);
        // The kept copy says it at every later start, with the service and without it.
        let later = test_context_with(DevOverrides::default(), json!({ "version": 1, "projects": [] }));
        let folder = ChatDirs::in_data_dir(&later.data_dir).root;
        std::fs::create_dir_all(&folder).unwrap();
        for file in std::fs::read_dir(index.parent().unwrap()).unwrap().flatten().filter(|f| f.path().is_file()) {
            std::fs::copy(file.path(), folder.join(file.file_name())).unwrap();
        }
        assert_eq!(user_of(&later, "C:/wt").await.is_err(), is_damaged);
        let chat = crate::chat_wiring::ensure_chat(&later);
        assert!(chat.index_damage().is_none());
        assert_eq!(user_of(&later, "C:/wt").await.is_err(), is_damaged);
    }
}

/// Agent mode was on once, and is off now: only the log is left.
#[tokio::test]
async fn a_thread_list_that_is_gone_is_told_once_without_the_chat_service() {
    let ctx =
        test_context_with(DevOverrides::default(), json!({ "version": 1, "projects": [], "settings": { "language": "en" } }));
    let dirs = ChatDirs::in_data_dir(&ctx.data_dir);
    let log = dirs.log(&unimux_chat::ThreadId("00000000-0000-4000-8000-000000000001".into()));
    std::fs::create_dir_all(log.parent().unwrap()).unwrap();
    std::fs::write(&log, "").unwrap();
    for times_told in [1, 0] {
        let why = open_threads(&ctx, "en").await.unwrap_err();
        assert!(why.contains("may be missing") && why.contains(&*dirs.root.to_string_lossy()), "{why}");
        let told = ctx.take_notices("main", 9);
        assert_eq!(told.iter().filter(|text| text.contains("list of threads was missing")).count(), times_told, "{told:?}");
    }
    // As the text says.
    for file in std::fs::read_dir(&dirs.root).unwrap().flatten() {
        if file.file_name().to_string_lossy().starts_with("threads.json.unreadable") {
            std::fs::remove_file(file.path()).unwrap();
        }
    }
    assert_eq!(open_threads(&ctx, "en").await, Ok(vec![]));
    assert!(ctx.chat.get().is_none() && ctx.take_notices("main", 9).is_empty());
}

/// Git holds this lock while it makes a worktree. One that was cut in the middle keeps it, and its missing files are no work.
#[tokio::test]
async fn a_worktree_git_did_not_finish_goes_whatever_its_status_says() {
    let lab = tempfile::tempdir().unwrap();
    let (ctx, root) = project(lab.path(), json!({}), json!([]));
    std::fs::write(root.join("a.txt"), "a").unwrap();
    commit(&root);
    let deps = AppChatDeps::new(&ctx);
    let wt = deps.create_worktree(&root, "member", Box::new(|_| ())).await.unwrap();
    let folder = PathBuf::from(&wt.path);
    std::fs::write(folder.join("half.txt"), "").unwrap();
    git(&root, &["worktree", "lock", "--reason", "initializing", &wt.path]);
    assert_eq!(deps.remove_worktree(&root, &wt).await, Ok(WorktreeRemoval::Removed));
    assert!(!folder.exists());
}

/// Stopped by its time limit on macOS, git may have dropped the entry of the worktree and not yet all of its files.
#[tokio::test]
async fn the_files_git_left_of_a_worktree_no_thread_ever_had_go() {
    let lab = tempfile::tempdir().unwrap();
    let (ctx, root) = project(lab.path(), json!({}), json!([]));
    commit(&root);
    let deps = AppChatDeps::new(&ctx);
    let wt = deps.create_worktree(&root, "member", Box::new(|_| ())).await.unwrap();
    let folder = PathBuf::from(&wt.path);
    std::fs::remove_dir_all(root.join(".git").join("worktrees").join(folder.file_name().unwrap())).unwrap();
    assert_eq!(deps.remove_unfinished_worktree(&root, &wt).await, Ok(WorktreeRemoval::Removed));
    assert!(!folder.exists());
    // Else this name is taken.
    git(&root, &["branch", &wt.branch]);
}

/// An agent may give its helpers worktrees of their own in a folder git ignores: the status of the member's does not name them.
#[tokio::test]
async fn a_worktree_with_another_one_in_an_ignored_folder_stays() {
    let lab = tempfile::tempdir().unwrap();
    let (ctx, root) = project(lab.path(), json!({}), json!([]));
    commit(&root);
    let deps = AppChatDeps::new(&ctx);
    let wt = deps.create_worktree(&root, "member", Box::new(|_| ())).await.unwrap();
    let folder = PathBuf::from(&wt.path);
    let helper = folder.join("node_modules").join("helper");
    git(&folder, &["worktree", "add", "-q", "--detach", &helper.to_string_lossy()]);
    std::fs::write(helper.join("new.txt"), "work").unwrap();
    assert_eq!(deps.remove_worktree(&root, &wt).await, Ok(WorktreeRemoval::KeptContents));
    assert!(helper.join("new.txt").is_file());
    git(&folder, &["worktree", "remove", "--force", &helper.to_string_lossy()]);
    assert_eq!(deps.remove_worktree(&root, &wt).await, Ok(WorktreeRemoval::Removed));
    assert!(!folder.exists());
}

/// Archiving asks nobody, so what git ignores may only go when a build makes it again.
#[tokio::test]
async fn a_worktree_with_ignored_files_or_a_repository_of_its_own_stays() {
    let lab = tempfile::tempdir().unwrap();
    let (ctx, root) = project(lab.path(), json!({}), json!([]));
    std::fs::write(root.join(".gitignore"), "node_modules\nout/\n").unwrap();
    git(&root, &["add", "."]);
    git(&root, &["commit", "-q", "-m", "first"]);
    let deps = AppChatDeps::new(&ctx);
    let wt = deps.create_worktree(&root, "member", Box::new(|_| ())).await.unwrap();
    let folder = PathBuf::from(&wt.path);
    for file in ["out/report.txt", "node_modules/clone/.git/HEAD"] {
        let file = folder.join(file);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, "work").unwrap();
        assert_eq!(deps.remove_worktree(&root, &wt).await, Ok(WorktreeRemoval::KeptContents));
        assert!(file.is_file());
        std::fs::remove_dir_all(file.parent().unwrap()).unwrap();
    }
    std::fs::write(folder.join("node_modules/index.js"), "again").unwrap();
    assert_eq!(deps.remove_worktree(&root, &wt).await, Ok(WorktreeRemoval::Removed));
    assert!(!folder.exists());
}

/// What a removal left while a program held a file, also one the user confirmed: git does not know it any more.
#[tokio::test]
async fn a_thread_forgets_what_is_left_of_its_worktree_and_the_files_in_it_stay() {
    let lab = tempfile::tempdir().unwrap();
    let (ctx, root) = project(lab.path(), json!({}), json!([]));
    commit(&root);
    let deps = AppChatDeps::new(&ctx);
    let wt = deps.create_worktree(&root, "member", Box::new(|_| ())).await.unwrap();
    let folder = PathBuf::from(&wt.path);
    assert!(!deps.is_worktree_lost(&root, &wt).await);
    // `.git` stayed too, and leads nowhere.
    std::fs::remove_dir_all(root.join(".git").join("worktrees").join(folder.file_name().unwrap())).unwrap();
    std::fs::write(folder.join(".env"), "held").unwrap();
    assert!(deps.is_worktree_lost(&root, &wt).await);
    assert_eq!(deps.remove_worktree(&root, &wt).await, Ok(WorktreeRemoval::FolderStays));
    assert!(folder.join(".env").is_file());
}
