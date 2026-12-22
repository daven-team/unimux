//! "Testuj" of an MCP server: starts it (or connects to it) as an agent would, lists its tools and ends it. The error texts
//! are Polish message keys, except what the server itself said and `HTTP <status>`.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tokio::io::{AsyncBufRead, AsyncWrite, AsyncWriteExt, BufReader};
use unimux_agents::cli::Os;
use unimux_agents::cli::status::{
    clean_env, executable_names_for, get_env, join_path, known_cli_dirs, merge_paths, registry_path_entries, sort_versions_desc,
    split_path, strip_ansi, versioned_cli_dirs,
};
use unimux_agents::cli::system::{process_env, read_registry_path};
use unimux_agents::launch::direct::piped_program;
use unimux_agents::launch::user_mcp::{EnvPair, McpTransport, ResolvedMcpServer};
use unimux_core::js_json;
use unimux_exec::{LineReader, MAX_LINE, PipedChild, PipedOptions, Program, spawn_piped};
use unimux_net::{FetchError, HttpClient, Method, Request, Url};

/// The longest a test may take; [`TIMED_OUT`] names it.
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(15);
const PROTOCOL_VERSION: &str = "2025-06-18";
const MAX_PAGES: usize = 5;
/// The longest answer of an HTTP server.
const MAX_ANSWER: u64 = 16 * 1024 * 1024;
/// The characters shown of a server's error message and of the end of its stderr.
const ERROR_SHOWN: usize = 1000;
const STDERR_SHOWN: usize = 4000;

const TIMED_OUT: &str = "Serwer nie odpowiedział w ciągu 15 s.";
const ENDED: &str = "Serwer zakończył działanie, zanim odpowiedział.";
const NOT_FOUND: &str = "Nie znaleziono polecenia serwera.";
const NOT_STARTED: &str = "Nie udało się uruchomić polecenia serwera.";
const NO_CONNECTION: &str = "Nie udało się połączyć z serwerem.";
const CUT_OFF: &str = "Połączenie z serwerem zostało przerwane.";
const BAD_ADDRESS: &str = "Adres lub nagłówki serwera są nieprawidłowe.";
const REDIRECTED: &str = "Serwer przekierowuje na inny adres.";
const NOT_MCP: &str = "Serwer odpowiedział, ale nie w protokole MCP.";
/// The definition lacks what a test needs (a name, a command or an address).
pub const INCOMPLETE: &str = "Ustawienia serwera są niepełne.";

/// `McpServerTestResult` of `src/shared/mcpServers.ts`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum McpServerTestResult {
    Tools { tools: Vec<String>, ms: u64 },
    Failed { error: String, stderr_tail: Option<String> },
}

impl McpServerTestResult {
    pub fn failed(error: &str) -> Self {
        McpServerTestResult::Failed { error: error.to_string(), stderr_tail: None }
    }

    pub fn to_json(&self) -> Value {
        match self {
            McpServerTestResult::Tools { tools, ms } => json!({ "ok": true, "tools": tools, "ms": ms }),
            McpServerTestResult::Failed { error, stderr_tail: None } => json!({ "ok": false, "error": error }),
            McpServerTestResult::Failed { error, stderr_tail: Some(tail) } => {
                json!({ "ok": false, "error": error, "stderrTail": tail })
            }
        }
    }
}

/// Tests the server; never longer than [`PROBE_TIMEOUT`]. What it started is gone when this returns.
pub async fn probe(def: &ResolvedMcpServer, cwd: Option<&Path>, http: &HttpClient) -> McpServerTestResult {
    let started = Instant::now();
    let (outcome, stderr) = match def.def.transport {
        McpTransport::Stdio => match start(def, cwd).await {
            Ok(child) => probe_child(child).await,
            Err(error) => (Err(error), String::new()),
        },
        McpTransport::Http => (probe_http(def, http).await, String::new()),
    };
    let ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    result_of(outcome, &stderr, ms, &def.secret_values)
}

