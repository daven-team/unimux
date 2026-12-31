//! fake-codex-app-server: stands in for `codex app-server` over stdio and replays scenarios (see the crate docs). It never
//! calls a model, never touches a file outside `CODEX_HOME` and never reads the user's config. It asks for an approval
//! whenever the scenario does, whatever the thread's approval policy says.
//!
//! Its own steps:
//! - `{"itemStart":{"type":..., ...}}` starts an item; the fields the scenario leaves out are filled,
//! - `{"itemDelta":"..."}` streams a part of the open item,
//! - `{"itemDone":{...}}` completes it with these fields (`status` is `completed` by default),
//! - `{"request":{"method","params"?}}` asks the client about the open item,
//! - `{"rateLimits":{"primary","secondary"}}` reports new limits,
//! - `{"ignoreStop":true}`: an interrupt is answered from here on, but the turn never ends; with
//!   `"refused"` it is answered with an error,
//! - `{"forkMs":n}`: how long the server takes for the copies of this thread that the client asks for later,
//! - `{"end":{"usage"?,"error"?,"status"?}}` ends the turn: `failed` with an `error`, else `completed` or the given status.
//!
//! ASSUMED, no recording yet: the order of the messages around a turn, that a refused start of a second turn is an error, that
//! an interrupted turn completes its open command as `failed` and leaves an open message without a completion, and that the
//! server exits when stdin closes.
//!
//! From the source of the CLI 0.174.0 (`config_manager.rs`, `thread_processor.rs`): a thread keeps its model provider. A
//! resume that names another one is refused, and so is one whose provider the config does not have. A resume restores the
//! model and the effort only when it names none of the three; a fork takes all of them from its config.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use serde_json::{Value, json};
use unimux_fakeagents::codex::{self, ThreadInfo, Tokens, refused, rollout};
use unimux_fakeagents::rpc::{self, INVALID_PARAMS, Incoming, Init, Link, RpcError, Signal, Wire};
use unimux_fakeagents::transcript::{append_jsonl, codex_rollout_path, find_codex_rollout};
use unimux_fakeagents::{Answer, Driver, FakeLog, Flow, Outcome, Script, Summaries, Vars, random_uuid, stdin_messages};

const BINARY: &str = "fake-codex-app-server";

fn main() {
    if let Err(e) = FakeLog::from_env().and_then(serve) {
        eprintln!("{BINARY}: {e}");
        rpc::exit(70);
    }
    rpc::exit(0);
}

/// A loaded thread, shared by the main thread and its running turn.
struct Thread {
    info: ThreadInfo,
    /// The call that opened it in this process: `{"flag":"thread/resume"}` steps ask for it.
    opened_by: &'static str,
    script: Script,
    turns: u64,
    /// The last request, which is how full the conversation is.
    last: Tokens,
    total: Tokens,
    /// The running turn.
    active: Option<(String, Sender<Signal>)>,
    /// An interrupt is refused (`ignoreStop`).
    refuses_stop: bool,
    summaries: Summaries,
    fork_ms: u64,
}

impl Thread {
    fn write_rollout(&self, line: Value) {
        if let Some(path) = &self.info.path
            && let Err(e) = append_jsonl(path, &[line])
        {
            eprintln!("{BINARY}: {}: {e}", path.display());
        }
    }
}

struct Server {
    argv: Vec<String>,
    wire: Arc<Wire>,
    script: Script,
    init: Init,
    home: Option<PathBuf>,
    initialized: bool,
    threads: HashMap<String, Arc<Mutex<Thread>>>,
}

