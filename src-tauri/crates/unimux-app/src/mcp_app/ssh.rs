//! SSH keys and known hosts (Task 6): over the registered `ssh:key:*`, `ssh:vault:info` and `ssh:knownHosts:*` commands
//! through [`AppBridge::core`], so a key made here is the key the Keys pane makes. Never `ssh:key:revealPrivate`,
//! `ssh:key:exportPrivate` or a passphrase: `generateKey` saves no passphrase, a key is answered as
//! `{keyId, name, type, bits, fingerprint, publicKey, comment}` (plus `hasPassphrase`, and `ephemeral` / `locked` when so).

use std::sync::Arc;

use serde_json::{Map, Value, json};
use unimux_mcp::{AppCall, OpError};

use super::AppBridge;

/// The key label limit of the vault (`unimux_ssh::ipc` LABEL) and of the generate request's comment.
const KEY_NAME_MAX: usize = unimux_ssh::ipc::schema::LABEL;
const COMMENT_MAX: usize = 200;

const KEY_NOT_FOUND: &str = "SSH key not found. List the keys with {\"action\":\"keys\"}.";
const READ_ONLY: &str = "The SSH vault is read-only (it comes from a newer unimux version or could not be read): keys cannot be changed. Details in Settings > Advanced.";

/// Runs one action of the group; `call.args` are already checked against the registry (unimux-mcp apptools/registry.rs).
pub async fn run(bridge: Arc<AppBridge>, call: AppCall) -> Result<Value, OpError> {
    let args = &call.args;
    match call.action.as_str() {
        "keys" => Ok(json!({ "keys": vault_keys(&bridge).await?.iter().map(key_view).collect::<Vec<_>>() })),
        "generateKey" => generate_key(&bridge, args).await,
        "updateKey" => update_key(&bridge, args).await,
        "removeKey" => remove_key(&bridge, args).await,
        "knownHosts" => {
            let list = known_hosts(&bridge).await?;
            Ok(json!({ "knownHosts": list.iter().map(known_host_view).collect::<Vec<_>>() }))
        }
        "forgetKnownHost" => forget_known_host(&bridge, args).await,
        other => Err(OpError::message(format!("Unknown ssh action {other}."))),
    }
}

fn str_arg<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(Value::as_str)
}

fn chars(s: &str) -> usize {
    s.chars().count()
}

/// What the agent sees of a vault key (`SshKeyInfo` of the vault, without anything secret: there is nothing secret in it,
/// the private text never leaves the vault through these commands).
fn key_view(k: &Value) -> Value {
    let mut m = Map::new();
    m.insert("keyId".into(), k.get("id").cloned().unwrap_or(Value::Null));
    m.insert("name".into(), k.get("label").cloned().unwrap_or(Value::Null));
    for field in ["type", "bits", "fingerprint", "publicKey", "comment"] {
        if let Some(v) = k.get(field) {
            m.insert(field.into(), v.clone());
        }
    }
    m.insert("hasPassphrase".into(), json!(k.get("encrypted") == Some(&Value::Bool(true))));
    // Only when so: a key kept until unimux closes (no OS key store) or one this computer cannot decrypt.
    for flag in ["ephemeral", "locked"] {
        if k.get(flag) == Some(&Value::Bool(true)) {
            m.insert(flag.into(), json!(true));
        }
    }
    Value::Object(m)
}

fn known_host_view(k: &Value) -> Value {
    json!({
        "knownHostId": k.get("id").cloned().unwrap_or(Value::Null),
        "host": k.get("display").cloned().unwrap_or(Value::Null),
        "keyType": k.get("keyType").cloned().unwrap_or(Value::Null),
        "fingerprint": k.get("fingerprint").cloned().unwrap_or(Value::Null),
        "addedAt": k.get("addedAt").cloned().unwrap_or(Value::Null),
    })
}

async fn vault_keys(bridge: &AppBridge) -> Result<Vec<Value>, OpError> {
    let info = bridge.core("ssh:vault:info", vec![]).await?;
    Ok(info.get("keys").and_then(Value::as_array).cloned().unwrap_or_default())
}

async fn known_hosts(bridge: &AppBridge) -> Result<Vec<Value>, OpError> {
    Ok(bridge.core("ssh:knownHosts:list", vec![]).await?.as_array().cloned().unwrap_or_default())
}

/// The answer of a key command (`{ok, key}` / `{ok: false, error}`) as a result or a readable error.
fn key_answer(answer: Value) -> Result<Value, OpError> {
    if answer.get("ok") == Some(&Value::Bool(true)) {
        return Ok(json!({ "key": key_view(answer.get("key").unwrap_or(&Value::Null)) }));
    }
    Err(OpError::message(match answer.get("error").and_then(Value::as_str) {
        Some("readOnly") => READ_ONLY,
        Some("notFound") => KEY_NOT_FOUND,
        Some("invalid") => "unimux refused the key request (check the name and the comment).",
        _ => "unimux could not save the key. Try again.",
    }))
}

/// A key as the user knows it: its name and its fingerprint.
pub async fn key_name(bridge: &AppBridge, key_id: &str) -> Option<String> {
    let keys = vault_keys(bridge).await.ok()?;
    let key = keys.iter().find(|key| key["id"] == key_id)?;
    let label = key["label"].as_str()?;
    Some(key["fingerprint"].as_str().map_or_else(|| label.to_string(), |print| format!("{label} ({print})")))
}

