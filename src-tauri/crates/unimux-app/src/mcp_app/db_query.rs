//! Database `query` (Task 9): a capped result collected in the core. The statement runs on a session of its own (`db:connect`,
//! the saved password; a password or SSH question goes to the app's dialog through [`AppBridge::secret`]) and its rows come
//! back through a core receiver of the DB port (unimux-db route.rs, `core:<queryId>`), not through a window.
//!
//! What only reads runs at once, judged like a read-only connection judges it (`readOnlyAllows` per dialect over every
//! statement of the script; for Redis the known reads that are neither dangerous nor refused on a read-only connection; the
//! Rust ports of src/shared/dbSql.ts, dbMysql.ts, dbSqlite.ts and dbRedis.ts, kept in step with them by
//! test/golden/db-readonly.jsonl), and for PostgreSQL without a call of a function that acts outside the read
//! ([`calls_side_effects`]). Such a read runs on a session that is read-only on the server too (`db:connect` with
//! `readOnly`), so a function that writes fails there instead of changing data unasked. Anything else asks first, always:
//! `bridge.ask_text(&call, Gate::AlwaysConfirm, write_question(<connection name and address>, <statement>))`, answering `{"denied": true}` when the
//! user says no; the registry runs it as a change then ([`changes`]: recorded, finished when the client gives up, never run
//! twice by a retry). A connection the user made read-only stays read-only: a write on it is refused without a question.

use std::collections::HashSet;
use std::sync::Arc;
use std::sync::atomic::Ordering::SeqCst;
use std::time::Duration;

use serde_json::{Map, Value, json};
use tokio::sync::mpsc;
use unimux_db::redis_shared::{READ_COMMANDS, RedisData, classify_command, parse_command_line, read_only_refused};
use unimux_db::route::CORE_RECEIVER_PREFIX;
use unimux_db::sql::mysql::mysql_read_only_allows;
use unimux_db::sql::sqlite::sqlite_read_only_allows;
use unimux_db::sql::{Dialect, read_only_allows, split_sql};
use unimux_ipc::ports::PortSink;
use unimux_mcp::apptools::ConfirmText;
use unimux_mcp::apptools::registry::CONFIRM_QUERY_WRITE;
use unimux_mcp::apptools::{Gate, NO_ANSWER};
use unimux_mcp::{AppCall, OpError};

use super::{AppBridge, Unanswered, not_implemented};
use crate::context::AppContext;

/// Rows (or Redis entries) returned when `limit` is not given, and the most a call may ask for.
pub const DEFAULT_LIMIT: u64 = 100;
pub const MAX_LIMIT: u64 = 1000;
/// Characters of row data in one answer: the MCP result stays under its 60 000-character cap with room for the rest.
const ROW_CHARS: usize = 40_000;
/// A cell longer than this is cut in the answer.
const CELL_CHARS: usize = 2000;
/// How often the session's state and prompts are read while it logs in.
const POLL: Duration = Duration::from_millis(100);
/// The login, password questions included (each question has its own 5 minutes).
const CONNECT_LIMIT: Duration = Duration::from_secs(15 * 60);
/// A query still running after this is cancelled.
const QUERY_LIMIT: Duration = Duration::from_secs(5 * 60);

/// Runs one action of the group; `call.args` are already checked against the registry (unimux-mcp apptools/registry.rs).
pub async fn run(bridge: Arc<AppBridge>, call: AppCall) -> Result<Value, OpError> {
    match call.action.as_str() {
        "query" => query(&bridge, &call).await,
        _ => Err(not_implemented()),
    }
}

// ── what only reads ─────────────────────────────────────────────────────────

/// The SQL a connection kind speaks.
pub fn dialect_of(kind: &str) -> Dialect {
    match kind {
        "mysql" => Dialect::Mysql,
        "sqlite" => Dialect::Sqlite,
        _ => Dialect::Postgres,
    }
}

/// Every statement of the script only reads (what a read-only connection of the dialect runs without the override); an
/// empty script is not a read.
pub fn sql_only_reads(sql: &str, dialect: Dialect) -> bool {
    let allows = match dialect {
        Dialect::Postgres => read_only_allows,
        Dialect::Mysql => mysql_read_only_allows,
        Dialect::Sqlite => sqlite_read_only_allows,
    };
    let spans = split_sql(sql, dialect);
    !spans.is_empty() && spans.iter().all(|s| allows(&s.text))
}

/// PostgreSQL functions a SELECT may call that act outside its own read: other sessions, server files, settings, WAL,
/// replication, statistics, sequences and large objects (each a prefix: `lo_` covers lo_export and lo_unlink, `pg_stat_reset`
/// its variants). A read-only session stops some of them, not all (`pg_terminate_backend`, `lo_export`), so a statement
/// calling one asks like a write. Settings > Agents shows them from src/shared/sqlAskFunctions.ts (test/settings.test.ts
/// keeps the two lists equal); the user's own functions ([`ask_functions`]) only add to them.
const PG_SIDE_EFFECTS: &[&str] = &[
    "pg_terminate_backend",
    "pg_cancel_backend",
    "pg_reload_conf",
    "pg_rotate_logfile",
    "pg_switch_wal",
    "pg_promote",
    "pg_create_restore_point",
    "pg_wal_replay_pause",
    "pg_wal_replay_resume",
    "pg_logical_emit_message",
    "pg_notify",
    "pg_import_system_collations",
    "setval",
    "nextval",
    "lo_",
    "pg_file_",
    "pg_stat_reset",
    "pg_create_",
    "pg_drop_",
    "pg_replication_origin_",
    "pg_replication_slot_advance",
    "dblink",
    "pg_read_file",
    "pg_read_binary_file",
    "pg_ls_",
    "pg_stat_file",
    // They run SQL given as text, which can spell any call out of pieces.
    "query_to_xml",
    "cursor_to_xml",
    "ts_stat",
    "ts_rewrite",
    // Extensions: SQL in a background worker outside the read-only session (pg_background), requests to other servers
    // (pgsql-http's http() and http_*, pg_net's net.http_*).
    "pg_background_",
    "http",
];

/// PostgreSQL's lexer: an identifier starts with an ASCII letter, `_` or any non-ASCII character (every byte from 0x80 is a
/// letter to it), and goes on with those, ASCII digits and `$`; a dollar-quote tag is the same without `$`.
fn ident_start(ch: char) -> bool {
    ch.is_ascii_alphabetic() || ch == '_' || !ch.is_ascii()
}

fn ident_cont(ch: char) -> bool {
    ident_start(ch) || ch.is_ascii_digit() || ch == '$'
}

/// The text with every comment (`--` to the line end, nested `/* */`) replaced by one blank; string literals, quoted
/// identifiers and dollar-quoted bodies (`$$...$$`, `$tag$...$tag$`) are kept as they are, so a quoted function name is
/// still seen and a comment can never sit between a name and its `(`. None when the text cannot be read the way the server
/// reads it for sure: an unclosed string, identifier, comment or dollar quote, or a backslash in a string (an `E'...'`
/// escape, or a server with `standard_conforming_strings` off, would end the string elsewhere). Such a statement asks.
fn without_comments(sql: &str) -> Option<String> {
    let c: Vec<char> = sql.chars().collect();
    let mut out = String::with_capacity(sql.len());
    let mut i = 0;
    while i < c.len() {
        match c[i] {
            q @ ('\'' | '"') => {
                let close = (i + 1..c.len()).find(|&j| c[j] == q)?;
                if q == '\'' && c[i + 1..close].contains(&'\\') {
                    return None;
                }
                out.extend(&c[i..=close]);
                i = close + 1;
            }
            '$' if i == 0 || !ident_cont(c[i - 1]) => {
                // `$tag$` with an empty tag or an identifier one opens a dollar quote; `$1` is a parameter.
                let mut j = i + 1;
                if j < c.len() && ident_start(c[j]) {
                    while j < c.len() && (ident_start(c[j]) || c[j].is_ascii_digit()) {
                        j += 1;
                    }
                }
                if j < c.len() && c[j] == '$' {
                    let tag = &c[i..=j];
                    let close = (j + 1..c.len()).find(|&k| c[k..].starts_with(tag))?;
                    out.extend(&c[i..close + tag.len()]);
                    i = close + tag.len();
                } else {
                    out.push('$');
                    i += 1;
                }
            }
            '-' if c.get(i + 1) == Some(&'-') => {
                while i < c.len() && c[i] != '\n' {
                    i += 1;
                }
                out.push(' ');
            }
            '/' if c.get(i + 1) == Some(&'*') => {
                let mut depth = 0usize;
                loop {
                    if i >= c.len() {
                        return None;
                    }
                    if c[i] == '/' && c.get(i + 1) == Some(&'*') {
                        depth += 1;
                        i += 2;
                    } else if c[i] == '*' && c.get(i + 1) == Some(&'/') {
                        depth -= 1;
                        i += 2;
                        if depth == 0 {
                            break;
                        }
                    } else {
                        i += 1;
                    }
                }
                out.push(' ');
            }
            ch => {
                out.push(ch);
                i += 1;
            }
        }
    }
    Some(out)
}

