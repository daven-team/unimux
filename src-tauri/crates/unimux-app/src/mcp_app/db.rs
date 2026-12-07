//! Database connections (Task 8): over the registered `db:connections:*` and `db:sqlite:create` commands through
//! [`AppBridge::core`]. The password part of a save is always "keep" (or none for a new connection), never a value; results
//! carry `hasPassword` only. `test` without a saved password asks through [`AppBridge::secret`] (a `dbPassword` prompt).

use std::sync::Arc;

use serde_json::Value;
use unimux_mcp::{AppCall, OpError};

use super::{AppBridge, not_implemented};

/// Runs one action of the group; `call.args` are already checked against the registry (unimux-mcp apptools/registry.rs).
pub async fn run(bridge: Arc<AppBridge>, call: AppCall) -> Result<Value, OpError> {
    let _ = &bridge;
    match call.action.as_str() {
        "list" => Err(not_implemented()),
        "get" => Err(not_implemented()),
        "add" => Err(not_implemented()),
        "update" => Err(not_implemented()),
        "remove" => Err(not_implemented()),
        "duplicate" => Err(not_implemented()),
        "test" => Err(not_implemented()),
        "createSqlite" => Err(not_implemented()),
        _ => Err(not_implemented()),
    }
}