/// The answer for the user, without the values of the secrets.
fn result_of(outcome: Result<Vec<String>, String>, stderr: &str, ms: u64, secrets: &[EnvPair]) -> McpServerTestResult {
    match outcome {
        Ok(tools) => McpServerTestResult::Tools { tools, ms },
        Err(error) => {
            let error = redact(&error, secrets).chars().take(ERROR_SHOWN).collect();
            // Cut after the values are gone: a part of one would not be found.
            let stderr = redact(&strip_ansi(stderr), secrets);
            let stderr = stderr.trim();
            let tail: String = stderr.chars().skip(stderr.chars().count().saturating_sub(STDERR_SHOWN)).collect();
            McpServerTestResult::Failed { error, stderr_tail: Some(tail).filter(|t| !t.is_empty()) }
        }
    }
}

/// `text` with `***` for every secret value: as it is, as it stands inside a JSON text, and the token of a header value such
/// as `Bearer <token>`.
fn redact(text: &str, secrets: &[EnvPair]) -> String {
    let mut forms: Vec<String> = Vec::new();
    for value in secrets.iter().map(|s| s.value.as_str()) {
        let json = js_json::stringify(&Value::from(value));
        let token = value.split_once(' ').map(|(_, token)| token.trim()).filter(|t| t.len() >= 8);
        forms.extend([value, &json[1..json.len() - 1], token.unwrap_or_default()].map(String::from));
    }
    forms.retain(|f| !f.is_empty());
    // A value may be a part of another one.
    forms.sort_by_key(|f| std::cmp::Reverse(f.len()));
    forms.iter().fold(text.to_string(), |text, form| text.replace(form, "***"))
}

async fn bounded(probe: impl Future<Output = Result<Vec<String>, String>>) -> Result<Vec<String>, String> {
    tokio::time::timeout(PROBE_TIMEOUT, probe).await.unwrap_or_else(|_| Err(TIMED_OUT.into()))
}

// ---- the protocol -------------------------------------------------------------------------------------------------

/// How the messages reach the server.
trait Link {
    /// Sends a request; its answer (a JSON-RPC message with `result` or `error`).
    async fn request(&mut self, method: &str, params: Value) -> Result<Value, String>;
    /// Sends `notifications/initialized`; the server speaks protocol `version`.
    async fn initialized(&mut self, version: &str) -> Result<(), String>;
}

fn request_json(id: u64, method: &str, params: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params })
}

fn initialized_json() -> Value {
    json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })
}

/// Whether `message` answers the request `id` (a server may use the same number for a request of its own).
fn answers(message: &Value, id: u64) -> bool {
    message.get("method").is_none() && message.get("id").and_then(Value::as_u64) == Some(id)
}

fn result(answer: &Value) -> Result<&Value, String> {
    match answer.get("error") {
        Some(error) => Err(error["message"].as_str().filter(|m| !m.trim().is_empty()).unwrap_or(NOT_MCP).to_string()),
        None => answer.get("result").ok_or_else(|| NOT_MCP.to_string()),
    }
}

/// The names of the server's tools, of at most [`MAX_PAGES`] pages.
async fn list_tools(link: &mut impl Link) -> Result<Vec<String>, String> {
    let client = json!({ "name": "unimux", "version": env!("CARGO_PKG_VERSION") });
    let hello = json!({ "protocolVersion": PROTOCOL_VERSION, "capabilities": {}, "clientInfo": client });
    let answer = link.request("initialize", hello).await?;
    link.initialized(result(&answer)?["protocolVersion"].as_str().unwrap_or(PROTOCOL_VERSION)).await?;
    let mut tools = Vec::new();
    let mut params = json!({});
    for _ in 0..MAX_PAGES {
        let answer = link.request("tools/list", params).await?;
        // "Method not found": a server of resources or prompts only.
        if answer["error"]["code"] == -32601 {
            break;
        }
        let page = result(&answer)?;
        let items = page["tools"].as_array().ok_or(NOT_MCP)?;
        tools.extend(items.iter().filter_map(|t| t["name"].as_str()).map(String::from));
        let Some(cursor) = page["nextCursor"].as_str().filter(|c| !c.is_empty()) else { break };
        params = json!({ "cursor": cursor });
    }
    Ok(tools)
}