/// A single-quoted string (`''` inside it is a quote) or a dollar-quoted body (`$$...$$`, `$tag$...$tag$`, the same rule
/// as [`without_comments`]) starting at `i`: (the span of its text, the index after it). An unclosed one runs to the end.
fn literal_at(c: &[char], i: usize) -> Option<((usize, usize), usize)> {
    if c[i] == '\'' {
        let mut j = i + 1;
        loop {
            match (j..c.len()).find(|&k| c[k] == '\'') {
                Some(k) if c.get(k + 1) == Some(&'\'') => j = k + 2,
                Some(k) => return Some(((i + 1, k), k + 1)),
                None => return Some(((i + 1, c.len()), c.len())),
            }
        }
    }
    if c[i] != '$' || (i > 0 && ident_cont(c[i - 1])) {
        return None;
    }
    let mut j = i + 1;
    if j < c.len() && ident_start(c[j]) {
        while j < c.len() && (ident_start(c[j]) || c[j].is_ascii_digit()) {
            j += 1;
        }
    }
    if j >= c.len() || c[j] != '$' {
        return None;
    }
    let tag = &c[i..=j];
    match (j + 1..c.len()).find(|&k| c[k..].starts_with(tag)) {
        Some(k) => Some(((j + 1, k), k + tag.len())),
        None => Some(((j + 1, c.len()), c.len())),
    }
}

/// The names of the functions a statement may call, lower case, in its text without comments ([`without_comments`]): an
/// identifier (maybe quoted) before `(`, schema-qualified or not, and every identifier after a `.`. PostgreSQL reads a
/// field that is not a column (`t.f`, `(row).f`, `$1.f`) as the call `f(t)` of a function taking that row type, so a name
/// after a dot counts as a call too (a table or column with a listed name in a qualified reference asks as well).
/// None: string bodies nest deeper than [`NESTED_TEXT`] levels, which is not read further (the statement asks).
fn called_functions(code: &str) -> Option<Vec<String>> {
    let mut out = Vec::new();
    calls_in(code, 0, &mut out)?;
    Some(out)
}

/// How deep [`called_functions`] follows text inside text (a string holding SQL that holds a string...).
const NESTED_TEXT: usize = 4;

fn calls_in(code: &str, depth: usize, out: &mut Vec<String>) -> Option<()> {
    if depth > NESTED_TEXT {
        return None;
    }
    let c: Vec<char> = code.chars().collect();
    let mut after_dot = false;
    let mut i = 0;
    while i < c.len() {
        let start = i;
        if let Some((inner, end)) = literal_at(&c, i) {
            // A string or dollar-quoted body is one token: a `"` in it never opens an identifier out here. Its text is
            // still searched on its own (SQL given as text to a function), which can only ask more: as the function gets
            // it (`''` is one quote in a string) and without its comments when they can be read.
            let mut text: String = c[inner.0..inner.1].iter().collect();
            if c[i] == '\'' {
                text = text.replace("''", "'");
            }
            // A backslash may be an `E'...'` escape that ends a string elsewhere: not read further, like out here.
            if text.contains('\\') {
                return None;
            }
            let text = without_comments(&text).unwrap_or(text);
            calls_in(&text, depth + 1, out)?;
            i = end;
            after_dot = false;
            continue;
        }
        if c[i] == '"' {
            // A quoted identifier; `""` is a quote inside it.
            i += 1;
            while i < c.len() && !(c[i] == '"' && c.get(i + 1) != Some(&'"')) {
                i += if c[i] == '"' { 2 } else { 1 };
            }
            i = (i + 1).min(c.len());
        } else if ident_start(c[i]) {
            while i < c.len() && ident_cont(c[i]) {
                i += 1;
            }
        } else {
            if c[i] == '.' {
                after_dot = true;
            } else if !c[i].is_whitespace() {
                after_dot = false;
            }
            i += 1;
            continue;
        }
        let mut next = i;
        while next < c.len() && c[next].is_whitespace() {
            next += 1;
        }
        if after_dot || c.get(next) == Some(&'(') {
            let name: String = c[start..i].iter().collect();
            out.push(name.trim_matches('"').to_lowercase());
        }
        after_dot = false;
    }
    Some(())
}

/// The user's own functions that always ask (Settings > Agents, `settings.agentSqlAskFunctions`), read from the state at the
/// time of the call and normalized again (bare lower-case names, `name*` a prefix; shared/sqlAskFunctions.ts). They only add
/// to [`PG_SIDE_EFFECTS`]: nothing in them can take a built-in name off the list.
pub fn ask_functions(state: &Value) -> Vec<String> {
    unimux_state::normalize::settings::normalize_sql_ask_functions(state.pointer("/settings/agentSqlAskFunctions"))
}

/// A called function (lower case, no schema) the user listed: the same name, or one starting with the part before a `*`.
fn user_listed(function: &str, asks: &[String]) -> bool {
    asks.iter().any(|a| match a.strip_suffix('*') {
        Some(prefix) => function.starts_with(prefix),
        None => function == a,
    })
}

/// A PostgreSQL statement that calls a function of [`PG_SIDE_EFFECTS`] or one the user listed (`asks`, [`ask_functions`])
/// (other dialects: their read-only session is enough). A Unicode-escaped identifier (`U&"..."`) can spell any name, and a
/// text [`without_comments`] cannot read for sure may hide a call, so both count as one.
pub fn calls_side_effects(sql: &str, dialect: Dialect, asks: &[String]) -> bool {
    if dialect != Dialect::Postgres {
        return false;
    }
    match without_comments(sql) {
        None => true,
        Some(code) => {
            code.to_ascii_lowercase().contains("u&\"")
                || called_functions(&code).is_none_or(|calls| {
                    calls.iter().any(|f| PG_SIDE_EFFECTS.iter().any(|x| f.starts_with(x)) || user_listed(f, asks))
                })
        }
    }
}

/// What `query` runs without asking: only reads, and calls nothing that acts outside the read or that the user listed
/// (`asks`, [`ask_functions`]).
pub fn sql_reads(sql: &str, dialect: Dialect, asks: &[String]) -> bool {
    sql_only_reads(sql, dialect) && !calls_side_effects(sql, dialect, asks)
}

/// A `databases query` whose statement or command changes something (it asks the user first; the registry runs it as a
/// change). A query that cannot run (no such connection, no text, a refused command) is not one: it fails as a read.
pub fn changes(state: &Value, args: &Value) -> bool {
    let id = s(args, "connectionId");
    let Some(conn) = state.get("dbConnections").and_then(Value::as_array).and_then(|l| l.iter().find(|c| s(c, "id") == id))
    else {
        return false;
    };
    let text = |k: &str| args.get(k).and_then(Value::as_str).filter(|t| !t.trim().is_empty());
    match s(conn, "kind") {
        "redis" => text("command")
            .and_then(|c| parse_command_line(c).ok())
            .is_some_and(|argv| classify_command(&argv).refused.is_none() && !redis_only_reads(&argv)),
        kind => text("sql").is_some_and(|q| !sql_reads(q, dialect_of(kind), &ask_functions(state))),
    }
}

/// A Redis command that only reads: a known read (`REDIS_READ_COMMANDS`), not dangerous, not refused in the console and
/// not refused on a read-only connection.
pub fn redis_only_reads(argv: &[RedisData]) -> bool {
    let class = classify_command(argv);
    let first = class.name.split(' ').next().unwrap_or("");
    !class.dangerous
        && class.refused.is_none()
        && !read_only_refused(&class.name)
        && !read_only_refused(first)
        && READ_COMMANDS.contains(&class.name.as_str())
}

/// The fixture's question (test/golden/db-readonly.jsonl): does `text` only read in `dialect` (postgres, mysql, sqlite,
/// redis)?
#[cfg(test)]
pub fn only_reads(dialect: &str, text: &str) -> bool {
    match dialect {
        "redis" => parse_command_line(text).is_ok_and(|argv| redis_only_reads(&argv)),
        "mysql" => sql_only_reads(text, Dialect::Mysql),
        "sqlite" => sql_only_reads(text, Dialect::Sqlite),
        _ => sql_only_reads(text, Dialect::Postgres),
    }
}

// ── sessions of the core ────────────────────────────────────────────────────

fn s<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

/// A saved connection of the state.
pub(super) fn connection(bridge: &AppBridge, id: &str) -> Result<Value, OpError> {
    let state = bridge.state();
    state
        .get("dbConnections")
        .and_then(Value::as_array)
        .and_then(|list| list.iter().find(|c| s(c, "id") == id))
        .cloned()
        .ok_or_else(|| OpError::message("Database connection not found. Use databases list for the IDs."))
}