/// Answers the client until stdin closes.
fn serve(log: FakeLog) -> Result<(), String> {
    let argv: Vec<String> = std::env::args_os().skip(1).map(|a| a.to_string_lossy().into_owned()).collect();
    let home = std::env::var_os("CODEX_HOME").filter(|d| !d.is_empty()).map(PathBuf::from);
    if home.is_none() {
        log.write(&json!({ "transcript": null }));
    }
    let script = Script::from_env(BINARY)?;
    let init = rpc::run_init(&script, &argv)?;
    let threads = HashMap::new();
    let mut server = Server { argv, wire: Wire::new(false), script, init, home, initialized: false, threads };
    for message in stdin_messages(log) {
        match Incoming::parse(message) {
            Incoming::Request { id, method, params } => {
                if let Err(e) = server.request(&id, &method, &params) {
                    server.wire.answer(&id, Err(e));
                }
            }
            Incoming::Response { id, answer } => server.wire.deliver(&id, answer),
            Incoming::Notification { .. } => {}
            Incoming::Invalid(message) => eprintln!("{BINARY}: not a JSON-RPC message: {message}"),
        }
    }
    Ok(())
}

impl Server {
    /// Answers a call, or returns the error to answer it with.
    fn request(&mut self, id: &Value, method: &str, params: &Value) -> Result<(), RpcError> {
        if !self.initialized && method != "initialize" {
            return Err(refused("Not initialized"));
        }
        let result = match method {
            "initialize" if self.initialized => return Err(refused("Already initialized")),
            "initialize" => {
                self.initialized = true;
                let unset = || std::env::temp_dir().join("fake-codex-home");
                codex::initialize_result(&self.home.clone().unwrap_or_else(unset))
            }
            "thread/start" | "thread/resume" | "thread/fork" => return self.open_thread(id, method, params),
            "turn/start" => return self.start_turn(id, params),
            "thread/compact/start" => return self.start_summary(id, params),
            "turn/steer" => json!({ "turnId": self.active_turn(params, "expectedTurnId")?.0 }),
            "turn/interrupt" => {
                let (_, turn) = self.active_turn(params, "turnId")?;
                if self.thread(params)?.lock().unwrap().refuses_stop {
                    return Err(refused("the turn cannot be interrupted"));
                }
                // The answer comes before the turn's last messages.
                self.wire.answer(id, Ok(json!({})));
                let _ = turn.send(Signal::Interrupt);
                return Ok(());
            }
            // The thread stays loaded: the server unloads one without a client only after a while.
            "thread/unsubscribe" => {
                let known = self.threads.contains_key(text_param(params, "threadId")?);
                json!({ "status": if known { "unsubscribed" } else { "notLoaded" } })
            }
            // CAPTURED with 0.174.0 (the schema of the protocol): the answer is empty. A line for each in the file of the variable.
            "thread/archive" => {
                let known = text_param(params, "threadId")?;
                if let Ok(file) = std::env::var("FAKE_CODEX_ARCHIVED") {
                    let mut list = std::fs::read_to_string(&file).unwrap_or_default();
                    list.push_str(&format!("{known}\n"));
                    std::fs::write(file, list).map_err(|e| refused(e.to_string()))?;
                }
                json!({})
            }
            "thread/read" => self.read_thread(params)?,
            "model/list" => codex::models(),
            // CAPTURED with 0.174.0 without a sign-in.
            "windowsSandbox/readiness" => {
                json!({ "status": std::env::var(codex::SANDBOX_ENV).unwrap_or_else(|_| "ready".into()) })
            }
            "account/read" => codex::read_account(self.init.signed_out),
            "account/rateLimits/read" if self.init.signed_out => {
                return Err(refused("codex account authentication required to read rate limits"));
            }
            "account/rateLimits/read" => codex::read_rate_limits(),
            _ => return Err(RpcError::unknown_method(method)),
        };
        self.wire.answer(id, Ok(result));
        Ok(())
    }

    fn thread(&self, params: &Value) -> Result<Arc<Mutex<Thread>>, RpcError> {
        let id = text_param(params, "threadId")?;
        self.threads.get(id).cloned().ok_or_else(|| refused(format!("thread not found: {id}")))
    }

