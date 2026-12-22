//! Reads the MCP servers the user already has in Claude Code, in a project or in Codex. Only names, commands and addresses are
//! taken: the values of variables and headers, and what looks like a secret in the arguments and the address
//! ([`literals`]), are dropped and the user is asked for them again. The files are only read.
//!
//! An imported server has to work as it did, or to say what it lost: a value that names a variable inside a longer text
//! (`Bearer ${TOKEN}`) becomes a plain variable with that text, a variable the agent itself reads (`OPENAI_API_KEY`) gets its
//! value from a secret of another name, and the rest is a [`Note`].

use std::collections::HashSet;
use std::io;
use std::ops::{Deref, DerefMut};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use unimux_agents::launch::user_mcp::{self, EnvPair, HeaderFromEnv, McpServerDef, McpTransport, ResolvedMcpServer};
use unimux_core::{home, js_json};
use unimux_state::normalize::mcp_servers::{is_env_name, is_secret_env_name, normalize_mcp_servers};

use super::literals;

/// The longest name of a server and of a variable.
const MAX_NAME: usize = 64;
const MAX_ENV_NAME: usize = 128;

// The notes: Polish message keys.
const LOST: &str = "Nie przeniesiono: {names}. Serwer może działać inaczej niż w źródle.";
const DEFAULTS: &str = "Nie skopiowano wartości domyślnych zmiennych: {names}. Wpisz je, jeśli serwer ich potrzebuje.";
const WHOLE: &str = "Wartość {names} wpisz w całości, tak jak w źródle, np. razem ze słowem Bearer.";
const LOGIN: &str = "Z adresu usunięto nazwę użytkownika i hasło.";
const NOT_IN_CODEX: &str = "Codex pominie ten serwer: sekret albo zmienna systemu jest w poleceniu, argumentach, adresie lub wewnątrz zmiennej środowiskowej.";
const NOT_SUPPORTED: &str = "Tego serwera nie można przenieść: unimux obsługuje serwery stdio oraz HTTP z pełnym adresem.";
/// Also what the form says about the name.
const RESERVED: &str = "Nazwa unimux jest zarezerwowana";

/// The fields the import reads, or that say whether the server is on in the source.
const CLAUDE_FIELDS: [&str; 8] = ["type", "command", "args", "url", "env", "headers", "enabled", "disabled"];
const CODEX_FIELDS: [&str; 10] =
    ["type", "command", "args", "url", "env", "env_vars", "bearer_token_env_var", "http_headers", "env_http_headers", "enabled"];

/// What the user has to know about an imported server (`McpImportNote` of `src/shared/mcpServers.ts`). Names only.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Note {
    pub key: &'static str,
    #[serde(skip_serializing_if = "Map::is_empty")]
    pub params: Map<String, Value>,
}

impl Note {
    fn new(key: &'static str) -> Note {
        Note { key, params: Map::new() }
    }

    /// None without names.
    fn of(key: &'static str, names: &[String]) -> Option<Note> {
        let params = Map::from_iter([("names".to_string(), Value::from(names.join(", ")))]);
        (!names.is_empty()).then_some(Note { key, params })
    }
}

/// A definition the settings take, turned off, for every session, with a new id.
#[derive(Debug, Clone, Serialize)]
pub struct ImportedServer {
    #[serde(flatten)]
    def: McpServerDef,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub notes: Vec<Note>,
}

impl Deref for ImportedServer {
    type Target = McpServerDef;

    fn deref(&self) -> &McpServerDef {
        &self.def
    }
}

impl DerefMut for ImportedServer {
    fn deref_mut(&mut self) -> &mut McpServerDef {
        &mut self.def
    }
}

/// What a source has.
#[derive(Debug, Default)]
pub struct Imported {
    pub servers: Vec<ImportedServer>,
    /// The names of those unimux cannot have, and why.
    pub skipped: Vec<(String, Note)>,
}

