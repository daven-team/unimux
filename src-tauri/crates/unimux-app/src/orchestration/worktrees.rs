//! Which threads work in a git worktree of their own (spec 12.3), and how it goes away with its thread.

use std::sync::Arc;

use serde_json::Value;
use unimux_chat::{WorktreeRef, WorktreeRemoval};
use unimux_git::paths::is_inside_path;
use unimux_git::{Worktree, WorktreeRemoveResult};

use crate::catalog_wiring::ensure_catalog;
use crate::commands::git::{engine, project_path};
use crate::context::AppContext;

/// Who started a thread, and for what.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HelperKind {
    #[cfg_attr(not(test), allow(dead_code, reason = "the user's own threads do not ask"))]
    UserThread,
    #[cfg_attr(not(test), allow(dead_code, reason = "the MCP action that starts agents (AD-4) asks with it"))]
    AgentHelper,
    ConductorMember,
    #[cfg_attr(not(test), allow(dead_code, reason = "the workflows (OR-4.3) ask with it"))]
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
    // A repository without a commit has nothing to make a worktree from.
    wants(false, git.is_git_repo(&path).await && git.has_commits(&path).await)
}

/// Removes the worktree of a thread that nobody needs any more, with its branch, when no work is lost.
pub async fn remove(ctx: &AppContext, project_root: &str, wt: WorktreeRef) -> Result<WorktreeRemoval, String> {
    if cell_works_in(&ctx.state.get(), &wt.path) {
        return Ok(WorktreeRemoval::KeptInUse);
    }
    let git = engine(ctx);
    if git.holds_worktrees(project_root, &wt.path).await? {
        return Ok(WorktreeRemoval::KeptUnsafe);
    }
    let wt = Worktree { path: wt.path, branch: wt.branch, adopted: None };
    match git.remove_worktree(project_root, &wt, true, None).await {
        // Only the branch stayed: the folder is gone.
        WorktreeRemoveResult::Ok | WorktreeRemoveResult::Branch(_) => Ok(WorktreeRemoval::Removed),
        WorktreeRemoveResult::Unsafe(_) => Ok(WorktreeRemoval::KeptUnsafe),
        WorktreeRemoveResult::Failed(error) => Err(error),
    }
}

/// Whether a terminal cell, also one of a closed grid, has its folder in `path`: a conversation moved from the chat to a cell.
fn cell_works_in(state: &Value, path: &str) -> bool {
    let list = |v: &Value, key: &str| v.get(key).and_then(Value::as_array).cloned().unwrap_or_default();
    let projects = list(state, "projects");
    let grids = projects.iter().flat_map(|p| ["tabs", "archive"].map(|key| list(p, key))).flatten();
    let folder = |cell: &Value| {
        let folders = [cell.pointer("/worktree/path"), cell.get("dir")];
        folders.into_iter().flatten().filter_map(Value::as_str).any(|dir| !dir.is_empty() && is_inside_path(path, dir))
    };
    grids.flat_map(|grid| list(&grid, "cells")).any(|cell| folder(&cell))
}

#[cfg(test)]
#[path = "worktrees_tests.rs"]
mod tests;
