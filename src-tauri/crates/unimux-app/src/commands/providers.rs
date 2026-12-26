//! Commands of the `providers` domain (providers:*): owned by plan 04 (providers).
//!
//! PR-3a: the secret channels. `providers:secret:set(id, name, value | null)` saves or removes one secret env variable of a
//! provider in `<data>/providers/vault.json`; `providers:secret:names(id)` answers the names only. Values are never logged,
//! never echoed and never put in an error message.
//!
//! PR-3c: `providers:list` (the rows of the Providers page), `providers:diagnostics(id)` (the redacted text for an issue) and
//! `providers:blocklist` (the blocked versions), all answered by [`ProviderService`]; `providers:onDisk` names the providers
//! whose program lies on this disk, on or off, without starting one.
//!
//! PR-4b: `providers:latest(id?, force?)` (the newest published versions; `force` looks them up and waits for it),
//! `providers:update(id)` and `providers:updateAll`.
//!
//! PR-4c: `providers:signIn(id, methodIndex)`, `providers:signIn:cancel(sessionId)` and `providers:signOut(id)`; the event
//! `providers:signin` tells how a sign-in goes on.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{Value, json};
use unimux_agents::install::manager::start_result_json;
use unimux_ipc::{IpcError, RouterBuilder};
use unimux_providers::{ProviderId, registry};
use unimux_pty::service::HostEvent;
use unimux_state::normalize::providers::is_reserved_env;

use crate::commands::pty::{AUTH_PTY_PREFIX, host};
use crate::context::AppContext;
use crate::lifecycle::wind_down::phase;
use crate::providers::signin::sign_in_json;
use crate::providers::{ProviderService, own_descriptors};
use crate::vault::{SecretVault, tell};

/// `API_KEYS` of agent/headerLogic.ts.
const KEYS_OF_CLAUDE: [&str; 5] =
    ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"];

/// The provider vault of `ctx` (`<data>/providers/vault.json`), the one of its [`ProviderService`].
pub fn vault_for(ctx: &Arc<AppContext>) -> Arc<SecretVault> {
    ProviderService::get(ctx).vault()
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

/// `providers:secret:names`: the names of a known provider, else none. `None` when the vault cannot be read.
fn secret_names(state: &Value, vault: &SecretVault, id: &str) -> Option<Value> {
    if !known_provider(state, id) {
        return Some(json!([]));
    }
    vault.read_names(id).ok().map(|names| json!(names))
}

/// Whether a key of the user pays for Claude and not their account (`claudeUsesApiKey` of agent/headerLogic.ts).
pub(crate) fn claude_uses_key(ctx: &Arc<AppContext>, state: &Value) -> bool {
    let is_key = |name: &str| KEYS_OF_CLAUDE.contains(&name);
    let says = |value: &str| !["", "0", "false"].contains(&value.trim());
    let env = state.pointer("/settings/providers/claude/env").and_then(Value::as_array).into_iter().flatten();
    let is_set = env.into_iter().any(|e| e["name"].as_str().is_some_and(is_key) && e["value"].as_str().is_some_and(says));
    is_set || vault_for(ctx).read_names("claude").is_ok_and(|names| names.iter().any(|name| is_key(name)))
}

/// Runs vault work off the async threads (DPAPI / Keychain, the atomic write).
async fn blocking<T: Send + 'static>(command: &str, f: impl FnOnce() -> T + Send + 'static) -> Result<T, IpcError> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| IpcError::failed(command, e.to_string()))
}

/// The install methods of every provider that may be installed, as the install window offers them (the prerequisites are
/// cached by the install manager).
async fn install_options(state: &Value) -> BTreeMap<String, Vec<Value>> {
    let mut out = BTreeMap::new();
    let Some(manager) = crate::commands::agents::install::install_manager() else { return out };
    let own = own_descriptors(state);
    for id in registry().ids().chain(own.iter().map(|d| d.id.as_str())) {
        if let Some(Value::Array(options)) =
            manager.options(&json!(id)).await.and_then(|mut o| o.get_mut("options").map(Value::take))
        {
            out.insert(id.to_string(), options);
        }
    }
    out
}