    /// The running turn, which the client must name.
    fn active_turn(&self, params: &Value, key: &str) -> Result<(String, Sender<Signal>), RpcError> {
        let thread = self.thread(params)?;
        let asked = text_param(params, key)?;
        let active = thread.lock().unwrap().active.clone().ok_or_else(|| refused("no active turn"))?;
        if active.0 != asked {
            return Err(refused(format!("the active turn is {}, not {asked}", active.0)));
        }
        Ok(active)
    }

    fn open_thread(&mut self, id: &Value, method: &str, params: &Value) -> Result<(), RpcError> {
        let mut thread = match method {
            "thread/start" => self.new_thread("thread/start", random_uuid()),
            "thread/resume" => {
                let known = text_param(params, "threadId")?;
                if let Some(loaded) = self.threads.get(known) {
                    let mut thread = loaded.lock().unwrap();
                    thread.info.apply(params);
                    self.wire.answer(id, Ok(thread.info.opened(thread.active.is_some(), true)));
                    return Ok(());
                }
                let mut thread = self.new_thread("thread/resume", known.to_string());
                let named = named_provider(params);
                if self.read_saved(&mut thread) {
                    let saved = thread.info.provider.clone();
                    self.configured(&saved, params)?;
                    let requested = named.unwrap_or(&saved);
                    self.configured(requested, params)?;
                    if saved != requested {
                        return Err(refused(format!(
                            "failed to load configuration: Cannot change this thread's model provider from `{saved}` to \
                             `{requested}` on resume."
                        )));
                    }
                    let config = &params["config"];
                    let overrides = [&params["model"], &config["model"], &config["model_reasoning_effort"]];
                    if named.is_some() || overrides.iter().any(|value| !value.is_null()) {
                        thread.info.model = codex::DEFAULT_MODEL.into();
                        thread.info.effort = Value::Null;
                    }
                }
                thread
            }
            _ => {
                let source = text_param(params, "threadId")?.to_string();
                let mut thread = self.new_thread("thread/fork", random_uuid());
                if let Some(parent) = self.threads.get(&source) {
                    let (id, path, created_at) = (thread.info.id, thread.info.path, thread.info.created_at);
                    let ephemeral = false;
                    let (provider, model, effort) = (thread.info.provider, thread.info.model, thread.info.effort);
                    let (parent, fork_ms) = {
                        let parent = parent.lock().unwrap();
                        (parent.info.clone(), parent.fork_ms)
                    };
                    std::thread::sleep(Duration::from_millis(fork_ms));
                    thread.info = ThreadInfo { id, path, created_at, provider, model, effort, ephemeral, ..parent };
                } else {
                    thread.info.session_id = source.clone();
                }
                thread.info.forked_from = Some(source);
                if params["ephemeral"] == true {
                    (thread.info.ephemeral, thread.info.path) = (true, None);
                }
                thread
            }
        };
        if let Some(provider) = named_provider(params).filter(|_| method != "thread/resume") {
            thread.info.provider = provider.into();
        }
        self.configured(&thread.info.provider, params)?;
        thread.info.apply(params);
        if !thread.info.path.as_ref().is_some_and(|p| p.exists()) {
            thread.write_rollout(rollout::session_meta(&thread.info));
        }
        let resumed = method == "thread/resume";
        self.wire.answer(id, Ok(thread.info.opened(false, resumed)));
        if !resumed {
            self.wire.notify("thread/started", json!({ "thread": thread.info.thread(false) }));
        } else if thread.last != Tokens::default() {
            // READ in the source of the CLI: a thread that is opened again tells its counts at once. ASSUMED: with an empty turn id.
            let usage = codex::token_usage(thread.last, thread.total);
            self.wire
                .notify("thread/tokenUsage/updated", json!({ "threadId": thread.info.id, "turnId": "", "tokenUsage": usage }));
        }
        self.threads.insert(thread.info.id.clone(), Arc::new(Mutex::new(thread)));
        Ok(())
    }

