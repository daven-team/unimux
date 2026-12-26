//! Provider settings normalizers (plan 04, PR-1 and PR-3): `settings.providers`, `settings.defaultProvider`,
//! `settings.defaultModel`, `settings.customProviders` and `settings.endpoints`.
//!
//! Each is the twin of its TS normalizer in src/shared/providers.ts (`normalize_providers` of `normalizeProviderPrefsMap`,
//! `normalize_custom_providers` of `normalizeCustomProviders` and so on); the normalize goldens check
//! both byte for byte.

use super::js;
use serde_json::{Map, Value};
use unimux_providers::{is_chat_model, is_effort};

/// Env names a provider's env list never sets (`RESERVED_ENV_NAMES`): unimux owns them.
pub const RESERVED_ENV: [&str; 4] = ["PATH", "HOME", "USERPROFILE", "NODE_OPTIONS"];

const MAX_HIDDEN_MODELS: usize = 200;
const MAX_ENV: usize = 64;
const MAX_ENV_VALUE: usize = 8192;
const MAX_BINARY_PATH: usize = 1024;

/// `isReservedEnvName`: a reserved name or the provider's `accountHomeEnv`, compared upper-cased.
pub fn is_reserved_env(name: &str, provider: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    RESERVED_ENV.contains(&upper.as_str())
        || unimux_providers::registry()
            .get(provider)
            .and_then(|d| d.account_home_env.as_deref())
            .is_some_and(|home| home.to_ascii_uppercase() == upper)
}

