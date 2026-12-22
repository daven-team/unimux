//! Reads the MCP servers the user already has in Claude Code, in a project or in Codex. Only names, commands and addresses are
//! taken: the values of variables and headers are dropped and the user is asked for them again. The files are only read.

use std::collections::HashSet;
use std::io;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use serde_json::{Map, Value, json};
use unimux_agents::launch::user_mcp::{self, HeaderFromEnv, McpServerDef, McpTransport};
use unimux_core::{home, js_json};
use unimux_state::normalize::mcp_servers::normalize_mcp_servers;

use crate::vault::is_secret_name;

/// The longest name of a server and of a variable.
const MAX_NAME: usize = 64;
const MAX_ENV_NAME: usize = 128;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ImportSource {
    /// The user's servers in the `.claude.json` of the main account.
    ClaudeUser,
    /// `.mcp.json` of a project.
    Project,
    /// Codex's `config.toml`.
    Codex,
}

/// The file of `source`; None for a project source without a project.
pub fn source_file(source: ImportSource, project_root: Option<&Path>) -> Option<PathBuf> {
    match source {
        ImportSource::ClaudeUser => {
            let config_dir = std::env::var("CLAUDE_CONFIG_DIR").ok();
            Some(unimux_accounts::identity::claude_json_path(config_dir.as_deref(), &home::home_dir()))
        }
        ImportSource::Project => Some(project_root?.join(".mcp.json")),
        ImportSource::Codex => Some(home::codex_dir().join("config.toml")),
    }
}

/// The servers of `file`; none when it does not exist or is not what `source` says.
pub fn read_servers(source: ImportSource, file: &Path) -> io::Result<Vec<McpServerDef>> {
    let bytes = match std::fs::read(file) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        read => read?,
    };
    let text = String::from_utf8_lossy(&bytes);
    Ok(match source {
        ImportSource::ClaudeUser => import_claude_json(&text),
        ImportSource::Project => import_mcp_json(&text),
        ImportSource::Codex => import_codex_toml(&text),
    })
}

/// The `mcpServers` at the top of Claude Code's `.claude.json`.
pub fn import_claude_json(text: &str) -> Vec<McpServerDef> {
    let config = js_json::parse(without_bom(text)).unwrap_or_default();
    servers(&config["mcpServers"], claude_server)
}

/// A project's `.mcp.json`.
pub fn import_mcp_json(text: &str) -> Vec<McpServerDef> {
    import_claude_json(text)
}

/// The `[mcp_servers.<name>]` tables of Codex's `config.toml`.
pub fn import_codex_toml(text: &str) -> Vec<McpServerDef> {
    let config: Value = toml::from_str(without_bom(text)).unwrap_or_default();
    servers(&config["mcp_servers"], codex_server)
}

fn without_bom(text: &str) -> &str {
    text.strip_prefix('\u{feff}').unwrap_or(text)
}

/// The entries `read` understands as definitions the settings take: turned off, for every session, with new ids.
fn servers(entries: &Value, read: fn(&mut Draft, &Map<String, Value>)) -> Vec<McpServerDef> {
    let entries = entries.as_object().into_iter().flatten();
    let defs = entries.filter(|(name, _)| !name.eq_ignore_ascii_case("unimux")).filter_map(|(name, entry)| {
        let mut draft = Draft::new(name, entry.as_object()?)?;
        read(&mut draft, entry.as_object()?);
        Some(draft.def)
    });
    // The rules of the settings (reserved variables, lengths), so the preview shows what would be saved.
    let kept = normalize_mcp_servers(Some(&json!(with_free_names(defs.collect(), &[]))));
    user_mcp::servers_of(&json!({ "settings": { "mcpServers": kept } }))
}

/// The definitions with `-2`, `-3` and so on after a name that is in `taken` or that an earlier one has (in any case).
pub fn with_free_names(defs: Vec<McpServerDef>, taken: &[String]) -> Vec<McpServerDef> {
    let mut taken: HashSet<String> = taken.iter().map(|n| n.to_ascii_lowercase()).collect();
    let free = |mut def: McpServerDef| {
        let base: String = def.name.chars().take(MAX_NAME - 4).collect();
        let mut number = 2;
        while !taken.insert(def.name.to_ascii_lowercase()) {
            def.name = format!("{base}-{number}");
            number += 1;
        }
        def
    };
    defs.into_iter().map(free).collect()
}

fn claude_server(draft: &mut Draft, entry: &Map<String, Value>) {
    draft.env(entry.get("env"));
    draft.headers(entry.get("headers"));
}

