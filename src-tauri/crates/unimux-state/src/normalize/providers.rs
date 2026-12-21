//! Provider settings normalizers (plan 04, PR-1 and PR-3): `settings.providers`, `settings.defaultProvider`, `settings.customProviders` and `settings.endpoints`.
//!
//! `normalize_providers` is the twin of `normalizeProviderPrefsMap` (src/shared/providers.ts); the normalize goldens check
//! both byte for byte.

use super::js;
use serde_json::{Map, Value};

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
fn is_provider_key(key: &str) -> bool {
    let b = key.as_bytes();
    (1..=48).contains(&b.len())
        && b[0].is_ascii_lowercase()
        && b[1..].iter().all(|&c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}

/// `/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/`
fn is_model_name(v: &Value) -> bool {
    let Some(s) = v.as_str() else { return false };
    let b = s.as_bytes();
    (1..=128).contains(&b.len())
        && b[0].is_ascii_alphanumeric()
        && b[1..].iter().all(|&c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b':' | b'/' | b'-'))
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
    if let Some(m) = raw.get("defaultModel").filter(|m| is_model_name(m)) {
        out.insert("defaultModel".into(), m.clone());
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
        // The last value of a repeated name wins; the name keeps its first place (a JS Map).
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
        let items: Vec<Value> = env
            .into_iter()
            .take(MAX_ENV)
            .map(|(name, value)| {
                let mut pair = Map::new();
                pair.insert("name".into(), Value::String(name));
                pair.insert("value".into(), value);
                Value::Object(pair)
            })
            .collect();
        if !items.is_empty() {
            out.insert("env".into(), Value::Array(items));
        }
    }
    Value::Object(out)
}

/// `settings.providers`: None unless a plain object. Keys must look like provider ids; `custom-*` and `endpoint-*` keys stay
/// only while their custom provider or endpoint is in `customs` (the raw `customProviders` and `endpoints` arrays,
/// concatenated by the caller; items without a string id count for nothing); other unknown keys stay (a newer build's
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

/// The `customs` of [`normalize_providers`] from raw settings: `customProviders` then `endpoints` (arrays only).
pub fn customs_of(settings: Option<&Value>) -> Value {
    let list = |k: &str| js::get(settings, k).and_then(Value::as_array).cloned().unwrap_or_default();
    let mut all = list("customProviders");
    all.extend(list("endpoints"));
    Value::Array(all)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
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
