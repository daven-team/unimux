//! The core part of the `ssh` group over the real registered commands (a test vault: no OS key store, keys kept for the run).

use std::sync::Arc;

use serde_json::{Value, json};
use unimux_mcp::OpError;
use unimux_mcp::apptools::{APP_ACTIONS, Gate, Runs};

use super::{KEY_NOT_FOUND, run};
use crate::mcp_app::tests::{bridge, call};

const H1: &str = "00000000-0000-4000-8000-0000000000a1";
const H2: &str = "00000000-0000-4000-8000-0000000000a2";
const H3: &str = "00000000-0000-4000-8000-0000000000a3";
const I1: &str = "00000000-0000-4000-8000-0000000000b1";

/// A bridge whose `core` reaches the app's router.
fn core_bridge() -> (tempfile::TempDir, Arc<crate::context::AppContext>, Arc<super::AppBridge>) {
    let (dir, ctx, router, bridge, _sent) = bridge();
    let _ = ctx.router.set(Arc::new(router));
    (dir, ctx, bridge)
}

async fn ssh(bridge: &Arc<super::AppBridge>, action: &str, mut args: Value) -> Result<Value, OpError> {
    args["action"] = json!(action);
    run(bridge.clone(), call("ssh", action, args)).await
}

#[tokio::test(flavor = "multi_thread")]
async fn generate_key_returns_public_key_only() {
    let (_dir, ctx, bridge) = core_bridge();
    let r = ssh(&bridge, "generateKey", json!({ "name": "deploy", "comment": "ci" })).await.unwrap();
    let key = &r["key"];
    assert!(key["publicKey"].as_str().unwrap().starts_with("ssh-ed25519 "), "{r}");
    assert_eq!(key["name"], "deploy");
    assert_eq!(key["type"], "ssh-ed25519");
    assert_eq!(key["comment"], "ci");
    assert_eq!(key["hasPassphrase"], false);
    assert!(key["fingerprint"].as_str().unwrap().starts_with("SHA256:"), "{r}");
    // Nothing private: no field and no text of a private key.
    let text = r.to_string();
    assert!(!text.to_lowercase().contains("private"), "{text}");
    assert!(!text.contains("BEGIN OPENSSH"), "{text}");
    // The Keys pane lists the same key.
    let keys = ssh(&bridge, "keys", json!({})).await.unwrap();
    let listed = keys["keys"].as_array().unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0]["keyId"], key["keyId"]);
    assert_eq!(listed[0]["publicKey"], key["publicKey"]);
    assert!(!keys.to_string().to_lowercase().contains("private"));
    // A name the vault would refuse is a readable error, nothing generated.
    let long = "k".repeat(81);
    let e = ssh(&bridge, "generateKey", json!({ "name": long })).await.unwrap_err();
    assert!(e.describe().contains("1-80"), "{}", e.describe());
    assert_eq!(ssh(&bridge, "keys", json!({})).await.unwrap()["keys"].as_array().unwrap().len(), 1);
    ctx.saver.stop();
}

#[tokio::test(flavor = "multi_thread")]
async fn update_key_renames_and_reports_unknown_keys() {
    let (_dir, ctx, bridge) = core_bridge();
    let key = ssh(&bridge, "generateKey", json!({ "name": "old" })).await.unwrap()["key"].clone();
    let id = key["keyId"].as_str().unwrap();
    let r = ssh(&bridge, "updateKey", json!({ "keyId": id, "name": "new" })).await.unwrap();
    assert_eq!(r["key"]["name"], "new");
    assert_eq!(r["key"]["publicKey"], key["publicKey"]);
    // Without a name: the key as it is.
    assert_eq!(ssh(&bridge, "updateKey", json!({ "keyId": id })).await.unwrap()["key"]["name"], "new");
    for unknown in ["nope", "00000000-0000-4000-8000-00000000ffff"] {
        let e = ssh(&bridge, "updateKey", json!({ "keyId": unknown, "name": "x" })).await.unwrap_err();
        assert_eq!(e, OpError::message(KEY_NOT_FOUND), "{unknown}");
    }
    ctx.saver.stop();
}