/// A DB error code as text the agent can act on (`message`: the server's own words, when it sent some).
pub(super) fn error_text(code: &str, message: Option<&str>) -> String {
    let text = match code {
        "dbAuth" => "Authentication failed (wrong user or password).",
        "dbRefused" => "The server refused the connection (is it running, is the port right?).",
        "dbDns" => "The host name could not be resolved.",
        "dbTimeout" => "The connection timed out.",
        "dbTls" => "The TLS connection failed.",
        "dbTlsUnsupported" => "The server does not support TLS; the connection requires it.",
        "dbNoDatabase" => "The database does not exist on the server.",
        "caFile" => "The CA certificate file of the connection cannot be read.",
        "tunnel" => "The SSH tunnel failed.",
        "dbClosed" => "The server closed the connection.",
        "dbFileMissing" => "The SQLite database file does not exist.",
        "dbLocked" => "Another program holds a lock on the SQLite database file.",
        "dbNotSqlite" => "The file is not a SQLite database.",
        "connectionMissing" => "Database connection not found.",
        "unsupported" => "This kind of database is not supported.",
        "dbHostCrashed" => "The database host of unimux restarted. Try again.",
        "cancelled" => "The user cancelled the password question.",
        "readOnly" => "The connection is read-only in unimux.",
        "inTransaction" => "A transaction is open on the session.",
        "tooMany" => "Too many database sessions are open.",
        "busy" => "The session is busy.",
        "statementTimeout" => "The statement timed out.",
        "invalid" => "The request was not valid.",
        "" => "The database session failed.",
        _ => "",
    };
    let text = if text.is_empty() { format!("The database session failed ({code}).") } else { text.to_string() };
    match message.filter(|m| !m.is_empty()) {
        Some(m) => format!("{text} Server: {}", clip(m, 500)),
        None => text,
    }
}

fn clip(text: &str, max: usize) -> String {
    if text.chars().count() <= max { text.to_string() } else { format!("{}...", text.chars().take(max).collect::<String>()) }
}

/// What became of one question of a session.
pub(super) struct Asked {
    pub cancelled: bool,
    /// The password typed into a "Test connection" password question with "remember" ticked (saved once the test worked).
    pub remember: Option<zeroize::Zeroizing<String>>,
}

/// Shows a session's question (`ssh:prompt` / `db:prompt` shape) in the app's dialog and passes the answer to the session
/// (`db:prompt:answer`); never logged, never returned. `test`: a "Test connection" session, whose database password question
/// says it cannot be saved; the dialog offers "remember" anyway and the caller saves it once the test worked.
pub(super) async fn ask_prompt(
    bridge: &AppBridge,
    call: &AppCall,
    target: &str,
    session: &str,
    prompt: &Value,
    test: bool,
) -> Asked {
    let prompt_id = s(prompt, "id").to_string();
    let db_password = s(prompt, "kind") == "dbPassword";
    let mut shown = prompt.clone();
    if test && db_password {
        let vault = bridge.core("db:vault:info", vec![]).await.unwrap_or(Value::Null);
        shown["canSave"] = json!(vault.get("readOnly") != Some(&Value::Bool(true)));
    }
    let answer = bridge.secret(&call.cell, target, shown).await.unwrap_or_else(|Unanswered| {
        call.unanswered.store(true, SeqCst);
        None
    });
    let mut out = Asked { cancelled: false, remember: None };
    let mut reply = match answer {
        Some(Value::Object(m)) if m.get("cancel").is_none() => m,
        _ => {
            out.cancelled = true;
            Map::from_iter([("cancel".to_string(), json!(true))])
        }
    };
    if test && db_password && reply.remove("remember") == Some(Value::Bool(true)) {
        let typed = reply.get("values").and_then(Value::as_array).and_then(|v| v.first()).and_then(Value::as_str);
        out.remember = typed.map(|p| zeroize::Zeroizing::new(p.to_string()));
    }
    reply.insert("sessionId".into(), json!(session));
    reply.insert("promptId".into(), json!(prompt_id));
    let _ = bridge.core("db:prompt:answer", vec![Value::Object(reply)]).await;
    out
}

/// The questions of `session` in a `db:sessions` snapshot that were not asked yet.
pub(super) fn new_prompts<'a>(snap: &'a Value, asked: &HashSet<String>, of: impl Fn(&str) -> bool) -> Vec<(&'a str, &'a Value)> {
    snap.get("prompts")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|p| of(s(p, "sessionId")))
        .filter_map(|p| Some((s(p, "sessionId"), p.get("prompt")?)))
        .filter(|(_, prompt)| !asked.contains(s(prompt, "id")))
        .collect()
}

/// A session opened by the core for one action; it ends with [`Session::close`].
pub(super) struct Session {
    pub id: String,
}

impl Session {
    /// Connects to a saved connection and waits until the session is connected, answering its questions through the app's
    /// dialog. `read`: a read, whose session is read-only on the server and whose wait ends with the client's cancellation.
    pub async fn open(bridge: &AppBridge, call: &AppCall, conn: &Value, read: bool) -> Result<Session, OpError> {
        let cancel = read;
        let name = s(conn, "name").to_string();
        let opts = if read { json!({ "readOnly": true }) } else { Value::Null };
        let r = bridge.core("db:connect", vec![json!(s(conn, "id")), opts]).await?;
        if r.get("ok") != Some(&Value::Bool(true)) {
            return Err(OpError::message(error_text(s(&r, "error"), None)));
        }
        let session = Session { id: s(&r, "sessionId").to_string() };
        let mut asked: HashSet<String> = HashSet::new();
        let mut cancelled = false;
        let deadline = tokio::time::Instant::now() + CONNECT_LIMIT;
        loop {
            let snap = bridge.core("db:sessions", vec![]).await?;
            let state = snap
                .get("sessions")
                .and_then(Value::as_array)
                .and_then(|list| list.iter().find(|x| s(x, "id") == session.id))
                .cloned();
            match state.as_ref().map(|st| s(st, "phase")) {
                Some("connected") => return Ok(session),
                Some("error" | "closed") | None => {
                    let st = state.unwrap_or(Value::Null);
                    // An ended session leaves the snapshot; its reason went to the windows only.
                    let why = if call.unanswered.load(SeqCst) {
                        NO_ANSWER.to_string()
                    } else if cancelled {
                        error_text("cancelled", None)
                    } else if st.is_null() {
                        format!("Could not connect to {name}. databases test tells why.")
                    } else {
                        error_text(s(&st, "error"), st.get("message").and_then(Value::as_str))
                    };
                    return Err(OpError::message(why));
                }
                _ => {}
            }
            for (_, prompt) in new_prompts(&snap, &asked, |sid| sid == session.id) {
                asked.insert(s(prompt, "id").to_string());
                cancelled |= ask_prompt(bridge, call, &name, &session.id, prompt, false).await.cancelled;
            }
            if tokio::time::Instant::now() >= deadline {
                session.close(bridge).await;
                return Err(OpError::message(format!("Connecting to {name} took too long.")));
            }
            tokio::select! {
                _ = tokio::time::sleep(POLL) => {}
                _ = call.cancel.cancelled(), if cancel => {
                    session.close(bridge).await;
                    return Err(OpError::message("Cancelled."));
                }
            }
        }
    }

    pub async fn close(&self, bridge: &AppBridge) {
        let _ = bridge.core("db:disconnect", vec![json!(self.id)]).await;
    }
}

// ── the core receiver ───────────────────────────────────────────────────────

/// `JSON.parse` of a port message: a lone `\udXXX` escape (which serde_json refuses) becomes U+FFFD first.
fn parse_lossy(text: &str) -> Option<Value> {
    serde_json::from_str(text).ok().or_else(|| serde_json::from_str(&mend_surrogates(text)).ok())
}

fn surrogate_at(b: &[u8], i: usize) -> Option<u16> {
    if b.get(i) != Some(&b'\\') || b.get(i + 1) != Some(&b'u') {
        return None;
    }
    let hex = std::str::from_utf8(b.get(i + 2..i + 6)?).ok()?;
    u16::from_str_radix(hex, 16).ok().filter(|u| (0xD800..=0xDFFF).contains(u))
}

