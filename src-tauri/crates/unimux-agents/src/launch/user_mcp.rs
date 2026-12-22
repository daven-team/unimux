//! The user's own MCP servers (`settings.mcpServers`, contract 8) in the form each agent takes them: the entries of Claude's
//! `--mcp-config` file, `-c` overrides of Codex, `mcpServers` of an ACP session.
//!
//! A secret value never stands in a file or on a command line. Claude's file and Codex's overrides name the variable and the
//! value goes into the agent's own environment ([`process_env`]); an ACP agent gets the values inside the protocol, over its
//! stdin pipe.

use std::collections::HashSet;
use std::fmt;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use unimux_core::js_json;

use super::Shell;
use super::mcp_config::CLAUDE_MCP_TIMEOUT_MS;

/// Claude Code replaces `${NAME}` and `${NAME:-default}` in the `command`, `args`, `env`, `url` and `headers` of a server
/// (<https://code.claude.com/docs/en/mcp>, "Environment variable expansion in .mcp.json"). The page names `.mcp.json` only;
/// that a `--mcp-config` file is expanded too was checked with Claude Code 2.1.354. While this is false, a server that needs
/// a secret is left out for Claude.
pub const CLAUDE_EXPANDS_ENV_IN_MCP_CONFIG: bool = true;

/// One of `settings.mcpServers`: `McpServerDef` of `src/shared/mcpServers.ts`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct McpServerDef {
    pub id: String,
    pub name: String,
    pub transport: McpTransport,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub args: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// Plain variables.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub env: Vec<EnvPair>,
    /// Names of the variables whose values are in the vault.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub secret_env: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub headers_from_env: Vec<HeaderFromEnv>,
    pub enabled: bool,
    pub scope: McpScope,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum McpTransport {
    #[default]
    Stdio,
    Http,
}

/// A request header whose value is that of a variable of `env` or `secret_env`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct HeaderFromEnv {
    pub header: String,
    pub env: String,
}

/// Where a server is used; an empty list matches everything.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct McpScope {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub projects: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub agents: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub profiles: Vec<String>,
}

#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct EnvPair {
    pub name: String,
    pub value: String,
}

impl fmt::Debug for EnvPair {
    /// The name only: the value may be a secret.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}=<hidden>", self.name)
    }
}

/// A server with the values of its secrets. A secret without a saved value has no entry.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedMcpServer {
    pub def: McpServerDef,
    #[serde(default)]
    pub secret_values: Vec<EnvPair>,
}

fn value_in<'a>(pairs: &'a [EnvPair], name: &str) -> Option<&'a str> {
    pairs.iter().find(|p| p.name == name).map(|p| p.value.as_str())
}

impl ResolvedMcpServer {
    fn is_secret(&self, name: &str) -> bool {
        self.def.secret_env.iter().any(|n| n == name)
    }

    fn secret(&self, name: &str) -> Option<&str> {
        value_in(&self.secret_values, name)
    }

    /// How Claude's config file names a secret. One without a saved value may still be in the user's own environment; an
    /// empty text otherwise, for Claude passes the reference itself on when the variable is missing.
    fn claude_reference(&self, name: &str) -> String {
        if self.secret(name).is_some() { format!("${{{name}}}") } else { format!("${{{name}:-}}") }
    }

    fn command(&self) -> &str {
        self.def.command.as_deref().unwrap_or_default()
    }

    fn url(&self) -> &str {
        self.def.url.as_deref().unwrap_or_default()
    }
}

/// What a session asks for: `McpScopeQuery` of `src/shared/mcpServers.ts`.
#[derive(Debug, Clone, Copy, Default)]
pub struct McpScopeQuery<'a> {
    pub project_id: Option<&'a str>,
    pub agent_ref: Option<&'a str>,
    pub profile_id: Option<&'a str>,
    /// Server names from the agent definition; they apply whatever the scope says.
    pub named: &'a [String],
    /// Only the named servers.
    pub strict: bool,
}

/// `settings.mcpServers` of a normalized state.
pub fn servers_of(state: &Value) -> Vec<McpServerDef> {
    let servers = state.pointer("/settings/mcpServers").and_then(Value::as_array);
    servers.into_iter().flatten().filter_map(|s| McpServerDef::deserialize(s).ok()).collect()
}