#[tokio::test(flavor = "multi_thread")]
async fn remove_key_in_use_asks_and_reports_hosts() {
    // The user is asked first: a Confirm gate of the registry (the dispatch asks before the handler runs).
    let def = APP_ACTIONS.iter().find(|d| d.group == "ssh" && d.action == "removeKey").unwrap();
    assert_eq!((def.runs, def.gate), (Runs::Core, Gate::Confirm));
    assert_eq!(def.confirm, Some("usunąć klucz SSH {target}"));

    let (_dir, ctx, bridge) = core_bridge();
    let key = ssh(&bridge, "generateKey", json!({ "name": "deploy" })).await.unwrap()["key"].clone();
    let id = key["keyId"].as_str().unwrap().to_string();
    let host = |hid: &str, label: &str, extra: Value| {
        let mut h = json!({ "id": hid, "label": label, "address": "10.0.0.5", "port": 22, "username": "root",
            "createdAt": 1, "updatedAt": 1 });
        h.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        h
    };
    let hosts = json!([
        host(H1, "web", json!({ "keyId": id })),
        host(H2, "db", json!({ "identityId": I1 })),
        host(H3, "other", json!({})),
    ]);
    let identities = json!([{ "id": I1, "label": "ops", "username": "root", "keyId": id, "createdAt": 1, "updatedAt": 1 }]);
    ctx.state
        .change(
            |s| {
                let mut s = s.clone();
                s["sshHosts"] = hosts.clone();
                s["sshIdentities"] = identities.clone();
                Ok(s)
            },
            None,
            false,
        )
        .unwrap();
    let r = ssh(&bridge, "removeKey", json!({ "keyId": id })).await.unwrap();
    assert_eq!(r["removed"], true);
    assert_eq!(r["name"], "deploy");
    assert_eq!(r["hosts"], json!([{ "hostId": H1, "label": "web" }, { "hostId": H2, "label": "db" }]));
    assert_eq!(r["identities"], json!([{ "identityId": I1, "name": "ops" }]));
    // The same state edit as the Keys pane's removal: nobody names the key any more.
    let state = ctx.state.get();
    assert!(!state["sshHosts"].to_string().contains(&id), "{}", state["sshHosts"]);
    assert!(!state["sshIdentities"].to_string().contains(&id), "{}", state["sshIdentities"]);
    assert_eq!(ssh(&bridge, "keys", json!({})).await.unwrap()["keys"], json!([]));
    // Gone: a second removal says so.
    assert_eq!(ssh(&bridge, "removeKey", json!({ "keyId": id })).await, Err(OpError::message(KEY_NOT_FOUND)));
    ctx.saver.stop();
}

#[tokio::test(flavor = "multi_thread")]
async fn known_hosts_list_and_forget() {
    let (_dir, ctx, bridge) = core_bridge();
    assert_eq!(ssh(&bridge, "knownHosts", json!({})).await.unwrap(), json!({ "knownHosts": [] }));
    let e = ssh(&bridge, "forgetKnownHost", json!({ "knownHostId": H1 })).await.unwrap_err();
    assert!(e.describe().starts_with("Known host not found."), "{}", e.describe());
    // A host key accepted with "Trust and save" (an ed25519 blob: type and 32 key bytes, each length-prefixed).
    let mut blob = vec![0, 0, 0, 11];
    blob.extend_from_slice(b"ssh-ed25519");
    blob.extend_from_slice(&[0, 0, 0, 32]);
    blob.extend_from_slice(&[7u8; 32]);
    let known = ctx.ssh.known_hosts().await;
    assert!(known.lock().trust("10.0.0.5", 2222, &blob, unimux_ssh::known_hosts::TrustMode::Save).unwrap());
    let list = ssh(&bridge, "knownHosts", json!({})).await.unwrap()["knownHosts"].clone();
    assert_eq!(list.as_array().unwrap().len(), 1, "{list}");
    assert_eq!(list[0]["host"], "[10.0.0.5]:2222");
    assert_eq!(list[0]["keyType"], "ssh-ed25519");
    let id = list[0]["knownHostId"].as_str().unwrap().to_string();
    let r = ssh(&bridge, "forgetKnownHost", json!({ "knownHostId": id })).await.unwrap();
    assert_eq!(r, json!({ "forgotten": true, "knownHostId": id, "host": "[10.0.0.5]:2222" }));
    assert_eq!(ssh(&bridge, "knownHosts", json!({})).await.unwrap(), json!({ "knownHosts": [] }));
    ctx.saver.stop();
}

#[test]
fn every_core_ssh_action_has_a_handler() {
    // The core actions of the group in the registry are exactly the ones `run` knows (ssh_probe has test and installKey).
    let core: Vec<&str> = APP_ACTIONS
        .iter()
        .filter(|d| d.group == "ssh" && d.runs == Runs::Core && !matches!(d.action, "test" | "installKey"))
        .map(|d| d.action)
        .collect();
    assert_eq!(core, ["keys", "generateKey", "updateKey", "removeKey", "knownHosts", "forgetKnownHost"]);
}