fn codex_server(draft: &mut Draft, entry: &Map<String, Value>) {
    draft.env(entry.get("env"));
    // Names, or `{ name, source }`.
    for var in entry.get("env_vars").and_then(Value::as_array).into_iter().flatten() {
        draft.secret(var.as_str().or_else(|| var["name"].as_str()).unwrap_or_default());
    }
    if let Some(var) = entry.get("bearer_token_env_var").and_then(Value::as_str) {
        draft.header("Authorization", var);
    }
    draft.headers(entry.get("http_headers"));
    for (header, var) in entry.get("env_http_headers").and_then(Value::as_object).into_iter().flatten() {
        draft.header(header, var.as_str().unwrap_or_default());
    }
}

/// A definition that takes names only.
struct Draft {
    def: McpServerDef,
    /// The name in the source.
    name: String,
}

impl Draft {
    /// The target of the entry. None for a transport unimux does not have (`sse`, `ws`) or an entry without a target.
    fn new(name: &str, entry: &Map<String, Value>) -> Option<Draft> {
        let text = |key: &str| entry.get(key).and_then(Value::as_str).filter(|t| !t.trim().is_empty()).map(String::from);
        let (command, url) = (text("command"), text("url"));
        let transport = match text("type").as_deref() {
            None if command.is_some() => McpTransport::Stdio,
            Some("stdio") => McpTransport::Stdio,
            None | Some("http" | "streamable-http") => McpTransport::Http,
            Some(_) => return None,
        };
        let mut def = McpServerDef { id: uuid::Uuid::new_v4().to_string(), transport, ..McpServerDef::default() };
        // What the settings allow in a name.
        let fits = |c: char| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '-' };
        def.name = name.chars().map(fits).take(MAX_NAME).collect();
        match transport {
            McpTransport::Stdio => {
                def.command = Some(command?);
                let args = entry.get("args").and_then(Value::as_array).into_iter().flatten();
                def.args = args.filter_map(Value::as_str).map(String::from).collect();
            }
            McpTransport::Http => def.url = Some(without_login(url?)),
        }
        Some(Draft { def, name: name.to_string() })
    }

    /// Adds a variable the user is asked for.
    fn secret(&mut self, name: &str) {
        if is_secret_name(name) && !self.def.secret_env.iter().any(|n| n == name) {
            self.def.secret_env.push(name.to_string());
        }
    }

    /// The variables of `env` and those its values, the command and the address refer to.
    fn env(&mut self, env: Option<&Value>) {
        for (name, value) in env.and_then(Value::as_object).into_iter().flatten() {
            match references(value.as_str().unwrap_or_default()) {
                vars if vars.is_empty() => self.secret(name),
                vars => vars.iter().for_each(|var| self.secret(var)),
            }
        }
        let target = [&self.def.command, &self.def.url].into_iter().flatten().chain(&self.def.args);
        let vars: Vec<String> = target.flat_map(|text| references(text)).collect();
        vars.iter().for_each(|var| self.secret(var));
    }

    /// Headers with a value in the source: the variable the value refers to, else a new one, `<SERVER>_<HEADER>`.
    fn headers(&mut self, headers: Option<&Value>) {
        for (header, value) in headers.and_then(Value::as_object).into_iter().flatten() {
            let var = match references(value.as_str().unwrap_or_default()).as_slice() {
                [var] => var.clone(),
                _ => header_env(&self.name, header),
            };
            self.header(header, &var);
        }
    }

    /// `header` with the value of the variable `env`; the first one of a repeated header stays.
    fn header(&mut self, header: &str, env: &str) {
        if self.def.headers_from_env.iter().all(|h| !h.header.eq_ignore_ascii_case(header)) {
            self.secret(env);
            self.def.headers_from_env.push(HeaderFromEnv { header: header.to_string(), env: env.to_string() });
        }
    }
}

/// The address without the user name and password in front of its host.
fn without_login(address: String) -> String {
    match url::Url::parse(&address) {
        Ok(mut url) if !url.username().is_empty() || url.password().is_some() => {
            let _ = url.set_password(None);
            let _ = url.set_username("");
            url.into()
        }
        _ => address,
    }
}

/// `<SERVER>_<HEADER>` as the name of a variable.
fn header_env(server: &str, header: &str) -> String {
    let name = format!("{server}_{header}").to_ascii_uppercase();
    let start = if name.starts_with(|c: char| c.is_ascii_digit()) { "_" } else { "" };
    let fits = name.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '_' });
    start.chars().chain(fits).take(MAX_ENV_NAME).collect()
}

/// The names in `${NAME}` and `${NAME:-default}`.
fn references(text: &str) -> Vec<String> {
    let inside = text.split("${").skip(1).filter_map(|rest| rest.split_once('}'));
    let names = inside.map(|(inside, _)| inside.split_once(":-").map_or(inside, |(name, _)| name));
    names.filter(|name| is_secret_name(name)).map(String::from).collect()
}

#[cfg(test)]
#[path = "import_tests.rs"]
mod tests;
