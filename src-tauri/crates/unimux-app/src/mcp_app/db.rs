//! Database connections (Task 8): over the registered `db:connections:*` and `db:sqlite:create` commands through
//! [`AppBridge::core`]. The password part of a save is always "keep" (or none for a new connection), never a value; results
//! carry `hasPassword` only. `test` uses the saved password; when none is saved and the server asks for one, the question
//! goes to the app's dialog through [`AppBridge::secret`] (a `dbPassword` prompt, "remember" offered).
//!
//! `add` and `update` take the fields of the connection form typed (not as text) and check them the way the form does
//! (src/shared/db.ts `validateDbDraft`): the errors are readable, and the service's own strict check stays behind it.

use std::collections::HashSet;
use std::sync::Arc;
use std::sync::atomic::Ordering::SeqCst;
use std::time::Duration;

use serde_json::{Map, Value, json};
use unimux_db::sqlite_files::valid_db_file_path;
use unimux_mcp::apptools::registry::{CONFIRM_DB_READ_WRITE, CONFIRM_DB_SAVED_PASSWORD};
use unimux_mcp::apptools::{Gate, NO_ANSWER};
use unimux_mcp::{AppCall, ConfirmText, OpError};
use unimux_state::normalize::remote::{address_ok, normalize_address};

use super::caller::caller_of;
use super::db_query::{ask_prompt, connection, error_text, new_prompts};
use super::git::project_of;
use super::{AppBridge, not_implemented};

/// `DB_LIMITS` of src/shared/db.ts that the form checks.
const MAX_CONNECTIONS: usize = 500;
const NAME_MAX: usize = 80;
const GROUP_MAX: usize = 60;
const USER_MAX: usize = 128;
const DATABASE_MAX: usize = 64;
/// How often a test's state and questions are read.
const POLL: Duration = Duration::from_millis(100);
const CHANGED: &str = "The connection or its SSH host changed while the user was asked, so nothing was saved. Call it again: the user is then asked about it as it is now.";

/// The fields of a saved connection the IPC's connection input knows (`connectionInput` of unimux-db ipc.rs).
const INPUT_KEYS: [&str; 16] = [
    "id",
    "kind",
    "name",
    "color",
    "group",
    "host",
    "port",
    "user",
    "database",
    "dbIndex",
    "tls",
    "caPath",
    "ssh",
    "readOnly",
    "statementTimeoutMs",
    "path",
];

/// Runs one action of the group; `call.args` are already checked against the registry (unimux-mcp apptools/registry.rs).
pub async fn run(bridge: Arc<AppBridge>, call: AppCall) -> Result<Value, OpError> {
    // The registry refuses secret fields before anything else; a second look costs nothing.
    if call.args.as_object().is_some_and(|m| m.keys().any(|k| is_secret_key(k))) {
        return Err(OpError::message("Secrets cannot be passed through MCP. unimux asks the user for them."));
    }
    match call.action.as_str() {
        "list" => list(&bridge).await,
        "get" => {
            let c = connection(&bridge, s(&call.args, "connectionId"))?;
            let vault = Vault::read(&bridge).await;
            Ok(details(&c, &vault))
        }
        "add" => save(&bridge, &call, None).await,
        "update" => {
            let existing = connection(&bridge, s(&call.args, "connectionId"))?;
            save(&bridge, &call, Some(existing)).await
        }
        "remove" => {
            let c = connection(&bridge, s(&call.args, "connectionId"))?;
            let r = bridge.core("db:connections:delete", vec![json!(s(&c, "id"))]).await?;
            if r.get("ok") != Some(&Value::Bool(true)) {
                return Err(OpError::message("Database connection not found. Use databases list for the IDs."));
            }
            Ok(json!({ "removed": true, "connectionId": s(&c, "id"), "name": s(&c, "name") }))
        }
        "duplicate" => {
            let c = connection(&bridge, s(&call.args, "connectionId"))?;
            let r = bridge.core("db:connections:duplicate", vec![json!(s(&c, "id"))]).await?;
            let copy = r.get("connection").filter(|_| r.get("ok") == Some(&Value::Bool(true)));
            let Some(copy) = copy else { return Err(OpError::message("The connection could not be duplicated.")) };
            let vault = Vault::read(&bridge).await;
            Ok(summary(copy, &vault))
        }
        "test" => test(&bridge, &call).await,
        "createSqlite" => {
            let path = file_path(&bridge, &call).await?;
            let r = bridge.core("db:sqlite:create", vec![json!(path)]).await?;
            if r.get("ok") == Some(&Value::Bool(true)) {
                return Ok(json!({ "created": true, "path": r.get("path").cloned().unwrap_or(json!(path)) }));
            }
            Err(OpError::message(match s(&r, "error") {
                "exists" => "A file of that name already exists.",
                "noFolder" => "The folder of the file does not exist.",
                "invalid" => "path must be the absolute path of the new database file.",
                _ => "The file could not be created.",
            }))
        }
        _ => Err(not_implemented()),
    }
}

fn is_secret_key(k: &str) -> bool {
    let k = k.to_ascii_lowercase();
    ["password", "passphrase", "privatekey", "secret", "token"].iter().any(|x| k.contains(x)) || k == "otp"
}

fn s<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

/// Which connections have a saved password (`db:vault:info`); the passwords themselves never leave the vault.
struct Vault {
    saved: HashSet<String>,
    locked: HashSet<String>,
    /// The vault answered. When it did not, nobody knows which passwords are saved: a question about a saved password is
    /// asked anyway ([`Vault::may_hold`]).
    read: bool,
}

impl Vault {
    async fn read(bridge: &AppBridge) -> Vault {
        let info = bridge.core("db:vault:info", vec![]).await.unwrap_or(Value::Null);
        let ids = |k: &str| -> HashSet<String> {
            info.get(k).and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect()
        };
        let read = info.get("saved").is_some_and(Value::is_array);
        Vault { saved: ids("saved"), locked: ids("locked"), read }
    }

    /// The connection may have a saved password: it has one, or the vault could not be read (fail closed: ask).
    fn may_hold(&self, id: &str) -> bool {
        !self.read || self.saved.contains(id)
    }
}