/// `/^[a-z][a-z0-9-]{0,47}$/`
pub(super) fn is_provider_key(key: &str) -> bool {
    let b = key.as_bytes();
    (1..=48).contains(&b.len())
        && b[0].is_ascii_lowercase()
        && b[1..].iter().all(|&c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}

/// `/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/`
fn is_model_name(v: &Value) -> bool {
    v.as_str().is_some_and(is_model_str)
}

/// [`is_chat_model`] without the size in brackets, which 1.2.8 refuses for cells.
fn is_model_str(s: &str) -> bool {
    !s.contains('[') && is_chat_model(s)
}

/// `/^[A-Za-z_][A-Za-z0-9_]{0,127}$/`
fn is_env_name(s: &str) -> bool {
    let b = s.as_bytes();
    (1..=128).contains(&b.len())
        && (b[0].is_ascii_alphabetic() || b[0] == b'_')
        && b[1..].iter().all(|&c| c.is_ascii_alphanumeric() || c == b'_')
}

fn is_custom_or_endpoint(key: &str) -> bool {
    key.starts_with("custom-") || key.starts_with("endpoint-")
}

fn normalize_prefs(id: &str, raw: &Map<String, Value>) -> Value {
    let mut out = Map::new();
    if let Some(b) = raw.get("enabled").and_then(Value::as_bool) {
        out.insert("enabled".into(), Value::Bool(b));
    }
    if let Some(u) = raw.get("updatesBy").and_then(Value::as_str).filter(|u| matches!(*u, "cli" | "unimux")) {
        out.insert("updatesBy".into(), Value::from(u));
    }
    if let Some(m) = raw.get("defaultModel").and_then(Value::as_str).filter(|m| is_chat_model(m)) {
        out.insert("defaultModel".into(), Value::from(m));
    }
    if let Some(e) = raw.get("defaultEffort").and_then(Value::as_str).filter(|e| is_effort(e)) {
        out.insert("defaultEffort".into(), Value::from(e));
    }
    if let Some(list) = raw.get("hiddenModels").and_then(Value::as_array) {
        let mut hidden: Vec<Value> = Vec::new();
        for m in list.iter().filter(|m| is_model_name(m)) {
            if !hidden.contains(m) {
                hidden.push(m.clone());
            }
        }
        hidden.truncate(MAX_HIDDEN_MODELS);
        if !hidden.is_empty() {
            out.insert("hiddenModels".into(), Value::Array(hidden));
        }
    }
    if let Some(path) = raw.get("binaryPath").and_then(Value::as_str) {
        let path = js::trim(path);
        if (1..=MAX_BINARY_PATH).contains(&js::len16(path)) {
            out.insert("binaryPath".into(), Value::from(path));
        }
    }
    if let Some(list) = raw.get("env").and_then(Value::as_array) {
        let items = normalize_env_list(list, id);
        if !items.is_empty() {
            out.insert("env".into(), Value::Array(items));
        }
    }
    Value::Object(out)
}

/// `normalizeEnvList`: valid names, values of at most 8192 UTF-16 units, no reserved name; the last value of a repeated name
/// wins and the name keeps its first place (a JS Map); at most 64.
fn normalize_env_list(list: &[Value], id: &str) -> Vec<Value> {
    let mut env: Map<String, Value> = Map::new();
    for item in list {
        let Some(item) = item.as_object() else { continue };
        let (Some(name), Some(value)) = (item.get("name").and_then(Value::as_str), item.get("value").and_then(Value::as_str))
        else {
            continue;
        };
        if !is_env_name(name) || js::len16(value) > MAX_ENV_VALUE || is_reserved_env(name, id) {
            continue;
        }
        env.insert(name.to_string(), Value::from(value));
    }
    env.into_iter()
        .take(MAX_ENV)
        .map(|(name, value)| {
            let mut pair = Map::new();
            pair.insert("name".into(), Value::String(name));
            pair.insert("value".into(), value);
            Value::Object(pair)
        })
        .collect()
}

/// `settings.providers`: None unless a plain object. Keys must look like provider ids; `custom-*` and `endpoint-*` keys stay
/// only while their custom provider or endpoint is in `customs` (see [`customs_of`]); other unknown keys stay (a newer build's
/// provider). Each entry keeps only the fields it can trust; an entry that is not an object is dropped.
pub fn normalize_providers(v: Option<&Value>, customs: Option<&Value>) -> Option<Value> {
    let map = v?.as_object()?;
    let custom_ids: Vec<&str> = customs
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(|c| c.get("id").and_then(Value::as_str)).collect())
        .unwrap_or_default();
    let mut out = Map::new();
    for (key, entry) in map {
        if !is_provider_key(key) || (is_custom_or_endpoint(key) && !custom_ids.contains(&key.as_str())) {
            continue;
        }
        let Some(entry) = entry.as_object() else { continue };
        out.insert(key.clone(), normalize_prefs(key, entry));
    }
    Some(Value::Object(out))
}

/// The `customs` of [`normalize_providers`]: the normalized `customProviders` then `endpoints`, so an item that was dropped
/// takes its settings along at once.
pub fn customs_of(custom_providers: Option<&Value>, endpoints: Option<&Value>) -> Value {
    Value::Array([custom_providers, endpoints].into_iter().flatten().filter_map(Value::as_array).flatten().cloned().collect())
}

const MAX_CUSTOMS: usize = 50;
const MAX_NAME: usize = 80;
const MAX_COMMAND: usize = 1024;
const MAX_ARGS: usize = 64;
const MAX_ARG: usize = 1024;
const MAX_BASE_URL: usize = 2048;
const MAX_SECRET_ENV: usize = 8;

/// `/^<prefix>[a-z0-9-]{1,40}$/`
fn is_prefixed_id(id: &str, prefix: &str) -> bool {
    id.strip_prefix(prefix).is_some_and(|slug| {
        (1..=40).contains(&slug.len()) && slug.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    })
}

/// `/^https?:\/\/[^\s/?#]+(?:[/?#]\S*)?$/`: http or https, a host part, no white space.
fn is_base_url(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("http://").or_else(|| url.strip_prefix("https://")) else { return false };
    rest.chars().next().is_some_and(|c| !matches!(c, '/' | '?' | '#')) && !js::has_space(rest)
}