// ---- stdio --------------------------------------------------------------------------------------------------------

/// One JSON-RPC message per line.
struct LineLink<R, W> {
    lines: LineReader<R>,
    writer: W,
    last_id: u64,
}

impl<R: AsyncBufRead + Unpin, W: AsyncWrite + Unpin> LineLink<R, W> {
    async fn write(&mut self, message: &Value) -> Result<(), String> {
        let ended = |_| ENDED.to_string();
        self.writer.write_all(format!("{message}\n").as_bytes()).await.map_err(ended)?;
        self.writer.flush().await.map_err(ended)
    }
}

impl<R: AsyncBufRead + Unpin, W: AsyncWrite + Unpin> Link for LineLink<R, W> {
    async fn request(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.last_id += 1;
        self.write(&request_json(self.last_id, method, params)).await?;
        loop {
            let Some(Ok(line)) = self.lines.next_line().await else { return Err(ENDED.into()) };
            // Many servers (and npx in front of them) also print plain text.
            let Some(message) = serde_json::from_str::<Value>(&line).ok().filter(Value::is_object) else { continue };
            if answers(&message, self.last_id) {
                return Ok(message);
            }
            // A question of the server: it may wait for the answer.
            if let (Some(method), Some(id)) = (message["method"].as_str(), message.get("id")) {
                let answer = match method {
                    "ping" => json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
                    _ => json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": "Method not found" } }),
                };
                self.write(&answer).await?;
            }
        }
    }

    async fn initialized(&mut self, _version: &str) -> Result<(), String> {
        self.write(&initialized_json()).await
    }
}

/// The names of the tools of a server on these pipes. Waits as long as the server does: [`probe`] bounds it.
pub async fn probe_io<R: AsyncBufRead + Unpin, W: AsyncWrite + Unpin>(reader: R, writer: W) -> Result<Vec<String>, String> {
    list_tools(&mut LineLink { lines: LineReader::new(reader, MAX_LINE), writer, last_id: 0 }).await
}