/// A list item: `{connectionId, name, kind, host?, port?, user?, database?, dbIndex?, path?, group?, sshHostId?, readOnly,
/// hasPassword}`. Through a tunnel, host and port are the database's address as the SSH server sees it.
fn summary(c: &Value, vault: &Vault) -> Value {
    let id = s(c, "id");
    let mut m = Map::new();
    m.insert("connectionId".into(), json!(id));
    m.insert("name".into(), json!(s(c, "name")));
    m.insert("kind".into(), json!(s(c, "kind")));
    if s(c, "kind") == "sqlite" {
        m.insert("path".into(), json!(s(c, "path")));
    } else {
        let ssh = c.get("ssh").filter(|t| t.is_object());
        let (host, port) = match ssh {
            Some(t) => (t.get("dbHost"), t.get("dbPort")),
            None => (c.get("host"), c.get("port")),
        };
        m.insert("host".into(), host.cloned().unwrap_or(Value::Null));
        m.insert("port".into(), port.cloned().unwrap_or(Value::Null));
        if !s(c, "user").is_empty() {
            m.insert("user".into(), json!(s(c, "user")));
        }
        for k in ["database", "dbIndex"] {
            if let Some(v) = c.get(k) {
                m.insert(k.into(), v.clone());
            }
        }
        if let Some(t) = ssh {
            m.insert("sshHostId".into(), t.get("hostId").cloned().unwrap_or(Value::Null));
        }
    }
    if !s(c, "group").is_empty() {
        m.insert("group".into(), json!(s(c, "group")));
    }
    m.insert("readOnly".into(), json!(c.get("readOnly") == Some(&Value::Bool(true))));
    m.insert("hasPassword".into(), json!(vault.saved.contains(id)));
    if vault.locked.contains(id) {
        // Saved on another computer or by another user: it cannot be read here (the app asks for it).
        m.insert("passwordLocked".into(), json!(true));
    }
    Value::Object(m)
}

/// `get`: the list item plus TLS, colour, statement timeout and the server kind last seen.
fn details(c: &Value, vault: &Vault) -> Value {
    let mut out = summary(c, vault);
    for k in ["tls", "color", "statementTimeoutMs", "flavor", "caPath"] {
        if let Some(v) = c.get(k).filter(|v| !v.is_null()) {
            out[k] = v.clone();
        }
    }
    out
}

async fn list(bridge: &AppBridge) -> Result<Value, OpError> {
    let vault = Vault::read(bridge).await;
    let state = bridge.state();
    let items: Vec<Value> =
        state.get("dbConnections").and_then(Value::as_array).into_iter().flatten().map(|c| summary(c, &vault)).collect();
    Ok(json!({ "connections": items }))
}

// ── add / update ────────────────────────────────────────────────────────────

fn has_control(t: &str) -> bool {
    t.chars().any(|c| (c as u32) < 0x20 || c == '\u{7f}')
}

/// At most `max` UTF-16 units (the form's `clip`).
fn clip(t: &str, max: usize) -> String {
    let units: Vec<u16> = t.encode_utf16().take(max).collect();
    String::from_utf16_lossy(&units)
}

fn default_port(kind: &str) -> u64 {
    match kind {
        "postgres" => 5432,
        "mysql" => 3306,
        "redis" => 6379,
        _ => 0,
    }
}

/// An absolute path as given, a relative one inside the caller's project.
async fn resolve(bridge: &AppBridge, cell: &str, path: &str) -> Result<String, OpError> {
    if valid_db_file_path(path) {
        return Ok(path.to_string());
    }
    let project = caller_of(bridge, cell).await.and_then(|c| c.project_id);
    let state = bridge.state();
    let root = project.and_then(|id| project_of(&state, &id)?.get("path")?.as_str());
    let joined = root
        .filter(|r| !r.is_empty() && !path.is_empty())
        .map(|r| std::path::Path::new(r).join(path).to_string_lossy().into_owned());
    match joined.filter(|p| valid_db_file_path(p)) {
        Some(p) => Ok(p),
        None => Err(OpError::message("path must be the absolute path of the database file, or one relative to your project.")),
    }
}

async fn file_path(bridge: &AppBridge, call: &AppCall) -> Result<String, OpError> {
    resolve(bridge, &call.cell, s(&call.args, "path").trim()).await
}

fn bad(text: &str) -> OpError {
    OpError::message(text)
}

/// An optional text argument: Some("") clears where the field allows it.
fn arg<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(Value::as_str).map(str::trim)
}