    /// Takes over what the rollout of an earlier process says about the thread; `false` without one.
    fn read_saved(&self, thread: &mut Thread) -> bool {
        let saved = self.home.as_ref().and_then(|home| find_codex_rollout(home, &thread.info.id));
        let Some(path) = saved else { return false };
        let saved = rollout::read(&path);
        thread.info.apply(&json!({ "cwd": saved.cwd, "model": saved.model }));
        thread.info.provider = saved.provider.unwrap_or_else(|| thread.info.provider.clone());
        thread.info.effort = saved.effort;
        thread.info.path = Some(path);
        (thread.last, thread.total) = (saved.last, saved.total);
        true
    }

    /// The text of `key` in the `-c` arguments.
    fn argument(&self, key: &str) -> Option<&str> {
        let sets = |arg: &&String| arg.strip_prefix(key).is_some_and(|rest| rest.starts_with('='));
        self.argv.iter().rfind(sets).map(|arg| arg[key.len() + 1..].trim_matches('"'))
    }

    /// Refuses a call whose thread has a provider that neither Codex nor the config knows.
    fn configured(&self, provider: &str, params: &Value) -> Result<(), RpcError> {
        let url = format!("model_providers.{provider}.base_url");
        let known = provider == codex::DEFAULT_PROVIDER || self.argument(&url).is_some() || params["config"][&url].is_string();
        known.then_some(()).ok_or_else(|| {
            refused(format!(
                "This chat uses model provider \u{201c}{provider}\u{201d}, which is no longer configured. Restore this \
                 provider\u{2019}s configuration to continue."
            ))
        })
    }

    /// What `thread/read` tells about a thread, which it does not load.
    fn read_thread(&self, params: &Value) -> Result<Value, RpcError> {
        let id = text_param(params, "threadId")?;
        if let Some(loaded) = self.threads.get(id) {
            let thread = loaded.lock().unwrap();
            return Ok(json!({ "thread": thread.info.thread(thread.active.is_some()) }));
        }
        let mut thread = self.new_thread("thread/read", id.to_string());
        let known = self.read_saved(&mut thread);
        known.then(|| json!({ "thread": thread.info.thread(false) })).ok_or_else(|| refused(format!("thread not loaded: {id}")))
    }

    fn new_thread(&self, opened_by: &'static str, id: String) -> Thread {
        let path = self.home.as_ref().map(|home| codex_rollout_path(home, &id, SystemTime::now()));
        let cwd = std::env::current_dir().unwrap_or_default().to_string_lossy().into_owned();
        let info = ThreadInfo {
            session_id: id.clone(),
            id,
            forked_from: None,
            preview: String::new(),
            cwd,
            provider: self.argument("model_provider").unwrap_or(codex::DEFAULT_PROVIDER).into(),
            model: codex::DEFAULT_MODEL.into(),
            effort: Value::Null,
            approval_policy: json!("on-request"),
            sandbox: "workspace-write".into(),
            created_at: codex::unix_secs(),
            path,
            ephemeral: false,
        };
        let script = self.script.clone();
        Thread {
            info,
            opened_by,
            script,
            turns: 0,
            last: Tokens::default(),
            total: Tokens::default(),
            active: None,
            refuses_stop: false,
            summaries: Summaries::default(),
            fork_ms: 0,
        }
    }

    /// PROVED with 0.174.0 for the answer; ASSUMED: the server counts what is left before it completes the item.
    fn start_summary(&mut self, id: &Value, params: &Value) -> Result<(), RpcError> {
        let shared = self.thread(params)?;
        let mut thread = shared.lock().unwrap();
        if thread.active.is_some() {
            return Err(refused("the thread already has an active turn"));
        }
        let (link, turn_id) = (Link::new(self.wire.clone()), random_uuid());
        thread.active = Some((turn_id.clone(), link.sender()));
        let turn = self.turn(link, turn_id, &thread, &shared);
        let summaries = thread.summaries.clone();
        drop(thread);
        self.wire.answer(id, Ok(json!({})));
        rpc::spawn_turn(BINARY, Vec::new(), Vars::default(), None, turn, move |turn, _| turn.sum_up(&summaries));
        Ok(())
    }

