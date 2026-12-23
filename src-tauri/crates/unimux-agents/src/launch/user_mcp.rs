//! The user's own MCP servers (`settings.mcpServers`, contract 8) in the form each agent takes them: the entries of Claude's
//! `--mcp-config` file, `-c` overrides of Codex, `mcpServers` of an ACP session.
//!
//! A secret value never stands in a file or on a command line. Claude's file and Codex's overrides name the variable and the
//! value goes into the agent's own environment ([`process_env`]); an ACP agent gets the values inside the protocol, over its
//! stdin pipe.
//!
//! `${NAME}` and `${NAME:-default}` in the command, the arguments, the address and the plain variables stand for a secret, a
//! plain variable or a variable of the user's environment. Claude puts secrets there itself; for the others unimux does it.
//! Codex cannot (its command line would show the value), so [`split_for_codex`] leaves such a server out, also when the value
//! is that of the user's environment.

use std::collections::HashSet;
use std::fmt;
use std::path::Path;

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

/// What a stdio server is started with, or where an HTTP server is and what it is sent: with every value filled in.
#[derive(Clone, Default, PartialEq, Eq)]
pub struct FilledMcpServer {
    pub command: String,
    pub args: Vec<String>,
    pub url: String,
    /// The plain variables, then the secrets.
    pub env: Vec<EnvPair>,
    /// Without those that have no value.
    pub headers: Vec<(String, String)>,
}

/// `text` with the answer of `f` in the place of every `${NAME}` and `${NAME:-default}`; None leaves the text as it is.
pub fn replace_references(text: &str, mut f: impl FnMut(&str, Option<&str>) -> Option<String>) -> String {
    let (mut out, mut rest) = (String::with_capacity(text.len()), text);
    while let Some(start) = rest.find("${") {
        let (before, reference) = rest.split_at(start);
        out.push_str(before);
        let inside = reference[2..].split_once('}').map(|(inside, _)| inside);
        let (name, default) = match inside.map(|i| i.split_once(":-").map_or((i, None), |(name, default)| (name, Some(default))))
        {
            Some((name, default)) if is_variable(name) => (name, default),
            _ => {
                out.push_str("${");
                rest = &reference[2..];
                continue;
            }
        };
        let (reference, after) = reference.split_at(inside.unwrap_or_default().len() + 3);
        out.push_str(&f(name, default).unwrap_or_else(|| reference.to_string()));
        rest = after;
    }
    out.push_str(rest);
    out
}