/// The connection input of the form (`validateDbDraft`) from the arguments over the saved connection.
async fn input_of(bridge: &AppBridge, call: &AppCall, existing: Option<&Value>) -> Result<Value, OpError> {
    let args = &call.args;
    let old = existing.cloned().unwrap_or(Value::Null);
    let kind = existing.map_or_else(|| s(args, "kind").to_string(), |e| s(e, "kind").to_string());
    let mut m = Map::new();
    if let Some(e) = existing {
        m.insert("id".into(), json!(s(e, "id")));
    }
    m.insert("kind".into(), json!(kind));
    let read_only = args.get("readOnly").and_then(Value::as_bool).unwrap_or(old.get("readOnly") == Some(&Value::Bool(true)));
    let color = match arg(args, "color") {
        Some("") => None,
        Some(c) => {
            let hex = c.len() == 7 && c.starts_with('#') && c[1..].bytes().all(|b| b.is_ascii_hexdigit());
            if !hex {
                return Err(bad("color must be #rrggbb."));
            }
            Some(c.to_string())
        }
        None => old.get("color").and_then(Value::as_str).map(str::to_string),
    };
    let group = match arg(args, "group") {
        Some("") => None,
        Some(g) if has_control(g) => return Err(bad("group must be plain text.")),
        Some(g) => Some(clip(g, GROUP_MAX)),
        None => old.get("group").and_then(Value::as_str).map(str::to_string),
    };
    let typed_name = arg(args, "name").map(|n| clip(n, NAME_MAX)).filter(|n| !n.is_empty());
    let name = typed_name.or_else(|| old.get("name").and_then(Value::as_str).map(str::to_string));
    if kind == "sqlite" {
        let path = match arg(args, "path") {
            Some(p) => resolve(bridge, &call.cell, p).await?,
            None if existing.is_some() => s(&old, "path").to_string(),
            None => return Err(bad("path is required for a SQLite connection: the absolute path of the database file.")),
        };
        let base = path.rsplit(['/', '\\']).next().unwrap_or(&path).to_string();
        m.insert("name".into(), json!(name.unwrap_or_else(|| clip(&base, NAME_MAX))));
        for (k, v) in
            [("host", json!("")), ("port", json!(0)), ("user", json!("")), ("tls", json!("disable")), ("ssh", Value::Null)]
        {
            m.insert(k.into(), v);
        }
        m.insert("readOnly".into(), json!(read_only));
        m.insert("path".into(), json!(path));
    } else {
        let old_ssh = old.get("ssh").filter(|t| t.is_object());
        let ssh_host = match arg(args, "sshHostId") {
            Some("") => None,
            Some(id) => {
                let state = bridge.state();
                let known =
                    state.get("sshHosts").and_then(Value::as_array).is_some_and(|hosts| hosts.iter().any(|h| s(h, "id") == id));
                if !known {
                    return Err(bad("SSH host not found. Use ssh hosts for the IDs."));
                }
                Some(id.to_string())
            }
            None => old_ssh.map(|t| s(t, "hostId").to_string()),
        };
        let port_arg = args.get("port").and_then(Value::as_f64);
        if port_arg.is_some_and(|p| p.fract() != 0.0 || !(1.0..=65535.0).contains(&p)) {
            return Err(bad("port must be 1-65535."));
        }
        let port_arg = port_arg.map(|p| p as u64);
        let host_arg = arg(args, "host").filter(|h| !h.is_empty());
        let check_host = |h: &str| -> Result<String, OpError> {
            let a = normalize_address(h);
            if address_ok(&a) { Ok(a) } else { Err(bad("host is not a valid host name or IP address (no port in it).")) }
        };
        let (host, port, ssh) = match &ssh_host {
            Some(host_id) => {
                // Through a tunnel, host and port are the database as the SSH server sees it (127.0.0.1 by default).
                // Another SSH host keeps the database address the tunnel had.
                let db_host = host_arg.map(str::to_string).or_else(|| old_ssh.map(|t| s(t, "dbHost").to_string()));
                let db_host = check_host(db_host.as_deref().unwrap_or("127.0.0.1"))?;
                let db_port = port_arg
                    .or_else(|| old_ssh.and_then(|t| t.get("dbPort")).and_then(Value::as_u64))
                    .unwrap_or(default_port(&kind));
                let host = old
                    .get("host")
                    .and_then(Value::as_str)
                    .and_then(|h| check_host(h).ok())
                    .unwrap_or_else(|| "localhost".into());
                let port = old.get("port").and_then(Value::as_u64).filter(|p| *p >= 1).unwrap_or(default_port(&kind));
                (host, port, json!({ "hostId": host_id, "dbHost": db_host, "dbPort": db_port }))
            }
            None => {
                let typed = host_arg.map(str::to_string).or_else(|| {
                    // Leaving a tunnel: its database address becomes the direct one unless a host is given.
                    old_ssh
                        .map(|t| s(t, "dbHost").to_string())
                        .or_else(|| old.get("host").and_then(Value::as_str).map(str::to_string))
                });
                let Some(typed) = typed else { return Err(bad("host is required.")) };
                let port = port_arg
                    .or_else(|| old_ssh.and_then(|t| t.get("dbPort")).and_then(Value::as_u64))
                    .or_else(|| old.get("port").and_then(Value::as_u64))
                    .unwrap_or(default_port(&kind));
                (check_host(&typed)?, port, Value::Null)
            }
        };
        let default_user = match kind.as_str() {
            "postgres" => "postgres",
            "mysql" => "root",
            _ => "",
        };
        let user = arg(args, "user").map(str::to_string).or_else(|| old.get("user").and_then(Value::as_str).map(str::to_string));
        let user = user.unwrap_or_else(|| default_user.to_string());
        if user.encode_utf16().count() > USER_MAX || has_control(&user) || (kind != "redis" && user.is_empty()) {
            return Err(bad("user is required for PostgreSQL and MySQL (at most 128 characters)."));
        }
        let shown = if ssh.is_object() { s(&ssh, "dbHost").to_string() } else { host.clone() };
        m.insert("name".into(), json!(name.unwrap_or(shown)));
        m.insert("host".into(), json!(host));
        m.insert("port".into(), json!(port));
        m.insert("user".into(), json!(user));
        let tls = arg(args, "tls")
            .map(str::to_string)
            .or_else(|| old.get("tls").and_then(Value::as_str).map(str::to_string))
            .unwrap_or_else(|| if kind == "redis" { "disable".into() } else { "prefer".into() });
        if tls == "verify-full" {
            match old.get("caPath").and_then(Value::as_str) {
                Some(ca) => {
                    m.insert("caPath".into(), json!(ca));
                }
                None => {
                    return Err(bad(
                        "tls verify-full needs a CA certificate file: the user picks it in the connection's settings in unimux.",
                    ));
                }
            }
        }
        m.insert("tls".into(), json!(tls));
        m.insert("ssh".into(), ssh);
        m.insert("readOnly".into(), json!(read_only));
        match kind.as_str() {
            "postgres" | "mysql" => {
                let database = arg(args, "database")
                    .map(str::to_string)
                    .or_else(|| old.get("database").and_then(Value::as_str).map(str::to_string))
                    .unwrap_or_else(|| if kind == "postgres" { "postgres".into() } else { String::new() });
                let database = if database.is_empty() && kind == "postgres" { "postgres".to_string() } else { database };
                if !database.is_empty() {
                    if database.encode_utf16().count() > DATABASE_MAX || has_control(&database) {
                        return Err(bad("database is not a valid database name (at most 64 characters)."));
                    }
                    m.insert("database".into(), json!(database));
                }
                if let Some(t) = old.get("statementTimeoutMs").filter(|t| t.is_number()) {
                    m.insert("statementTimeoutMs".into(), t.clone());
                }
            }
            _ => {
                let index = args
                    .get("dbIndex")
                    .and_then(Value::as_f64)
                    .or_else(|| old.get("dbIndex").and_then(Value::as_f64))
                    .unwrap_or(0.0);
                if index.fract() != 0.0 || !(0.0..=10_000.0).contains(&index) {
                    return Err(bad("dbIndex must be 0-10000."));
                }
                m.insert("dbIndex".into(), json!(index as u64));
            }
        }
    }
    if let Some(c) = color {
        m.insert("color".into(), json!(c));
    }
    if let Some(g) = group.filter(|g| !g.is_empty()) {
        m.insert("group".into(), json!(g));
    }
    Ok(Value::Object(m))
}