/// The servers of a session, by the rule of `serverAppliesTo`: never one that is off; a named one; else, unless strict, one
/// whose every scope list matches.
pub fn select(defs: &[McpServerDef], q: &McpScopeQuery) -> Vec<McpServerDef> {
    let matches = |list: &[String], value: Option<&str>| list.is_empty() || value.is_some_and(|v| list.iter().any(|i| i == v));
    let applies = |def: &McpServerDef| {
        let scope = &def.scope;
        q.named.contains(&def.name)
            || !q.strict
                && matches(&scope.projects, q.project_id)
                && matches(&scope.agents, q.agent_ref)
                && matches(&scope.profiles, q.profile_id)
    };
    defs.iter().filter(|def| def.enabled && applies(def)).cloned().collect()
}

/// The servers of a session share one environment: a server that declares a secret an earlier one declares is left out. The
/// names of those come second. Case is ignored, as Windows does it.
pub fn dedupe_secret_names(servers: Vec<ResolvedMcpServer>) -> (Vec<ResolvedMcpServer>, Vec<String>) {
    let mut taken = HashSet::new();
    let (mut kept, mut skipped) = (Vec::new(), Vec::new());
    for server in servers {
        let names: Vec<String> = server.def.secret_env.iter().map(|n| n.to_ascii_uppercase()).collect();
        if names.iter().any(|n| taken.contains(n)) {
            skipped.push(server.def.name);
        } else {
            taken.extend(names);
            kept.push(server);
        }
    }
    (kept, skipped)
}

/// The entries of `mcpServers` in Claude's `--mcp-config` file.
pub fn claude_entries(servers: &[ResolvedMcpServer]) -> Map<String, Value> {
    let takes = |s: &&ResolvedMcpServer| CLAUDE_EXPANDS_ENV_IN_MCP_CONFIG || s.def.secret_env.is_empty();
    servers.iter().filter(takes).map(|s| (s.def.name.clone(), claude_entry(s))).collect()
}

fn claude_entry(s: &ResolvedMcpServer) -> Value {
    let reference = |name: &str| Value::String(s.claude_reference(name));
    match s.def.transport {
        McpTransport::Stdio => {
            let mut env: Map<String, Value> =
                s.def.env.iter().map(|p| (p.name.clone(), Value::String(p.value.clone()))).collect();
            env.extend(s.def.secret_env.iter().map(|name| (name.clone(), reference(name))));
            json!({ "type": "stdio", "command": s.command(), "args": s.def.args, "env": env })
        }
        McpTransport::Http => {
            let headers: Map<String, Value> = (s.def.headers_from_env.iter())
                .filter_map(|h| {
                    // A plain variable is not in the agent's environment: its value stands here.
                    let value =
                        if s.is_secret(&h.env) { reference(&h.env) } else { value_in(&s.def.env, &h.env)?.to_string().into() };
                    Some((h.header.clone(), value))
                })
                .collect();
            json!({ "type": "http", "url": s.url(), "headers": headers })
        }
    }
}

/// The text of a cell's `--mcp-config` file: unimux's own server (its URL and the cell's token), then the user's.
pub fn claude_mcp_config_with(unimux: Option<(&str, &str)>, servers: &[ResolvedMcpServer]) -> String {
    let mut entries = Map::new();
    if let Some((url, token)) = unimux {
        let headers = json!({ "Authorization": format!("Bearer {token}") });
        let entry = json!({ "type": "http", "url": url, "headers": headers, "timeout": CLAUDE_MCP_TIMEOUT_MS });
        entries.insert("unimux".into(), entry);
    }
    entries.extend(claude_entries(servers));
    js_json::stringify(&json!({ "mcpServers": entries }))
}