    fn turn(&self, link: Link, id: String, thread: &Thread, shared: &Arc<Mutex<Thread>>) -> Turn {
        Turn {
            link,
            thread_id: thread.info.id.clone(),
            cwd: thread.info.cwd.clone(),
            id,
            started: Instant::now(),
            started_at: codex::unix_secs(),
            items: 0,
            open: None,
            flags: self.argv.iter().cloned().chain([thread.opened_by.to_string()]).collect(),
            thread: shared.clone(),
            done: false,
            is_deaf: false,
        }
    }

    fn start_turn(&mut self, id: &Value, params: &Value) -> Result<(), RpcError> {
        let shared = self.thread(params)?;
        if !params["input"].is_array() {
            return Err(RpcError::new(INVALID_PARAMS, "missing field `input`"));
        }
        let mut thread = shared.lock().unwrap();
        if thread.active.is_some() {
            return Err(refused("the thread already has an active turn"));
        }
        let text = codex::input_text(&params["input"]);
        let script = thread.script.next_turn(&text).map_err(refused)?;
        thread.turns += 1;
        // The sandbox of a turn is a policy object, not the mode name of a thread; the fake shows it nowhere.
        thread.info.apply(&json!({ "cwd": params["cwd"], "model": params["model"], "approvalPolicy": params["approvalPolicy"] }));
        if !params["effort"].is_null() {
            thread.info.effort = params["effort"].clone();
        }
        if thread.info.preview.is_empty() {
            thread.info.preview = text;
        }
        let link = Link::new(self.wire.clone());
        let turn_id = random_uuid();
        thread.active = Some((turn_id.clone(), link.sender()));
        thread.write_rollout(rollout::turn_context(&thread.info));

        let resumed = if thread.opened_by == "thread/resume" { thread.info.id.clone() } else { String::new() };
        let mut vars = Vars::default();
        for (name, value) in [
            ("session", thread.info.id.clone()),
            ("thread", thread.info.id.clone()),
            ("turn", turn_id.clone()),
            ("cwd", thread.info.cwd.clone()),
            ("model", thread.info.model.clone()),
            ("prompt", script.prompt),
            ("n", thread.turns.to_string()),
            ("sep", std::path::MAIN_SEPARATOR_STR.into()),
            ("resumed", resumed),
        ] {
            vars.set(name, value);
        }
        let mut turn = self.turn(link, turn_id, &thread, &shared);
        drop(thread);
        self.wire.answer(id, Ok(json!({ "turn": turn.turn("inProgress", &Value::Null, None) })));
        turn.begin(params);
        rpc::spawn_turn(BINARY, script.steps, vars, self.init.rate, turn, |turn, outcome| match outcome {
            Outcome::Interrupted => turn.interrupted(),
            Outcome::Done { ended: false } => turn.finish("completed", &Value::Null),
            _ => {}
        });
        Ok(())
    }
}

/// A param the schema requires. ASSUMED: code and text of the error.
fn text_param<'a>(params: &'a Value, key: &str) -> Result<&'a str, RpcError> {
    params[key].as_str().ok_or_else(|| RpcError::new(INVALID_PARAMS, format!("missing field `{key}`")))
}

/// The provider the call itself asks for.
fn named_provider(params: &Value) -> Option<&str> {
    params["modelProvider"].as_str().or(params["config"]["model_provider"].as_str())
}

/// The open item and when it started.
struct OpenItem {
    item: Value,
    started: Instant,
}