impl Imported {
    /// The answer of `mcpServers:import`: the servers, then the skipped ones without a command or an address.
    pub fn to_json(&self) -> Value {
        let skipped = self.skipped.iter().map(|(name, note)| {
            let id = uuid::Uuid::new_v4().to_string();
            json!({ "id": id, "name": name, "transport": "http", "enabled": false, "scope": {}, "skipped": true, "notes": [note] })
        });
        self.servers.iter().map(|s| json!(s)).chain(skipped).collect()
    }
}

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
pub fn read_servers(source: ImportSource, file: &Path) -> io::Result<Imported> {
    let bytes = match std::fs::read(file) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Imported::default()),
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
pub fn import_claude_json(text: &str) -> Imported {
    let config = js_json::parse(without_bom(text)).unwrap_or_default();
    servers(&config["mcpServers"], &CLAUDE_FIELDS, claude_server)
}

/// A project's `.mcp.json`.
pub fn import_mcp_json(text: &str) -> Imported {
    import_claude_json(text)
}

/// The `[mcp_servers.<name>]` tables of Codex's `config.toml`.
pub fn import_codex_toml(text: &str) -> Imported {
    let config: Value = toml::from_str(without_bom(text)).unwrap_or_default();
    servers(&config["mcp_servers"], &CODEX_FIELDS, codex_server)
}

fn without_bom(text: &str) -> &str {
    text.strip_prefix('\u{feff}').unwrap_or(text)
}

/// The entries as definitions; `read` takes the variables and headers, `fields` are all it knows.
fn servers(entries: &Value, fields: &[&str], read: fn(&mut Draft, &Map<String, Value>)) -> Imported {
    let mut out = Imported::default();
    for (name, entry) in entries.as_object().into_iter().flatten() {
        if name.eq_ignore_ascii_case("unimux") {
            out.skipped.push((name.clone(), Note::new(RESERVED)));
            continue;
        }
        let server = entry.as_object().and_then(|entry| {
            let mut draft = Draft::new(name, entry)?;
            read(&mut draft, entry);
            draft.lost.extend(entry.keys().filter(|k| !fields.contains(&k.as_str())).cloned());
            draft.finish()
        });
        match server {
            Some(server) => out.servers.push(server),
            None => out.skipped.push((name.clone(), Note::new(NOT_SUPPORTED))),
        }
    }
    out.servers = with_free_names(out.servers, &[]);
    out
}

/// The servers with `-2`, `-3` and so on after a name that is in `taken` or that an earlier one has (in any case).
pub fn with_free_names(servers: Vec<ImportedServer>, taken: &[String]) -> Vec<ImportedServer> {
    let mut taken: HashSet<String> = taken.iter().map(|n| n.to_ascii_lowercase()).collect();
    let free = |mut server: ImportedServer| {
        let base: String = server.name.chars().take(MAX_NAME - 4).collect();
        let mut number = 2;
        while !taken.insert(server.name.to_ascii_lowercase()) {
            server.name = format!("{base}-{number}");
            number += 1;
        }
        server
    };
    servers.into_iter().map(free).collect()
}

fn claude_server(draft: &mut Draft, entry: &Map<String, Value>) {
    draft.env(entry.get("env"));
    draft.target();
    draft.headers(entry.get("headers"));
}

fn codex_server(draft: &mut Draft, entry: &Map<String, Value>) {
    draft.env(entry.get("env"));
    // Names, or `{ name, source }`.
    for var in entry.get("env_vars").and_then(Value::as_array).into_iter().flatten() {
        let name = var.as_str().or_else(|| var["name"].as_str()).unwrap_or_default();
        // The others reach the server anyway (PATH, HOME) or are no names.
        if is_env_name(name) {
            draft.ask_variable(name);
        }
    }
    draft.target();
    if let Some(var) = entry.get("bearer_token_env_var").and_then(Value::as_str) {
        draft.header("Authorization", &format!("Bearer ${{{var}}}"));
    }
    draft.headers(entry.get("http_headers"));
    for (header, var) in entry.get("env_http_headers").and_then(Value::as_object).into_iter().flatten() {
        draft.header(header, &format!("${{{}}}", var.as_str().unwrap_or_default()));
    }
}

/// A definition that takes names only.
struct Draft {
    def: McpServerDef,
    /// The name in the source.
    name: String,
    lost: Vec<String>,
    /// Variables whose default value stayed behind.
    defaults: Vec<String>,
    /// Secrets that are more than the secret itself.
    whole: Vec<String>,
    has_login: bool,
}

