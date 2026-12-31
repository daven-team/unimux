//! Which threads work in a git worktree of their own (spec 12.3), and how it goes away with its thread.

use std::path::Path;
use std::sync::Arc;

use serde_json::Value;
use unimux_chat::store::{ChatDirs, ThreadIndex, read_saved};
use unimux_chat::{ChatThread, ThreadFilter, WorktreeRef, WorktreeRemoval};
use unimux_core::i18n::translate;
use unimux_git::paths::is_inside_path;
use unimux_git::worktree::loses_work;
use unimux_git::{Worktree, WorktreeRemoveResult};

use crate::chat_wiring::chat_if_running;
use crate::commands::git::{engine, project_path};
use crate::context::AppContext;
use crate::mcp_app::caller::thread_name;

/// Who started a thread, and for what.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HelperKind {
    #[cfg_attr(not(test), allow(dead_code, reason = "the user's own threads do not ask"))]
    UserThread,
    AgentHelper,
    ConductorMember,
    ParallelWorkflowStep,
}

/// Whether a thread works in a worktree of its own instead of the project's folder. The tools an agent's file lists do not
/// count: they limit it as a subagent of Claude only, a thread of its own has every tool.
pub fn wants_worktree(settings: &Value, kind: HelperKind, project_is_repo: bool) -> bool {
    let on = settings.get("memberWorktrees") != Some(&Value::Bool(false));
    kind != HelperKind::UserThread && on && project_is_repo
}

/// [`wants_worktree`] for a thread in the project: `StartThreadRequest.worktree`.
pub async fn helper_worktree(ctx: &Arc<AppContext>, kind: HelperKind, project_id: &str) -> bool {
    let state = ctx.state.get();
    let wants = |is_repo| wants_worktree(&state["settings"], kind, is_repo);
    if !wants(true) {
        return false;
    }
    let Some(path) = project_path(ctx, &Value::from(project_id)) else { return false };
    let git = engine(ctx);
    // A repository without a commit has nothing to make a worktree from, and in a project that is only a folder of its
    // repository the helper would work in the wrong one.
    wants(git.is_git_repo(&path).await && git.is_repo_root(&path).await && git.has_commits(&path).await)
}

/// Whether [`remove`] would leave the worktree where it is. `true` also when nobody can say.
pub async fn has_work(ctx: &AppContext, project_root: &str, wt: WorktreeRef) -> bool {
    if cell_in(&ctx.state.get(), &wt.path).is_some() {
        return true;
    }
    let wt = Worktree { path: wt.path, branch: wt.branch, adopted: None };
    engine(ctx)
        .inspect_worktree(project_root, &wt)
        .await
        .map_or(true, |found| loses_work(&found, true) || !found.worktrees.is_empty())
}

/// Removes the worktree of a thread that nobody needs any more, with its branch, when no work is lost. `never_made`: the thread
/// asked for it and never got it, so files that git does not know any more are no work.
pub async fn remove(ctx: &AppContext, project_root: &str, wt: WorktreeRef, never_made: bool) -> Result<WorktreeRemoval, String> {
    // Also for a cell that was lost with a damaged state and may come back.
    let folder = Path::new(&wt.path).file_name().unwrap_or_default().to_string_lossy().into_owned();
    let (ids, dir) = (ctx.saved_ids.clone(), ctx.data_dir.clone());
    let is_in_a_copy = move || ids.is_in_a_copy(&dir, &folder);
    if cell_in(&ctx.state.get(), &wt.path).is_some() || tokio::task::spawn_blocking(is_in_a_copy).await.unwrap_or(true) {
        return Ok(WorktreeRemoval::KeptInUse);
    }
    let git = engine(ctx);
    if git.holds_worktrees(project_root, &wt.path).await? {
        return Ok(WorktreeRemoval::KeptContents);
    }
    let wt = Worktree { path: wt.path, branch: wt.branch, adopted: None };
    let mut unfinished = git.remove_unfinished_worktree(project_root, &wt).await;
    if unfinished.is_none() && never_made {
        unfinished = git.remove_unfinished_wreck(project_root, &wt).await;
    }
    let removed = match unfinished {
        Some(removed) => removed,
        None => git.remove_worktree(project_root, &wt, true, None).await,
    };
    match removed {
        // Only the branch stayed: the folder is gone.
        WorktreeRemoveResult::Ok | WorktreeRemoveResult::Branch(_) => Ok(WorktreeRemoval::Removed),
        WorktreeRemoveResult::Folder(_) => Ok(WorktreeRemoval::FolderStays),
        // Also right after a removal the user confirmed: what a program held is still there.
        WorktreeRemoveResult::Unsafe(_) if git.leave_wreck(project_root, &wt).await == Ok(true) => {
            Ok(WorktreeRemoval::FolderStays)
        }
        WorktreeRemoveResult::Unsafe(i) if i.dirty + i.unmerged + i.detached + i.submodule_commits == 0 => {
            Ok(WorktreeRemoval::KeptContents)
        }
        WorktreeRemoveResult::Unsafe(_) => Ok(WorktreeRemoval::KeptUnsafe),
        WorktreeRemoveResult::Failed(error) => Err(error),
    }
}