/// A running turn.
struct Turn {
    link: Link,
    thread: Arc<Mutex<Thread>>,
    thread_id: String,
    cwd: String,
    id: String,
    started: Instant,
    started_at: u64,
    items: u64,
    open: Option<OpenItem>,
    /// The command line and the call that opened the thread, for `flag` steps.
    flags: Vec<String>,
    /// The turn has ended; what the script or the client still does counts for nothing.
    done: bool,
    /// The turn never ends after an interrupt (`ignoreStop`).
    is_deaf: bool,
}

impl Turn {
    fn turn(&self, status: &str, error: &Value, duration_ms: Option<u64>) -> Value {
        codex::turn(&self.id, status, error, self.started_at, duration_ms)
    }

    /// A notification of this turn.
    fn notify(&self, method: &str, extra: Value) {
        let mut params = json!({ "threadId": self.thread_id, "turnId": self.id });
        codex::merge(&mut params, &extra);
        self.link.wire.notify(method, params);
    }

    fn status_changed(&self, active: bool) {
        let status = codex::thread_status(active);
        self.link.wire.notify("thread/status/changed", json!({ "threadId": self.thread_id, "status": status }));
    }

    fn begun(&self) {
        self.status_changed(true);
        let turn = self.turn("inProgress", &Value::Null, None);
        self.link.wire.notify("turn/started", json!({ "threadId": self.thread_id, "turn": turn }));
    }

    fn sum_up(&mut self, summaries: &Summaries) {
        self.begun();
        self.start_item(&json!({ "type": "contextCompaction" }));
        if self.wait(Instant::now() + summaries.lasts) == Flow::Interrupted {
            return self.interrupted();
        }
        if let Some(why) = &summaries.fails {
            return self.finish("failed", &codex::turn_error(&json!({ "message": why })));
        }
        let (left, total) = {
            let mut thread = self.thread.lock().unwrap();
            thread.last = Tokens::left(500);
            thread.write_rollout(rollout::token_count(thread.last, thread.total));
            (thread.last, thread.total)
        };
        self.notify("thread/tokenUsage/updated", json!({ "tokenUsage": codex::token_usage(left, total) }));
        self.complete_item(&json!({}));
        self.finish("completed", &Value::Null);
    }

    fn begin(&mut self, params: &Value) {
        self.begun();
        let content = codex::user_content(&params["input"]);
        let message = json!({ "type": "userMessage", "clientId": params["clientUserMessageId"], "content": content });
        self.start_item(&message);
        self.complete_item(&json!({}));
    }

    fn next_item_id(&mut self) -> String {
        self.items += 1;
        format!("item_{}_{}", self.id, self.items)
    }

    fn start_item(&mut self, fields: &Value) {
        let id = self.next_item_id();
        let item = codex::item(&id, fields, &self.cwd, &self.thread_id);
        self.notify("item/started", json!({ "item": item, "startedAtMs": codex::unix_ms() }));
        self.open = Some(OpenItem { item, started: Instant::now() });
    }

    fn append(&mut self, delta: &str) -> Result<(), String> {
        let open = self.open.as_mut().ok_or("a delta needs an itemStart before it")?;
        let (method, extra) = codex::append(&mut open.item, delta).ok_or("this item has no deltas")?;
        let mut params = json!({ "itemId": open.item["id"], "delta": delta });
        codex::merge(&mut params, &extra);
        self.notify(method, params);
        Ok(())
    }

    /// Completes the open item; `false` when there is none.
    fn complete_item(&mut self, fields: &Value) -> bool {
        let Some(OpenItem { mut item, started }) = self.open.take() else { return false };
        if item["status"] == "inProgress" {
            item["status"] = json!("completed");
        }
        if item.get("durationMs").is_some() {
            item["durationMs"] = json!(started.elapsed().as_millis() as u64);
        }
        codex::merge(&mut item, fields);
        self.notify("item/completed", json!({ "item": item, "completedAtMs": codex::unix_ms() }));
        true
    }

