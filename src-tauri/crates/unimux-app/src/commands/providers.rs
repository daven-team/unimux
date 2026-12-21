//! Commands of the `providers` domain (providers:*): owned by plan 04 (providers).
//!
//! PR-3a: the secret channels. `providers:secret:set(id, name, value | null)` saves or removes one secret env variable of a
//! provider in `<data>/providers/vault.json`; `providers:secret:names(id)` answers the names only. Values are never logged,
//! never echoed and never put in an error message.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};

use parking_lot::Mutex;
use serde_json::{Value, json};
use unimux_ipc::{IpcError, RouterBuilder};
use unimux_providers::ProviderId;
use unimux_state::normalize::providers::is_reserved_env;

use crate::context::AppContext;
use crate::vault::SecretVault;

/// The vault of each data dir, opened once (PR-3c moves the ownership into `ProviderService`).
static VAULTS: OnceLock<Mutex<HashMap<PathBuf, Arc<SecretVault>>>> = OnceLock::new();

/// The provider vault of `ctx` (`<data>/providers/vault.json`), opened on the first call. Reading the file opens no key.
pub fn vault_for(ctx: &Arc<AppContext>) -> Arc<SecretVault> {
    let path = ctx.data_dir.join("providers").join("vault.json");
    VAULTS
        .get_or_init(Default::default)
        .lock()
        .entry(path.clone())
        .or_insert_with(|| Arc::new(SecretVault::open(path, ctx.safe_storage.clone())))
        .clone()
}

/// A provider id the vault keeps secrets for: a built-in id, or a custom provider or endpoint the settings list.
fn known_provider(state: &Value, id: &str) -> bool {
    let Some(provider) = ProviderId::new(id) else { return false };
    if provider.is_builtin() {
        return true;
    }
    let settings = state.get("settings");
    ["customProviders", "endpoints"].iter().any(|key| {
        settings
            .and_then(|s| s.get(*key))
            .and_then(Value::as_array)
            .is_some_and(|list| list.iter().any(|c| c.get("id").and_then(Value::as_str) == Some(id)))
    })
}

/// The value argument: a string or null. A wrong shape is refused without quoting it (it may be a secret).
fn value_arg(command: &str, value: &Value) -> Result<Option<String>, IpcError> {
    match value {
        Value::Null => Ok(None),
        Value::String(s) => Ok(Some(s.clone())),
        _ => Err(IpcError::BadArgs { command: command.to_string(), message: "argument 2: expected a string or null".into() }),
    }
}

/// `providers:secret:set`: `{ ok: true }`, `{ ok: false, error: 'reserved' }` or `{ ok: false, error: 'vault' }`.
fn set_secret(state: &Value, vault: &SecretVault, id: &str, name: &str, value: Option<&str>) -> Value {
    if !known_provider(state, id) {
        return json!({ "ok": false, "error": "vault" });
    }
    if is_reserved_env(name, id) {
        return json!({ "ok": false, "error": "reserved" });
    }
    match vault.set(id, name, value) {
        Ok(()) => json!({ "ok": true }),
        Err(_) => json!({ "ok": false, "error": "vault" }),
    }
}

/// `providers:secret:names`: the names of a known provider, else none.
fn secret_names(state: &Value, vault: &SecretVault, id: &str) -> Value {
    if !known_provider(state, id) {
        return json!([]);
    }
    json!(vault.names(id))
}

/// Runs vault work off the async threads (DPAPI / Keychain, the atomic write).
async fn blocking<T: Send + 'static>(command: &str, f: impl FnOnce() -> T + Send + 'static) -> Result<T, IpcError> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| IpcError::failed(command, e.to_string()))
}

