//! fake-acp: stands in for the ACP agent of the provider `UNIMUX_FAKE_PROVIDER` names and replays scenarios (see the crate
//! docs). It never calls a model, touches files only through the client's `fs/*` methods and never reads the user's config.
//! It asks for permissions whenever the scenario does, whatever the session's mode is.
//!
//! Its own steps:
//! - `{"update":{"sessionUpdate":..., ...}}` sends a `session/update`; a `tool_call` without an id gets one, a
//!   `tool_call_update` without an id belongs to the last call,
//! - `{"request":{"method","params"?}}` asks the client; a permission request is about the last tool call and offers the four
//!   usual options unless its params say otherwise,
//! - `{"mcp":{"method"}}` starts the session's first MCP server, a stdio one, and calls the method there,
//! - `{"end":{"usage"?:{"used","size","costUsd"?},"stopReason"?,"error"?}}` ends the prompt, with the context size and the
//!   session's running cost in a `usage_update` before it.
//!
//! ASSUMED, no recording yet: that a cancelled turn fails its open tool calls first, and that the agent exits when stdin
//! closes (the recorded ones were still running 1.5 s later).

use std::collections::HashMap;
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde_json::{Value, json};
use unimux_fakeagents::acp::{self, Profile};
use unimux_fakeagents::rpc::{self, INVALID_PARAMS, INVALID_REQUEST, Incoming, Init, Link, RpcError, Signal, Wire};
use unimux_fakeagents::{
    Answer, Driver, FakeLog, Flow, Outcome, PROVIDER_ENV, Script, Summaries, Vars, random_uuid, stdin_messages,
};

const BINARY: &str = "fake-acp";

fn main() {
    if let Err(e) = FakeLog::from_env().and_then(serve) {
        eprintln!("{BINARY}: {e}");
        rpc::exit(70);
    }
    rpc::exit(0);
}

/// An open session, shared by the main thread and its running turn.
struct Session {
    id: String,
    cwd: String,
    model: String,
    /// The call that opened it in this process: `{"flag":"session/load"}` steps ask for it.
    opened_by: &'static str,
    /// The MCP servers the client gave it.
    servers: Value,
    /// Its modes, models and config options.
    state: Value,
    script: Script,
    turns: u64,
    /// The window the agent told last.
    window: Value,
    summaries: Summaries,
    cost_usd: f64,
    active: Option<Sender<Signal>>,
}

struct Server {
    argv: Vec<String>,
    wire: Arc<Wire>,
    script: Script,
    init: Init,
    profile: Profile,
    /// [`acp::EFFORTS_ENV`].
    efforts: Option<String>,
    /// [`acp::COMMANDS_ENV`].
    commands: Vec<String>,
    sessions: HashMap<String, Arc<Mutex<Session>>>,
}

/// Answers the client until stdin closes.
fn serve(log: FakeLog) -> Result<(), String> {
    let argv: Vec<String> = std::env::args_os().skip(1).map(|a| a.to_string_lossy().into_owned()).collect();
    let http = match std::env::var(acp::HTTP_ENV).ok().as_deref() {
        None | Some("") => None,
        Some("0") => Some(false),
        Some("1") => Some(true),
        Some(other) => return Err(format!("{} must be 0 or 1, not {other}", acp::HTTP_ENV)),
    };
    let mut profile = acp::profile(&std::env::var(PROVIDER_ENV).unwrap_or_default(), http);
    // ASSUMED: the code; no agent's refusal was recorded.
    profile.refusal = std::env::var(acp::REFUSE_ENV).ok().map(|text| RpcError::new(INVALID_REQUEST, &text));
    let efforts = std::env::var(acp::EFFORTS_ENV).ok();
    if efforts.is_some() {
        profile.session["configOptions"] = acp::options_with_efforts("fake-model", "medium");
    }
    if std::env::var(acp::MODELS_ENV).is_ok_and(|on| on == "0") {
        profile.session = json!({});
    }
    let script = Script::from_env(BINARY)?;
    let init = rpc::run_init(&script, &argv)?;
    let commands = std::env::var(acp::COMMANDS_ENV).unwrap_or_default();
    let commands = commands.split(',').filter(|name| !name.is_empty()).map(str::to_string).collect();
    let mut server = Server { argv, wire: Wire::new(true), script, init, profile, efforts, commands, sessions: HashMap::new() };
    for message in stdin_messages(log) {
        match Incoming::parse(message) {
            Incoming::Request { id, method, params } => {
                if let Err(e) = server.request(&id, &method, &params) {
                    server.wire.answer(&id, Err(e));
                }
            }
            Incoming::Response { id, answer } => server.wire.deliver(&id, answer),
            Incoming::Notification { method, params } if method == "session/cancel" => {
                let session = params["sessionId"].as_str().and_then(|id| server.sessions.get(id));
                if let Some(turn) = session.and_then(|s| s.lock().unwrap().active.clone()) {
                    let _ = turn.send(Signal::Interrupt);
                }
            }
            Incoming::Notification { .. } => {}
            Incoming::Invalid(message) => eprintln!("{BINARY}: not a JSON-RPC message: {message}"),
        }
    }
    Ok(())
}