/// The config of the servers for Codex by dotted path. The keys are those of the Codex MCP reference
/// (<https://developers.openai.com/codex/mcp>): `command`, `args`, `env` and `env_vars` (names forwarded from Codex's own
/// environment) of a stdio server; `url`, `http_headers` and `env_http_headers` (header to variable name) of an HTTP server;
/// `enabled`.
pub fn codex_config(servers: &[ResolvedMcpServer]) -> Vec<(String, Value)> {
    let mut out = Vec::new();
    for s in servers {
        let mut put = |key: &str, value: Value| {
            let empty = value.as_array().is_some_and(Vec::is_empty) || value.as_object().is_some_and(Map::is_empty);
            if !empty {
                out.push((format!("mcp_servers.{}.{key}", s.def.name), value));
            }
        };
        match s.def.transport {
            McpTransport::Stdio => {
                put("command", s.command().into());
                put("args", s.def.args.clone().into());
                let plain = s.def.env.iter().filter(|p| !s.is_secret(&p.name));
                put("env", plain.map(|p| (p.name.clone(), Value::String(p.value.clone()))).collect::<Map<_, _>>().into());
                put("env_vars", s.def.secret_env.clone().into());
            }
            McpTransport::Http => {
                put("url", s.url().into());
                let (secret, plain): (Vec<_>, Vec<_>) = s.def.headers_from_env.iter().partition(|h| s.is_secret(&h.env));
                let literal = |h: &HeaderFromEnv| Some((h.header.clone(), value_in(&s.def.env, &h.env)?.to_string().into()));
                put("http_headers", plain.into_iter().filter_map(literal).collect::<Map<_, _>>().into());
                let named = secret.into_iter().map(|h| (h.header.clone(), Value::String(h.env.clone())));
                put("env_http_headers", named.collect::<Map<_, _>>().into());
            }
        }
        put("enabled", true.into());
    }
    out
}

/// [`codex_config`] as the values of Codex's `-c`: `mcp_servers.<name>.<key>=<TOML value>`, every text a basic string.
pub fn codex_overrides(servers: &[ResolvedMcpServer]) -> Vec<String> {
    codex_config(servers).into_iter().map(|(key, value)| format!("{key}={}", toml(&value))).collect()
}

fn toml(value: &Value) -> String {
    match value {
        Value::String(text) => toml_string(text),
        Value::Array(items) => format!("[{}]", items.iter().map(toml).collect::<Vec<_>>().join(",")),
        Value::Object(map) => {
            let pairs: Vec<String> = map.iter().map(|(k, v)| format!("{}={}", toml_string(k), toml(v))).collect();
            format!("{{{}}}", pairs.join(","))
        }
        other => other.to_string(),
    }
}

/// A TOML basic string is a JSON string that escapes DEL too.
fn toml_string(text: &str) -> String {
    let mut out = String::new();
    js_json::write_string(&mut out, text);
    out.replace('\u{7f}', "\\u007f")
}

/// The overrides of [`codex_overrides`] for a launch line typed into `shell`, unquoted, and the names of the servers that
/// cannot be typed there. The POSIX shells take them as they are. Windows PowerShell and cmd lose the double quotes inside
/// an argument, so there every text becomes a TOML literal string (single quotes); a text that has none, or that the shell
/// would change, leaves its server out: Codex does not start with a broken override.
pub fn typed_codex_overrides(overrides: &[String], shell: Shell) -> (Vec<String>, Vec<String>) {
    if shell.posix() {
        return (overrides.to_vec(), Vec::new());
    }
    let server = |o: &str| o.split('.').nth(1).unwrap_or_default().to_string();
    let typed: Vec<(String, Option<String>)> = overrides.iter().map(|o| (server(o), with_literals(o, shell))).collect();
    let mut left_out: Vec<String> = Vec::new();
    for (name, _) in typed.iter().filter(|(_, o)| o.is_none()) {
        if !left_out.contains(name) {
            left_out.push(name.clone());
        }
    }
    let kept = typed.into_iter().filter(|(name, _)| !left_out.contains(name)).filter_map(|(_, o)| o).collect();
    (kept, left_out)
}

/// An override with its basic strings as literal ones; the keys of tables (names of variables and headers) become bare.
fn with_literals(o: &str, shell: Shell) -> Option<String> {
    let (mut out, mut rest) = (String::with_capacity(o.len()), o);
    while let Some(start) = rest.find('"') {
        out.push_str(&rest[..start]);
        let mut escaped = false;
        let end = rest[start + 1..].find(|c: char| {
            let closes = c == '"' && !escaped;
            escaped = c == '\\' && !escaped;
            closes
        })?;
        let (text, after) = rest[start..].split_at(end + 2);
        let text: String = serde_json::from_str(text).ok()?;
        out.push_str(&if after.starts_with('=') { text } else { literal(&text, shell)? });
        rest = after;
    }
    out.push_str(rest);
    Some(out)
}

