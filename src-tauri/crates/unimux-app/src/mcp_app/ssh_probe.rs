//! SSH `test` and `installKey` (Task 7): a connection on an `mcp:` session of the SSH coordinator; host key and
//! password questions go to [`AppBridge::secret`], whose answer goes to the coordinator only. `installKey` (always
//! confirmed by the registry) appends the public key to `~/.ssh/authorized_keys` once and sets the host's `keyId` through the
//! window action `ssh.updateHost`.

use std::sync::Arc;

use serde_json::Value;
use unimux_mcp::{AppCall, OpError};

use super::{AppBridge, not_implemented};

/// Runs one action of the group; `call.args` are already checked against the registry (unimux-mcp apptools/registry.rs).
pub async fn run(bridge: Arc<AppBridge>, call: AppCall) -> Result<Value, OpError> {
    let _ = &bridge;
    match call.action.as_str() {
        "test" => Err(not_implemented()),
        "installKey" => Err(not_implemented()),
        _ => Err(not_implemented()),
    }
}