fn invalid(why: impl std::fmt::Display) -> RpcError {
    RpcError::with_data(INVALID_PARAMS, "Invalid params", json!({ "details": why.to_string() }))
}

fn text_param<'a>(params: &'a Value, key: &str) -> Result<&'a str, RpcError> {
    params[key].as_str().ok_or_else(|| invalid(format!("missing field `{key}`")))
}

/// Whether one of `list`, or of a group in it, has `id` under `key`.
fn has(list: &Value, key: &str, id: &str) -> bool {
    list.as_array().is_some_and(|l| l.iter().any(|entry| entry[key] == id || has(&entry["options"], key, id)))
}

fn send_update(wire: &Wire, session: &str, update: &Value) {
    wire.notify("session/update", json!({ "sessionId": session, "update": update }));
}

impl Server {
    /// Answers a call, or returns the error to answer it with.
    fn request(&mut self, id: &Value, method: &str, params: &Value) -> Result<(), RpcError> {
        let mut opened = None;
        let result = match method {
            "initialize" => self.profile.initialize.clone(),
            "authenticate" => {
                let asked = text_param(params, "methodId")?;
                if !has(&self.profile.initialize["authMethods"], "id", asked) {
                    return Err(invalid(format!("unknown auth method {asked}")));
                }
                self.init.signed_out = false;
                json!({})
            }
            "session/new" => {
                if let Some(refusal) = &self.profile.refusal {
                    return Err(refusal.clone());
                }
                let mut session = self.open_session(params, "session/new", format!("sess_{}", random_uuid()))?;
                if self.profile.auth_failures > 0 {
                    self.profile.auth_failures -= 1;
                    return Err(self.profile.auth_error.clone());
                }
                let mut result = json!({ "sessionId": session.id });
                result.as_object_mut().unwrap().extend(session.state.as_object_mut().unwrap().clone());
                opened = Some(session.id.clone());
                self.sessions.insert(session.id.clone(), Arc::new(Mutex::new(session)));
                result
            }
            "session/load" => {
                let mut session = self.open_session(params, "session/load", text_param(params, "sessionId")?.to_string())?;
                if self.efforts.as_deref() == Some("kept") {
                    session.state["configOptions"] = acp::options_with_efforts("fake-model", "high");
                }
                if let Some(lost) = &self.profile.lost_session {
                    return Err(lost.clone());
                }
                if self.sessions.get(&session.id).is_some_and(|s| s.lock().unwrap().active.is_some()) {
                    return Err(acp::busy());
                }
                for update in acp::replay() {
                    send_update(&self.wire, &session.id, &update);
                }
                if !self.commands.is_empty() {
                    let usage = json!({ "sessionUpdate": "usage_update", "used": 600, "size": acp::SUMMARY_WINDOW });
                    send_update(&self.wire, &session.id, &usage);
                }
                let state = session.state.clone();
                opened = Some(session.id.clone());
                self.sessions.insert(session.id.clone(), Arc::new(Mutex::new(session)));
                state
            }
            "session/prompt" => return self.start_turn(id, params),
            "session/set_mode" => {
                let mode = text_param(params, "modeId")?;
                self.select(params, mode, "modes", "availableModes", "id", "currentModeId")?;
                json!({})
            }
            "session/set_model" => {
                let model = text_param(params, "modelId")?;
                self.select(params, model, "models", "availableModels", "modelId", "currentModelId")?;
                self.session(params)?.lock().unwrap().model = model.to_string();
                json!({})
            }
            "session/set_config_option" => {
                let session = self.session(params)?;
                let mut session = session.lock().unwrap();
                let (option, value) = (text_param(params, "configId")?, text_param(params, "value")?);
                let options = session.state["configOptions"].as_array_mut();
                let known = options.and_then(|o| o.iter_mut().find(|o| o["id"] == option && has(&o["options"], "value", value)));
                known.ok_or_else(|| invalid(format!("no option {option} with the value {value}")))?["currentValue"] =
                    json!(value);
                if option == "model" {
                    let is_new = session.model != value;
                    session.model = value.to_string();
                    if is_new && self.efforts.is_some() {
                        session.state["configOptions"] = acp::options_with_efforts(value, "medium");
                    }
                }
                json!({ "configOptions": session.state["configOptions"] })
            }
            "_x.ai/billing" if self.profile.billing.is_some() => self.profile.billing.clone().unwrap_or_default(),
            _ => return Err(RpcError::unknown_method(method)),
        };
        self.wire.answer(id, Ok(result));
        if let Some(session) = opened.filter(|_| !self.commands.is_empty()) {
            let list: Vec<Value> =
                self.commands.iter().map(|name| json!({ "name": name, "description": "A command." })).collect();
            let update = json!({ "sessionUpdate": "available_commands_update", "availableCommands": list });
            send_update(&self.wire, &session, &update);
        }
        Ok(())
    }