fn literal(text: &str, shell: Shell) -> Option<String> {
    let unsafe_char = |c: char| match c {
        '"' => true,
        // cmd expands them.
        '%' | '!' => shell == Shell::Cmd,
        // PowerShell takes the typographic single quotes for `'`.
        '\u{2018}'..='\u{201b}' => shell != Shell::Cmd,
        c => c.is_control(),
    };
    if text.contains(unsafe_char) {
        return None;
    }
    if !text.contains('\'') {
        return Some(format!("'{text}'"));
    }
    (!text.contains("''") && !text.ends_with('\'')).then(|| format!("'''{text}'''"))
}

/// The entries of `mcpServers` in ACP's `session/new`.
pub fn acp_servers(servers: &[ResolvedMcpServer]) -> Vec<Value> {
    servers.iter().map(acp_server).collect()
}

fn acp_server(s: &ResolvedMcpServer) -> Value {
    let pair = |name: &str, value: &str| json!({ "name": name, "value": value });
    match s.def.transport {
        McpTransport::Stdio => {
            let plain = s.def.env.iter().filter(|p| !s.is_secret(&p.name));
            let env: Vec<Value> = plain.chain(&s.secret_values).map(|p| pair(&p.name, &p.value)).collect();
            json!({ "name": s.def.name, "command": s.command(), "args": s.def.args, "env": env })
        }
        McpTransport::Http => {
            let value = |name: &str| if s.is_secret(name) { s.secret(name) } else { value_in(&s.def.env, name) };
            let headers: Vec<Value> =
                s.def.headers_from_env.iter().filter_map(|h| Some(pair(&h.header, value(&h.env)?))).collect();
            json!({ "type": "http", "name": s.def.name, "url": s.url(), "headers": headers })
        }
    }
}

/// What the agent's process gets for its servers: the values of their secrets, nothing else. Never logged.
pub fn process_env(servers: &[ResolvedMcpServer]) -> Vec<(String, String)> {
    servers.iter().flat_map(|s| &s.secret_values).map(|p| (p.name.clone(), p.value.clone())).collect()
}

/// The servers as `McpGrant.servers` of Agent mode carries them.
pub fn to_grant_json(servers: &[ResolvedMcpServer]) -> Vec<Value> {
    servers.iter().filter_map(|s| serde_json::to_value(s).ok()).collect()
}