impl Draft {
    /// The target of the entry as it is. None for a transport unimux does not have (`sse`, `ws`) or an entry without a target.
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
        let (mut lost, mut has_login) = (Vec::new(), false);
        match transport {
            McpTransport::Stdio => {
                def.command = Some(command?);
                let args = entry.get("args").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
                def.args = args.iter().filter_map(Value::as_str).map(String::from).collect();
                if def.args.len() < args.len() {
                    lost.push("args".into());
                }
            }
            McpTransport::Http => {
                let url = url?;
                let address = without_login(&url);
                has_login = address != url;
                def.url = Some(address);
            }
        }
        Some(Draft { def, name: name.to_string(), lost, defaults: Vec::new(), whole: Vec::new(), has_login })
    }

    /// The definition by the rules of the settings (reserved variables, lengths), so the preview shows what would be saved,
    /// and what the user has to know about it. None when the settings do not take it.
    fn finish(mut self) -> Option<ImportedServer> {
        let kept = normalize_mcp_servers(Some(&json!([self.def])))?;
        let def = user_mcp::servers_of(&json!({ "settings": { "mcpServers": kept } })).pop()?;
        if def.args.len() < self.def.args.len() {
            self.lost.push("args".into());
        }
        let headers = self.def.headers_from_env.iter().filter(|h| !def.headers_from_env.contains(h)).map(|h| h.header.clone());
        let env = self.def.env.iter().filter(|p| !def.env.contains(p)).map(|p| p.name.clone());
        self.lost.extend(headers.chain(env));
        self.lost.dedup();
        let in_codex = ResolvedMcpServer { def: def.clone(), secret_values: Vec::new() }.fits_codex();
        let notes = [
            Note::of(LOST, &self.lost),
            Note::of(WHOLE, &self.whole),
            Note::of(DEFAULTS, &self.defaults),
            self.has_login.then(|| Note::new(LOGIN)),
            (!in_codex).then(|| Note::new(NOT_IN_CODEX)),
        ];
        Some(ImportedServer { def, notes: notes.into_iter().flatten().collect() })
    }

    /// Adds a secret the user is asked for.
    fn secret(&mut self, name: &str) {
        if !self.def.secret_env.iter().any(|n| n == name) {
            self.def.secret_env.push(name.to_string());
        }
    }

    /// The secret that stands for the variable `name` of the source: one the agent itself reads gets another name.
    fn secret_for(&mut self, name: &str) -> String {
        let secret = if is_secret_env_name(name) { name.to_string() } else { variable(&self.name, name) };
        self.secret(&secret);
        secret
    }

    /// A new variable for `what` of this server.
    fn free_variable(&self, what: &str) -> String {
        let base = variable(&self.name, what);
        let is_taken = |name: &str| self.def.secret_env.iter().chain(self.def.env.iter().map(|p| &p.name)).any(|n| n == name);
        let numbered = (2..).map(|n| format!("{}_{n}", &base[..base.len().min(MAX_ENV_NAME - 4)]));
        std::iter::once(base.clone()).chain(numbered).find(|name| !is_taken(name)).unwrap_or(base)
    }

    /// Asks for the value of the variable `name` of the server.
    fn ask_variable(&mut self, name: &str) {
        let secret = self.secret_for(name);
        if secret != name && self.def.env.iter().all(|p| p.name != name) {
            self.def.env.push(EnvPair { name: name.to_string(), value: format!("${{{secret}}}") });
        }
    }

    /// `text` with the secrets it refers to under their names here, and without default values.
    fn with_secrets(&mut self, text: &str) -> String {
        user_mcp::replace_references(text, |name, default| {
            // `${HOME}` and the like stay: nobody types those.
            let secret = is_env_name(name).then(|| self.secret_for(name))?;
            if default.is_some_and(|d| !d.is_empty()) && !self.defaults.contains(&secret) {
                self.defaults.push(secret.clone());
            }
            Some(format!("${{{secret}}}"))
        })
    }

    fn env(&mut self, env: Option<&Value>) {
        for (name, value) in env.and_then(Value::as_object).into_iter().flatten() {
            let text = value.as_str().unwrap_or_default();
            if !is_env_name(name) {
                self.lost.push(name.clone());
            } else if !has_reference(text) {
                self.ask_variable(name);
            } else if !literals::is_plain_around_references(name, text) || (refers_to(text, name) && !is_reference(text)) {
                self.ask_variable(name);
                self.whole.push(name.clone());
            } else {
                let value = self.with_secrets(text);
                // `"TOKEN": "${TOKEN}"` is the secret itself.
                if value != format!("${{{name}}}") {
                    self.def.env.push(EnvPair { name: name.clone(), value });
                }
            }
        }
    }

    /// The command, the arguments and the address, without the secrets written out in them.
    fn target(&mut self) {
        let args = std::mem::take(&mut self.def.args);
        let line: Vec<&str> = self.def.command.iter().chain(&args).map(String::as_str).collect();
        let packages = literals::packages(&line);
        let packages = &packages[line.len() - args.len()..];
        if let Some(command) = self.def.command.take() {
            self.def.command = Some(self.without_literals(&command, None));
        }
        if let Some(url) = self.def.url.take() {
            self.def.url = Some(self.without_literals(&url, None));
        }
        let hidden = args.iter().enumerate().map(|(i, arg)| {
            let previous = i.checked_sub(1).filter(|_| !packages[i]).map(|i| args[i].as_str());
            self.without_literals(arg, previous)
        });
        self.def.args = hidden.collect();
    }

    fn without_literals(&mut self, text: &str, previous: Option<&str>) -> String {
        let text = self.with_secrets(text);
        literals::hide(&text, previous, |what| {
            let name = self.free_variable(what);
            self.secret(&name);
            format!("${{{name}}}")
        })
    }

    fn headers(&mut self, headers: Option<&Value>) {
        for (header, value) in headers.and_then(Value::as_object).into_iter().flatten() {
            self.header(header, value.as_str().unwrap_or_default());
        }
    }

    /// `header` with a value from the source: the variable it is, a new variable `<SERVER>_<HEADER>` with the text around
    /// one, or a new secret of that name. The first one of a repeated header stays.
    fn header(&mut self, header: &str, text: &str) {
        if self.def.headers_from_env.iter().any(|h| h.header.eq_ignore_ascii_case(header)) {
            return;
        }
        let env = if has_reference(text) && literals::is_plain_around_references(header, text) {
            let value = self.with_secrets(text.trim());
            match value.strip_prefix("${").and_then(|v| v.strip_suffix('}')).filter(|_| is_reference(&value)) {
                Some(name) => name.to_string(),
                None => {
                    let name = self.free_variable(header);
                    self.def.env.push(EnvPair { name: name.clone(), value });
                    name
                }
            }
        } else {
            let name = self.free_variable(header);
            self.secret(&name);
            if has_reference(text) || literals::scheme_len(text) > 0 {
                self.whole.push(name.clone());
            }
            name
        };
        self.def.headers_from_env.push(HeaderFromEnv { header: header.to_string(), env });
    }
}