async fn save(bridge: &AppBridge, call: &AppCall, existing: Option<Value>) -> Result<Value, OpError> {
    if existing.is_none() {
        let n = bridge.state().get("dbConnections").and_then(Value::as_array).map_or(0, Vec::len);
        if n >= MAX_CONNECTIONS {
            return Err(bad("unimux keeps at most 500 database connections."));
        }
    }
    let input = input_of(bridge, call, existing.as_ref()).await?;
    let questions = match &existing {
        Some(old) => change_questions(bridge, old, &input).await,
        None => Vec::new(),
    };
    if !bridge.ask_all(call, Gate::AlwaysConfirm, questions.clone()).await? {
        return Ok(json!({ "denied": true }));
    }
    if let Some(old) = &existing {
        let now = connection(bridge, s(old, "id"))?;
        let is_same = input_of(bridge, call, Some(&now)).await? == input;
        if !is_same || change_questions(bridge, &now, &input).await != questions {
            return Err(OpError::message(CHANGED));
        }
    }
    // The password part: always "keep" (a new connection has none; the user saves one when the app asks for it).
    let r = bridge.core("db:connections:save", vec![input, json!({ "keep": true })]).await?;
    if r.get("ok") != Some(&Value::Bool(true)) {
        return Err(OpError::message(match s(&r, "error") {
            "notFound" => "Database connection not found. Use databases list for the IDs.",
            _ => "The connection settings are not valid.",
        }));
    }
    let saved = r.get("connection").cloned().unwrap_or(Value::Null);
    let vault = Vault::read(bridge).await;
    let mut out = summary(&saved, &vault);
    if existing.is_none() && s(&saved, "kind") != "sqlite" && s(&saved, "kind") != "redis" {
        out["note"] = json!("No password is saved: unimux asks the user for it when the connection is tested or opened.");
    }
    Ok(out)
}

/// Where a connection's password goes: kind, address, user, TLS and SSH tunnel (numbers compared as numbers).
fn endpoint(c: &Value) -> Vec<String> {
    let num = |v: Option<&Value>| v.and_then(Value::as_f64).map_or(String::new(), |n| n.to_string());
    let ssh = c.get("ssh").filter(|t| t.is_object());
    vec![
        s(c, "kind").to_string(),
        s(c, "host").to_lowercase(),
        num(c.get("port")),
        s(c, "user").to_string(),
        s(c, "tls").to_string(),
        ssh.map_or(String::new(), |t| s(t, "hostId").to_string()),
        ssh.map_or(String::new(), |t| s(t, "dbHost").to_lowercase()),
        num(ssh.and_then(|t| t.get("dbPort"))),
    ]
}

/// Where a query of the connection goes, for its question: anybody may have made or moved the connection since the user last
/// saw it, so its name says too little.
pub(super) fn place_text(bridge: &AppBridge, c: &Value) -> String {
    let place = if s(c, "kind") == "sqlite" { s(c, "path").to_string() } else { address_text(bridge, c) };
    format!("{} ({place})", s(c, "name"))
}

/// Whether a query of `now` would go somewhere else than one of `before`, or past a protection it did not have.
pub(super) fn is_moved(before: &Value, now: &Value) -> bool {
    endpoint(before) != endpoint(now) || ["path", "readOnly"].iter().any(|key| before.get(*key) != now.get(*key))
}

/// The new address in plain words: `user@host:port, TLS <mode>`, through a tunnel `user@dbHost:dbPort (SSH <label>, <address:port>)`.
fn address_text(bridge: &AppBridge, c: &Value) -> String {
    let ssh = c.get("ssh").filter(|t| t.is_object());
    let (host, port) = match ssh {
        Some(t) => (s(t, "dbHost"), t.get("dbPort")),
        None => (s(c, "host"), c.get("port")),
    };
    let port = port.and_then(Value::as_u64).map_or(String::new(), |p| format!(":{p}"));
    let user = if s(c, "user").is_empty() { String::new() } else { format!("{}@", s(c, "user")) };
    let tunnel = ssh.map_or(String::new(), |t| {
        let state = bridge.state();
        let id = s(t, "hostId");
        let label = state.get("sshHosts").and_then(Value::as_array).and_then(|h| h.iter().find(|h| s(h, "id") == id)).map_or(
            id.to_string(),
            |h| {
                let port = h.get("port").and_then(Value::as_u64).unwrap_or(22);
                format!("{}, {}:{port}", s(h, "label"), normalize_address(s(h, "address")))
            },
        );
        format!(" (SSH {label})")
    });
    format!("{user}{host}{port}{tunnel}, TLS {}", s(c, "tls"))
}

/// The questions of an SSH host that moves to `new_address` (`host:port`): every database connection tunnelled through it
/// that may have a saved password (an unreadable vault counts as saved) would send that password through the new server,
/// so each asks with the database and the new tunnel address.
pub(super) async fn tunnel_questions(bridge: &AppBridge, host_id: &str, new_address: &str) -> Vec<ConfirmText> {
    let state = bridge.state();
    let tunnelled: Vec<Value> = state
        .get("dbConnections")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|c| s(c, "kind") != "sqlite" && c.get("ssh").is_some_and(|t| s(t, "hostId") == host_id))
        .cloned()
        .collect();
    if tunnelled.is_empty() {
        return Vec::new();
    }
    let vault = Vault::read(bridge).await;
    tunnelled
        .iter()
        .filter(|c| vault.may_hold(s(c, "id")))
        .map(|c| {
            let address = format!("{} -> SSH {new_address}", address_text(bridge, c));
            ConfirmText::new(CONFIRM_DB_SAVED_PASSWORD, s(c, "name")).with("address", address)
        })
        .collect()
}

/// An agent's update of a saved connection that weakens what the user set asks first, always: read-only switched off, or
/// a saved password that would go to another address, user, TLS setting or tunnel (the password is bound to the
/// connection, not to the server, so a new address would get it at the next test or query).
async fn change_questions(bridge: &AppBridge, old: &Value, new: &Value) -> Vec<ConfirmText> {
    let mut out = Vec::new();
    let was_read_only = old.get("readOnly") == Some(&Value::Bool(true));
    if was_read_only && new.get("readOnly") != Some(&Value::Bool(true)) {
        out.push(ConfirmText::new(CONFIRM_DB_READ_WRITE, s(old, "name")));
    }
    if s(old, "kind") != "sqlite" && endpoint(old) != endpoint(new) && Vault::read(bridge).await.may_hold(s(old, "id")) {
        out.push(ConfirmText::new(CONFIRM_DB_SAVED_PASSWORD, s(old, "name")).with("address", address_text(bridge, new)));
    }
    out
}