    fn session(&self, params: &Value) -> Result<Arc<Mutex<Session>>, RpcError> {
        let id = text_param(params, "sessionId")?;
        self.sessions.get(id).cloned().ok_or_else(|| acp::unknown_session(id))
    }

    /// Picks an entry the session offers in `state[group][list]`.
    fn select(&self, params: &Value, asked: &str, group: &str, list: &str, key: &str, current: &str) -> Result<(), RpcError> {
        let session = self.session(params)?;
        let state = &mut session.lock().unwrap().state;
        if !has(&state[group][list], key, asked) {
            return Err(invalid(format!("{asked} is not in {list}")));
        }
        state[group][current] = json!(asked);
        Ok(())
    }

    /// A new session; fails without a sign-in and on missing params.
    fn open_session(&self, params: &Value, opened_by: &'static str, id: String) -> Result<Session, RpcError> {
        let cwd = text_param(params, "cwd")?.to_string();
        if !params["mcpServers"].is_array() {
            return Err(invalid("missing field `mcpServers`"));
        }
        if self.init.signed_out {
            return Err(self.profile.auth_error.clone());
        }
        let state = self.profile.session.clone();
        let options = state["configOptions"].as_array();
        let option = options.and_then(|o| o.iter().find(|o| o["id"] == "model")).map(|o| &o["currentValue"]);
        let model = option.unwrap_or(&state["models"]["currentModelId"]).as_str().unwrap_or("").to_string();
        let (script, servers) = (self.script.clone(), params["mcpServers"].clone());
        Ok(Session {
            id,
            cwd,
            model,
            opened_by,
            servers,
            state,
            script,
            turns: 0,
            window: json!(acp::SUMMARY_WINDOW),
            summaries: Summaries::default(),
            cost_usd: 0.0,
            active: None,
        })
    }

    /// The turn of the prompt `id`: from now on the session is busy.
    fn turn(&self, id: &Value, session: &mut Session, shared: &Arc<Mutex<Session>>) -> Turn {
        let link = Link::new(self.wire.clone());
        session.active = Some(link.sender());
        Turn {
            link,
            session_id: session.id.clone(),
            // Ids stay apart from those of an earlier process that had this session.
            key: random_uuid()[..8].to_string(),
            request: id.clone(),
            messages: 0,
            calls: 0,
            last_call: None,
            open_calls: Vec::new(),
            flags: self.argv.iter().cloned().chain([session.opened_by.to_string()]).collect(),
            session: shared.clone(),
            done: false,
        }
    }

