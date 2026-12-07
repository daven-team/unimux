//! SSH keys and known hosts (Task 6): over the registered `ssh:key:*` and `ssh:knownHosts:*` commands through
//! [`AppBridge::core`]. Never `ssh:key:revealPrivate`, `ssh:key:exportPrivate` or a passphrase: `generateKey` saves no
//! passphrase, `keys` returns `{keyId, name, type, fingerprint, publicKey}` only.

use std::sync::Arc;

use serde_json::Value;
use unimux_mcp::{AppCall, OpError};

use super::{AppBridge, not_implemented};

/// Runs one action of the group; `call.args` are already checked against the registry (unimux-mcp apptools/registry.rs).
pub async fn run(bridge: Arc<AppBridge>, call: AppCall) -> Result<Value, OpError> {
    let _ = &bridge;
    match call.action.as_str() {
        "keys" => Err(not_implemented()),
        "generateKey" => Err(not_implemented()),
        "updateKey" => Err(not_implemented()),
        "removeKey" => Err(not_implemented()),
        "knownHosts" => Err(not_implemented()),
        "forgetKnownHost" => Err(not_implemented()),
        _ => Err(not_implemented()),
    }
}
