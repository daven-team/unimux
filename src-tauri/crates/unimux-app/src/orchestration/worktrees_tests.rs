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
    assert!(!wants_worktree(&on, HelperKind::UserThread, false, true));
    assert!(wants_worktree(&on, HelperKind::ConductorMember, false, true));
    assert!(!wants_worktree(&on, HelperKind::AgentHelper, true, true));
    assert!(!wants_worktree(&off, HelperKind::ParallelWorkflowStep, false, true));
    assert!(!wants_worktree(&on, HelperKind::AgentHelper, false, false));
    assert!(read_only_agent(Some(&["Read".into(), "Grep".into()])));
    assert!(!read_only_agent(Some(&["Read".into(), "Bash".into()])));
    assert!(!read_only_agent(Some(&["Bash(git log:*)".into()])));
    assert!(!read_only_agent(None));
}

#[tokio::test]
async fn a_member_gets_a_worktree_in_a_repository_with_a_commit_unless_it_only_reads() {
    let lab = tempfile::tempdir().unwrap();
    let (ctx, root) = project(lab.path(), json!({}), json!([]));
    let agents = ctx.data_dir.join("agents");
    std::fs::create_dir_all(&agents).unwrap();
    for (name, tools) in [("reader", "tools: Read, Grep\n"), ("writer", "tools: Read, Edit\n")] {
        let file = format!("---\nname: {name}\ndescription: d\n{tools}---\nWork.\n");
        std::fs::write(agents.join(format!("{name}.md")), file).unwrap();
    }
    let wants = async |agent: &str, project: &str| helper_worktree(&ctx, HelperKind::ConductorMember, agent, project).await;
    assert!(!wants("unimux:writer", "p1").await, "no commit yet");
    commit(&root);
    assert!(wants("unimux:writer", "p1").await);
    assert!(wants("builtin:claude", "p1").await);
    assert!(!wants("unimux:reader", "p1").await);
    assert!(!wants("unimux:writer", "gone").await);

    // A worktree holds the whole repository: for a package of it the helper would start in the wrong folder.
    let package = tempfile::tempdir().unwrap();
    let (ctx, root) = project(package.path(), json!({}), json!([]));
    std::fs::remove_dir_all(root.join(".git")).unwrap();
    git(package.path(), &["init", "-q", "."]);
    commit(package.path());
    assert!(engine(&ctx).is_git_repo(&root.to_string_lossy()).await);
    assert!(!helper_worktree(&ctx, HelperKind::ConductorMember, "builtin:claude", "p1").await);

    let off = tempfile::tempdir().unwrap();
    let (ctx, root) = project(off.path(), json!({ "memberWorktrees": false }), json!([]));
    commit(&root);
    assert!(!helper_worktree(&ctx, HelperKind::ConductorMember, "builtin:claude", "p1").await);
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

    let wt = deps.create_worktree(&root, "used").await.unwrap();
    assert_eq!(deps.remove_worktree(&root, &wt).await, Ok(WorktreeRemoval::KeptInUse));
    assert!(used.is_dir());

    let wt = deps.create_worktree(&root, "member").await.unwrap();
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

/// An agent may give its helpers worktrees of their own in a folder git ignores: the status of the member's does not name them.
#[tokio::test]
async fn a_worktree_with_another_one_in_an_ignored_folder_stays() {
    let lab = tempfile::tempdir().unwrap();
    let (ctx, root) = project(lab.path(), json!({}), json!([]));
    commit(&root);
    let deps = AppChatDeps::new(&ctx);
    let wt = deps.create_worktree(&root, "member").await.unwrap();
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
    let wt = deps.create_worktree(&root, "member").await.unwrap();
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
    let wt = deps.create_worktree(&root, "member").await.unwrap();
    let folder = PathBuf::from(&wt.path);
    assert!(!deps.is_worktree_lost(&root, &wt).await);
    // `.git` stayed too, and leads nowhere.
    std::fs::remove_dir_all(root.join(".git").join("worktrees").join(folder.file_name().unwrap())).unwrap();
    std::fs::write(folder.join(".env"), "held").unwrap();
    assert!(deps.is_worktree_lost(&root, &wt).await);
    assert_eq!(deps.remove_worktree(&root, &wt).await, Ok(WorktreeRemoval::FolderStays));
    assert!(folder.join(".env").is_file());
}