    fn start_turn(&mut self, id: &Value, params: &Value) -> Result<(), RpcError> {
        let shared = self.session(params)?;
        let mut session = shared.lock().unwrap();
        let text = acp::prompt_text(&params["prompt"]).ok_or_else(|| invalid("prompt"))?;
        if session.active.is_some() {
            return Err(acp::busy());
        }
        if self.commands.iter().any(|name| text.strip_prefix('/') == Some(name)) && matches!(&text[1..], "compact" | "compress") {
            let mut summaries = session.summaries.clone();
            if std::env::var_os(acp::NO_SUMMARY_ENV).is_some() {
                summaries.fails = Some(acp::NO_SUMMARY.into());
            }
            let turn = self.turn(id, &mut session, &shared);
            rpc::spawn_turn(BINARY, Vec::new(), Vars::default(), None, turn, move |turn, _| turn.sum_up(&summaries));
            return Ok(());
        }
        let script = session.script.next_turn(&text).map_err(invalid)?;
        session.turns += 1;
        let resumed = if session.opened_by == "session/load" { session.id.clone() } else { String::new() };
        let mut vars = Vars::default();
        for (name, value) in [
            ("session", session.id.clone()),
            ("thread", session.id.clone()),
            ("cwd", session.cwd.clone()),
            ("model", session.model.clone()),
            ("prompt", script.prompt),
            ("n", session.turns.to_string()),
            ("sep", std::path::MAIN_SEPARATOR_STR.into()),
            ("resumed", resumed),
            ("answer", String::new()),
        ] {
            vars.set(name, value);
        }
        let turn = self.turn(id, &mut session, &shared);
        rpc::spawn_turn(BINARY, script.steps, vars, self.init.rate, turn, |turn, outcome| match outcome {
            Outcome::Interrupted => turn.cancelled(),
            Outcome::Done { ended: false } => turn.finish(Ok(json!({ "stopReason": "end_turn" }))),
            _ => {}
        });
        Ok(())
    }
}

/// A running prompt.
struct Turn {
    link: Link,
    session: Arc<Mutex<Session>>,
    session_id: String,
    key: String,
    /// The id of the `session/prompt` request, answered at the end.
    request: Value,
    messages: u64,
    calls: u64,
    /// The last tool call, as sent.
    last_call: Option<Value>,
    /// The ids of the tool calls that have not ended.
    open_calls: Vec<Value>,
    /// The command line and the call that opened the session, for `flag` steps.
    flags: Vec<String>,
    /// The prompt is answered; what the script or the client still does counts for nothing.
    done: bool,
}

impl Turn {
    /// The `compact` or `compress` of the agent, which says in words how it went.
    fn sum_up(&mut self, summaries: &Summaries) {
        if self.wait(Instant::now() + summaries.lasts) == Flow::Interrupted {
            return self.cancelled();
        }
        if summaries.fails.is_none() {
            let size = self.session.lock().unwrap().window.clone();
            let usage = json!({ "sessionUpdate": "usage_update", "used": 50, "size": size });
            send_update(&self.link.wire, &self.session_id, &usage);
        }
        let text = summaries.fails.as_deref().unwrap_or("The conversation is shorter now.");
        let content = json!({ "type": "text", "text": text });
        send_update(&self.link.wire, &self.session_id, &json!({ "sessionUpdate": "agent_message_chunk", "content": content }));
        self.finish(Ok(json!({ "stopReason": "end_turn" })));
    }

    fn update(&mut self, value: &Value) -> Result<(), String> {
        let mut update = value.clone();
        match update["sessionUpdate"].as_str() {
            Some("tool_call") => {
                if update["toolCallId"].is_null() {
                    self.calls += 1;
                    update["toolCallId"] = json!(format!("call_{}_{}", self.key, self.calls));
                }
                self.open_calls.push(update["toolCallId"].clone());
                self.last_call = Some(update.clone());
            }
            Some("tool_call_update") => {
                if update["toolCallId"].is_null() {
                    let call = self.last_call.as_ref().ok_or("a tool_call_update needs a tool_call before it")?;
                    update["toolCallId"] = call["toolCallId"].clone();
                }
                if update["status"] == "completed" || update["status"] == "failed" {
                    self.open_calls.retain(|id| *id != update["toolCallId"]);
                }
            }
            Some(_) => {}
            None => return Err("an update step needs a sessionUpdate".into()),
        }
        send_update(&self.link.wire, &self.session_id, &update);
        Ok(())
    }

