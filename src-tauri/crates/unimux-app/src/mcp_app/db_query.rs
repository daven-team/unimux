//! Database `query` (Task 9): a capped result collected in the core. A statement that is not read-only asks first:
//! `bridge.ask(&call, Gate::AlwaysConfirm, CONFIRM_QUERY_WRITE, <connection name>)`, answering `{"denied": true}` when the
//! user says no.

use std::sync::Arc;

use serde_json::Value;
use unimux_mcp::{AppCall, OpError};

use super::{AppBridge, not_implemented};

/// Runs one action of the group; `call.args` are already checked against the registry (unimux-mcp apptools/registry.rs).
pub async fn run(bridge: Arc<AppBridge>, call: AppCall) -> Result<Value, OpError> {
    let _ = &bridge;
    match call.action.as_str() {
        "query" => Err(not_implemented()),
        _ => Err(not_implemented()),
    }
}