    fn interrupted(&mut self) {
        if self.done || self.is_deaf {
            return;
        }
        if self.open.as_ref().is_some_and(|open| open.item.get("status").is_some()) {
            self.complete_item(&json!({ "status": "failed" }));
        }
        self.finish("interrupted", &Value::Null);
    }

    fn finish(&mut self, status: &str, error: &Value) {
        self.done = true;
        self.status_changed(false);
        let duration = self.started.elapsed().as_millis() as u64;
        let turn = self.turn(status, error, Some(duration));
        // The client may start the next turn as soon as it reads the end of this one.
        self.thread.lock().unwrap().active = None;
        self.link.wire.notify("turn/completed", json!({ "threadId": self.thread_id, "turn": turn }));
    }
}

impl Driver for Turn {
    fn emit(&mut self, message: Value) {
        unimux_fakeagents::write_stdout(&message);
    }

    fn text_start(&mut self) {
        self.start_item(&json!({ "type": "agentMessage" }));
    }

    fn text_delta(&mut self, delta: &str) {
        self.append(delta).expect("a text step opened its message");
    }

    fn text_end(&mut self, _: &str, complete: bool) {
        if complete {
            self.complete_item(&json!({}));
        }
    }

    fn end(&mut self, value: &Value) {
        if self.done {
            return;
        }
        if value["usage"].is_object() {
            let last = Tokens::read(&value["usage"]);
            let total = {
                let mut thread = self.thread.lock().unwrap();
                thread.last = last;
                thread.total.add(last);
                thread.write_rollout(rollout::token_count(last, thread.total));
                thread.total
            };
            self.notify("thread/tokenUsage/updated", json!({ "tokenUsage": codex::token_usage(last, total) }));
        }
        if value["error"].is_object() {
            let error = codex::turn_error(&value["error"]);
            self.notify("error", json!({ "error": error, "willRetry": false }));
            return self.finish("failed", &error);
        }
        self.finish(value["status"].as_str().unwrap_or("completed"), &Value::Null);
    }

    fn wait(&mut self, until: Instant) -> Flow {
        self.link.wait(until)
    }

    fn call(&mut self, step: &str, value: &Value) -> Result<Option<Answer>, String> {
        let method = value["method"].as_str().filter(|_| step == "request").ok_or("a request step needs a method")?;
        let item_id = match &self.open {
            Some(open) => open.item["id"].as_str().unwrap_or("").to_string(),
            None => self.next_item_id(),
        };
        let item = self.open.as_ref().map(|open| &open.item);
        let params = codex::request_params(method, &value["params"], &self.thread_id, &self.id, &item_id, item);
        let (id, answer) = self.link.ask(method, params);
        self.link.wire.notify("serverRequest/resolved", json!({ "threadId": self.thread_id, "requestId": id }));
        Ok(answer.map(|value| Answer { text: Some(codex::answer_text(&value)), value }))
    }

    fn custom(&mut self, step: &str, value: &Value) -> Result<(), String> {
        if self.thread.lock().unwrap().summaries.set(step, value) {
            return Ok(());
        }
        match step {
            "itemStart" => self.start_item(value),
            "ignoreStop" => {
                self.is_deaf = true;
                self.thread.lock().unwrap().refuses_stop = value == "refused";
            }
            "forkMs" => self.thread.lock().unwrap().fork_ms = value.as_u64().unwrap_or(0),
            "itemDelta" => self.append(value.as_str().ok_or("an itemDelta needs a text")?)?,
            "itemDone" => {
                if !self.complete_item(value) {
                    return Err("an itemDone needs an itemStart before it".into());
                }
            }
            "rateLimits" => {
                self.link.wire.notify("account/rateLimits/updated", json!({ "rateLimits": codex::rate_limits(value) }));
            }
            _ => return Err(format!("unknown step \"{step}\"")),
        }
        Ok(())
    }

    fn has_flag(&self, flag: &str) -> bool {
        self.flags.iter().any(|f| f == flag)
    }
}