    fn cancelled(&mut self) {
        if self.done {
            return;
        }
        for id in std::mem::take(&mut self.open_calls) {
            let failed = json!({ "sessionUpdate": "tool_call_update", "toolCallId": id, "status": "failed" });
            send_update(&self.link.wire, &self.session_id, &failed);
        }
        self.finish(Ok(json!({ "stopReason": "cancelled" })));
    }

    fn finish(&mut self, result: Result<Value, RpcError>) {
        self.done = true;
        // The client may send the next prompt as soon as it reads the end of this one.
        self.session.lock().unwrap().active = None;
        self.link.wire.answer(&self.request, result);
    }
}

impl Driver for Turn {
    fn emit(&mut self, message: Value) {
        unimux_fakeagents::write_stdout(&message);
    }

    fn text_start(&mut self) {
        self.messages += 1;
    }

    fn text_delta(&mut self, delta: &str) {
        let id = format!("msg_{}_{}", self.key, self.messages);
        let content = json!({ "type": "text", "text": delta });
        let chunk = json!({ "sessionUpdate": "agent_message_chunk", "messageId": id, "content": content });
        send_update(&self.link.wire, &self.session_id, &chunk);
    }

    /// ACP has no message for the end of a text.
    fn text_end(&mut self, _: &str, _: bool) {}

    fn end(&mut self, value: &Value) {
        if self.done {
            return;
        }
        let usage = &value["usage"];
        if usage.is_object() {
            let mut update = json!({ "sessionUpdate": "usage_update", "used": usage["used"], "size": usage["size"] });
            self.session.lock().unwrap().window = usage["size"].clone();
            if let Some(cost) = usage["costUsd"].as_f64() {
                let mut session = self.session.lock().unwrap();
                session.cost_usd += cost;
                update["cost"] = json!({ "amount": session.cost_usd, "currency": "USD" });
            }
            send_update(&self.link.wire, &self.session_id, &update);
        }
        self.finish(match &value["error"] {
            Value::Null => Ok(json!({ "stopReason": value["stopReason"].as_str().unwrap_or("end_turn") })),
            error => Err(RpcError(error.clone())),
        });
    }

    fn wait(&mut self, until: Instant) -> Flow {
        self.link.wait(until)
    }

    fn call(&mut self, step: &str, value: &Value) -> Result<Option<Answer>, String> {
        let method = value["method"].as_str().ok_or_else(|| format!("a step \"{step}\" needs a method"))?;
        if step == "mcp" {
            let server = self.session.lock().unwrap().servers[0].clone();
            return Ok(Some(Answer { value: acp::ask_stdio_server(&server, method)?, text: None }));
        }
        let mut params = json!({ "sessionId": self.session_id });
        if method == "session/request_permission" {
            let call = self.last_call.as_ref().ok_or("a permission request needs a tool_call before it")?;
            let of = |key: &str| call[key].clone();
            params["toolCall"] =
                json!({ "toolCallId": of("toolCallId"), "title": of("title"), "kind": of("kind"), "status": "pending" });
            params["options"] = acp::permission_options();
        }
        if let Some(own) = value["params"].as_object() {
            params.as_object_mut().unwrap().extend(own.clone());
        }
        let (_, answer) = self.link.ask(method, params);
        Ok(answer.map(|value| Answer { text: acp::answer_text(&value), value }))
    }

    fn custom(&mut self, step: &str, value: &Value) -> Result<(), String> {
        if self.session.lock().unwrap().summaries.set(step, value) {
            return Ok(());
        }
        if step != "update" {
            return Err(format!("unknown step \"{step}\""));
        }
        self.update(value)
    }

    fn has_flag(&self, flag: &str) -> bool {
        self.flags.iter().any(|f| f == flag)
    }
}