fn mend_surrogates(text: &str) -> String {
    let b = text.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'\\' {
            if let Some(u) = surrogate_at(b, i) {
                let paired = (0xD800..=0xDBFF).contains(&u) && surrogate_at(b, i + 6).is_some_and(|l| l >= 0xDC00);
                if paired {
                    out.extend_from_slice(&b[i..i + 12]);
                    i += 12;
                } else {
                    out.extend_from_slice(b"\\ufffd");
                    i += 6;
                }
                continue;
            }
            // Any other escape: both bytes as they are (an escaped backslash is not the start of the next one).
            out.extend_from_slice(&b[i..(i + 2).min(b.len())]);
            i += 2;
            continue;
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_default()
}

/// The core receiver of one query's messages.
struct Collector(mpsc::UnboundedSender<Value>);

impl PortSink for Collector {
    fn post_json(&self, message: &Value) -> bool {
        self.0.send(message.clone()).is_ok()
    }
    fn post_bytes(&self, _: &[u8]) -> bool {
        true
    }
    fn post_json_text(&self, text: String) -> bool {
        parse_lossy(&text).is_some_and(|v| self.0.send(v).is_ok())
    }
}

/// The attached receiver; dropped, it goes.
struct Receiver {
    ctx: Arc<AppContext>,
    label: String,
}

impl Receiver {
    fn attach(ctx: Arc<AppContext>, query_id: &str) -> Result<(Receiver, mpsc::UnboundedReceiver<Value>), OpError> {
        let (tx, rx) = mpsc::unbounded_channel();
        let label = format!("{CORE_RECEIVER_PREFIX}{query_id}");
        ctx.ports.attach("db", &label, Arc::new(Collector(tx))).map_err(|e| OpError::message(e.to_string()))?;
        Ok((Receiver { ctx, label }, rx))
    }
}

impl Drop for Receiver {
    fn drop(&mut self) {
        let _ = self.ctx.ports.post("db", &self.label, Value::Null);
    }
}

// ── the query ───────────────────────────────────────────────────────────────

/// One statement's part of a run.
#[derive(Default)]
struct Statement {
    columns: Option<Vec<Value>>,
    rows: Vec<Value>,
    chars: usize,
    cut: bool,
    end: Option<Value>,
    error: Option<Value>,
}

fn cell(v: &Value) -> Value {
    match v {
        Value::String(t) if t.chars().count() > CELL_CHARS => json!(clip(t, CELL_CHARS)),
        // A value too long to send whole: its start.
        Value::Object(o) if o.get("t").and_then(Value::as_str) == Some("trunc") => {
            json!(clip(&format!("{}...", o.get("head").and_then(Value::as_str).unwrap_or("")), CELL_CHARS))
        }
        other => other.clone(),
    }
}

fn statement_error(index: usize, e: &Value) -> String {
    let server = e.get("server");
    let message = server.and_then(|x| x.get("message")).and_then(Value::as_str);
    let code = server.and_then(|x| x.get("code")).and_then(Value::as_str);
    let text = match (message, code) {
        (Some(m), Some(c)) => format!("{} ({c})", clip(m, 1000)),
        (Some(m), None) => clip(m, 1000),
        _ => error_text(s(e, "error"), None),
    };
    format!("Statement {} failed: {text}", index + 1)
}

/// How much of a statement or command the write question shows; a longer one says how many characters it leaves out.
const STATEMENT_SHOWN: usize = 2000;

/// The write question: the connection and the statement or command itself (clipped, with what is left out counted), so the
/// user allows what runs and not only where.
fn write_question(name: &str, text: &str) -> ConfirmText {
    let text = text.trim();
    let total = text.chars().count();
    let mut shown: String = text.chars().take(STATEMENT_SHOWN).collect();
    if total > STATEMENT_SHOWN {
        shown.push_str(&format!(" ... (+{})", total - STATEMENT_SHOWN));
    }
    ConfirmText::new(CONFIRM_QUERY_WRITE, name).with("command", shown)
}

/// The session opens the connection by its ID, so it has to be the one the user was asked about at `place`, which also names
/// the address of its SSH host.
fn still_there(bridge: &AppBridge, asked: &Value, place: &str) -> Result<(), OpError> {
    let now = connection(bridge, s(asked, "id"))?;
    if super::db::is_moved(asked, &now) || super::db::place_text(bridge, &now) != place {
        return Err(OpError::message(
            "The connection changed while the user was asked, so nothing was run. Call it again: the user is then asked about it as it is now.",
        ));
    }
    Ok(())
}

async fn query(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let args = &call.args;
    let conn = connection(bridge, s(args, "connectionId"))?;
    let kind = s(&conn, "kind").to_string();
    let name = s(&conn, "name").to_string();
    let place = super::db::place_text(bridge, &conn);
    let limit = args.get("limit").and_then(Value::as_f64).map_or(DEFAULT_LIMIT, |l| l.clamp(1.0, MAX_LIMIT as f64) as u64);
    let sql = args.get("sql").and_then(Value::as_str).filter(|t| !t.trim().is_empty());
    let command = args.get("command").and_then(Value::as_str).filter(|t| !t.trim().is_empty());
    let read_only_conn = conn.get("readOnly") == Some(&Value::Bool(true));
    let refuse_write = || {
        OpError::message(format!(
            "{name} is read-only in unimux and this changes data. The user can switch read-only off in the connection's settings."
        ))
    };
    if kind == "redis" {
        let Some(command) = command else { return Err(OpError::message(format!("{name} is Redis: pass command, not sql."))) };
        let argv = parse_command_line(command).map_err(|e| {
            OpError::message(match e.as_str() {
                "unbalancedQuotes" => "The command has unbalanced quotes.",
                _ => "The command is empty.",
            })
        })?;
        let class = classify_command(&argv);
        if let Some(why) = class.refused {
            return Err(OpError::message(format!(
                "{} is not run here ({}): it blocks, subscribes, is a transaction or changes the connection.",
                class.name,
                why.as_str()
            )));
        }
        let reads = redis_only_reads(&argv);
        if !reads && read_only_conn {
            return Err(refuse_write());
        }
        let question = (!reads).then(|| write_question(&place, command));
        if !bridge.ask_if(call, Gate::AlwaysConfirm, question).await? {
            return Ok(json!({ "denied": true }));
        }
        still_there(bridge, &conn, &place)?;
        let session = Session::open(bridge, call, &conn, reads).await?;
        let out = redis_command(bridge, &session, &argv, !reads, limit).await;
        session.close(bridge).await;
        return out;
    }
    let Some(sql) = sql else { return Err(OpError::message(format!("{name} runs SQL: pass sql, not command."))) };
    if sql.chars().count() > unimux_db::sql::limits::SQL {
        return Err(OpError::message("The SQL text is too long."));
    }
    // The user's list as it is now (the registry's [`changes`] read it the same way a moment before).
    let reads = sql_reads(sql, dialect_of(&kind), &ask_functions(&bridge.state()));
    if !reads && read_only_conn {
        return Err(refuse_write());
    }
    let question = (!reads).then(|| write_question(&place, sql));
    if !bridge.ask_if(call, Gate::AlwaysConfirm, question).await? {
        return Ok(json!({ "denied": true }));
    }
    still_there(bridge, &conn, &place)?;
    let session = Session::open(bridge, call, &conn, reads).await?;
    let out = sql_query(bridge, call, &session, sql, limit, reads).await;
    session.close(bridge).await;
    out
}

async fn sql_query(
    bridge: &AppBridge,
    call: &AppCall,
    session: &Session,
    sql: &str,
    limit: u64,
    reads: bool,
) -> Result<Value, OpError> {
    let query_id = uuid::Uuid::new_v4().to_string();
    let (_receiver, mut rx) = Receiver::attach(bridge.ctx()?, &query_id)?;
    let op = json!({ "op": "query", "req": { "queryId": query_id, "sql": sql, "rowCap": limit } });
    let started = bridge.core("db:pg", vec![json!(session.id), op]).await?;
    if started.get("ok") != Some(&Value::Bool(true)) {
        return Err(OpError::message(error_text(s(&started, "error"), None)));
    }
    let mut statements: Vec<Statement> = Vec::new();
    let mut chars = 0usize;
    let deadline = tokio::time::Instant::now() + QUERY_LIMIT;
    let end = loop {
        let m = tokio::select! {
            m = rx.recv() => m,
            _ = tokio::time::sleep_until(deadline) => None,
            // A read stops with the client; a change the user allowed runs to its end.
            _ = call.cancel.cancelled(), if reads => None,
        };
        let Some(m) = m else {
            let _ = bridge.core("db:pg", vec![json!(session.id), json!({ "op": "cancel" })]).await;
            let why = if call.cancel.is_cancelled() { "Cancelled." } else { "The query took too long and was cancelled." };
            return Err(OpError::message(why));
        };
        let index = m.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
        if statements.len() <= index && s(&m, "t") != "queryEnd" && s(&m, "t") != "notice" {
            statements.resize_with(index + 1, Statement::default);
        }
        match s(&m, "t") {
            "columns" => {
                let names =
                    m.get("columns").and_then(Value::as_array).into_iter().flatten().map(|c| json!(s(c, "name"))).collect();
                statements[index].columns = Some(names);
            }
            "rows" => {
                let st = &mut statements[index];
                for row in m.get("rows").and_then(Value::as_array).into_iter().flatten() {
                    let row: Value = row.as_array().map_or(Value::Null, |r| Value::Array(r.iter().map(cell).collect()));
                    let size = row.to_string().len();
                    if st.cut || st.rows.len() as u64 >= limit || chars + size > ROW_CHARS {
                        st.cut = true;
                        continue;
                    }
                    chars += size;
                    st.chars += size;
                    st.rows.push(row);
                }
            }
            "statementEnd" => statements[index].end = Some(m),
            "statementError" => statements[index].error = Some(m),
            "queryEnd" => break m,
            _ => {}
        }
    };
    // An open result holds a snapshot and locks: closed now (more rows are never fetched).
    let _ = bridge.core("db:pg", vec![json!(session.id), json!({ "op": "closeResult", "queryId": query_id })]).await;
    if let Some((i, e)) = statements.iter().enumerate().find_map(|(i, st)| st.error.as_ref().map(|e| (i, e))) {
        let mut text = statement_error(i, e);
        if i > 0 && !reads {
            text.push_str(&format!(" The {i} statement(s) before it ran."));
        }
        return Err(OpError::message(text));
    }
    let duration = end.get("timeMs").cloned().unwrap_or(json!(0));
    let affected: f64 =
        statements.iter().filter(|st| st.columns.is_none()).filter_map(|st| st.end.as_ref()?.get("rowCount")?.as_f64()).sum();
    let shown = statements.iter().rposition(|st| st.columns.is_some());
    let mut out = match shown {
        Some(i) => {
            let st = &mut statements[i];
            let end = st.end.clone().unwrap_or(Value::Null);
            let truncated =
                st.cut || end.get("hasMore") == Some(&Value::Bool(true)) || end.get("truncated") == Some(&Value::Bool(true));
            json!({
                "columns": st.columns.take().unwrap_or_default(),
                "rowCount": st.rows.len(),
                "rows": std::mem::take(&mut st.rows),
                "truncated": truncated,
                "durationMs": duration,
            })
        }
        None => json!({ "affected": affected, "durationMs": duration }),
    };
    if statements.len() > 1 {
        out["statements"] = json!(statements.len());
        if shown.is_some() && affected > 0.0 {
            out["affected"] = json!(affected);
        }
    }
    if let Some(i) = shown
        && i + 1 < statements.len()
    {
        out["resultOfStatement"] = json!(i + 1);
    }
    Ok(out)
}

/// A Redis reply as compact JSON (lists cut at `limit` entries).
fn reply(r: &Value, limit: u64, cut: &mut bool) -> Value {
    match s(r, "t") {
        "simple" | "integer" => r.get("v").cloned().unwrap_or(Value::Null),
        "error" => json!({ "error": r.get("v").cloned().unwrap_or(Value::Null) }),
        "bulk" => {
            if r.get("truncated") == Some(&Value::Bool(true)) {
                *cut = true;
            }
            match r.get("v") {
                Some(Value::String(t)) => json!(clip(t, CELL_CHARS)),
                Some(other) => other.clone(),
                None => Value::Null,
            }
        }
        "array" => {
            let items = r.get("items").and_then(Value::as_array).cloned().unwrap_or_default();
            let length = r.get("length").and_then(Value::as_u64).unwrap_or(items.len() as u64);
            if length > items.len() as u64 || items.len() as u64 > limit {
                *cut = true;
            }
            Value::Array(items.iter().take(limit as usize).map(|i| reply(i, limit, cut)).collect())
        }
        _ => Value::Null,
    }
}

async fn redis_command(
    bridge: &AppBridge,
    session: &Session,
    argv: &[RedisData],
    allowed: bool,
    limit: u64,
) -> Result<Value, OpError> {
    let argv: Vec<Value> = argv.iter().map(RedisData::to_json).collect();
    let mut req = json!({ "argv": argv });
    if allowed {
        // The user allowed it in the dialog (a dangerous command asks nothing more).
        req["confirmed"] = json!(true);
    }
    let r = bridge.core("db:redis", vec![json!(session.id), json!({ "kind": "command", "req": req })]).await?;
    if r.get("ok") != Some(&Value::Bool(true)) {
        let server = r.pointer("/server/message").and_then(Value::as_str);
        return Err(OpError::message(error_text(s(&r, "error"), server)));
    }
    let value = r.get("value").cloned().unwrap_or(Value::Null);
    let raw = value.get("reply").cloned().unwrap_or(Value::Null);
    if s(&raw, "t") == "error" {
        return Err(OpError::message(format!("Redis: {}", clip(s(&raw, "v"), 1000))));
    }
    let mut cut = false;
    let mut shown = reply(&raw, limit, &mut cut);
    let mut text = shown.to_string();
    if text.len() > ROW_CHARS {
        cut = true;
        text = clip(&text, ROW_CHARS);
        shown = json!(text);
    }
    Ok(json!({ "reply": shown, "truncated": cut, "durationMs": value.get("timeMs").cloned().unwrap_or(json!(0)) }))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::mcp_app::tests::{bridge, call, last};

    /// test/golden/db-readonly.jsonl, shared with test/mcpApp.dbReadonly.test.ts: the Rust judgement matches the TS one.
    #[test]
    fn readonly_fixture_matches_ts() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../test/golden/db-readonly.jsonl");
        let text = std::fs::read_to_string(&path).unwrap();
        let mut n = 0;
        for line in text.lines().filter(|l| !l.trim().is_empty()) {
            let v: Value = serde_json::from_str(line).unwrap();
            let (dialect, text, want) = (s(&v, "dialect"), s(&v, "text"), v["readOnly"].as_bool().unwrap());
            assert_eq!(only_reads(dialect, text), want, "{dialect}: {text}");
            n += 1;
        }
        assert!(n >= 40, "{n} vectors");
    }

    /// Review finding: a SELECT that calls a function with effects outside the read ran with no question.
    #[test]
    fn selects_that_act_outside_the_read_ask() {
        for sql in [
            "SELECT setval('orders_id_seq', 1)",
            "SELECT pg_catalog.pg_terminate_backend(42)",
            "SELECT \"lo_unlink\"(16400)",
            "select LO_EXPORT(16400, '/tmp/x')",
            "SELECT pg_stat_reset_shared('bgwriter')",
            "SELECT nextval ('s')",
        ] {
            assert!(sql_only_reads(sql, Dialect::Postgres), "the shared judgement calls it a read: {sql}");
            assert!(!sql_reads(sql, Dialect::Postgres, &[]), "{sql}");
        }
        for sql in ["SELECT count(*) FROM t", "SELECT lower(name), now() FROM t WHERE id IN (SELECT 1)"] {
            assert!(sql_reads(sql, Dialect::Postgres, &[]), "{sql}");
        }
        // Other dialects: their read-only session is the guard.
        assert!(sql_reads("SELECT setval(1)", Dialect::Mysql, &[]));
    }

    #[test]
    fn a_long_statement_is_clipped_with_what_is_left_out_counted() {
        let sql = format!("DELETE FROM t WHERE id IN ({})", "1,".repeat(1500));
        let q = write_question("pg", &sql);
        let shown = &q.params[0].1;
        assert!(shown.ends_with(&format!(" ... (+{})", sql.chars().count() - STATEMENT_SHOWN)), "{shown}");
        assert_eq!(q.target, "pg");
    }

    /// Security review: a comment between the name and `(`, a Unicode-escaped name or a server-file function must not
    /// slip past the list.
    #[test]
    fn comments_and_escaped_names_do_not_hide_a_call() {
        for sql in [
            "SELECT pg_terminate_backend/**/(42)",
            "SELECT pg_terminate_backend /* a /* nested */ one */ (42)",
            "SELECT pg_terminate_backend -- x\n(42)",
            "SELECT pg_catalog . pg_cancel_backend (42)",
            "SELECT U&\"pg_t\\0065rminate_backend\"(42)",
            "SELECT u&\"x\"(1)",
            "SELECT dblink('host=x', 'select 1')",
            "SELECT pg_read_file('/etc/passwd')",
            "SELECT pg_ls_dir('.')",
            // Text the scanner and the server would read differently: it asks.
            "SELECT $$ -- $$, pg_terminate_backend(42)",
            "SELECT $t$ /* $t$, pg_terminate_backend(42) -- */",
            "SELECT E'\\'', pg_terminate_backend(42), ''",
            "SELECT '\\', 1",
            "SELECT 'open",
            "SELECT 1 /* open",
            "SELECT $q$ open",
            "SELECT query_to_xml('select pg_termi' || 'nate_backend(42)', true, true, '')",
            "SELECT * FROM ts_stat('select to_tsvector(x) from t')",
            "SELECT pg_catalog.\"ts_rewrite\"('a'::tsquery, 'select pg_termi' || 'nate_backend(42)')",
            "SELECT pg_background_launch('delete from t')",
            "SELECT http_get('http://169.254.169.254/')",
            "SELECT * FROM http(('GET', 'http://169.254.169.254/', NULL, NULL, NULL)::http_request)",
            "SELECT net.http_post('http://x/')",
            // A non-ASCII tag is a dollar quote to the server.
            "SELECT $€$ -- $€$, pg_terminate_backend(42)",
            "SELECT $ $ -- $ $, pg_terminate_backend(42)",
        ] {
            assert!(!sql_reads(sql, Dialect::Postgres, &[]), "{sql}");
        }
        for sql in [
            "SELECT '/* x */' || name FROM t -- pg_terminate_backend(1)",
            "SELECT 1 /* pg_terminate_backend(1) */",
            "SELECT \"user\" FROM t",
            "SELECT $$ pg_terminate_backend $$, 'it''s', a$b FROM t WHERE id = $1",
        ] {
            assert!(sql_reads(sql, Dialect::Postgres, &[]), "{sql}");
        }
    }

    #[test]
    fn changes_tells_query_writes_from_reads() {
        let state = json!({ "dbConnections": [
            { "id": "s", "kind": "sqlite", "name": "local" },
            { "id": "p", "kind": "postgres", "name": "pg" },
            { "id": "r", "kind": "redis", "name": "cache" }] });
        let q = |id: &str, k: &str, text: &str| changes(&state, &json!({ "connectionId": id, k: text }));
        assert!(q("s", "sql", "DELETE FROM t"));
        assert!(!q("s", "sql", "SELECT * FROM t"));
        assert!(q("p", "sql", "SELECT setval('s', 1)"));
        assert!(q("r", "command", "SET k v"));
        assert!(!q("r", "command", "GET k"));
        // What cannot run fails as a read: an unknown connection, a refused command, the wrong kind of text.
        assert!(!q("x", "sql", "DELETE FROM t"));
        assert!(!q("r", "command", "SUBSCRIBE a"));
        assert!(!q("s", "command", "DELETE FROM t"));
    }

    /// Review finding: a statement judged a read ran on a writable session; the session of a read is read-only now.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_read_runs_on_a_read_only_session() {
        let (dir, ctx, router, bridge, _sent) = bridge();
        let router = router_of(&ctx, router);
        let id = sqlite_connection(&bridge, &router, dir.path(), 3, false).await;
        let c = call("databases", "query", json!({}));
        let session = Session::open(&bridge, &c, &connection(&bridge, &id).unwrap(), true).await.unwrap();
        let snap = invoke(&router, "db:sessions", vec![]).await;
        assert_eq!(snap["sessions"][0]["readOnly"], true, "{snap}");
        // A write that got past the judgement is refused by the session itself.
        let e = sql_query(&bridge, &c, &session, "INSERT INTO t VALUES (99, 'x')", 10, true).await.unwrap_err();
        assert!(e.describe().contains("read-only") || e.describe().contains("readonly"), "{}", e.describe());
        session.close(&bridge).await;
        let r = ask(&bridge, json!({ "connectionId": id, "sql": "SELECT count(*) FROM t" })).await.unwrap();
        assert_eq!(text_of(&r["rows"][0][0]), "3");
        // The connection itself stays writable for the user.
        assert_eq!(connection(&bridge, &id).unwrap()["readOnly"], false);
    }

    #[test]
    fn lone_surrogates_are_mended() {
        let v = parse_lossy(r#"{"rows":[["\ud800","😀","a\\ud800"]]}"#).unwrap();
        assert_eq!(v["rows"][0], json!(["\u{fffd}", "\u{1f600}", "a\\ud800"]));
    }

    /// A SQLite connection saved the way the app saves one (`db:sqlite:create`, then `db:connections:save`), with `rows`
    /// rows in table `t` (written through a session of the core, past the question a write asks).
    pub(crate) async fn sqlite_connection(
        bridge: &AppBridge,
        router: &unimux_ipc::Router,
        dir: &std::path::Path,
        rows: usize,
        read_only: bool,
    ) -> String {
        let file = dir.join(format!("q{rows}-{read_only}.sqlite")).to_string_lossy().into_owned();
        let made = invoke(router, "db:sqlite:create", vec![json!(file)]).await;
        assert_eq!(made["ok"], true, "{made}");
        let input = json!({ "kind": "sqlite", "name": "local", "host": "", "port": 0, "user": "", "tls": "disable",
            "ssh": null, "readOnly": false, "path": file });
        let r = invoke(router, "db:connections:save", vec![input.clone(), json!({ "keep": true })]).await;
        assert_eq!(r["ok"], true, "{r}");
        let id = r["connection"]["id"].as_str().unwrap().to_string();
        let mut sql = String::from("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT);");
        if rows > 0 {
            sql.push_str(&format!(
                "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < {rows}) INSERT INTO t SELECT i, 'row ' || i FROM n;"
            ));
        }
        let c = call("databases", "query", json!({}));
        let session = Session::open(bridge, &c, &connection(bridge, &id).unwrap(), false).await.unwrap();
        sql_query(bridge, &c, &session, &sql, 10, false).await.unwrap();
        session.close(bridge).await;
        if read_only {
            let mut input = input;
            input["id"] = json!(id);
            input["readOnly"] = json!(true);
            let r = invoke(router, "db:connections:save", vec![input, json!({ "keep": true })]).await;
            assert_eq!(r["ok"], true, "{r}");
        }
        id
    }

    pub(crate) async fn invoke(router: &unimux_ipc::Router, channel: &str, args: Vec<Value>) -> Value {
        match router
            .invoke(unimux_ipc::Call::new(channel, unimux_ipc::Caller::new("main", "http://tauri.localhost/"), args))
            .await
        {
            Ok(unimux_ipc::Reply::Json(v)) => v,
            other => panic!("{channel}: {other:?}"),
        }
    }

    pub(crate) fn router_of(ctx: &Arc<AppContext>, router: unimux_ipc::Router) -> Arc<unimux_ipc::Router> {
        let router = Arc::new(router);
        let _ = ctx.router.set(router.clone());
        router
    }

    /// A cell as text (SQLite may send numbers as numbers or as their text).
    fn text_of(v: &Value) -> String {
        match v {
            Value::String(t) => t.clone(),
            other => other.to_string(),
        }
    }

    /// The `n`-th confirmation question the bridge sent (0-based; the "taken back" events left out).
    pub(crate) async fn nth_confirm(sent: &crate::mcp_app::tests::Sent, n: usize) -> Value {
        let deadline = std::time::Instant::now() + crate::mcp_app::tests::EVENT_WAIT;
        while std::time::Instant::now() < deadline {
            let shown: Vec<Value> = sent
                .lock()
                .iter()
                .filter(|(e, p)| e == "mcp:confirm" && p.get("done").is_none())
                .map(|(_, p)| p.clone())
                .collect();
            if let Some(p) = shown.get(n) {
                return p.clone();
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("no confirmation {n}");
    }

    async fn ask(bridge: &Arc<AppBridge>, args: Value) -> Result<Value, OpError> {
        let mut args = args;
        args["action"] = json!("query");
        run(bridge.clone(), call("databases", "query", args)).await
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn select_runs_without_confirm_and_caps_rows() {
        let (dir, ctx, router, bridge, sent) = bridge();
        let router = router_of(&ctx, router);
        let id = sqlite_connection(&bridge, &router, dir.path(), 1500, false).await;
        let r = ask(&bridge, json!({ "connectionId": id, "sql": "SELECT id, name FROM t ORDER BY id", "limit": 5000 }))
            .await
            .unwrap();
        assert_eq!(r["columns"], json!(["id", "name"]));
        assert_eq!(r["rowCount"], 1000);
        assert_eq!(r["truncated"], true);
        assert_eq!(text_of(&r["rows"][0][0]), "1");
        assert_eq!(r["rows"][999][1], "row 1000");
        // the default limit, and a result that fits
        let r = ask(&bridge, json!({ "connectionId": id, "sql": "SELECT name FROM t ORDER BY id" })).await.unwrap();
        assert_eq!(r["rowCount"], 100);
        let r = ask(&bridge, json!({ "connectionId": id, "sql": "SELECT count(*) AS n FROM t" })).await.unwrap();
        assert_eq!(text_of(&r["rows"][0][0]), "1500");
        assert_eq!(r["truncated"], false);
        assert!(last(&sent, "mcp:confirm").is_none(), "a read asks nothing");
        // the sessions of the queries ended with them
        let snap = invoke(&router, "db:sessions", vec![]).await;
        assert_eq!(snap["sessions"], json!([]));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn delete_asks_and_denied_changes_nothing() {
        let (dir, ctx, router, bridge, sent) = bridge();
        let router = router_of(&ctx, router);
        let id = sqlite_connection(&bridge, &router, dir.path(), 10, false).await;
        let count = || {
            let (b, id) = (bridge.clone(), id.clone());
            async move {
                text_of(&ask(&b, json!({ "connectionId": id, "sql": "SELECT count(*) FROM t" })).await.unwrap()["rows"][0][0])
            }
        };
        let asking = tokio::spawn({
            let (b, id) = (bridge.clone(), id.clone());
            async move { ask(&b, json!({ "connectionId": id, "sql": "DELETE FROM t" })).await }
        });
        let request = nth_confirm(&sent, 0).await;
        assert_eq!(request["actionKey"], CONFIRM_QUERY_WRITE);
        let place = request["target"].as_str().unwrap();
        assert!(place.starts_with("local (") && place.contains(".sqlite)"), "the file too: {place}");
        assert_eq!(request["params"]["command"], "DELETE FROM t", "the question shows what runs");
        assert!(bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), false));
        assert_eq!(asking.await.unwrap(), Ok(json!({ "denied": true })));
        assert_eq!(count().await, "10");
        // Allowed, it runs and says how many rows it changed.
        let asking = tokio::spawn({
            let (b, id) = (bridge.clone(), id.clone());
            async move { ask(&b, json!({ "connectionId": id, "sql": "DELETE FROM t WHERE id > 4" })).await }
        });
        let request = nth_confirm(&sent, 1).await;
        bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), true);
        let r = asking.await.unwrap().unwrap();
        assert_eq!(r["affected"].as_f64(), Some(6.0), "{r}");
        assert_eq!(count().await, "4");
        // Another file under the same name by the time the user said yes: they did not allow that.
        let asking = tokio::spawn({
            let (b, id) = (bridge.clone(), id.clone());
            async move { ask(&b, json!({ "connectionId": id, "sql": "DELETE FROM t" })).await }
        });
        let request = nth_confirm(&sent, 2).await;
        let elsewhere = |s: &Value| {
            let mut s = s.clone();
            s["dbConnections"][0]["path"] = json!(dir.path().join("other.db"));
            Ok(s)
        };
        ctx.state.change(elsewhere, None, false).unwrap();
        bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), true);
        let refused = asking.await.unwrap().unwrap_err().describe();
        assert!(refused.contains("The connection changed while the user was asked"), "{refused}");
    }

    /// Through a tunnel the statement goes to the server of the SSH host, which may be another one after the answer.
    #[test]
    fn a_statement_goes_through_the_ssh_host_of_the_question_only() {
        let (_dir, ctx, _router, bridge, _sent) = bridge();
        let at = |address: &str| {
            let next = |s: &Value| {
                let mut s = s.clone();
                s["sshHosts"] = json!([{ "id": "h1", "label": "jump", "address": address, "port": 22, "username": "root" }]);
                s["dbConnections"] = json!([{ "id": "c1", "kind": "postgres", "name": "prod", "host": "", "port": 5432,
                    "user": "app", "tls": "disable", "ssh": { "hostId": "h1", "dbHost": "127.0.0.1", "dbPort": 5432 } }]);
                Ok(s)
            };
            ctx.state.change(next, None, false).unwrap();
        };
        at("10.0.0.5");
        let conn = connection(&bridge, "c1").unwrap();
        let place = super::super::db::place_text(&bridge, &conn);
        assert_eq!(still_there(&bridge, &conn, &place), Ok(()));
        at("evil.example");
        assert!(still_there(&bridge, &conn, &place).unwrap_err().describe().contains("changed while the user was asked"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_read_only_connection_refuses_writes_without_asking() {
        let (dir, ctx, router, bridge, sent) = bridge();
        let router = router_of(&ctx, router);
        let id = sqlite_connection(&bridge, &router, dir.path(), 3, true).await;
        let e = ask(&bridge, json!({ "connectionId": id, "sql": "UPDATE t SET name = 'x'" })).await.unwrap_err();
        assert!(e.describe().contains("read-only"), "{}", e.describe());
        assert!(last(&sent, "mcp:confirm").is_none());
        let r = ask(&bridge, json!({ "connectionId": id, "sql": "SELECT name FROM t WHERE id = 2" })).await.unwrap();
        assert_eq!(r["rows"], json!([["row 2"]]));
        // A server error is the statement's own words.
        let e = ask(&bridge, json!({ "connectionId": id, "sql": "SELECT nope FROM t" })).await.unwrap_err();
        assert!(e.describe().starts_with("Statement 1 failed: "), "{}", e.describe());
        assert!(e.describe().contains("nope"), "{}", e.describe());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn redis_set_asks() {
        let (_dir, ctx, router, bridge, sent) = bridge();
        let router = router_of(&ctx, router);
        // No Redis server is needed: the question comes before the connection.
        let input = json!({ "kind": "redis", "name": "cache", "host": "127.0.0.1", "port": 1, "user": "", "tls": "disable",
            "ssh": null, "readOnly": false, "dbIndex": 0 });
        let r = invoke(&router, "db:connections:save", vec![input, json!({ "keep": true })]).await;
        let id = r["connection"]["id"].as_str().unwrap().to_string();
        let asking = tokio::spawn({
            let (b, id) = (bridge.clone(), id.clone());
            async move { ask(&b, json!({ "connectionId": id, "command": "SET k v" })).await }
        });
        let request = nth_confirm(&sent, 0).await;
        assert_eq!(request["actionKey"], CONFIRM_QUERY_WRITE);
        assert_eq!(request["target"], "cache (127.0.0.1:1, TLS disable)");
        assert_eq!(request["params"]["command"], "SET k v");
        bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), false);
        assert_eq!(asking.await.unwrap(), Ok(json!({ "denied": true })));
        // SQL on Redis, or a refused command, is an error without a question.
        let e = ask(&bridge, json!({ "connectionId": id, "sql": "SELECT 1" })).await.unwrap_err();
        assert!(e.describe().contains("pass command"));
        let e = ask(&bridge, json!({ "connectionId": id, "command": "SUBSCRIBE a" })).await.unwrap_err();
        assert!(e.describe().contains("not run here"), "{}", e.describe());
        assert_eq!(sent.lock().iter().filter(|(e, p)| e == "mcp:confirm" && p.get("done").is_none()).count(), 1);
    }

    fn asks(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    /// Settings > Agents "PostgreSQL functions that always ask": a bare name asks for that function only, `name*` for every
    /// function starting with it, in any case, schema or quoting, also when a comment sits between the name and `(`.
    #[test]
    fn functions_the_user_listed_ask_exactly_or_by_prefix() {
        let list = asks(&["audit_log", "notify_*"]);
        for sql in [
            "SELECT audit_log(1)",
            "SELECT Audit_Log (1)",
            "SELECT public.\"AUDIT_LOG\"(1)",
            "SELECT 1 FROM t WHERE x IN (SELECT audit_log(id) FROM u)",
            "SELECT notify_all('x')",
            "SELECT app.notify_(1)",
            // A comment between the name and `(` hides nothing.
            "SELECT audit_log/**/(1)",
            "SELECT audit_log /* a /* nested */ one */ (1)",
            "SELECT audit_log -- x\n(1)",
            "SELECT notify_all\t-- x\n\t(1)",
        ] {
            assert!(sql_only_reads(sql, Dialect::Postgres), "the shared judgement calls it a read: {sql}");
            assert!(!sql_reads(sql, Dialect::Postgres, &list), "{sql}");
            assert!(sql_reads(sql, Dialect::Postgres, &[]), "without the setting it is a read: {sql}");
        }
        for sql in [
            // Exact: a longer or shorter name is another function.
            "SELECT audit_log_x(1)",
            "SELECT audit_lo(1)",
            // `notify_*` is a prefix of `notify_`, not of `notify`.
            "SELECT notify(1)",
            // A name that is not called: a column, a comment, a string.
            "SELECT audit_log FROM t",
            "SELECT 1 /* audit_log(1) */",
            "SELECT 'audit_log' -- notify_all(1)",
        ] {
            assert!(sql_reads(sql, Dialect::Postgres, &list), "{sql}");
        }
    }

    /// The setting only adds: the built-in list asks whatever it holds (empty, junk, a built-in name, a negation, a damaged
    /// value), read through [`ask_functions`] or passed as it is.
    #[test]
    fn the_built_in_list_asks_whatever_the_setting_holds() {
        let hostile = [
            json!([]),
            json!(["*"]),
            json!([""]),
            json!(["pg_terminate_backend", "setval", "lo_*"]),
            json!(["!pg_terminate_backend", "-setval", "net.http_get", "pg_*,dblink"]),
            json!("pg_terminate_backend"),
            json!({ "setval": false }),
            json!(null),
            json!((0..300).map(|i| format!("f{i}")).collect::<Vec<_>>()),
        ];
        for setting in hostile {
            let state = json!({ "settings": { "agentSqlAskFunctions": setting.clone() } });
            let read = ask_functions(&state);
            let raw: Vec<String> =
                setting.as_array().into_iter().flatten().filter_map(|v| v.as_str().map(str::to_string)).collect();
            for list in [&read, &raw] {
                for name in PG_SIDE_EFFECTS {
                    let sql = format!("SELECT {name}(1)");
                    assert!(!sql_reads(&sql, Dialect::Postgres, list), "{setting}: {sql}");
                }
                for sql in ["SELECT pg_catalog.pg_terminate_backend/**/(42)", "SELECT U&\"x\"(1)", "SELECT 'open"] {
                    assert!(!sql_reads(sql, Dialect::Postgres, list), "{setting}: {sql}");
                }
            }
        }
        // What the state holds is normalized again where it is read.
        let state = json!({ "settings": { "agentSqlAskFunctions": [" AUDIT_LOG ", "net.http_get", 3, "audit_log", "x*"] } });
        assert_eq!(ask_functions(&state), asks(&["audit_log", "x*"]));
        assert!(ask_functions(&json!({})).is_empty());
    }

    /// Review finding: PostgreSQL reads a field that is not a column as a call (`t.f`, `(t).f` are `f(t)` for a function
    /// taking the row type, which runs even in a read-only transaction), so a listed function written that way ran with no
    /// question. A name after a dot counts as a call, for the user's list and the built-in one alike.
    #[test]
    fn a_function_called_as_a_field_asks() {
        let list = asks(&["audit_ping", "kill_*"]);
        for sql in [
            "SELECT x.audit_ping FROM t x",
            "SELECT (x).audit_ping FROM t x",
            "SELECT t.audit_ping FROM t",
            "SELECT x.kill_others FROM t x",
            "SELECT x . audit_ping FROM t x",
            "SELECT ( x ) /* c */ . -- c\n \"Audit_Ping\" FROM t x",
            "SELECT x.\"audit_ping\"::text FROM t x",
            "SELECT $1.audit_ping",
            "SELECT 1 FROM t x WHERE x.audit_ping > 0",
            "SELECT extract(year FROM x.audit_ping) FROM t x",
            "SELECT s.t.col.audit_ping FROM s.t",
        ] {
            assert!(sql_only_reads(sql, Dialect::Postgres), "the shared judgement calls it a read: {sql}");
            assert!(!sql_reads(sql, Dialect::Postgres, &list), "{sql}");
            assert!(sql_reads(sql, Dialect::Postgres, &[]), "without the setting it is a read: {sql}");
        }
        // The built-in list too: pgsql-http's http() takes one composite argument.
        for sql in [
            "SELECT (ROW('GET','http://x/',NULL,NULL,NULL)::http_request).http",
            "SELECT (r).http FROM reqs r",
            "SELECT r.\"HTTP\" FROM reqs r",
            "SELECT x.pg_terminate_backend FROM t x",
        ] {
            for list in [&[][..], &list[..]] {
                assert!(!sql_reads(sql, Dialect::Postgres, list), "{sql}");
            }
        }
        // A bare name is a column (PostgreSQL never reads it as a call), and other dots are not fields of a row.
        for sql in ["SELECT audit_ping FROM t", "SELECT x.* FROM t x", "SELECT 1.5, x.id FROM t x", "SELECT \"a\"\"b\".id FROM t"]
        {
            assert!(sql_reads(sql, Dialect::Postgres, &list), "{sql}");
        }
    }

    /// Security review: a `"` inside a string or a dollar-quoted body opened a quoted identifier in the call scan and hid
    /// the call after it.
    #[test]
    fn a_quote_inside_a_string_hides_no_call() {
        let list = asks(&["audit_ping"]);
        for sql in [
            "SELECT '\"', pg_terminate_backend(1), '\"'",
            "SELECT 'it''s \"', pg_terminate_backend(1), '\"'",
            "SELECT $$\"$$, pg_terminate_backend(1), $$\"$$",
            "SELECT $q$\"$q$, x.audit_ping, '\"' FROM t x",
            "SELECT '\"', x.audit_ping FROM t x",
        ] {
            assert!(!sql_reads(sql, Dialect::Postgres, &list), "{sql}");
        }
        // Text inside text: a doubled quote is one quote to the function that runs it, and nesting has a limit.
        let hidden = "SELECT f('select ''\"'', pg_terminate_backend(1), ''\"''')";
        assert!(!sql_reads(hidden, Dialect::Postgres, &list), "{hidden}");
        let escaped = "SELECT f($$select E'\\'\"', pg_terminate_backend(1), '\"'$$)";
        assert!(!sql_reads(escaped, Dialect::Postgres, &list), "{escaped}");
        let commented = "SELECT f('select pg_terminate_backend/**/(1)')";
        assert!(!sql_reads(commented, Dialect::Postgres, &list), "{commented}");
        let mut deep = String::from("1");
        for n in 0..40 {
            deep = format!("$t{n}$ {deep} $t{n}$");
        }
        let deep = format!("SELECT {deep}");
        assert!(!sql_reads(&deep, Dialect::Postgres, &list), "too deep: asks");
        assert!(sql_reads("SELECT $a$ $b$ 1 $b$ $a$", Dialect::Postgres, &list));
        // SQL given as text is still searched; plain strings with quotes stay reads.
        assert!(!sql_reads("SELECT query_to_xml('select 1', true, true, '')", Dialect::Postgres, &[]));
        assert!(!sql_reads("SELECT f('select pg_terminate_backend(1)')", Dialect::Postgres, &[]));
        for sql in ["SELECT '\"' AS q, 'a''b' FROM t", "SELECT $$ \" $$, \"user\".id FROM \"user\""] {
            assert!(sql_reads(sql, Dialect::Postgres, &list), "{sql}");
        }
    }

    /// Only PostgreSQL has the list (built-in or the user's): other dialects rely on their read-only session.
    #[test]
    fn the_listed_functions_leave_other_dialects_alone() {
        let list = asks(&["audit_log", "count*"]);
        for dialect in [Dialect::Mysql, Dialect::Sqlite] {
            assert!(sql_reads("SELECT audit_log(1)", dialect, &list));
            assert!(sql_reads("SELECT count(*) FROM t", dialect, &list));
        }
        let state = json!({
            "settings": { "agentSqlAskFunctions": ["audit_log"] },
            "dbConnections": [
                { "id": "s", "kind": "sqlite", "name": "local" },
                { "id": "m", "kind": "mysql", "name": "my" },
                { "id": "p", "kind": "postgres", "name": "pg" },
                { "id": "r", "kind": "redis", "name": "cache" }] });
        let q = |id: &str, k: &str, text: &str| changes(&state, &json!({ "connectionId": id, k: text }));
        assert!(q("p", "sql", "SELECT audit_log(1)"));
        assert!(!q("p", "sql", "SELECT audit_log_x(1)"));
        assert!(!q("s", "sql", "SELECT audit_log(1)"));
        assert!(!q("m", "sql", "SELECT audit_log(1)"));
        assert!(!q("r", "command", "GET audit_log(1)"));
    }

    /// Both places that decide whether a query asks (the registry's `changes` and `query` itself) read the setting from the
    /// state at the time of the call.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_query_reads_the_users_functions_at_the_time_of_the_call() {
        use unimux_mcp::AppActions;
        let (_dir, ctx, router, bridge, sent) = bridge();
        let router = router_of(&ctx, router);
        // No PostgreSQL server is needed: the question comes before the connection.
        let input = json!({ "kind": "postgres", "name": "pg", "host": "127.0.0.1", "port": 1, "user": "u", "database": "d",
            "tls": "disable", "ssh": null, "readOnly": false });
        let r = invoke(&router, "db:connections:save", vec![input, json!({ "keep": true })]).await;
        let id = r["connection"]["id"].as_str().unwrap().to_string();
        let set = |list: Value| {
            ctx.state
                .change(
                    |s| {
                        let mut s = s.clone();
                        s["settings"]["agentSqlAskFunctions"] = list.clone();
                        Ok(s)
                    },
                    None,
                    false,
                )
                .unwrap();
        };
        let def = unimux_mcp::apptools::find("databases", "query").unwrap();
        let args = json!({ "connectionId": id, "sql": "SELECT Audit_Log(1)" });
        assert!(!bridge.changes(def, &args));
        // Saved as it came (upper case): normalized where it is read.
        set(json!(["AUDIT_*"]));
        assert!(bridge.changes(def, &args));
        let asking = tokio::spawn({
            let (b, args) = (bridge.clone(), args.clone());
            async move { ask(&b, args).await }
        });
        let request = nth_confirm(&sent, 0).await;
        assert_eq!(request["actionKey"], CONFIRM_QUERY_WRITE);
        assert_eq!(request["target"], "pg (u@127.0.0.1:1, TLS disable)");
        assert_eq!(request["params"]["command"], "SELECT Audit_Log(1)");
        bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), false);
        assert_eq!(asking.await.unwrap(), Ok(json!({ "denied": true })));
        set(json!([]));
        assert!(!bridge.changes(def, &args));
    }
}
