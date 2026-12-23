//! Which threads work in a git worktree of their own (spec 12.3), and how it goes away with its thread.

use std::sync::Arc;

use serde_json::Value;
use unimux_chat::store::{ChatDirs, read_saved};
use unimux_chat::{ChatThread, ThreadFilter, WorktreeRef, WorktreeRemoval};
use unimux_git::paths::is_inside_path;
use unimux_git::{Worktree, WorktreeRemoveResult};

use crate::catalog_wiring::ensure_catalog;
use crate::chat_wiring::chat_if_running;
use crate::commands::git::{engine, project_path};
use crate::context::AppContext;

/// Who started a thread, and for what.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HelperKind {
    #[cfg_attr(not(test), allow(dead_code, reason = "the user's own threads do not ask"))]
    UserThread,
    AgentHelper,
    ConductorMember,
    ParallelWorkflowStep,
}

/// The tools an agent can change files with.
const WRITING_TOOLS: [&str; 5] = ["Edit", "Write", "MultiEdit", "NotebookEdit", "Bash"];

/// Whether an agent with these tools (`None`: every tool) cannot change files. `Bash(git log:*)` is `Bash` too.
pub fn read_only_agent(tools: Option<&[String]>) -> bool {
    let name = |tool: &str| tool.split('(').next().unwrap_or_default().trim().to_string();
    tools.is_some_and(|tools| !tools.iter().any(|tool| WRITING_TOOLS.contains(&name(tool).as_str())))
}

/// Whether a thread works in a worktree of its own instead of the project's folder.
pub fn wants_worktree(settings: &Value, kind: HelperKind, read_only: bool, project_is_repo: bool) -> bool {
    let on = settings.get("memberWorktrees") != Some(&Value::Bool(false));
    kind != HelperKind::UserThread && on && !read_only && project_is_repo
}

/// [`wants_worktree`] for a thread of `agent_ref` in the project: `StartThreadRequest.worktree`.
pub async fn helper_worktree(ctx: &Arc<AppContext>, kind: HelperKind, agent_ref: &str, project_id: &str) -> bool {
    let state = ctx.state.get();
    let wants = |read_only, is_repo| wants_worktree(&state["settings"], kind, read_only, is_repo);
    if !wants(false, true) {
        return false;
    }
    let (c, agent) = (ctx.clone(), agent_ref.to_string());
    // Reads the definition of the agent. One that cannot be read may write.
    let agent = tokio::task::spawn_blocking(move || ensure_catalog(&c).read_agent(&agent).ok()).await.ok().flatten();
    if agent.is_some_and(|agent| read_only_agent(agent.def.tools.as_deref())) {
        return false;
    }
    let Some(path) = project_path(ctx, &Value::from(project_id)) else { return false };
    let git = engine(ctx);
    // A repository without a commit has nothing to make a worktree from, and in a project that is only a folder of its
    // repository the helper would work in the wrong one.
    wants(false, git.is_git_repo(&path).await && git.is_repo_root(&path).await && git.has_commits(&path).await)
}

/// Removes the worktree of a thread that nobody needs any more, with its branch, when no work is lost.
pub async fn remove(ctx: &AppContext, project_root: &str, wt: WorktreeRef) -> Result<WorktreeRemoval, String> {
    if cell_in(&ctx.state.get(), &wt.path).is_some() {
        return Ok(WorktreeRemoval::KeptInUse);
    }
    let git = engine(ctx);
    if git.holds_worktrees(project_root, &wt.path).await? {
        return Ok(WorktreeRemoval::KeptContents);
    }
    let wt = Worktree { path: wt.path, branch: wt.branch, adopted: None };
    match git.remove_worktree(project_root, &wt, true, None).await {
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
    let threads = open_threads(ctx).await?;
    let works = move |t: &ChatThread| {
        let folders = [Some(t.cwd.as_str()), t.worktree.as_ref().map(|w| w.path.as_str())];
        folders.into_iter().flatten().any(|dir| !dir.is_empty() && is_inside_path(&folder, dir))
    };
    // Asks the disk for the real paths.
    let found = tokio::task::spawn_blocking(move || threads.into_iter().find(works)).await.map_err(|e| e.to_string())?;
    Ok(found.map(|t| FolderUser::Thread(t.title)))
}

/// The threads that are not archived. Without a chat service (Agent mode is off, or nothing needed it yet) they are read from
/// the file, which starts nothing.
pub async fn open_threads(ctx: &Arc<AppContext>) -> Result<Vec<ChatThread>, String> {
    if let Some(chat) = chat_if_running(ctx) {
        return Ok(chat.list(&ThreadFilter::default()));
    }
    let dirs = ChatDirs::in_data_dir(&ctx.data_dir);
    let saved = tokio::task::spawn_blocking(move || read_saved(&dirs)).await.map_err(|e| e.to_string())?;
    let saved = saved.map_err(|e| format!("threads.json: {e}"))?;
    Ok(saved.into_iter().filter(|t| !t.archived).collect())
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