fn is_variable(name: &str) -> bool {
    name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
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

    /// `text` with the values themselves; `plain` says that it may name plain variables (their own values may not). A secret
    /// nobody typed is an empty text, as it is for Claude.
    fn filled_text(&self, text: &str, plain: bool) -> String {
        replace_references(text, |name, default| {
            if self.is_secret(name) {
                return Some(self.secret(name).or(default).unwrap_or_default().to_string());
            }
            match value_in(&self.def.env, name).filter(|_| plain) {
                Some(value) => Some(self.filled_text(value, false)),
                None => std::env::var(name).ok().or_else(|| default.map(String::from)),
            }
        })
    }

    /// Never logged: it holds the values of the secrets.
    pub fn filled(&self) -> FilledMcpServer {
        let header = |h: &HeaderFromEnv| {
            let value = match self.is_secret(&h.env) {
                true => self.secret(&h.env)?.to_string(),
                false => self.filled_text(value_in(&self.def.env, &h.env)?, false),
            };
            Some((h.header.clone(), value))
        };
        let plain = self.def.env.iter().filter(|p| !self.is_secret(&p.name));
        let plain = plain.map(|p| EnvPair { name: p.name.clone(), value: self.filled_text(&p.value, false) });
        FilledMcpServer {
            command: self.filled_text(self.command(), true),
            args: self.def.args.iter().map(|a| self.filled_text(a, true)).collect(),
            url: self.filled_text(self.url(), true),
            env: plain.chain(self.secret_values.iter().cloned()).collect(),
            headers: self.def.headers_from_env.iter().filter_map(header).collect(),
        }
    }

    /// `text` for Claude's config file: secrets stay references, plain variables (Claude does not have them) become their
    /// values, and Claude itself looks up everything else.
    fn claude_text(&self, text: &str, plain: bool) -> String {
        replace_references(text, |name, default| {
            if self.is_secret(name) {
                return Some(match default.filter(|_| self.secret(name).is_none()) {
                    Some(default) => format!("${{{name}:-{default}}}"),
                    None => self.claude_reference(name),
                });
            }
            value_in(&self.def.env, name).filter(|_| plain).map(|value| self.claude_text(value, false))
        })
    }

    /// `text` for the config of Codex, which looks nothing up; None when it needs a secret or a variable of the user's
    /// environment. Of those only the home folder is filled in: any other may be a secret too. A default value stands for a
    /// variable that is not set.
    fn codex_text(&self, text: &str, plain: bool) -> Option<String> {
        let mut is_whole = true;
        let text = replace_references(text, |name, default| {
            let value = if self.is_secret(name) {
                None
            } else if let Some(value) = value_in(&self.def.env, name).filter(|_| plain) {
                self.codex_text(value, false)
            } else {
                match std::env::var_os(name) {
                    Some(value) if matches!(name, "HOME" | "USERPROFILE") => value.into_string().ok(),
                    Some(_) => None,
                    None => default.map(String::from),
                }
            };
            is_whole &= value.is_some();
            value
        });
        is_whole.then_some(text)
    }

    /// Whether Codex can start the server: a secret may only be a variable or a header of its own, and a variable of the
    /// user's environment only a part of a header.
    pub fn fits_codex(&self) -> bool {
        let plain = self.def.env.iter().filter(|p| !self.is_secret(&p.name));
        match self.def.transport {
            McpTransport::Stdio => {
                std::iter::once(self.command())
                    .chain(self.def.args.iter().map(String::as_str))
                    .all(|t| self.codex_text(t, true).is_some())
                    && plain.into_iter().all(|p| self.codex_text(&p.value, false).is_some())
            }
            McpTransport::Http => self.codex_text(self.url(), true).is_some(),
        }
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
    /// Server names from the agent definition; they apply whatever the scope says, unless `named_in_scope`.
    pub named: &'a [String],
    /// The definition is a file of the project, which may come from someone else's commit: the scopes hold for its names too.
    pub named_in_scope: bool,
    /// Only the named servers.
    pub strict: bool,
}

/// `settings.mcpServers` of a normalized state.
pub fn servers_of(state: &Value) -> Vec<McpServerDef> {
    let servers = state.pointer("/settings/mcpServers").and_then(Value::as_array);
    servers.into_iter().flatten().filter_map(|s| McpServerDef::deserialize(s).ok()).collect()
}

/// The servers of a session, by the rule of `serverAppliesTo`: never one that is off; a named one (for `named_in_scope` only
/// when every scope list matches); else, unless strict, one whose every scope list matches.
pub fn select(defs: &[McpServerDef], q: &McpScopeQuery) -> Vec<McpServerDef> {
    let matches = |list: &[String], value: Option<&str>| list.is_empty() || value.is_some_and(|v| list.iter().any(|i| i == v));
    let applies = |def: &McpServerDef| {
        let scope = &def.scope;
        let named = q.named.contains(&def.name);
        let in_scope = matches(&scope.projects, q.project_id)
            && matches(&scope.agents, q.agent_ref)
            && matches(&scope.profiles, q.profile_id);
        named && !q.named_in_scope || (named || !q.strict) && in_scope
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

/// The servers without those that declare a secret under a name in `taken`, the variables the agent already has from its
/// provider's settings: the secret would replace the provider's value, or the server would get that value. The names of
/// those servers and of the variables come second.
pub fn split_taken(servers: Vec<ResolvedMcpServer>, taken: &[String]) -> (Vec<ResolvedMcpServer>, Vec<(String, String)>) {
    let (mut kept, mut left_out) = (Vec::new(), Vec::new());
    for server in servers {
        match server.def.secret_env.iter().find(|name| taken.iter().any(|t| t.eq_ignore_ascii_case(name))).cloned() {
            Some(name) => left_out.push((server.def.name, name)),
            None => kept.push(server),
        }
    }
    (kept, left_out)
}

/// The servers Codex can start, and the names of the others ([`ResolvedMcpServer::fits_codex`]).
pub fn split_for_codex(servers: Vec<ResolvedMcpServer>) -> (Vec<ResolvedMcpServer>, Vec<String>) {
    let (kept, left_out): (Vec<_>, Vec<_>) = servers.into_iter().partition(ResolvedMcpServer::fits_codex);
    (kept, left_out.into_iter().map(|s| s.def.name).collect())
}

/// The names of the MCP servers Codex finds by itself: in `config.toml` of its home and in `.codex/config.toml` of `cwd` and
/// of every folder above it (Codex stops at the root of the repository; a name too many does no harm).
pub fn codex_config_names(codex_home: &Path, cwd: &Path) -> HashSet<String> {
    let files = cwd.ancestors().map(|dir| dir.join(".codex")).chain([codex_home.to_path_buf()]);
    let tables = files.filter_map(|dir| {
        let text = std::fs::read_to_string(dir.join("config.toml")).ok()?;
        text.trim_start_matches('\u{feff}').parse::<toml::Table>().ok()
    });
    tables
        .filter_map(|config| Some(config.get("mcp_servers")?.as_table()?.keys().cloned().collect::<Vec<_>>()))
        .flatten()
        .collect()
}

/// The servers under names that are not in `taken` ([`codex_config_names`]). Codex merges its overrides into the table of the
/// same name: with another transport there it does not start at all, with the same one it mixes the two definitions.
pub fn with_free_codex_names(mut servers: Vec<ResolvedMcpServer>, taken: &HashSet<String>) -> Vec<ResolvedMcpServer> {
    let mut used: HashSet<String> = servers.iter().map(|s| s.def.name.clone()).chain(taken.iter().cloned()).collect();
    for server in servers.iter_mut().filter(|s| taken.contains(&s.def.name)) {
        let base = format!("{}-unimux", server.def.name);
        let numbered = (2..).map(|n| format!("{base}-{n}"));
        let free = std::iter::once(base.clone()).chain(numbered).find(|name| !used.contains(name));
        server.def.name = free.unwrap_or(base);
        used.insert(server.def.name.clone());
    }
    servers
}

/// [`with_free_codex_names`] for a Codex that starts in `cwd` with `env` on top of unimux's own environment.
pub fn beside_codex_config(servers: Vec<ResolvedMcpServer>, env: &[(String, String)], cwd: &Path) -> Vec<ResolvedMcpServer> {
    if servers.is_empty() {
        return servers;
    }
    let home = env.iter().rfind(|(name, value)| name.eq_ignore_ascii_case("CODEX_HOME") && !value.is_empty());
    let home = home.map_or_else(unimux_core::home::codex_dir, |(_, value)| value.into());
    with_free_codex_names(servers, &codex_config_names(&home, cwd))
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
                s.def.env.iter().map(|p| (p.name.clone(), s.claude_text(&p.value, false).into())).collect();
            env.extend(s.def.secret_env.iter().map(|name| (name.clone(), reference(name))));
            let args: Vec<String> = s.def.args.iter().map(|a| s.claude_text(a, true)).collect();
            json!({ "type": "stdio", "command": s.claude_text(s.command(), true), "args": args, "env": env })
        }
        McpTransport::Http => {
            let headers: Map<String, Value> = (s.def.headers_from_env.iter())
                .filter_map(|h| {
                    // A plain variable is not in the agent's environment: its value stands here.
                    let value = match s.is_secret(&h.env) {
                        true => reference(&h.env),
                        false => s.claude_text(value_in(&s.def.env, &h.env)?, false).into(),
                    };
                    Some((h.header.clone(), value))
                })
                .collect();
            json!({ "type": "http", "url": s.claude_text(s.url(), true), "headers": headers })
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
/// `enabled`. A header with a secret in it is a variable of its own ([`codex_env`]). A server Codex cannot start is left out.
pub fn codex_config(servers: &[ResolvedMcpServer]) -> Vec<(String, Value)> {
    let mut out = Vec::new();
    for s in servers.iter().filter(|s| s.fits_codex()) {
        let text = |text: &str, plain: bool| Value::String(s.codex_text(text, plain).unwrap_or_default());
        let mut put = |key: &str, value: Value| {
            let empty = value.as_array().is_some_and(Vec::is_empty) || value.as_object().is_some_and(Map::is_empty);
            if !empty {
                out.push((format!("mcp_servers.{}.{key}", s.def.name), value));
            }
        };
        match s.def.transport {
            McpTransport::Stdio => {
                put("command", text(s.command(), true));
                put("args", s.def.args.iter().map(|a| text(a, true)).collect::<Vec<_>>().into());
                let plain = s.def.env.iter().filter(|p| !s.is_secret(&p.name));
                put("env", plain.map(|p| (p.name.clone(), text(&p.value, false))).collect::<Map<_, _>>().into());
                put("env_vars", s.def.secret_env.clone().into());
            }
            McpTransport::Http => {
                put("url", text(s.url(), true));
                let (mut literal, mut named) = (Map::new(), Map::new());
                for h in &s.def.headers_from_env {
                    if s.is_secret(&h.env) {
                        named.insert(h.header.clone(), h.env.as_str().into());
                    } else if let Some(value) = value_in(&s.def.env, &h.env) {
                        match s.codex_text(value, false) {
                            Some(value) => literal.insert(h.header.clone(), value.into()),
                            None => named.insert(h.header.clone(), header_variable(&s.def.name, &h.header).into()),
                        };
                    }
                }
                put("http_headers", literal.into());
                put("env_http_headers", named.into());
            }
        }
        put("enabled", true.into());
    }
    out
}

/// The variable Codex reads the header of a server from when only a part of its value is a secret. No other pair of names
/// gives the same one, no definition may set it (`MC_`), and for its `TOKEN` Codex keeps it from the commands it runs.
fn header_variable(server: &str, header: &str) -> String {
    let part = |text: &str| text.replace('_', "_U").replace('-', "_D").to_ascii_uppercase();
    format!("MC_MCP_TOKEN_{}_H_{}", part(server), part(header))
}

/// [`process_env`] for Codex: also the headers with a secret in them, ready to send.
pub fn codex_env(servers: &[ResolvedMcpServer]) -> Vec<(String, String)> {
    let mut env = process_env(servers);
    for s in servers.iter().filter(|s| s.def.transport == McpTransport::Http && s.fits_codex()) {
        for h in s.def.headers_from_env.iter().filter(|h| !s.is_secret(&h.env)) {
            if let Some(value) = value_in(&s.def.env, &h.env).filter(|v| s.codex_text(v, false).is_none()) {
                env.push((header_variable(&s.def.name, &h.header), s.filled_text(value, false)));
            }
        }
    }
    env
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
    let filled = s.filled();
    match s.def.transport {
        McpTransport::Stdio => {
            let env: Vec<Value> = filled.env.iter().map(|p| pair(&p.name, &p.value)).collect();
            json!({ "name": s.def.name, "command": filled.command, "args": filled.args, "env": env })
        }
        McpTransport::Http => {
            let headers: Vec<Value> = filled.headers.iter().map(|(name, value)| pair(name, value)).collect();
            json!({ "type": "http", "name": s.def.name, "url": filled.url, "headers": headers })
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

    /// `command` with a secret, a plain variable and a home folder in its texts.
    fn with_references() -> ResolvedMcpServer {
        let mut s = resolved_stdio("ref", &[("TOKEN", "s3cr3t")], &[("PORT", "80"), ("DB", "pg://u:${TOKEN}@h/db")]);
        s.def.args = vec!["--key=${TOKEN}".into(), "${PORT:-1}".into(), "${UNIMUX_NOT_SET:-d}".into(), "${a b} $X ${".into()];
        s
    }

    /// `Authorization: Bearer <secret>` as the import writes it.
    fn with_bearer() -> ResolvedMcpServer {
        let mut s = resolved_http("my-api", "https://x.example/mcp", &[], "");
        s.def.env = pairs(&[("API_AUTHORIZATION", "Bearer ${TOKEN}")]);
        s.def.secret_env = vec!["TOKEN".into()];
        s.def.headers_from_env = vec![HeaderFromEnv { header: "Authorization".into(), env: "API_AUTHORIZATION".into() }];
        s.secret_values = pairs(&[("TOKEN", "s3cr3t")]);
        s
    }

    #[test]
    fn references_are_filled_in_where_the_agent_does_not_do_it() {
        let mut s = with_references();
        let acp = acp_servers(&[s.clone(), with_bearer()]);
        assert_eq!(acp[0]["args"], json!(["--key=s3cr3t", "80", "d", "${a b} $X ${"]));
        assert_eq!(acp[0]["env"][1], json!({ "name": "DB", "value": "pg://u:s3cr3t@h/db" }));
        assert_eq!(acp[1]["headers"], json!([{ "name": "Authorization", "value": "Bearer s3cr3t" }]));

        // Claude's file names the secret, and has the plain variables Claude itself does not have.
        let claude = claude_entries(&[s.clone(), with_bearer()]);
        assert_eq!(claude["ref"]["args"], json!(["--key=${TOKEN}", "80", "${UNIMUX_NOT_SET:-d}", "${a b} $X ${"]));
        assert_eq!(claude["ref"]["env"]["DB"], "pg://u:${TOKEN}@h/db");
        assert_eq!(claude["my-api"]["headers"], json!({ "Authorization": "Bearer ${TOKEN}" }));
        assert!(!Value::from(claude).to_string().contains("s3cr3t"));

        // Nobody typed the secret: an empty text, not the reference.
        s.secret_values.clear();
        assert_eq!(claude_entries(std::slice::from_ref(&s))["ref"]["args"][0], "--key=${TOKEN:-}");
        assert_eq!(s.filled().args[0], "--key=");
    }

    #[test]
    fn codex_gets_a_header_with_a_secret_as_a_variable_and_no_server_with_one_in_its_arguments() {
        let api = with_bearer();
        let variable = "MC_MCP_TOKEN_MY_DAPI_H_AUTHORIZATION";
        let servers = [with_references(), api.clone()];
        let config = codex_config(&servers);
        assert!(!config.iter().any(|(key, _)| key.starts_with("mcp_servers.ref.")), "{config:?}");
        let header = ("mcp_servers.my-api.env_http_headers".to_string(), json!({ "Authorization": variable }));
        assert!(config.contains(&header), "{config:?}");
        assert!(!format!("{config:?}").contains("s3cr3t"));
        assert_eq!(codex_env(&servers[1..]).last().unwrap(), &(variable.to_string(), "Bearer s3cr3t".to_string()));
        assert_ne!(header_variable("a-b", "X"), header_variable("a_b", "X"));

        let (kept, left_out) = split_for_codex(servers.to_vec());
        assert_eq!((kept, left_out), (vec![api], vec!["ref".to_string()]));
        // A plain variable is no secret.
        let mut plain = resolved_stdio("plain", &[], &[("PORT", "80")]);
        plain.def.args = vec!["--port=${PORT}".into()];
        assert_eq!(codex_config(&[plain])[1].1, json!(["--port=80"]));
    }

    #[test]
    fn codex_gets_no_server_with_a_variable_of_the_environment_in_its_arguments() {
        // Cargo sets CARGO_PKG_NAME.
        for (arg, expected) in [
            ("${CARGO_PKG_NAME}/x", None),
            ("${CARGO_PKG_NAME:-d}", None),
            ("${UNIMUX_NOT_SET}", None),
            ("${UNIMUX_NOT_SET:-80}", Some("80")),
        ] {
            let mut s = resolved_stdio("one", &[], &[]);
            s.def.args = vec![arg.into()];
            let args = codex_config(std::slice::from_ref(&s)).into_iter().find(|(key, _)| key.ends_with(".args"));
            assert_eq!(args.map(|(_, args)| args), expected.map(|a| json!([a])), "{arg}");
            assert_eq!(split_for_codex(vec![s]).1.len(), usize::from(expected.is_none()), "{arg}");
        }
        // Codex reads a header from a variable of its own.
        let mut api = with_bearer();
        api.def.env = pairs(&[("API_AUTHORIZATION", "Bearer ${CARGO_PKG_NAME}")]);
        let sent = format!("Bearer {}", env!("CARGO_PKG_NAME"));
        assert_eq!(codex_env(&[api]).last().unwrap().1, sent);
    }

    #[test]
    fn a_server_with_a_secret_under_a_taken_name_is_left_out() {
        let servers = vec![resolved_stdio("one", &[("Gateway_Key", "1")], &[]), resolved_stdio("two", &[("OTHER", "2")], &[])];
        let (kept, left_out) = split_taken(servers, &["PATH".into(), "GATEWAY_KEY".into()]);
        assert_eq!(kept.iter().map(|s| s.def.name.as_str()).collect::<Vec<_>>(), ["two"]);
        assert_eq!(left_out, [("one".to_string(), "Gateway_Key".to_string())]);
    }

    #[test]
    fn codex_gets_no_server_under_a_name_of_its_own_config() {
        let dir = tempfile::tempdir().unwrap();
        let (home, cwd) = (dir.path().join("codex"), dir.path().join("repo").join("sub"));
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(&cwd).unwrap();
        std::fs::create_dir_all(dir.path().join("repo/.codex")).unwrap();
        std::fs::write(home.join("config.toml"), "\u{feff}[mcp_servers.github]\ncommand = \"npx\"\nargs = [\"--a\"]\n").unwrap();
        std::fs::write(dir.path().join("repo/.codex/config.toml"), "mcp_servers.docs.url = \"https://x.example\"\n").unwrap();
        let taken = codex_config_names(&home, &cwd);
        assert!(taken.contains("github") && taken.contains("docs"), "{taken:?}");

        let servers = vec![
            resolved_http("github", "https://x.example/mcp", &[("Authorization", "TOKEN")], "s3cr3t"),
            resolved_stdio("github-unimux", &[], &[]),
            resolved_stdio("docs", &[], &[]),
            resolved_stdio("free", &[], &[]),
        ];
        let servers = with_free_codex_names(servers, &taken);
        let names: Vec<&str> = servers.iter().map(|s| s.def.name.as_str()).collect();
        assert_eq!(names, ["github-unimux-2", "github-unimux", "docs-unimux", "free"]);
        let overrides = codex_overrides(&servers);
        let clash = |o: &&String| o.starts_with("mcp_servers.github.") || o.starts_with("mcp_servers.docs.");
        assert_eq!(overrides.iter().find(clash), None);
        // Without a config of its own nothing changes.
        assert!(with_free_codex_names(servers.clone(), &HashSet::new()) == servers);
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
        // The names of a project's file reach no server outside its scope.
        let file = McpScopeQuery { named: &named, named_in_scope: true, ..here };
        assert_eq!(names(McpScopeQuery { project_id: Some("p2"), ..file }), ["all"]);
        assert!(names(McpScopeQuery { project_id: Some("p2"), strict: true, ..file }).is_empty());
        assert_eq!(names(McpScopeQuery { strict: true, ..file }), ["scoped"]);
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