/// The outcome of the probe and what the server wrote to stderr; its process tree is killed.
async fn probe_child(child: PipedChild) -> (Result<Vec<String>, String>, String) {
    let (stdin, stdout, mut child) = child.split();
    let outcome = bounded(probe_io(BufReader::new(stdout), stdin)).await;
    if matches!(&outcome, Err(error) if error == ENDED) {
        // It may still be writing why.
        let _ = tokio::time::timeout(Duration::from_millis(500), child.wait()).await;
    }
    child.kill_tree();
    if outcome.is_err() {
        // A task of its own reads stderr: it gets a moment for the rest.
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    (outcome, child.stderr_tail())
}

/// Starts a stdio server with its variables and secrets in the environment.
async fn start(server: &ResolvedMcpServer, cwd: Option<&Path>) -> Result<PipedChild, String> {
    let (command, args) = (server.def.command.clone().unwrap_or_default(), server.def.args.clone());
    let dir = cwd.map(Path::to_path_buf);
    let lookup = move || {
        let env = clean_env(&process_env());
        let path = search_path(&env);
        let file = find_program(&command, &path, get_env(&env, "PATHEXT", Os::current()), dir.as_deref()).ok_or(NOT_FOUND)?;
        let program = piped_program(&file, &args).ok_or(NOT_STARTED)?;
        Ok::<(Program, String), &str>((program, join_path(&path, Os::current())))
    };
    let (program, path) = tokio::task::spawn_blocking(lookup).await.map_err(|_| NOT_STARTED)??;
    let own = server.def.env.iter().chain(&server.secret_values).map(|p| (p.name.as_str().into(), p.value.as_str().into()));
    let options = PipedOptions {
        cwd: cwd.map(Path::to_path_buf),
        extra_env: std::iter::once(("PATH".into(), path.into())).chain(own).collect(),
        ..PipedOptions::default()
    };
    spawn_piped(&program, &options).map_err(|_| NOT_STARTED.to_string())
}

/// The folders of the programs a cell finds: the app's PATH, on Windows also the PATH of the registry (Node may be newer than
/// this run of the app), then the usual folders of command line tools, which the login shell of a Mac adds and the app itself
/// does not get. Relative entries are left out.
fn search_path(env: &[(String, String)]) -> Vec<String> {
    let os = Os::current();
    let mut dirs = split_path(get_env(env, "PATH", os), os);
    if let Some(registry) = read_registry_path() {
        dirs = merge_paths(&dirs, &registry_path_entries(&registry, env), os);
    }
    let home = unimux_core::home::home_dir().to_string_lossy().into_owned();
    dirs = merge_paths(&dirs, &known_cli_dirs(os, env, &home), os);
    let newest = versioned_cli_dirs(os, &home).into_iter().filter_map(|(root, suffix)| {
        let versions: Vec<String> =
            std::fs::read_dir(&root).ok()?.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        let dir = Path::new(&root).join(sort_versions_desc(&versions).first()?).join(suffix);
        Some(dir.to_string_lossy().into_owned())
    });
    dirs = merge_paths(&dirs, &newest.collect::<Vec<_>>(), os);
    dirs.retain(|d| Path::new(d).is_absolute());
    dirs
}

/// The file of `command`: a path as it is (a relative one from `cwd`), else the first match in `dirs`. On Windows with the
/// extensions of PATHEXT when it has none of its own.
fn find_program(command: &str, dirs: &[String], path_ext: Option<&str>, cwd: Option<&Path>) -> Option<PathBuf> {
    if command.trim().is_empty() {
        return None;
    }
    let mut names = executable_names_for(command, Os::current(), path_ext);
    if cfg!(windows) && Path::new(command).extension().is_some() {
        names.insert(0, command.to_string());
    }
    let is_path = command.contains(std::path::is_separator);
    let dirs = if is_path { vec![cwd.unwrap_or(Path::new("")).to_path_buf()] } else { dirs.iter().map(PathBuf::from).collect() };
    dirs.iter().flat_map(|dir| names.iter().map(|name| dir.join(name))).find(|file| file.is_file())
}

// ---- HTTP ---------------------------------------------------------------------------------------------------------

/// The "Streamable HTTP" transport: a POST per message, the answer as JSON or as an event stream.
struct HttpLink<'a> {
    http: &'a HttpClient,
    url: Url,
    /// The server's own headers, with their values.
    headers: Vec<(String, String)>,
    session: Option<String>,
    version: Option<String>,
    last_id: u64,
}

async fn probe_http(server: &ResolvedMcpServer, http: &HttpClient) -> Result<Vec<String>, String> {
    let url = Url::parse(server.def.url.as_deref().unwrap_or_default()).map_err(|_| BAD_ADDRESS)?;
    let value = |name: &str| server.secret_values.iter().chain(&server.def.env).find(|p| p.name == name).map(|p| p.value.clone());
    let headers = server.def.headers_from_env.iter().filter_map(|h| Some((h.header.clone(), value(&h.env)?))).collect();
    let mut link = HttpLink { http, url, headers, session: None, version: None, last_id: 0 };
    let outcome = bounded(list_tools(&mut link)).await;
    link.end_session();
    outcome
}