/// The address without the user name and password in front of its host.
fn without_login(address: &str) -> String {
    let Some((scheme, rest)) = address.split_once("://") else { return address.to_string() };
    let host = &rest[..rest.find(['/', '?', '#']).unwrap_or(rest.len())];
    match host.rfind('@') {
        Some(at) => format!("{scheme}://{}", &rest[at + 1..]),
        None => address.to_string(),
    }
}

/// `<SERVER>_<WHAT>` as the name of a secret; `MCP_` in front of one the agent itself reads (a server called `openai`).
fn variable(server: &str, what: &str) -> String {
    let name = format!("{server}_{what}").to_ascii_uppercase();
    let name: String = name.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '_' }).take(MAX_ENV_NAME - 4).collect();
    if name.starts_with(|c: char| c.is_ascii_digit()) {
        format!("_{name}")
    } else if is_secret_env_name(&name) {
        name
    } else {
        format!("MCP_{name}")
    }
}

/// The variables `text` refers to.
fn references(text: &str) -> Vec<String> {
    let mut names = Vec::new();
    user_mcp::replace_references(text, |name, _| {
        names.push(name.to_string());
        None
    });
    names
}

/// Whether `text` refers to a variable the user can be asked for.
fn has_reference(text: &str) -> bool {
    references(text).iter().any(|name| is_env_name(name))
}

fn refers_to(text: &str, name: &str) -> bool {
    references(text).iter().any(|n| n == name)
}

/// Whether `text` is one reference and nothing else.
fn is_reference(text: &str) -> bool {
    references(text).len() == 1 && user_mcp::replace_references(text, |_, _| Some(String::new())).trim().is_empty()
}

#[cfg(test)]
#[path = "import_tests.rs"]
mod tests;
