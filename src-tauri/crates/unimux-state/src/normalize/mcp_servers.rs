//! MCP server settings normalizer (plan 09, AD-3): `settings.mcpServers` (`normalize_mcp_servers`), the twin of
//! `normalizeMcpServers` in `src/shared/mcpServers.ts`; both run the cases of `test/fixtures/mcp-servers-normalize.json`.

use super::js;
use serde_json::{Map, Value};
use std::collections::HashSet;

/// The name of the app's own MCP server; no user server may take it, in any case.
const RESERVED_MCP_NAME: &str = "unimux";
/// Variables a server definition may not set (compared upper-cased: Windows names ignore case).
const RESERVED_ENV_NAMES: [&str; 9] = [
    "PATH",
    "HOME",
    "USERPROFILE",
    "NODE_OPTIONS",
    "UNIMUX_MCP_TOKEN",
    "CLAUDE_CONFIG_DIR",
    "CODEX_HOME",
    "CLAUDECODE",
    "CLAUDE_CODE_ENTRYPOINT",
];
/// unimux's own variables (`MC_CELL_ID`): a definition may not set one either.
const RESERVED_ENV_PREFIX: &str = "MC_";
/// What the variables of Claude and Codex begin with. A secret is in the environment of the agent itself, where such a name
/// would change its account or address; a plain variable reaches the server only and may have it.
const AGENT_ENV_PREFIXES: [&str; 4] = ["ANTHROPIC_", "CLAUDE_", "CODEX_", "OPENAI_"];
/// unimux keeps the agent's requests to itself out of a proxy with it.
const AGENT_ENV_NAME: &str = "NO_PROXY";
const MAX_SERVERS: usize = 50;
/// The most args, env variables, secret names and headers of one server.
const MAX_ITEMS: usize = 64;
const MAX_ARG: usize = 4096;
const MAX_URL: usize = 2048;
const MAX_ENV_VALUE: usize = 8192;
const MAX_SCOPE_ITEMS: usize = 200;
const MAX_SCOPE_ITEM: usize = 200;

