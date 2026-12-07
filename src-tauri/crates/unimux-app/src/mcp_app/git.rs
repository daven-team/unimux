//! Git (Task 10): over the registered `git:*`, `github:status` and `github:publish` commands through
//! [`AppBridge::core`]. The folder is the calling cell's own (its worktree or `dir`) unless `projectId` / `path` name another.
//! What depends on the folder asks from here with [`AppBridge::ask`]: checkout with local changes, clone or init into a
//! non-empty folder, an untrusted folder (the existing trust grant).

use std::sync::Arc;

use serde_json::Value;
use unimux_mcp::{AppCall, OpError};

use super::{AppBridge, not_implemented};

/// Runs one action of the group; `call.args` are already checked against the registry (unimux-mcp apptools/registry.rs).
pub async fn run(bridge: Arc<AppBridge>, call: AppCall) -> Result<Value, OpError> {
    let _ = &bridge;
    match call.action.as_str() {
        "status" => Err(not_implemented()),
        "log" => Err(not_implemented()),
        "diff" => Err(not_implemented()),
        "branches" => Err(not_implemented()),
        "init" => Err(not_implemented()),
        "clone" => Err(not_implemented()),
        "stage" => Err(not_implemented()),
        "unstage" => Err(not_implemented()),
        "commit" => Err(not_implemented()),
        "fetch" => Err(not_implemented()),
        "pull" => Err(not_implemented()),
        "push" => Err(not_implemented()),
        "checkout" => Err(not_implemented()),
        "worktrees" => Err(not_implemented()),
        "createWorktree" => Err(not_implemented()),
        "removeWorktree" => Err(not_implemented()),
        "githubStatus" => Err(not_implemented()),
        "publish" => Err(not_implemented()),
        _ => Err(not_implemented()),
    }
}