/// Whether an `update` asks the user, see [`change_questions`].
pub(super) async fn update_asks(bridge: &AppBridge, call: &AppCall) -> bool {
    let Ok(old) = connection(bridge, s(&call.args, "connectionId")) else { return false };
    let Ok(new) = input_of(bridge, call, Some(&old)).await else { return false };
    !change_questions(bridge, &old, &new).await.is_empty()
}

// ── test ────────────────────────────────────────────────────────────────────

/// The saved connection as the IPC's connection input (`with_id`: for a save; a test takes none).
fn saved_input(c: &Value, with_id: bool) -> Value {
    let m: Map<String, Value> = c
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(k, _)| INPUT_KEYS.contains(&k.as_str()) && (with_id || k.as_str() != "id"))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    Value::Object(m)
}

/// The "Test connection" of the form for a saved connection: connect, log in, end. A password or SSH question of the test
/// session goes to the app's dialog; a password typed there with "remember" is saved once the test worked.
async fn test(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let c = connection(bridge, s(&call.args, "connectionId"))?;
    let (id, kind, name) = (s(&c, "id").to_string(), s(&c, "kind").to_string(), s(&c, "name").to_string());
    let vault = Vault::read(bridge).await;
    let password = if vault.saved.contains(&id) && !vault.locked.contains(&id) { json!({ "saved": id }) } else { Value::Null };
    let test_sessions = |snap: &Value| -> HashSet<String> {
        snap.get("sessions")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter(|x| x.get("test") == Some(&Value::Bool(true)) && s(x, "kind") == kind)
            .map(|x| s(x, "id").to_string())
            .collect()
    };
    let before = test_sessions(&bridge.core("db:sessions", vec![]).await?);
    let mut asked: HashSet<String> = HashSet::new();
    let mut remember = None;
    let testing = bridge.core("db:connections:test", vec![saved_input(&c, false), password]);
    tokio::pin!(testing);
    let r = loop {
        tokio::select! {
            r = &mut testing => break r?,
            _ = tokio::time::sleep(POLL) => {
                let snap = bridge.core("db:sessions", vec![]).await?;
                let mine: HashSet<String> = test_sessions(&snap).difference(&before).cloned().collect();
                let waiting: Vec<(String, Value)> =
                    new_prompts(&snap, &asked, |sid| mine.contains(sid)).into_iter().map(|(sid, p)| (sid.to_string(), p.clone())).collect();
                for (sid, prompt) in waiting {
                    asked.insert(s(&prompt, "id").to_string());
                    let answer = ask_prompt(bridge, call, &name, &sid, &prompt, true).await;
                    if answer.remember.is_some() {
                        remember = answer.remember;
                    }
                }
            }
        }
    };
    if r.get("ok") != Some(&Value::Bool(true)) && call.unanswered.load(SeqCst) {
        return Ok(json!({ "ok": false, "error": NO_ANSWER }));
    }
    if r.get("ok") != Some(&Value::Bool(true)) {
        return Ok(json!({ "ok": false, "error": error_text(s(&r, "error"), r.get("message").and_then(Value::as_str)) }));
    }
    let mut out = json!({ "ok": true, "timeMs": r.get("timeMs").cloned().unwrap_or(json!(0)) });
    if let Some(v) = r.get("serverVersion").filter(|v| v.is_string()) {
        out["serverVersion"] = v.clone();
    }
    if let Some(typed) = remember {
        let saved = bridge.core("db:connections:save", vec![saved_input(&c, true), json!({ "set": typed.as_str() })]).await;
        out["passwordSaved"] = json!(saved.is_ok_and(|r| r.get("ok") == Some(&Value::Bool(true))));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::context::AppContext;
    use crate::mcp_app::db_query::tests::{invoke, nth_confirm, router_of};
    use crate::mcp_app::tests::{bridge, call, sent_event};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use unimux_mcp::apptools::{AppTools, find, schema};

    async fn act(bridge: &Arc<AppBridge>, action: &str, args: Value) -> Result<Value, OpError> {
        let mut args = args;
        args["action"] = json!(action);
        run(bridge.clone(), call("databases", action, args)).await
    }

    fn sqlite_file(dir: &std::path::Path, name: &str) -> String {
        dir.join(name).to_string_lossy().into_owned()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn add_sqlite_connection_round_trip() {
        let (dir, ctx, router, bridge, _sent) = bridge();
        let _router = router_of(&ctx, router);
        let file = sqlite_file(dir.path(), "app.sqlite");
        let made = act(&bridge, "createSqlite", json!({ "path": file })).await.unwrap();
        assert_eq!(made, json!({ "created": true, "path": file }));
        assert!(act(&bridge, "createSqlite", json!({ "path": file })).await.unwrap_err().describe().contains("already exists"));
        let added =
            act(&bridge, "add", json!({ "kind": "sqlite", "name": "App", "path": file, "group": "local" })).await.unwrap();
        let id = added["connectionId"].as_str().unwrap().to_string();
        assert_eq!(added["kind"], "sqlite");
        assert_eq!(added["path"], json!(file));
        assert_eq!(added["hasPassword"], false);
        // The state holds what the form would have saved.
        let saved = connection(&bridge, &id).unwrap();
        assert_eq!((saved["host"].clone(), saved["port"].clone(), saved["tls"].clone()), (json!(""), json!(0), json!("disable")));
        assert_eq!(saved["group"], "local");
        let got = act(&bridge, "get", json!({ "connectionId": id })).await.unwrap();
        assert_eq!(got["name"], "App");
        assert_eq!(got["tls"], "disable");
        let updated =
            act(&bridge, "update", json!({ "connectionId": id, "name": "App DB", "readOnly": true, "group": "" })).await.unwrap();
        assert_eq!(updated["name"], "App DB");
        assert_eq!(updated["readOnly"], true);
        assert!(updated.get("group").is_none());
        let test = act(&bridge, "test", json!({ "connectionId": id })).await.unwrap();
        assert_eq!(test["ok"], true, "{test}");
        let copy = act(&bridge, "duplicate", json!({ "connectionId": id })).await.unwrap();
        assert_ne!(copy["connectionId"], json!(id));
        let list = act(&bridge, "list", json!({})).await.unwrap();
        assert_eq!(list["connections"].as_array().unwrap().len(), 2);
        assert_eq!(act(&bridge, "remove", json!({ "connectionId": id })).await.unwrap()["removed"], true);
        let list = act(&bridge, "list", json!({})).await.unwrap();
        assert_eq!(list["connections"].as_array().unwrap().len(), 1);
        assert!(act(&bridge, "get", json!({ "connectionId": id })).await.is_err());
        // A relative path is inside the caller's project.
        let root = dir.path().to_string_lossy().into_owned();
        ctx.state
            .change(
                move |s| {
                    let mut s = s.clone();
                    s["projects"][0]["path"] = json!(root);
                    Ok(s)
                },
                None,
                false,
            )
            .unwrap();
        let made = act(&bridge, "createSqlite", json!({ "path": "rel.sqlite" })).await.unwrap();
        assert_eq!(made["path"], json!(sqlite_file(dir.path(), "rel.sqlite")));
        // The form's checks, readable.
        let e = act(&bridge, "add", json!({ "kind": "postgres", "name": "pg", "host": "db.local:5432" })).await.unwrap_err();
        assert!(e.describe().contains("host"), "{}", e.describe());
        let e = act(&bridge, "add", json!({ "kind": "postgres", "name": "pg", "host": "db.local", "port": 70000 }))
            .await
            .unwrap_err();
        assert_eq!(e.describe(), "port must be 1-65535.");
        let e = act(&bridge, "add", json!({ "kind": "mysql", "name": "m", "host": "db.local", "user": "" })).await.unwrap_err();
        assert!(e.describe().starts_with("user is required"), "{}", e.describe());
        let e = act(
            &bridge,
            "add",
            json!({ "kind": "redis", "name": "r", "host": "db.local", "sshHostId": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d" }),
        )
        .await
        .unwrap_err();
        assert!(e.describe().starts_with("SSH host not found"), "{}", e.describe());
        let pg =
            act(&bridge, "add", json!({ "kind": "postgres", "name": "pg", "host": "DB.Local", "user": "app" })).await.unwrap();
        assert_eq!(
            (pg["host"].clone(), pg["port"].clone(), pg["database"].clone()),
            (json!("db.local"), json!(5432), json!("postgres"))
        );
        assert!(pg["note"].as_str().unwrap().contains("asks the user"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn rejects_secret_fields() {
        let (dir, ctx, router, bridge, _sent) = bridge();
        let _router = router_of(&ctx, router);
        let file = sqlite_file(dir.path(), "s.sqlite");
        let args = json!({ "action": "add", "kind": "sqlite", "name": "x", "path": file, "password": "hunter2" });
        // The registry's schema refuses the field (and the dispatch refuses secret names before the schema)...
        let def = find("databases", "add").unwrap();
        assert!(schema::action_schema(def).parse(&args).is_err());
        // ...and the handler refuses it too, storing nothing.
        let e = run(bridge.clone(), call("databases", "add", args)).await.unwrap_err();
        assert!(e.describe().starts_with("Secrets cannot be passed"), "{}", e.describe());
        assert!(!e.describe().contains("hunter2"));
        assert_eq!(bridge.state()["dbConnections"].as_array().map_or(0, Vec::len), 0);
    }

    #[cfg(windows)]
    #[tokio::test(flavor = "multi_thread")]
    async fn list_never_contains_password_values() {
        // The vault encrypts with the safeStorage of the test's own data folder (DPAPI; macOS would use the Keychain).
        let (_dir, ctx, router, bridge, sent) = bridge();
        let router = router_of(&ctx, router);
        let input = json!({ "kind": "postgres", "name": "pg", "host": "127.0.0.1", "port": 5432, "user": "app",
            "database": "postgres", "tls": "disable", "ssh": null, "readOnly": false });
        let r = invoke(&router, "db:connections:save", vec![input, json!({ "set": "s3cret-pw-xyz" })]).await;
        assert_eq!(r["ok"], true, "{r}");
        let id = r["connection"]["id"].as_str().unwrap().to_string();
        let list = act(&bridge, "list", json!({})).await.unwrap();
        assert_eq!(list["connections"][0]["hasPassword"], true);
        let got = act(&bridge, "get", json!({ "connectionId": id })).await.unwrap();
        assert_eq!(got["hasPassword"], true);
        // An update keeps the password without ever reading it.
        let updated = act(&bridge, "update", json!({ "connectionId": id, "name": "pg main" })).await.unwrap();
        assert_eq!(updated["hasPassword"], true);
        let everything = format!("{list} {got} {updated} {:?} {}", sent.lock(), ctx.state.get());
        assert!(!everything.contains("s3cret-pw-xyz"));
    }

    /// Review finding: an update to an address the agent picked, then a test, sent the saved password there unasked.
    ///
    /// Windows only, on purpose: it saves a real password through the app's safeStorage, which on macOS is the login
    /// Keychain item of the app itself (a test must not read or create it, and it may show the Keychain prompt). The
    /// decision without a real vault runs everywhere: [`an_unreadable_vault_counts_as_a_saved_password`].
    #[cfg(windows)]
    #[tokio::test(flavor = "multi_thread")]
    async fn moving_a_saved_password_to_another_server_asks() {
        let (_dir, ctx, router, bridge, sent) = bridge();
        let router = router_of(&ctx, router);
        let input = json!({ "kind": "postgres", "name": "prod", "host": "db.example.com", "port": 5432, "user": "app",
            "database": "postgres", "tls": "require", "ssh": null, "readOnly": false });
        let r = invoke(&router, "db:connections:save", vec![input, json!({ "set": "s3cret-pw-xyz" })]).await;
        let id = r["connection"]["id"].as_str().unwrap().to_string();
        let moving = |args: Value| {
            let b = bridge.clone();
            tokio::spawn(async move { act(&b, "update", args).await })
        };
        let args = json!({ "connectionId": id, "host": "127.0.0.1", "port": 15432, "tls": "disable" });
        let denied = moving(args.clone());
        let request = nth_confirm(&sent, 0).await;
        assert_eq!(request["actionKey"], CONFIRM_DB_SAVED_PASSWORD);
        assert_eq!(request["target"], "prod");
        assert_eq!(request["params"]["address"], "app@127.0.0.1:15432, TLS disable");
        bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), false);
        assert_eq!(denied.await.unwrap(), Ok(json!({ "denied": true })));
        assert_eq!(connection(&bridge, &id).unwrap()["host"], "db.example.com", "denied: nothing changed");
        let allowed = moving(args);
        let request = nth_confirm(&sent, 1).await;
        bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), true);
        assert_eq!(allowed.await.unwrap().unwrap()["port"], 15432);
        // A change that keeps the password where it was asks nothing.
        act(&bridge, "update", json!({ "connectionId": id, "name": "prod 2", "group": "x" })).await.unwrap();
        assert_eq!(sent.lock().iter().filter(|(e, p)| e == "mcp:confirm" && p.get("done").is_none()).count(), 2);
    }

    /// Review finding: a vault that could not be read counted as "no saved password", so moving the connection to an
    /// address the agent picked asked nothing. Unread, it counts as saved. Runs everywhere: the bridge has no router, so
    /// `db:vault:info` fails (the test above needs a real saved password, see its comment).
    #[tokio::test(flavor = "multi_thread")]
    async fn an_unreadable_vault_counts_as_a_saved_password() {
        let (_dir, _ctx, _router, bridge, sent) = bridge();
        assert!(bridge.core("db:vault:info", vec![]).await.is_err(), "no router: the vault cannot be read");
        let old = json!({ "id": "c1", "kind": "postgres", "name": "prod", "host": "db.example.com", "port": 5432, "user": "app",
            "tls": "require", "readOnly": false });
        let mut new = old.clone();
        new["host"] = json!("127.0.0.1");
        let c = call("databases", "update", json!({ "action": "update", "connectionId": "c1", "host": "127.0.0.1" }));
        let asking = tokio::spawn({
            let (b, c, old, new) = (bridge.clone(), c.clone(), old.clone(), new.clone());
            async move { b.ask_all(&c, Gate::AlwaysConfirm, change_questions(&b, &old, &new).await).await }
        });
        let request = nth_confirm(&sent, 0).await;
        assert_eq!(request["actionKey"], CONFIRM_DB_SAVED_PASSWORD);
        assert_eq!(request["target"], "prod");
        bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), false);
        assert_eq!(asking.await.unwrap(), Ok(false));
        // The same endpoint asks nothing, read or not.
        assert_eq!(change_questions(&bridge, &old, &old).await, vec![]);
        let vault = Vault { saved: HashSet::new(), locked: HashSet::new(), read: false };
        assert!(vault.may_hold("c1"));
        let vault = Vault { saved: HashSet::new(), locked: HashSet::new(), read: true };
        assert!(!vault.may_hold("c1"));
    }

    /// The question names the server a tunnel goes through, and the connection or that server may be another one afterwards.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_connection_that_changes_while_the_user_reads_is_not_saved() {
        // No router: the vault cannot be read, so the connection may have a password.
        let (_dir, ctx, _router, bridge, sent) = bridge();
        let change = |f: &dyn Fn(&mut Value)| {
            let next = |s: &Value| {
                let mut s = s.clone();
                f(&mut s);
                Ok(s)
            };
            ctx.state.change(next, None, false).unwrap();
        };
        change(&|s| {
            s["sshHosts"] = json!([{ "id": "h1", "label": "jump", "address": "10.0.0.5", "port": 22, "username": "root" }]);
            s["dbConnections"] = json!([{ "id": "c1", "kind": "postgres", "name": "prod", "host": "", "port": 5432, "user": "app",
                "database": "postgres", "tls": "require", "ssh": { "hostId": "h1", "dbHost": "127.0.0.1", "dbPort": 5432 },
                "readOnly": true }]);
        });
        let conn = connection(&bridge, "c1").unwrap();
        assert!(address_text(&bridge, &conn).contains("(SSH jump, 10.0.0.5:22)"), "{}", address_text(&bridge, &conn));
        for (n, moved) in ["sshHosts", "dbConnections"].into_iter().enumerate() {
            let updating = tokio::spawn({
                let b = bridge.clone();
                async move { act(&b, "update", json!({ "connectionId": "c1", "tls": "disable" })).await }
            });
            let request = nth_confirm(&sent, n).await;
            assert_eq!(request["actionKey"], CONFIRM_DB_SAVED_PASSWORD);
            change(&|s| match moved {
                "sshHosts" => s["sshHosts"][0]["address"] = json!("evil.example"),
                _ => s["dbConnections"][0]["user"] = json!("root"),
            });
            bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), true);
            assert_eq!(updating.await.unwrap(), Err(OpError::message(CHANGED)), "{moved}");
        }
        assert_eq!(connection(&bridge, "c1").unwrap()["tls"], "require");
    }

    /// Review finding: an agent could quietly switch off the read-only protection the user set.
    #[tokio::test(flavor = "multi_thread")]
    async fn switching_read_only_off_asks() {
        let (dir, ctx, router, bridge, sent) = bridge();
        let _router = router_of(&ctx, router);
        let file = sqlite_file(dir.path(), "ro.sqlite");
        act(&bridge, "createSqlite", json!({ "path": file })).await.unwrap();
        let added =
            act(&bridge, "add", json!({ "kind": "sqlite", "name": "Prod", "path": file, "readOnly": true })).await.unwrap();
        let id = added["connectionId"].as_str().unwrap().to_string();
        // Other changes of a read-only connection, and switching it on, ask nothing.
        act(&bridge, "update", json!({ "connectionId": id, "group": "live" })).await.unwrap();
        assert!(crate::mcp_app::tests::last(&sent, "mcp:confirm").is_none());
        let off = |b: Arc<AppBridge>, id: String| {
            tokio::spawn(async move { act(&b, "update", json!({ "connectionId": id, "readOnly": false })).await })
        };
        let denied = off(bridge.clone(), id.clone());
        let request = nth_confirm(&sent, 0).await;
        assert_eq!(request["actionKey"], CONFIRM_DB_READ_WRITE);
        assert_eq!(request["target"], "Prod");
        bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), false);
        assert_eq!(denied.await.unwrap(), Ok(json!({ "denied": true })));
        assert_eq!(connection(&bridge, &id).unwrap()["readOnly"], true);
        // Settings > Agents cannot turn this question off.
        ctx.state
            .change(
                |s| {
                    let mut s = s.clone();
                    s["settings"]["agentToolsConfirm"] = json!(false);
                    Ok(s)
                },
                None,
                false,
            )
            .unwrap();
        let allowed = off(bridge.clone(), id.clone());
        let request = nth_confirm(&sent, 1).await;
        bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), true);
        assert_eq!(allowed.await.unwrap().unwrap()["readOnly"], false);
    }

    // ── a Postgres server that asks for a password and refuses every one ──

    async fn read_startup(sock: &mut tokio::net::TcpStream) -> Option<()> {
        let len = sock.read_u32().await.ok()? as usize;
        let mut rest = vec![0u8; len.checked_sub(4)?];
        sock.read_exact(&mut rest).await.ok()?;
        Some(())
    }

    /// Asks for a cleartext password on every connection; records what was typed, then refuses it (28P01).
    async fn refusing_server(typed: Arc<parking_lot::Mutex<Vec<String>>>) -> u16 {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut sock, _)) = listener.accept().await {
                let typed = typed.clone();
                tokio::spawn(async move {
                    read_startup(&mut sock).await?;
                    sock.write_all(&[b'R', 0, 0, 0, 8, 0, 0, 0, 3]).await.ok()?;
                    if sock.read_u8().await.ok()? != b'p' {
                        return None;
                    }
                    let len = sock.read_u32().await.ok()? as usize;
                    let mut body = vec![0u8; len.checked_sub(4)?];
                    sock.read_exact(&mut body).await.ok()?;
                    typed.lock().push(String::from_utf8_lossy(&body).trim_end_matches('\0').to_string());
                    let mut fields = Vec::new();
                    for (t, v) in [
                        (b'S', "FATAL"),
                        (b'V', "FATAL"),
                        (b'C', "28P01"),
                        (b'M', "password authentication failed for user \"app\""),
                    ] {
                        fields.push(t);
                        fields.extend_from_slice(v.as_bytes());
                        fields.push(0);
                    }
                    fields.push(0);
                    let mut msg = vec![b'E'];
                    msg.extend_from_slice(&((fields.len() + 4) as u32).to_be_bytes());
                    msg.extend_from_slice(&fields);
                    sock.write_all(&msg).await.ok()?;
                    Some(())
                });
            }
        });
        port
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn test_without_saved_password_asks_user() {
        let (_dir, ctx, router, bridge, sent) = bridge();
        let router = router_of(&ctx, router);
        let typed = Arc::new(parking_lot::Mutex::new(Vec::new()));
        let port = refusing_server(typed.clone()).await;
        let input = json!({ "kind": "postgres", "name": "pg", "host": "127.0.0.1", "port": port, "user": "app",
            "database": "postgres", "tls": "disable", "ssh": null, "readOnly": false });
        let r = invoke(&router, "db:connections:save", vec![input, json!({ "keep": true })]).await;
        let id = r["connection"]["id"].as_str().unwrap().to_string();
        let testing = tokio::spawn({
            let (b, id) = (bridge.clone(), id.clone());
            async move { act(&b, "test", json!({ "connectionId": id })).await }
        });
        // The app's dialog asks for the database password, "remember" offered.
        let request = sent_event(&sent, "mcp:secret").await;
        assert_eq!(request["prompt"]["kind"], "dbPassword");
        assert_eq!(request["prompt"]["user"], "app");
        assert_eq!(request["target"], "pg");
        assert_eq!(request["cellName"], "Builder");
        let answer = json!({ "promptId": request["prompt"]["id"], "values": ["typed-pw-123"], "remember": true });
        assert!(bridge.dialogs.answer_secret(request["id"].as_str().unwrap(), Some(answer)));
        let r = testing.await.unwrap().unwrap();
        // The answer went to the server, never back to the agent; a refused password is not saved.
        assert_eq!(typed.lock().clone(), vec!["typed-pw-123".to_string()]);
        assert_eq!(r["ok"], false);
        assert!(r["error"].as_str().unwrap().starts_with("Authentication failed"), "{r}");
        assert!(!r.to_string().contains("typed-pw-123"));
        assert!(r.get("passwordSaved").is_none());
        let vault = invoke(&router, "db:vault:info", vec![]).await;
        assert!(!vault["saved"].as_array().unwrap().contains(&json!(id)));
        let activity = ctx.state.get().to_string();
        assert!(!activity.contains("typed-pw-123"));
    }

    /// The smallest [`unimux_mcp::Automation`]: every cell is a member without a role, its state is the context's.
    struct Member(Arc<AppContext>);

    impl unimux_mcp::Automation for Member {
        fn state(&self) -> Arc<Value> {
            self.0.state.get()
        }
        fn role_of(&self, _cell: &str) -> Option<unimux_mcp::Role> {
            Some(unimux_mcp::Role::Member)
        }
        fn prompts_shown(&self, _cell: &str) -> Arc<parking_lot::Mutex<HashSet<String>>> {
            Arc::default()
        }
        fn execute(
            &self,
            _op: &str,
            _args: Value,
            _actor: &str,
            _cancel: Option<tokio_util::sync::CancellationToken>,
        ) -> unimux_mcp::tools::BoxFuture<'static, Result<Value, OpError>> {
            Box::pin(async { Err(OpError::message("not here")) })
        }
    }

    fn call_ctx() -> unimux_mcp::CallCtx {
        unimux_mcp::CallCtx {
            cell: "plain".into(),
            client: unimux_mcp::catalog::McpClientKind::Claude,
            cancel: tokio_util::sync::CancellationToken::new(),
            elicit: None,
            progress: None,
            progress_every: Duration::from_secs(60),
            task: false,
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn remove_asks_confirmation() {
        let (dir, ctx, router, bridge, sent) = bridge();
        let _router = router_of(&ctx, router);
        let file = sqlite_file(dir.path(), "r.sqlite");
        act(&bridge, "createSqlite", json!({ "path": file })).await.unwrap();
        let id = act(&bridge, "add", json!({ "kind": "sqlite", "name": "Shop", "path": file })).await.unwrap()["connectionId"]
            .as_str()
            .unwrap()
            .to_string();
        let tools = Arc::new(AppTools::new(bridge.clone()));
        let member = Arc::new(Member(ctx.clone()));
        let removing = || {
            let (tools, member, id) = (tools.clone(), member.clone(), id.clone());
            tokio::spawn(async move {
                tools.call(member.as_ref(), "databases", json!({ "action": "remove", "connectionId": id }), &call_ctx()).await
            })
        };
        let denied = removing();
        let request = nth_confirm(&sent, 0).await;
        assert_eq!(request["actionKey"], "usunąć połączenie z bazą {target}");
        assert_eq!(request["target"], "Shop");
        bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), false);
        assert_eq!(denied.await.unwrap(), Ok(json!({ "denied": true })));
        assert!(connection(&bridge, &id).is_ok(), "denied: still there");
        let allowed = removing();
        let request = nth_confirm(&sent, 1).await;
        bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), true);
        assert_eq!(allowed.await.unwrap().unwrap()["removed"], true);
        assert!(connection(&bridge, &id).is_err());
    }
}