/// The system as the diagnostics name it.
fn os_name(ctx: &AppContext) -> String {
    let build = if ctx.windows_build > 0 { format!(" build {}", ctx.windows_build) } else { String::new() };
    format!("{}{build} ({})", std::env::consts::OS, std::env::consts::ARCH)
}

fn register_reads(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    // Open channel like cli:status: cached results only, it starts no detection.
    let (c, service) = (Arc::downgrade(ctx), ProviderService::get(ctx));
    r.invoke("providers:list", move |call| {
        let (c, service) = (c.clone(), service.clone());
        async move {
            let Some(ctx) = c.upgrade() else { return Err(call.fail("app is closing")) };
            service.refresh_blocklist();
            service.latest(None);
            // The accounts of Claude and Codex tell who is signed in to them.
            crate::commands::accounts::usage::hub(&ctx);
            let options = install_options(&ctx.state.get()).await;
            let views = move || service.views(&|id| options.get(id).cloned().unwrap_or_default());
            let views = blocking("providers:list", views).await?;
            serde_json::to_value(views).map_err(|e| call.fail(e.to_string()))
        }
    });
    let (c, service) = (Arc::downgrade(ctx), ProviderService::get(ctx));
    r.invoke("providers:diagnostics", move |call| {
        let (c, service) = (c.clone(), service.clone());
        async move {
            let id: String = call.arg_as(0)?;
            let Some(ctx) = c.upgrade() else { return Err(call.fail("app is closing")) };
            service.diagnostics(&id, &os_name(&ctx)).map(Value::String).ok_or_else(|| call.fail("unknown provider"))
        }
    });
    let c = Arc::downgrade(ctx);
    r.invoke("providers:onDisk", move |call| {
        let c = c.clone();
        async move {
            let Some(ctx) = c.upgrade() else { return Err(call.fail("app is closing")) };
            Ok(json!(crate::commands::agents::cli_detector(&ctx).on_disk().await))
        }
    });
    let service = ProviderService::get(ctx);
    r.invoke("providers:blocklist", move |_| {
        let service = service.clone();
        async move {
            service.refresh_blocklist();
            Ok(json!(service.blocklist()))
        }
    });
}

fn register_updates(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    let service = ProviderService::get(ctx);
    r.invoke("providers:latest", move |call| {
        let service = service.clone();
        async move {
            let id = call.arg(0).as_str();
            // `force`: the user asks and waits for the answer.
            let is_forced = call.arg(1) == &Value::Bool(true);
            Ok(json!(if is_forced { service.check_latest(id).await } else { service.latest(id) }))
        }
    });
    let service = ProviderService::get(ctx);
    r.invoke("providers:update", move |call| {
        let service = service.clone();
        async move {
            let id: String = call.arg_as(0)?;
            Ok(start_result_json(&service.update(&id).await))
        }
    });
    let service = ProviderService::get(ctx);
    r.invoke("providers:updateAll", move |_| {
        let service = service.clone();
        async move { Ok(json!(service.update_all().await)) }
    });
}