/// `trimmedText`: a string trimmed to 1..max UTF-16 units.
fn trimmed_text(v: Option<&Value>, max: usize) -> Option<&str> {
    let t = js::trim(v?.as_str()?);
    (1..=max).contains(&js::len16(t)).then_some(t)
}

/// `normalizeCustomList`: the items `one` accepts, the first of a repeated id, at most 50.
fn normalize_custom_list(v: Option<&Value>, one: impl Fn(&Map<String, Value>) -> Option<(String, Value)>) -> Option<Value> {
    let list = v?.as_array()?;
    let mut ids: Vec<String> = Vec::new();
    let mut out = Vec::new();
    for raw in list {
        if out.len() >= MAX_CUSTOMS {
            break;
        }
        let Some(raw) = raw.as_object() else { continue };
        let Some((id, item)) = one(raw) else { continue };
        if !ids.contains(&id) {
            ids.push(id);
            out.push(item);
        }
    }
    Some(Value::Array(out))
}

/// `settings.customProviders` (TS `normalizeCustomProviders`): None unless an array. An item needs a `custom-<slug>` id, a
/// name (trimmed, 1..80) and a command (trimmed, 1..1024); args keep their strings of at most 1024 units (at most 64); env
/// follows the prefs env rules; mode is `cli` unless `acp` or `both`; loginCommand (trimmed, at most 1024) only when not
/// empty. At most 50; a repeated id keeps the first.
pub fn normalize_custom_providers(v: Option<&Value>) -> Option<Value> {
    normalize_custom_list(v, |raw| {
        let id = raw.get("id").and_then(Value::as_str).filter(|id| is_prefixed_id(id, "custom-"))?;
        let name = trimmed_text(raw.get("name"), MAX_NAME)?;
        let command = trimmed_text(raw.get("command"), MAX_COMMAND)?;
        let args: Vec<Value> = raw
            .get("args")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter(|x| x.as_str().is_some_and(|s| js::len16(s) <= MAX_ARG)).take(MAX_ARGS).cloned().collect())
            .unwrap_or_default();
        let env = raw.get("env").and_then(Value::as_array).map(|l| normalize_env_list(l, id)).unwrap_or_default();
        let mode = raw.get("mode").and_then(Value::as_str).filter(|m| matches!(*m, "acp" | "both")).unwrap_or("cli");
        let mut out = Map::new();
        out.insert("id".into(), Value::from(id));
        out.insert("name".into(), Value::from(name));
        out.insert("command".into(), Value::from(command));
        out.insert("args".into(), Value::Array(args));
        out.insert("env".into(), Value::Array(env));
        out.insert("mode".into(), Value::from(mode));
        if let Some(login) = trimmed_text(raw.get("loginCommand"), MAX_COMMAND) {
            out.insert("loginCommand".into(), Value::from(login));
        }
        Some((id.to_string(), Value::Object(out)))
    })
}

/// `settings.endpoints` (TS `normalizeEndpoints`): None unless an array. An item needs an `endpoint-<slug>` id, a name
/// (trimmed, 1..80), an http or https base URL (trimmed, at most 2048), `api` `openai` or `anthropic` and a valid model
/// (trimmed); `runsIn` is always `opencode`; secretEnv keeps valid, not reserved env names once (at most 8). At most 50; a
/// repeated id keeps the first.
pub fn normalize_endpoints(v: Option<&Value>) -> Option<Value> {
    normalize_custom_list(v, |raw| {
        let id = raw.get("id").and_then(Value::as_str).filter(|id| is_prefixed_id(id, "endpoint-"))?;
        let name = trimmed_text(raw.get("name"), MAX_NAME)?;
        let base_url = trimmed_text(raw.get("baseUrl"), MAX_BASE_URL).filter(|u| is_base_url(u))?;
        let model = normalize_default_model(raw.get("model"))?;
        let api = raw.get("api").and_then(Value::as_str).filter(|a| matches!(*a, "openai" | "anthropic"))?;
        let mut secret_env: Vec<Value> = Vec::new();
        for n in raw.get("secretEnv").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default() {
            if secret_env.len() >= MAX_SECRET_ENV {
                break;
            }
            if let Some(n) = n.as_str().filter(|n| is_env_name(n) && !is_reserved_env(n, id))
                && !secret_env.iter().any(|s| s == n)
            {
                secret_env.push(Value::from(n));
            }
        }
        let mut out = Map::new();
        out.insert("id".into(), Value::from(id));
        out.insert("name".into(), Value::from(name));
        out.insert("baseUrl".into(), Value::from(base_url));
        out.insert("api".into(), Value::from(api));
        out.insert("model".into(), model);
        out.insert("runsIn".into(), Value::from("opencode"));
        out.insert("secretEnv".into(), Value::Array(secret_env));
        Some((id.to_string(), Value::Object(out)))
    })
}