impl HttpLink<'_> {
    fn message(&self, method: Method) -> Result<Request, String> {
        let mut request = Request::new(method, self.url.as_str()).map_err(fetch_error)?.max_body(MAX_ANSWER);
        request.headers.clone_from(&self.headers);
        let own = [("Mcp-Session-Id", &self.session), ("MCP-Protocol-Version", &self.version)];
        request.headers.extend(own.into_iter().filter_map(|(name, value)| Some((name.to_string(), value.clone()?))));
        // The headers hold secrets: they go to this server only.
        let origin = self.url.origin();
        Ok(request.url_check(Arc::new(move |url| url.origin() == origin)))
    }

    fn post(&self, message: &Value) -> Result<Request, String> {
        let request = self.message(Method::POST)?.header("Content-Type", "application/json");
        Ok(request.header("Accept", "application/json, text/event-stream").body(message.to_string()))
    }

    /// Tells the server that the session is over, without waiting for it.
    fn end_session(&self) {
        if self.session.is_none() {
            return;
        }
        if let Ok(request) = self.message(Method::DELETE) {
            let http = self.http.clone();
            tokio::spawn(async move { http.fetch(request.timeout(Duration::from_secs(5))).await.map(|_| ()) });
        }
    }
}

impl Link for HttpLink<'_> {
    async fn request(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.last_id += 1;
        let request = self.post(&request_json(self.last_id, method, params))?;
        let mut answer = self.http.fetch_stream(request).await.map_err(fetch_error)?;
        if !answer.ok() {
            return Err(format!("HTTP {}", answer.status));
        }
        if let Some(session) = answer.header("mcp-session-id") {
            self.session = Some(session);
        }
        let mine = |text: &[u8]| serde_json::from_slice::<Value>(text).ok().filter(|m| answers(m, self.last_id));
        let kind = answer.header("content-type").unwrap_or_default().to_ascii_lowercase();
        if kind.starts_with("text/event-stream") {
            // The stream may stay open after the answer.
            let mut events = SseEvents::default();
            while let Some(chunk) = answer.body.chunk().await.map_err(fetch_error)? {
                if let Some(message) = events.push(&chunk).iter().find_map(|data| mine(data)) {
                    return Ok(message);
                }
            }
            return Err(NOT_MCP.into());
        }
        let mut body = Vec::new();
        while let Some(chunk) = answer.body.chunk().await.map_err(fetch_error)? {
            body.extend_from_slice(&chunk);
        }
        mine(&body).ok_or_else(|| NOT_MCP.into())
    }

    async fn initialized(&mut self, version: &str) -> Result<(), String> {
        self.version = Some(version.to_string());
        let request = self.post(&initialized_json())?;
        self.http.fetch_stream(request).await.map(|_| ()).map_err(fetch_error)
    }
}

/// The `data` of the events of a stream that arrives in pieces.
#[derive(Default)]
struct SseEvents {
    line: Vec<u8>,
    data: Vec<u8>,
}

impl SseEvents {
    /// The events that `chunk` ends.
    fn push(&mut self, chunk: &[u8]) -> Vec<Vec<u8>> {
        let mut events = Vec::new();
        for &byte in chunk {
            if byte != b'\n' {
                self.line.push(byte);
                continue;
            }
            let line = std::mem::take(&mut self.line);
            let line = line.strip_suffix(b"\r").unwrap_or(&line);
            if let Some(data) = line.strip_prefix(b"data:") {
                self.data.extend_from_slice(data);
                self.data.push(b'\n');
            } else if line.is_empty() && !self.data.is_empty() {
                events.push(std::mem::take(&mut self.data));
            }
        }
        events
    }
}

fn fetch_error(error: FetchError) -> String {
    let key = match error {
        FetchError::Connect(_) => NO_CONNECTION,
        FetchError::InvalidRequest(_) | FetchError::AddressNotAllowed(_) => BAD_ADDRESS,
        FetchError::RedirectRefused { .. } | FetchError::RedirectNotAllowed(_) | FetchError::TooManyRedirects => REDIRECTED,
        FetchError::Timeout => TIMED_OUT,
        FetchError::Aborted | FetchError::TooLarge | FetchError::Network(_) => CUT_OFF,
    };
    key.to_string()
}

#[cfg(test)]
#[path = "probe_tests.rs"]
mod tests;