fn register_sign_in(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    let service = ProviderService::get(ctx);
    if ctx.features.on(unimux_core::features::FeatureId::AgentMode) {
        crate::chat_wiring::register_acp_sign_in(ctx);
    }
    // The sign-in terminals are not cells. The terminals of the account windows (`auth:<uuid>`) are not this service's.
    let weak = Arc::downgrade(&service);
    host().on_prefix(AUTH_PTY_PREFIX, move |event| {
        let Some(service) = weak.upgrade() else { return false };
        match event {
            HostEvent::Exit { id, code } => service.sign_in_exited(id, *code),
            HostEvent::SpawnError { id, .. } => service.sign_in_exited(id, -1),
            _ => false,
        }
    });
    // No sign-in goes on unseen: not after a crash of the pty service, a reload of the page that shows it, or the quit.
    let weak = Arc::downgrade(&service);
    let cancel_all = move || {
        if let Some(service) = weak.upgrade() {
            service.cancel_sign_ins(None);
        }
    };
    host().on_crashed("provider sign-in", cancel_all.clone());
    let cancel = cancel_all.clone();
    ctx.lifecycle.on_page_gone(move |label| {
        if label == crate::windows::MAIN {
            cancel();
        }
    });
    ctx.lifecycle.wind_down.register(phase::STOP_SERVICES, "provider sign-in", Duration::from_secs(1), move || async move {
        cancel_all();
    });
    // update:busy: an app update waits for a sign-in like it waits for an account login.
    let weak = Arc::downgrade(&service);
    let updates = ctx.update.get_or_init(|| crate::update::UpdateService::new(ctx)).clone();
    updates.add_busy_probe(Arc::new(move || (false, weak.upgrade().is_some_and(|s| s.signing_in()))));

    let (c, s) = (Arc::downgrade(ctx), service.clone());
    r.invoke("providers:signIn", move |call| {
        let (c, service) = (c.clone(), s.clone());
        async move {
            let id: String = call.arg_as(0)?;
            let Some(ctx) = c.upgrade() else { return Err(call.fail("app is closing")) };
            let result = match call.arg(1).as_u64().and_then(|i| usize::try_from(i).ok()) {
                Some(method) => service.sign_in(&ctx, &id, method).await,
                None => Err("invalid"),
            };
            Ok(sign_in_json(&result))
        }
    });
    let s = service.clone();
    r.send("providers:signIn:cancel", move |call| {
        let service = s.clone();
        async move {
            if let Some(session) = call.arg(0).as_str() {
                service.cancel_sign_in(session);
            }
        }
    });
    r.invoke("providers:signOut", move |call| {
        let service = service.clone();
        async move {
            let id: String = call.arg_as(0)?;
            Ok(match service.sign_out(&id).await {
                Ok(()) => json!({ "ok": true }),
                Err(error) => json!({ "ok": false, "error": error }),
            })
        }
    });
}

pub fn register(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    register_reads(r, ctx);
    register_updates(r, ctx);
    register_sign_in(r, ctx);
    let (c, vault) = (Arc::downgrade(ctx), vault_for(ctx));
    r.invoke("providers:secret:set", move |call| {
        let (c, vault) = (c.clone(), vault.clone());
        async move {
            let id: String = call.arg_as(0)?;
            let name: String = call.arg_as(1)?;
            let value = value_arg(&call.command, call.arg(2))?;
            let Some(ctx) = c.upgrade() else { return Err(call.fail("app is closing")) };
            let (state, provider, app) = (ctx.state.get(), id.clone(), ctx.clone());
            let set = move || {
                let answer = set_secret(&state, &vault, &id, &name, value.as_deref());
                tell(&app, None, &vault, true);
                answer
            };
            let answer = blocking(&call.command, set).await?;
            if answer["ok"] == true {
                ProviderService::get(&ctx).sign_in_changed(&provider);
            }
            Ok(answer)
        }
    });
    let (c, vault) = (Arc::downgrade(ctx), vault_for(ctx));
    r.invoke("providers:secret:names", move |call| {
        let (c, vault) = (c.clone(), vault.clone());
        async move {
            let id: String = call.arg_as(0)?;
            let Some(ctx) = c.upgrade() else { return Err(call.fail("app is closing")) };
            let read = move || {
                let names = secret_names(&ctx.state.get(), &vault, &id);
                tell(&ctx, None, &vault, false);
                names
            };
            blocking(&call.command, read).await?.ok_or_else(|| call.fail("the saved secrets cannot be read"))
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
        assert_eq!(secret_names(&state, &vault, "grok"), Some(json!(["XAI_API_KEY"])));
        assert_eq!(secret_names(&state, &vault, "custom-other"), Some(json!([])));
        assert!(!std::fs::read_to_string(&path).unwrap().contains("xai-SECRET"));
        // A vault that cannot be read is no empty one.
        std::fs::create_dir(dir.path().join("held.json")).unwrap();
        let held = SecretVault::with_cipher(dir.path().join("held.json"), Arc::new(Cipher::with_gcm_key([3u8; 32])));
        assert_eq!(secret_names(&state, &held, "grok"), None);
        assert_eq!(set_secret(&state, &held, "grok", "XAI_API_KEY", Some("x")), json!({ "ok": false, "error": "vault" }));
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