/// The servers of [`to_grant_json`]; anything else is skipped.
pub fn from_grant_json(items: &[Value]) -> Vec<ResolvedMcpServer> {
    items.iter().filter_map(|i| ResolvedMcpServer::deserialize(i).ok()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pairs(items: &[(&str, &str)]) -> Vec<EnvPair> {
        items.iter().map(|(n, v)| EnvPair { name: n.to_string(), value: v.to_string() }).collect()
    }

    fn resolved_stdio(name: &str, secrets: &[(&str, &str)], env: &[(&str, &str)]) -> ResolvedMcpServer {
        let def = McpServerDef {
            id: format!("id-{name}"),
            name: name.into(),
            command: Some("npx".into()),
            args: vec!["-y".into(), "some server".into()],
            env: pairs(env),
            secret_env: secrets.iter().map(|(n, _)| n.to_string()).collect(),
            enabled: true,
            ..Default::default()
        };
        ResolvedMcpServer { def, secret_values: pairs(secrets) }
    }

    /// Every header reads the secret of its variable; all have the value `secret`.
    fn resolved_http(name: &str, url: &str, headers: &[(&str, &str)], secret: &str) -> ResolvedMcpServer {
        let def = McpServerDef {
            id: format!("id-{name}"),
            name: name.into(),
            transport: McpTransport::Http,
            url: Some(url.into()),
            secret_env: headers.iter().map(|(_, env)| env.to_string()).collect(),
            headers_from_env: headers.iter().map(|(h, e)| HeaderFromEnv { header: h.to_string(), env: e.to_string() }).collect(),
            enabled: true,
            ..Default::default()
        };
        ResolvedMcpServer { secret_values: headers.iter().flat_map(|(_, env)| pairs(&[(env, secret)])).collect(), def }
    }

    #[test]
    fn claude_config_uses_env_references_only() {
        let s = resolved_stdio("gh", &[("GH_TOKEN", "s3cr3t")], &[("LOG", "1")]);
        let mut api = resolved_http("api", "https://x.example/mcp", &[("Authorization", "API_AUTH")], "s3cr3t");
        api.def.env = pairs(&[("REGION", "eu")]);
        api.def.headers_from_env.push(HeaderFromEnv { header: "X-Region".into(), env: "REGION".into() });
        let text = claude_mcp_config_with(Some(("http://127.0.0.1:1/mcp", "tok")), &[s, api]);
        let v: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(v["mcpServers"].as_object().unwrap().keys().collect::<Vec<_>>(), ["unimux", "gh", "api"]);
        assert_eq!(v["mcpServers"]["gh"]["env"], json!({ "LOG": "1", "GH_TOKEN": "${GH_TOKEN}" }));
        assert_eq!(v["mcpServers"]["gh"]["args"], json!(["-y", "some server"]));
        let headers = json!({ "Authorization": "${API_AUTH}", "X-Region": "eu" });
        assert_eq!(v["mcpServers"]["api"], json!({ "type": "http", "url": "https://x.example/mcp", "headers": headers }));
        assert!(!text.contains("s3cr3t"));
    }

    #[test]
    fn a_secret_without_a_value_is_an_empty_text_for_claude() {
        let mut s = resolved_stdio("gh", &[("GH_TOKEN", "x")], &[]);
        s.secret_values.clear();
        assert_eq!(claude_entries(&[s.clone()])["gh"]["env"]["GH_TOKEN"], "${GH_TOKEN:-}");
        assert_eq!(acp_servers(&[s])[0]["env"], json!([]));
    }

    #[test]
    fn codex_overrides_never_contain_secret_values() {
        let o = codex_overrides(&[
            resolved_http("api", "https://x.example/mcp", &[("Authorization", "API_AUTH")], "Bearer s3cr3t"),
            resolved_stdio("gh", &[("GH_TOKEN", "s3cr3t")], &[("LOG", "a\"b")]),
        ]);
        assert!(o.iter().all(|x| !x.contains("s3cr3t")));
        assert!(o.contains(&r#"mcp_servers.api.env_http_headers={"Authorization"="API_AUTH"}"#.to_string()), "{o:?}");
        assert_eq!(
            o[3..],
            [
                r#"mcp_servers.gh.command="npx""#,
                r#"mcp_servers.gh.args=["-y","some server"]"#,
                r#"mcp_servers.gh.env={"LOG"="a\"b"}"#,
                r#"mcp_servers.gh.env_vars=["GH_TOKEN"]"#,
                "mcp_servers.gh.enabled=true",
            ]
        );
    }

    #[test]
    fn typed_overrides_have_no_double_quotes_in_the_windows_shells() {
        let mut s = resolved_stdio("gh", &[("GH_TOKEN", "s3cr3t")], &[("LOG", "1")]);
        s.def.args = vec!["C:\\a b\\".into(), "it's".into(), String::new()];
        let mut json_arg = resolved_stdio("json", &[], &[]);
        json_arg.def.args = vec!["{\"a\":1}".into()];
        let mut percent = resolved_stdio("pct", &[], &[]);
        percent.def.args = vec!["%PATH%".into()];
        let mut quote = resolved_stdio("quote", &[], &[]);
        quote.def.command = Some("x\u{2019}; calc".into());
        let all = codex_overrides(&[s, json_arg, percent, quote]);

        for (shell, left_out) in [(Shell::Powershell, ["json", "quote"]), (Shell::Cmd, ["json", "pct"])] {
            let (typed, out) = typed_codex_overrides(&all, shell);
            assert_eq!(out, left_out, "{shell:?}");
            assert!(!typed.iter().any(|o| o.contains('"') || o.contains(".json.")), "{typed:?}");
            assert_eq!(
                typed[..4],
                [
                    "mcp_servers.gh.command='npx'",
                    "mcp_servers.gh.args=['C:\\a b\\','''it's''','']",
                    "mcp_servers.gh.env={LOG='1'}",
                    "mcp_servers.gh.env_vars=['GH_TOKEN']",
                ]
            );
        }
        assert_eq!(typed_codex_overrides(&all, Shell::Bash), (all, vec![]));
    }

    #[test]
    fn process_env_holds_the_secret_values() {
        let s = resolved_stdio("gh", &[("GH_TOKEN", "s3cr3t")], &[("LOG", "1")]);
        assert_eq!(process_env(std::slice::from_ref(&s)), [("GH_TOKEN".to_string(), "s3cr3t".to_string())]);
        assert!(!format!("{s:?}").contains("s3cr3t"));
    }

    #[test]
    fn acp_servers_carry_values_in_the_protocol() {
        let gh = resolved_stdio("gh", &[("GH_TOKEN", "s3cr3t")], &[("LOG", "1")]);
        let api = resolved_http("api", "https://x.example/mcp", &[("Authorization", "API_AUTH")], "s3cr3t");
        let env = json!([{ "name": "LOG", "value": "1" }, { "name": "GH_TOKEN", "value": "s3cr3t" }]);
        let headers = json!([{ "name": "Authorization", "value": "s3cr3t" }]);
        assert_eq!(
            acp_servers(&[gh, api]),
            [
                json!({ "name": "gh", "command": "npx", "args": ["-y", "some server"], "env": env }),
                json!({ "type": "http", "name": "api", "url": "https://x.example/mcp", "headers": headers }),
            ]
        );
    }

    #[test]
    fn select_by_scope_named_and_strict() {
        let all = resolved_stdio("all", &[], &[]).def;
        let mut scoped = resolved_stdio("scoped", &[], &[]).def;
        scoped.scope.projects = vec!["p1".into()];
        scoped.scope.profiles = vec!["claude".into()];
        let off = McpServerDef { enabled: false, ..resolved_stdio("off", &[], &[]).def };
        let defs = [all, scoped, off];
        let names = |q: McpScopeQuery| select(&defs, &q).into_iter().map(|d| d.name).collect::<Vec<_>>();
        let here = McpScopeQuery { project_id: Some("p1"), profile_id: Some("claude"), ..Default::default() };
        assert_eq!(names(here), ["all", "scoped"]);
        assert_eq!(names(McpScopeQuery { project_id: Some("p2"), ..here }), ["all"]);
        assert_eq!(names(McpScopeQuery { profile_id: None, ..here }), ["all"]);
        let named = ["scoped".to_string(), "off".to_string()];
        assert_eq!(names(McpScopeQuery { project_id: Some("p2"), named: &named, ..here }), ["all", "scoped"]);
        assert_eq!(names(McpScopeQuery { named: &named, strict: true, ..here }), ["scoped"]);
        assert!(names(McpScopeQuery { strict: true, ..here }).is_empty());
    }

    #[test]
    fn duplicate_secret_names_skip_the_later_server() {
        let servers = vec![
            resolved_stdio("one", &[("API_KEY", "1")], &[]),
            resolved_stdio("two", &[("OTHER", "2"), ("api_key", "2")], &[]),
            resolved_stdio("three", &[("OTHER", "3")], &[]),
        ];
        let (kept, skipped) = dedupe_secret_names(servers);
        assert_eq!(kept.iter().map(|s| s.def.name.as_str()).collect::<Vec<_>>(), ["one", "three"]);
        assert_eq!(skipped, ["two"]);
    }

    #[test]
    fn grant_json_round_trips() {
        let servers = [
            resolved_stdio("gh", &[("GH_TOKEN", "s3cr3t")], &[("LOG", "1")]),
            resolved_http("api", "https://x.example/mcp", &[("Authorization", "API_AUTH")], "v"),
        ];
        let mut items = to_grant_json(&servers);
        assert_eq!(items[0]["secretValues"], json!([{ "name": "GH_TOKEN", "value": "s3cr3t" }]));
        items.push(json!({ "def": 1 }));
        assert_eq!(from_grant_json(&items), servers);
        // The definition is the JSON of the settings.
        let state = json!({ "settings": { "mcpServers": [items[1]["def"]] } });
        assert_eq!(servers_of(&state), [servers[1].def.clone()]);
        assert_eq!(serde_json::to_value(&servers[1].def).unwrap()["scope"], json!({}));
        assert!(servers_of(&json!({})).is_empty());
    }
}