/// What works in a folder or inside it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FolderUser {
    /// A cell of an open grid; its name, when it has one.
    Cell(Option<String>),
    /// A cell of a closed grid, which can be opened again; the name of the grid.
    ClosedGrid(String),
    /// A thread that is not archived; its title.
    Thread(String),
}

/// What keeps the worktree `path`, by the rule the window has for closing a cell (`src/shared/worktreeUse.ts`). Fails when it
/// is not known which threads there are.
pub async fn user_of(ctx: &Arc<AppContext>, path: &str) -> Result<Option<FolderUser>, String> {
    if let Some(cell) = cell_in(&ctx.state.get(), path) {
        return Ok(Some(cell));
    }
    let folder = path.to_string();
    // Only an agent reads why.
    let threads = open_threads(ctx, "en").await?;
    let works = move |t: &ChatThread| {
        let folders = [Some(t.cwd.as_str()), t.worktree.as_ref().map(|w| w.path.as_str())];
        folders.into_iter().flatten().any(|dir| !dir.is_empty() && is_inside_path(&folder, dir))
    };
    // Asks the disk for the real paths.
    let found = tokio::task::spawn_blocking(move || threads.into_iter().find(works)).await.map_err(|e| e.to_string())?;
    Ok(found.map(|t| FolderUser::Thread(thread_name(ctx, &t))))
}

/// The threads that are not archived. Without a chat service (Agent mode is off, or nothing needed it yet) they are read from
/// the file, which starts nothing. Fails while threads may be missing from the list, and says what to do in `language`.
pub async fn open_threads(ctx: &Arc<AppContext>, language: &str) -> Result<Vec<ChatThread>, String> {
    let dirs = ChatDirs::in_data_dir(&ctx.data_dir);
    let folder = dirs.root.to_string_lossy().into_owned();
    let known = match chat_if_running(ctx) {
        Some(chat) => chat.index_is_sound().then(|| chat.list(&ThreadFilter::default())),
        None => {
            let ctx = ctx.clone();
            let saved = tokio::task::spawn_blocking(move || {
                let saved = read_saved(&dirs);
                if matches!(saved, Ok(None)) && matches!(dirs.threads_json().try_exists(), Ok(false)) {
                    // Notes the loss, as the start of the service does, so that the user is told once.
                    crate::saved_data::tell_threads(&ctx, ThreadIndex::load(&dirs).damage());
                }
                saved
            });
            saved.await.map_err(|e| e.to_string())?.map_err(|e| format!("threads.json: {e}"))?
        }
    };
    let known = known.ok_or_else(|| translate(language, crate::saved_data::THREADS_MAY_LACK, &[("folder", &folder)]))?;
    Ok(known.into_iter().filter(|t| !t.archived).collect())
}

/// The terminal cell, also of a closed grid, that has its folder in `path`: a conversation moved from the chat to a cell.
fn cell_in(state: &Value, path: &str) -> Option<FolderUser> {
    let list = |v: &Value, key: &str| v.get(key).and_then(Value::as_array).cloned().unwrap_or_default();
    let name = |v: &Value| v.get("name").and_then(Value::as_str).filter(|n| !n.is_empty()).map(str::to_string);
    let folder = |cell: &Value| {
        let folders = [cell.pointer("/worktree/path"), cell.get("dir")];
        folders.into_iter().flatten().filter_map(Value::as_str).any(|dir| !dir.is_empty() && is_inside_path(path, dir))
    };
    let projects = list(state, "projects");
    let user = |key: &str| {
        let grids = projects.iter().flat_map(|p| list(p, key));
        let mut cells = grids.flat_map(|grid| list(&grid, "cells").into_iter().map(move |cell| (name(&grid), cell)));
        cells.find(|(_, cell)| folder(cell))
    };
    let open = user("tabs").map(|(_, cell)| FolderUser::Cell(name(&cell)));
    open.or_else(|| user("archive").map(|(grid, _)| FolderUser::ClosedGrid(grid.unwrap_or_default())))
}

#[cfg(test)]
#[path = "worktrees_tests.rs"]
pub(crate) mod tests;