fn check_name(name: &str) -> Result<(), OpError> {
    if name.trim().is_empty() || chars(name.trim()) > KEY_NAME_MAX {
        return Err(OpError::message(format!("The key name must have 1-{KEY_NAME_MAX} characters.")));
    }
    Ok(())
}

/// `ssh:key:generate` as the Keys pane's "Generate" with no passphrase (a passphrase is never asked through MCP).
async fn generate_key(bridge: &AppBridge, args: &Value) -> Result<Value, OpError> {
    let name = str_arg(args, "name").unwrap_or_default();
    check_name(name)?;
    let comment = str_arg(args, "comment").unwrap_or_default();
    if chars(comment) > COMMENT_MAX {
        return Err(OpError::message(format!("The key comment can have at most {COMMENT_MAX} characters.")));
    }
    let mut request = json!({ "label": name, "type": str_arg(args, "type").unwrap_or("ed25519"), "savePassphrase": false });
    if !comment.is_empty() {
        request["comment"] = json!(comment);
    }
    key_answer(bridge.core("ssh:key:generate", vec![request]).await?)
}

/// Renames a key (the only change of a key MCP offers: certificates and passphrases stay in the Keys pane).
async fn update_key(bridge: &AppBridge, args: &Value) -> Result<Value, OpError> {
    let key_id = str_arg(args, "keyId").unwrap_or_default();
    let Some(name) = str_arg(args, "name") else {
        let keys = vault_keys(bridge).await?;
        let key = keys.iter().find(|k| k.get("id").and_then(Value::as_str) == Some(key_id));
        return key.map(|k| json!({ "key": key_view(k) })).ok_or_else(|| OpError::message(KEY_NOT_FOUND));
    };
    check_name(name)?;
    if unimux_ssh::ipc::schema::guid(&json!(key_id)).is_none() {
        return Err(OpError::message(KEY_NOT_FOUND));
    }
    key_answer(bridge.core("ssh:key:update", vec![json!({ "id": key_id, "label": name })]).await?)
}

/// `{hostId, label}` of the hosts that sign in with the key (their own key, or the key of their identity: `hostsUsingKey`
/// of shared/ssh.ts) and `{identityId, name}` of the identities that name it.
fn key_users(state: &Value, key_id: &str) -> (Vec<Value>, Vec<Value>) {
    let list = |k: &str| state.get(k).and_then(Value::as_array).cloned().unwrap_or_default();
    let (hosts, identities) = (list("sshHosts"), list("sshIdentities"));
    let key_of = |x: &Value| x.get("keyId").and_then(Value::as_str).map(str::to_string);
    let host_users = hosts
        .iter()
        .filter(|h| {
            let identity = h
                .get("identityId")
                .and_then(Value::as_str)
                .and_then(|id| identities.iter().find(|i| i.get("id").and_then(Value::as_str) == Some(id)));
            identity.map_or_else(|| key_of(h), key_of).as_deref() == Some(key_id)
        })
        .map(|h| json!({ "hostId": h.get("id"), "label": h.get("label") }))
        .collect();
    let identity_users = identities
        .iter()
        .filter(|i| key_of(i).as_deref() == Some(key_id))
        .map(|i| json!({ "identityId": i.get("id"), "name": i.get("label") }))
        .collect();
    (host_users, identity_users)
}

/// `ssh:key:remove` (the user allowed it): the vault drops the key and the hosts and identities that used it lose the
/// reference (`clearSshKeyRefs`); the answer names them, so the agent can tell the user which ones sign in differently now.
async fn remove_key(bridge: &AppBridge, args: &Value) -> Result<Value, OpError> {
    let key_id = str_arg(args, "keyId").unwrap_or_default();
    let keys = vault_keys(bridge).await?;
    let Some(key) = keys.iter().find(|k| k.get("id").and_then(Value::as_str) == Some(key_id)) else {
        return Err(OpError::message(KEY_NOT_FOUND));
    };
    let (hosts, identities) = key_users(&bridge.state(), key_id);
    let answer = bridge.core("ssh:key:remove", vec![json!({ "id": key_id })]).await?;
    if answer.get("ok") != Some(&Value::Bool(true)) {
        let read_only = bridge.core("ssh:vault:info", vec![]).await.ok().and_then(|v| v.get("readOnly").and_then(Value::as_bool));
        return Err(OpError::message(if read_only == Some(true) {
            READ_ONLY
        } else {
            "unimux could not remove the key. Try again."
        }));
    }
    Ok(json!({ "removed": true, "keyId": key_id, "name": key.get("label"), "hosts": hosts, "identities": identities }))
}

/// `ssh:knownHosts:remove` (the user allowed it): the next connection to that host asks about its key again.
async fn forget_known_host(bridge: &AppBridge, args: &Value) -> Result<Value, OpError> {
    let id = str_arg(args, "knownHostId").unwrap_or_default();
    let list = known_hosts(bridge).await?;
    let Some(entry) = list.iter().find(|k| k.get("id").and_then(Value::as_str) == Some(id)) else {
        return Err(OpError::message("Known host not found. List them with {\"action\":\"knownHosts\"}."));
    };
    let answer = bridge.core("ssh:knownHosts:remove", vec![json!({ "id": id })]).await?;
    if answer.get("ok") != Some(&Value::Bool(true)) {
        return Err(OpError::message(
            "unimux could not change the known hosts file (it may be read-only, see Known hosts on the SSH page).",
        ));
    }
    Ok(json!({ "forgotten": true, "knownHostId": id, "host": entry.get("display") }))
}

#[cfg(test)]
#[path = "ssh_tests.rs"]
mod tests;