/// `/^[A-Za-z0-9_-]{1,64}$/` (server ids and names)
fn is_token(s: &str) -> bool {
    (1..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// `/^[A-Za-z0-9-]{1,64}$/`
fn is_header(s: &str) -> bool {
    is_token(s) && !s.contains('_')
}

/// `isMcpEnvName`: `/^[A-Za-z_][A-Za-z0-9_]{0,127}$/` and not reserved
pub fn is_env_name(s: &str) -> bool {
    let upper = s.to_ascii_uppercase();
    (1..=128).contains(&s.len())
        && !s.as_bytes()[0].is_ascii_digit()
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
        && !RESERVED_ENV_NAMES.contains(&upper.as_str())
        && !upper.starts_with(RESERVED_ENV_PREFIX)
}

/// `isMcpSecretName`: a variable a secret may have, so not one the agent itself reads.
pub fn is_secret_env_name(s: &str) -> bool {
    let upper = s.to_ascii_uppercase();
    is_env_name(s) && upper != AGENT_ENV_NAME && !AGENT_ENV_PREFIXES.iter().any(|p| upper.starts_with(p))
}

/// The items of a list; none for anything else.
fn list(v: Option<&Value>) -> &[Value] {
    v.and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default()
}

/// The texts of a list with a length (UTF-16 units) from `min` to `max`, at most `count` of them.
fn texts(v: Option<&Value>, min: usize, max: usize, count: usize) -> Vec<Value> {
    list(v).iter().filter(|a| a.as_str().is_some_and(|a| (min..=max).contains(&js::len16(a)))).take(count).cloned().collect()
}

/// `{ [a]: x, [b]: y }`
fn pair(a: &str, x: &str, b: &str, y: Value) -> Value {
    Value::Object(Map::from_iter([(a.to_string(), Value::from(x)), (b.to_string(), y)]))
}

fn put_list(out: &mut Map<String, Value>, key: &str, items: Vec<Value>) {
    if !items.is_empty() {
        out.insert(key.into(), Value::Array(items));
    }
}

/// The last value of a repeated name wins and the name keeps its first place, like the provider env lists.
fn normalize_env(v: Option<&Value>) -> Map<String, Value> {
    let mut env = Map::new();
    for item in list(v) {
        let name = js::string(js::get(Some(item), "name")).filter(|n| is_env_name(n));
        let value = js::string(js::get(Some(item), "value")).filter(|v| js::len16(v) <= MAX_ENV_VALUE);
        if let (Some(name), Some(value)) = (name, value) {
            env.insert(name.to_string(), Value::from(value));
        }
    }
    env.into_iter().take(MAX_ITEMS).collect()
}

fn normalize_server(raw: &Value) -> Option<Map<String, Value>> {
    let raw = raw.as_object()?;
    let text = |k: &str| js::string(raw.get(k));
    let id = text("id").filter(|s| is_token(s))?;
    let name = text("name").filter(|s| is_token(s) && !s.eq_ignore_ascii_case(RESERVED_MCP_NAME))?;
    let mut out = Map::new();
    out.insert("id".into(), Value::from(id));
    out.insert("name".into(), Value::from(name));
    match text("transport")? {
        "stdio" => {
            let command = text("command").filter(|c| (1..=MAX_ARG).contains(&js::len16(c)))?;
            out.insert("transport".into(), Value::from("stdio"));
            out.insert("command".into(), Value::from(command));
            put_list(&mut out, "args", texts(raw.get("args"), 0, MAX_ARG, MAX_ITEMS));
        }
        "http" => {
            let url =
                text("url").filter(|u| js::len16(u) <= MAX_URL && (u.starts_with("http://") || u.starts_with("https://")))?;
            out.insert("transport".into(), Value::from("http"));
            out.insert("url".into(), Value::from(url));
        }
        _ => return None,
    }

    let env = normalize_env(raw.get("env"));
    let mut secrets: Vec<&str> = Vec::new();
    for name in list(raw.get("secretEnv")).iter().filter_map(Value::as_str) {
        if secrets.len() < MAX_ITEMS && is_secret_env_name(name) && !secrets.contains(&name) {
            secrets.push(name);
        }
    }
    let headers = list(raw.get("headersFromEnv"))
        .iter()
        .filter_map(|item| {
            let header = js::string(js::get(Some(item), "header")).filter(|h| is_header(h))?;
            let var = js::string(js::get(Some(item), "env")).filter(|e| env.contains_key(*e) || secrets.contains(e))?;
            Some(pair("header", header, "env", Value::from(var)))
        })
        .take(MAX_ITEMS)
        .collect();
    put_list(&mut out, "env", env.into_iter().map(|(name, value)| pair("name", &name, "value", value)).collect());
    put_list(&mut out, "secretEnv", secrets.into_iter().map(Value::from).collect());
    put_list(&mut out, "headersFromEnv", headers);
    out.insert("enabled".into(), Value::Bool(js::is_true(raw.get("enabled"))));
    let mut scope = Map::new();
    for key in ["projects", "agents", "profiles"] {
        put_list(&mut scope, key, texts(js::get(raw.get("scope"), key), 1, MAX_SCOPE_ITEM, MAX_SCOPE_ITEMS));
    }
    out.insert("scope".into(), Value::Object(scope));
    Some(out)
}

/// `settings.mcpServers`: at most 50 valid servers, unknown fields dropped. A repeated id, or a repeated name in any case,
/// keeps the first server. An empty optional list leaves no key, and no servers are `None` (the setting stays absent).
pub fn normalize_mcp_servers(v: Option<&Value>) -> Option<Value> {
    let mut ids = HashSet::new();
    let mut names = HashSet::new();
    let mut out: Vec<Value> = Vec::new();
    for def in list(v).iter().filter_map(normalize_server) {
        if out.len() >= MAX_SERVERS {
            break;
        }
        let id = js::string(def.get("id")).unwrap_or_default().to_string();
        let name = js::string(def.get("name")).unwrap_or_default().to_ascii_lowercase();
        if ids.contains(&id) || names.contains(&name) {
            continue;
        }
        ids.insert(id);
        names.insert(name);
        out.push(Value::Object(def));
    }
    (!out.is_empty()).then_some(Value::Array(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cases() -> Vec<Value> {
        let text = include_str!("../../../../../test/fixtures/mcp-servers-normalize.json");
        let mut file: Value = serde_json::from_str(text).unwrap();
        serde_json::from_value(file["cases"].take()).unwrap()
    }

    #[test]
    fn matches_the_shared_cases() {
        let cases = cases();
        assert!(!cases.is_empty());
        for c in cases {
            let out = normalize_mcp_servers(Some(&c["input"]));
            assert_eq!(out, c.get("out").cloned().filter(|v| !v.is_null()), "{}", c["name"]);
            // The same key order as the TS side.
            assert_eq!(out.unwrap_or(Value::Null).to_string(), c["out"].to_string(), "{}", c["name"]);
        }
        assert_eq!(normalize_mcp_servers(None), None);
    }
}