pub fn register(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    let (c, vault) = (Arc::downgrade(ctx), vault_for(ctx));
    r.invoke("providers:secret:set", move |call| {
        let (c, vault) = (c.clone(), vault.clone());
        async move {
            let id: String = call.arg_as(0)?;
            let name: String = call.arg_as(1)?;
            let value = value_arg(&call.command, call.arg(2))?;
            let Some(ctx) = c.upgrade() else { return Err(call.fail("app is closing")) };
            let state = ctx.state.get();
            blocking(&call.command, move || set_secret(&state, &vault, &id, &name, value.as_deref())).await
        }
    });
    let (c, vault) = (Arc::downgrade(ctx), vault_for(ctx));
    r.invoke("providers:secret:names", move |call| {
        let (c, vault) = (c.clone(), vault.clone());
        async move {
            let id: String = call.arg_as(0)?;
            let Some(ctx) = c.upgrade() else { return Err(call.fail("app is closing")) };
            Ok(secret_names(&ctx.state.get(), &vault, &id))
        }
    });
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use unimux_oscrypt::{Cipher, Origin, SafeCipher};

    use super::*;

    fn state() -> Value {
        json!({ "settings": {
            "customProviders": [{ "id": "custom-mine" }],
            "endpoints": [{ "id": "endpoint-lab" }],
        } })
    }

    #[test]
    fn secrets_belong_to_known_providers_only() {
        let state = state();
        assert!(known_provider(&state, "grok"));
        assert!(known_provider(&state, "claude"));
        assert!(known_provider(&state, "custom-mine"));
        assert!(known_provider(&state, "endpoint-lab"));
        assert!(!known_provider(&state, "custom-other"), "a custom id must exist in the settings");
        assert!(!known_provider(&state, "endpoint-other"));
        assert!(!known_provider(&state, "shell"));
        assert!(!known_provider(&state, "../x"));
        assert!(!known_provider(&json!({}), "custom-mine"));
    }

    /// The channel answers with a test key in a temp dir: never the user's real Keychain or DPAPI `Local State`.
    #[test]
    fn secret_channels_answer_reserved_vault_and_names_only() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("providers").join("vault.json");
        let vault = SecretVault::with_cipher(path.clone(), Arc::new(Cipher::with_gcm_key([3u8; 32])) as Arc<dyn SafeCipher>);
        let state = state();
        assert_eq!(set_secret(&state, &vault, "grok", "XAI_API_KEY", Some("xai-SECRET")), json!({ "ok": true }));
        assert_eq!(set_secret(&state, &vault, "grok", "path", Some("x")), json!({ "ok": false, "error": "reserved" }));
        assert_eq!(set_secret(&state, &vault, "grok", "GROK_HOME", Some("x")), json!({ "ok": false, "error": "reserved" }));
        assert_eq!(set_secret(&state, &vault, "grok", "bad name", Some("x")), json!({ "ok": false, "error": "vault" }));
        assert_eq!(set_secret(&state, &vault, "custom-other", "K", Some("x")), json!({ "ok": false, "error": "vault" }));
        assert_eq!(set_secret(&state, &vault, "custom-mine", "K", Some("x")), json!({ "ok": true }));
        assert_eq!(secret_names(&state, &vault, "grok"), json!(["XAI_API_KEY"]));
        assert_eq!(secret_names(&state, &vault, "custom-other"), json!([]));
        assert!(!std::fs::read_to_string(&path).unwrap().contains("xai-SECRET"));
        let off = SecretVault::with_cipher(dir.path().join("off.json"), Arc::new(Cipher::unavailable(Origin::Off)));
        assert_eq!(set_secret(&state, &off, "grok", "XAI_API_KEY", Some("x")), json!({ "ok": false, "error": "vault" }));
    }

    #[test]
    fn a_wrong_value_is_refused_without_quoting_it() {
        assert_eq!(value_arg("c", &Value::Null).unwrap(), None);
        assert_eq!(value_arg("c", &json!("v")).unwrap(), Some("v".to_string()));
        let error = value_arg("c", &json!({ "secret": "sk-SECRET" })).unwrap_err();
        assert!(!format!("{error:?}").contains("sk-SECRET"));
    }
}