/// `settings.defaultProvider` (TS `normalizeDefaultProvider`): a string that looks like a provider id (unknown ids too, for a
/// newer build), else None.
pub fn normalize_default_provider(v: Option<&Value>) -> Option<Value> {
    v?.as_str().filter(|s| is_provider_key(s)).map(Value::from)
}

/// `settings.defaultModel` (TS `normalizeDefaultModel`): trimmed and a valid model name, else None.
pub fn normalize_default_model(v: Option<&Value>) -> Option<Value> {
    let t = js::trim(v?.as_str()?);
    is_model_str(t).then(|| Value::from(t))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn custom_providers_endpoints_and_the_default_provider_match_the_ts_rules() {
        assert_eq!(
            normalize_custom_providers(Some(
                &json!([{ "id": "custom-gw", "name": " GW ", "command": "gw", "args": ["-x", 3], "env": [{ "name": "PATH", "value": "x" }], "mode": "weird" }, { "id": "bad", "name": "x", "command": "y" }])
            )),
            Some(json!([{ "id": "custom-gw", "name": "GW", "command": "gw", "args": ["-x"], "env": [], "mode": "cli" }]))
        );
        assert_eq!(
            normalize_endpoints(Some(
                &json!([{ "id": "endpoint-a", "name": "A", "baseUrl": "ftp://x", "api": "openai", "model": "m", "runsIn": "opencode", "secretEnv": [] }])
            )),
            Some(json!([]))
        );
        assert_eq!(
            normalize_endpoints(Some(
                &json!([{ "id": "endpoint-a", "name": "A", "baseUrl": "https://x/v1", "api": "anthropic", "model": "m", "runsIn": "other", "secretEnv": ["K"] }])
            )),
            Some(
                json!([{ "id": "endpoint-a", "name": "A", "baseUrl": "https://x/v1", "api": "anthropic", "model": "m", "runsIn": "opencode", "secretEnv": ["K"] }])
            )
        );
        assert_eq!(normalize_default_provider(Some(&json!("future-x"))), Some(json!("future-x")));
        assert_eq!(normalize_default_provider(Some(&json!("NOPE"))), None);
    }

    #[test]
    fn repeated_ids_caps_and_untrusted_items_match_the_ts_rules() {
        let many: Vec<Value> =
            (0..60).map(|i| json!({ "id": format!("custom-c{i}"), "name": format!("C{i}"), "command": "c" })).collect();
        assert_eq!(normalize_custom_providers(Some(&Value::Array(many))).unwrap().as_array().unwrap().len(), 50);
        assert_eq!(
            normalize_custom_providers(Some(&json!([
                { "id": "custom-a", "name": "First", "command": " a ", "mode": "both", "loginCommand": "  a login ", "env": [{ "name": "K", "value": "1" }, { "name": "K", "value": "2" }] },
                { "id": "custom-a", "name": "Second", "command": "b" },
                { "id": "custom-n", "name": "   ", "command": "n" },
                { "id": "custom-c", "name": "C", "command": "c", "args": "x", "mode": "acp", "loginCommand": "   " },
                "custom-z"
            ]))),
            Some(json!([
                { "id": "custom-a", "name": "First", "command": "a", "args": [], "env": [{ "name": "K", "value": "2" }], "mode": "both", "loginCommand": "a login" },
                { "id": "custom-c", "name": "C", "command": "c", "args": [], "env": [], "mode": "acp" }
            ]))
        );
        assert_eq!(normalize_custom_providers(Some(&json!("x"))), None);
        assert_eq!(
            normalize_endpoints(Some(&json!([
                { "id": "endpoint-k", "name": "K", "baseUrl": " http://127.0.0.1:11434/v1 ", "api": "openai", "model": " qwen3-coder ", "secretEnv": ["A", "A", "PATH", "1X", 7, "B"] },
                { "id": "endpoint-k", "name": "Again", "baseUrl": "https://x", "api": "openai", "model": "m", "secretEnv": [] },
                { "id": "endpoint-s", "name": "S", "baseUrl": "https://a b", "api": "openai", "model": "m", "secretEnv": [] },
                { "id": "endpoint-h", "name": "H", "baseUrl": "https://", "api": "openai", "model": "m", "secretEnv": [] },
                { "id": "endpoint-m", "name": "M", "baseUrl": "https://x", "api": "openai", "model": "bad model", "secretEnv": [] },
                { "id": "endpoint-p", "name": "P", "baseUrl": "https://x", "api": "gemini", "model": "m" }
            ]))),
            Some(
                json!([{ "id": "endpoint-k", "name": "K", "baseUrl": "http://127.0.0.1:11434/v1", "api": "openai", "model": "qwen3-coder", "runsIn": "opencode", "secretEnv": ["A", "B"] }])
            )
        );
        assert_eq!(normalize_endpoints(Some(&Value::Null)), None);
        assert_eq!(normalize_default_provider(Some(&json!(7))), None);
        assert_eq!(normalize_default_model(Some(&json!(" gpt-5 "))), Some(json!("gpt-5")));
        assert_eq!(normalize_default_model(Some(&json!("bad model"))), None);
    }
    /// A chat takes the long window of a Claude model, a cell never does.
    #[test]
    fn a_provider_keeps_a_model_with_a_long_window_and_hides_none() {
        let of = |model: &str| {
            normalize_providers(Some(&json!({ "p1": { "defaultModel": model, "hiddenModels": ["opus[1m]", "m"] } })), None)
        };
        assert_eq!(of("opus[1m]"), Some(json!({ "p1": { "defaultModel": "opus[1m]", "hiddenModels": ["m"] } })));
        for bad in ["opus[1m]x", "[1m]", "opus[1 m]", "-c"] {
            assert_eq!(of(bad), Some(json!({ "p1": { "hiddenModels": ["m"] } })), "{bad}");
        }
    }

    #[test]
    fn normalize_providers_matches_the_ts_rules() {
        let v = json!({
            "opencode": { "enabled": true, "updatesBy": "unimux", "defaultModel": "gpt-5", "env": [{"name":"FOO","value":"x"},{"name":"PATH","value":"evil"},{"name":"1BAD","value":"y"}], "hiddenModels": ["a", 7] },
            "custom-gone": { "enabled": true },
            "future-provider": { "enabled": false, "extra": 1 },
            "BAD": { "enabled": true }
        });
        assert_eq!(
            normalize_providers(Some(&v), Some(&json!([]))),
            Some(json!({
                "opencode": { "enabled": true, "updatesBy": "unimux", "defaultModel": "gpt-5", "env": [{"name":"FOO","value":"x"}], "hiddenModels": ["a"] },
                "future-provider": { "enabled": false }
            }))
        );
        assert_eq!(normalize_providers(Some(&json!("x")), None), None);
        assert!(is_reserved_env("claude_config_dir", "claude"));
    }
}
