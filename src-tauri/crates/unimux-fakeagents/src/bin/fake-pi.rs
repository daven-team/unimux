//! fake-pi: stands in for `pi --mode rpc` and replays scenarios (see the crate docs). It never calls a model, runs no tool,
//! writes nothing outside `PI_CODING_AGENT_DIR` and never reads the user's config. The shapes and their order are those of
//! the recordings in `test/fixtures/pi-rpc`.
//!
//! Its own steps:
//! - `{"thinking":"..."}` a block of reasoning,
//! - `{"toolStart":{"name","args"}}` calls a tool, `{"toolOutput":"..."}` is all of its output so far,
//! - `{"toolEnd":{"text"?,"output"?,"exitCode"?,"details"?,"isError"?}}` its result; `output` and `exitCode` are those of a
//!   command, which fails with a code other than 0,
//! - `{"lateSteer":true}` ends the turn after the client has steered it and before Pi has read that message,
//! - `{"summary":{"tokensBefore","estimatedTokensAfter"}}` Pi sums the conversation up by itself,
//! - `{"end":{"usage"?,"error"?}}` ends the turn, with the usage of the last message or the error of its request.
//!
//! The first model thinks, with the levels of Pi up to `high`. The second one takes no level; an answer to its choice is an
//! error, which the real one may not give.
//!
//! A prompt `/handled` is one an extension takes: it starts no run.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};
use unimux_fakeagents::rpc::{self, Init};
use unimux_fakeagents::transcript::append_jsonl;
use unimux_fakeagents::{
    Answer, Driver, FakeLog, Flow, Outcome, Script, Summaries, Vars, random_uuid, run, stdin_messages, write_stdout,
};

const BINARY: &str = "fake-pi";
/// The provider of every model of the fake, and the ids of its models: one with a slash, as several providers have them.
const PROVIDER: &str = "fake";
const MODELS: [(&str, &str); 2] = [("pi-large", "Pi Large"), ("org/pi-mini", "Pi Mini")];
const LEVELS: [&str; 5] = ["off", "minimal", "low", "medium", "high"];

fn main() {
    let code = match FakeLog::from_env().and_then(Pi::start).and_then(Pi::serve) {
        Ok(code) => code,
        Err(e) => {
            eprintln!("{BINARY}: {e}");
            70
        }
    };
    rpc::exit(code);
}

/// A tool that runs.
struct Tool {
    id: String,
    name: String,
    args: Value,
    output: String,
}

/// What the running turn has written so far.
#[derive(Default)]
struct Turn {
    /// The blocks of the assistant message that is being written.
    message: Option<Vec<Value>>,
    tool: Option<Tool>,
    tools: u64,
    done: bool,
}

struct Pi {
    argv: Vec<String>,
    input: Receiver<Value>,
    input_open: bool,
    /// Prompts that wait for the turn to end.
    follow_up: VecDeque<Value>,
    steering: Vec<String>,
    /// The id of the `abort` that stops the turn.
    abort: Option<Value>,
    init: Init,
    script: Script,
    vars: Vars,
    session: String,
    /// The session file; without `PI_CODING_AGENT_DIR` nothing is written.
    file: Option<PathBuf>,
    messages: usize,
    /// The tokens of the conversation; `None` after a summary, until the next answer.
    context: Option<u64>,
    summaries: Summaries,
    model: String,
    level: String,
    turn: Turn,
    running: bool,
}

impl Pi {
    fn start(log: FakeLog) -> Result<Pi, String> {
        let argv: Vec<String> = std::env::args_os().skip(1).map(|a| a.to_string_lossy().into_owned()).collect();
        let value = |flag: &str| argv.iter().position(|a| a == flag).and_then(|at| argv.get(at + 1)).cloned();
        if value("--mode").as_deref() != Some("rpc") {
            return Err("only --mode rpc is served".into());
        }
        let session = value("--session-id").unwrap_or_else(random_uuid);
        let home = std::env::var_os("PI_CODING_AGENT_DIR").filter(|d| !d.is_empty()).map(PathBuf::from);
        let is_kept = !argv.iter().any(|a| a == "--no-session");
        let file = home.filter(|_| is_kept).map(|home| home.join("sessions").join(format!("{session}.jsonl")));
        let saved: Vec<Value> = file
            .as_ref()
            .and_then(|f| std::fs::read_to_string(f).ok())
            .map_or_else(Vec::new, |text| text.lines().filter_map(|line| serde_json::from_str(line).ok()).collect());
        // READ in its docs: after a summary it does not know the tokens before the next answer, also in a session it opens again.
        let mut context = Some(0);
        for line in &saved {
            match line["message"]["usage"]["totalTokens"].as_u64() {
                _ if line["type"] == "compaction" => context = None,
                Some(used) if used > 0 => context = Some(used),
                _ => {}
            }
        }
        let model = value("--model").unwrap_or_else(|| format!("{PROVIDER}/{}", MODELS[0].0));
        let script = Script::from_env(BINARY)?;
        let init = rpc::run_init(&script, &argv)?;
        let cwd = std::env::current_dir().map_err(|e| e.to_string())?;
        let mut vars = Vars::default();
        for (name, value) in [("session", session.as_str()), ("cwd", &cwd.to_string_lossy()), ("model", &model)] {
            vars.set(name, value);
        }
        Ok(Pi {
            input: stdin_messages(log),
            input_open: true,
            follow_up: VecDeque::new(),
            steering: Vec::new(),
            abort: None,
            init,
            script,
            vars,
            messages: saved.iter().filter(|line| line["type"] == "message").count(),
            session,
            file,
            context,
            summaries: Summaries::default(),
            model: model.strip_prefix("fake/").unwrap_or(&model).to_string(),
            level: "medium".into(),
            turn: Turn::default(),
            running: false,
            argv,
        })
    }

    /// Serves commands until stdin closes.
    fn serve(mut self) -> Result<i32, String> {
        while self.input_open {
            match self.input.recv() {
                Ok(message) => self.receive(message),
                Err(_) => self.input_open = false,
            }
            while let Some(message) = self.follow_up.pop_front() {
                if let Some(code) = self.run_turn(&message)? {
                    return Ok(code);
                }
            }
        }
        Ok(0)
    }

    fn respond(&self, command: &Value, answer: Result<Value, String>) {
        let mut response =
            json!({ "id": command["id"], "type": "response", "command": command["type"], "success": answer.is_ok() });
        match answer {
            Ok(Value::Null) => {}
            Ok(data) => response["data"] = data,
            Err(error) => response["error"] = error.into(),
        }
        write_stdout(&response);
    }

    fn receive(&mut self, command: Value) {
        let text = command["message"].as_str().unwrap_or("").to_string();
        let answer = match command["type"].as_str().unwrap_or("") {
            "prompt" if text == "/handled" => Ok(json!({ "disposition": "handled" })),
            "prompt" if self.init.signed_out => {
                Err("No API key found for the selected model.\n\nUse /login to log into a provider.".into())
            }
            "prompt" if !self.running => return self.follow_up.push_back(command),
            "prompt" if command["streamingBehavior"].is_null() => Err("Agent is already processing. Specify \
                streamingBehavior ('steer' or 'followUp') to queue the message."
                .into()),
            // One turn with the running one for the client; the fake runs it as a turn of its own.
            "prompt" => {
                self.follow_up.push_back(json!({ "message": text }));
                Ok(json!({ "disposition": "queued" }))
            }
            "steer" => {
                self.steering.push(text);
                self.queue_update();
                Ok(json!({ "disposition": "queued" }))
            }
            "clear_queue" => {
                let steering = std::mem::take(&mut self.steering);
                self.queue_update();
                Ok(json!({ "steering": steering, "followUp": [] }))
            }
            "abort" if self.running => {
                self.abort = Some(command);
                return;
            }
            "abort" => Ok(Value::Null),
            "get_state" => Ok(json!({
                "model": self.model_info(&self.model),
                "thinkingLevel": self.level,
                "isStreaming": self.running,
                "sessionId": self.session,
                "messageCount": self.messages,
            })),
            "get_available_models" => Ok(json!({ "models": MODELS.map(|(id, _)| self.model_info(id)) })),
            "set_model" => {
                let id = command["modelId"].as_str().unwrap_or("");
                if command["provider"] == PROVIDER && MODELS.iter().any(|(known, _)| *known == id) {
                    self.model = id.to_string();
                    Ok(self.model_info(id))
                } else {
                    Err(format!("Model not found: {}/{id}", command["provider"].as_str().unwrap_or("")))
                }
            }
            "set_thinking_level" => {
                let level = command["level"].as_str().unwrap_or("");
                if self.model == MODELS[0].0 && LEVELS.contains(&level) {
                    self.level = level.to_string();
                    Ok(Value::Null)
                } else {
                    Err(format!("Thinking level not supported: {level}"))
                }
            }
            // READ in its docs, no recording: the answer comes at the end, and an `abort` does not stop it.
            "compact" if self.messages == 0 => Err("Nothing to compact (session too small)".into()),
            "compact" if self.context.is_none() => Err("Already compacted".into()),
            "compact" => {
                let result =
                    json!({ "summary": "s", "firstKeptEntryId": "e", "tokensBefore": self.context, "estimatedTokensAfter": 900 });
                write_stdout(&json!({ "type": "compaction_start", "reason": "manual" }));
                std::thread::sleep(self.summaries.lasts);
                if let Some(why) = self.summaries.fails.clone() {
                    // ASSUMED: it ends as one that worked, with the reason in place of the result.
                    write_stdout(
                        &json!({ "type": "compaction_end", "reason": "manual", "errorMessage": why, "aborted": false, "willRetry": false }),
                    );
                    Err(why)
                } else {
                    self.summed_up("manual", &result);
                    Ok(result)
                }
            }
            "get_session_stats" => {
                Ok(json!({ "contextUsage": { "tokens": self.context, "contextWindow": 100_000, "percent": null } }))
            }
            "extension_ui_response" => return,
            other => Err(format!("Unknown command: {other}")),
        };
        self.respond(&command, answer);
    }

    fn summed_up(&mut self, reason: &str, result: &Value) {
        self.context = None;
        self.write_session(
            &json!({ "type": "compaction", "summary": result["summary"], "tokensBefore": result["tokensBefore"] }),
        );
        write_stdout(
            &json!({ "type": "compaction_end", "reason": reason, "result": result, "aborted": false, "willRetry": false }),
        );
    }

    fn queue_update(&self) {
        write_stdout(&json!({ "type": "queue_update", "steering": self.steering, "followUp": [] }));
    }

    fn model_info(&self, id: &str) -> Value {
        if self.init.signed_out {
            return json!({ "id": "unknown", "name": "unknown", "provider": "unknown" });
        }
        let name = MODELS.iter().find(|(known, _)| *known == id).map_or(id, |(_, name)| name);
        json!({ "id": id, "name": name, "provider": PROVIDER, "reasoning": id == MODELS[0].0 })
    }

    /// Runs the turn of a prompt; returns the exit code when the script ends the process.
    fn run_turn(&mut self, command: &Value) -> Result<Option<i32>, String> {
        let text = command["message"].as_str().unwrap_or("").to_string();
        let turn = self.script.next_turn(&text)?;
        self.running = true;
        self.abort = None;
        self.turn = Turn::default();
        if command.get("id").is_some() {
            self.respond(command, Ok(json!({ "disposition": "started" })));
        }
        write_stdout(&json!({ "type": "agent_start" }));
        write_stdout(&json!({ "type": "turn_start" }));
        self.user_message(&text);
        self.vars.set("prompt", turn.prompt);
        let (vars, mut rate) = (self.vars.clone(), self.init.rate);
        match run(&turn.steps, &vars, &mut rate, self)? {
            Outcome::Exit(code) => return Ok(Some(code)),
            Outcome::Interrupted => self.settle(true),
            Outcome::Done { .. } => self.finish(&json!({})),
        }
        Ok(None)
    }

    fn user_message(&mut self, text: &str) {
        let message = json!({ "role": "user", "content": [{ "type": "text", "text": text }], "timestamp": now() });
        self.write_message(&message);
        self.save(&message);
    }

    fn write_message(&self, message: &Value) {
        write_stdout(&json!({ "type": "message_start", "message": message }));
        write_stdout(&json!({ "type": "message_end", "message": message }));
    }

    fn save(&mut self, message: &Value) {
        self.messages += 1;
        self.write_session(&json!({ "type": "message", "message": message }));
    }

    fn write_session(&self, line: &Value) {
        if let Some(file) = &self.file
            && let Err(e) = append_jsonl(file, std::slice::from_ref(line))
        {
            eprintln!("{BINARY}: {}: {e}", file.display());
        }
    }

    fn assistant(&self, content: &[Value], usage: &Value, stop: &str) -> Value {
        json!({ "role": "assistant", "content": content, "provider": PROVIDER, "model": self.model, "usage": usage,
            "stopReason": stop, "timestamp": now() })
    }

    fn update(&self, event: Value) {
        write_stdout(&json!({ "type": "message_update", "usage": usage(&json!(0)), "assistantMessageEvent": event }));
    }

    /// The index of the next block, in the open message or a new one.
    fn block_index(&mut self) -> usize {
        if let Some(blocks) = &self.turn.message {
            return blocks.len();
        }
        self.turn.message = Some(Vec::new());
        write_stdout(&json!({ "type": "message_start", "message": self.assistant(&[], &usage(&json!(0)), "pending") }));
        0
    }

    fn add_block(&mut self, block: Value) {
        self.turn.message.as_mut().expect("a block starts in an open message").push(block);
    }

    fn close_message(&mut self, usage: &Value, stop: &str, error: Option<&str>) {
        let blocks = self.turn.message.take().unwrap_or_default();
        let mut message = self.assistant(&blocks, usage, stop);
        if let Some(error) = error {
            message["errorMessage"] = error.into();
        }
        write_stdout(&json!({ "type": "message_end", "message": message }));
        self.context = usage["totalTokens"].as_u64().filter(|n| *n > 0).or(self.context);
        self.save(&message);
    }

    fn tool_result(&mut self, result: Value, is_error: bool) {
        let Some(tool) = self.turn.tool.take() else { return };
        let ids = json!({ "toolCallId": tool.id, "toolName": tool.name });
        let with = |mut fields: Value| {
            fields["toolCallId"] = ids["toolCallId"].clone();
            fields["toolName"] = ids["toolName"].clone();
            fields
        };
        write_stdout(&with(json!({ "type": "tool_execution_end", "result": result, "isError": is_error, "durationMs": 5 })));
        let message =
            with(json!({ "role": "toolResult", "content": result["content"], "isError": is_error, "timestamp": now() }));
        self.write_message(&message);
        self.save(&message);
        write_stdout(&json!({ "type": "turn_end" }));
        write_stdout(&json!({ "type": "turn_start" }));
    }

    /// Ends the turn with its `end` step.
    fn finish(&mut self, end: &Value) {
        if self.turn.done {
            return;
        }
        if let Some(error) = end["error"].as_str() {
            self.close_open();
            self.close_message(&usage(&json!(0)), "error", Some(error));
        } else {
            self.close_open_with(&usage(&end["usage"]));
            // What the client steered meanwhile goes to the model before the run ends.
            for text in std::mem::take(&mut self.steering) {
                self.queue_update();
                self.user_message(&text);
                self.text_start();
                self.text_end(&format!("Steered: {text}"), true);
                self.close_message(&usage(&Value::Null), "stop", None);
            }
        }
        self.settle(false);
    }

    fn close_open(&mut self) {
        self.close_open_with(&usage(&Value::Null));
    }

    fn close_open_with(&mut self, usage: &Value) {
        if self.turn.message.is_some() {
            self.close_message(usage, "stop", None);
        }
    }

    fn settle(&mut self, aborted: bool) {
        if aborted {
            if let Some(tool) = &self.turn.tool {
                let text = format!("{}\n\nCommand aborted", tool.output);
                self.tool_result(json!({ "content": [{ "type": "text", "text": text }], "details": {} }), true);
            }
            self.close_message(&usage(&json!(0)), "aborted", Some("Request was aborted"));
        }
        self.turn.done = true;
        self.running = false;
        write_stdout(&json!({ "type": "turn_end" }));
        write_stdout(&json!({ "type": "agent_end", "messages": [], "willRetry": false }));
        write_stdout(&json!({ "type": "agent_settled", "aborted": aborted }));
        if let Some(abort) = self.abort.take() {
            self.respond(&abort, Ok(Value::Null));
        }
    }
}

impl Driver for Pi {
    fn emit(&mut self, message: Value) {
        write_stdout(&message);
    }

    fn text_start(&mut self) {
        let index = self.block_index();
        self.update(json!({ "type": "text_start", "contentIndex": index }));
    }

    fn text_delta(&mut self, delta: &str) {
        let index = self.block_index();
        self.update(json!({ "type": "text_delta", "contentIndex": index, "delta": delta }));
    }

    fn text_end(&mut self, text: &str, _: bool) {
        let index = self.block_index();
        self.update(json!({ "type": "text_end", "contentIndex": index, "content": text }));
        self.add_block(json!({ "type": "text", "text": text }));
    }

    fn end(&mut self, value: &Value) {
        self.finish(value);
    }

    fn wait(&mut self, until: Instant) -> Flow {
        while self.abort.is_none() {
            match self.input.recv_timeout(until.saturating_duration_since(Instant::now())) {
                Ok(message) => self.receive(message),
                Err(RecvTimeoutError::Timeout) => return Flow::Go,
                Err(RecvTimeoutError::Disconnected) => rpc::exit(0),
            }
        }
        Flow::Interrupted
    }

    fn call(&mut self, step: &str, _: &Value) -> Result<Option<Answer>, String> {
        Err(format!("unknown step \"{step}\""))
    }

    fn custom(&mut self, step: &str, value: &Value) -> Result<(), String> {
        if self.summaries.set(step, value) {
            return Ok(());
        }
        match step {
            "thinking" => {
                let index = self.block_index();
                self.update(json!({ "type": "thinking_start", "contentIndex": index }));
                self.update(json!({ "type": "thinking_delta", "contentIndex": index, "delta": value }));
                self.update(json!({ "type": "thinking_end", "contentIndex": index, "content": value }));
                self.add_block(json!({ "type": "thinking", "thinking": value }));
            }
            "toolStart" => {
                let index = self.block_index();
                self.turn.tools += 1;
                let id = format!("call_{}", self.turn.tools);
                let (name, args) = (value["name"].as_str().unwrap_or("").to_string(), value["args"].clone());
                let call = json!({ "type": "toolCall", "id": id, "name": name, "arguments": args });
                self.update(json!({ "type": "toolcall_start", "contentIndex": index, "id": id, "toolName": name }));
                self.update(json!({ "type": "toolcall_end", "contentIndex": index, "toolCall": call }));
                self.add_block(call);
                self.close_message(&usage(&Value::Null), "toolUse", None);
                write_stdout(&json!({ "type": "tool_execution_start", "toolCallId": id, "toolName": name, "args": args }));
                self.turn.tool = Some(Tool { id, name, args, output: String::new() });
            }
            "toolOutput" => {
                let tool = self.turn.tool.as_mut().ok_or("toolOutput needs a toolStart before it")?;
                tool.output = value.as_str().unwrap_or("").to_string();
                write_stdout(&json!({ "type": "tool_execution_update", "toolCallId": tool.id, "toolName": tool.name,
                    "args": tool.args, "partialResult": { "content": [{ "type": "text", "text": tool.output }], "details": {} } }));
            }
            "toolEnd" => {
                let mut result = json!({ "content": [{ "type": "text", "text": value["text"] }] });
                let mut is_error = value["isError"] == true;
                if let Some(output) = value["output"].as_str() {
                    let code = value["exitCode"].as_i64().unwrap_or(0);
                    is_error = code != 0;
                    let note = if is_error { format!("\n\nCommand exited with code {code}") } else { String::new() };
                    result["content"][0]["text"] = format!("{output}{note}").into();
                    result["structuredContent"] = json!({ "output": output, "truncated": false, "exit_code": code });
                }
                if let Some(details) = value.get("details") {
                    result["details"] = details.clone();
                }
                self.tool_result(result, is_error);
            }
            "summary" => {
                write_stdout(&json!({ "type": "compaction_start", "reason": "threshold" }));
                self.summed_up("threshold", value);
            }
            "lateSteer" => {
                while let Ok(message) = self.input.recv() {
                    let steer = message["type"] == "steer";
                    if steer {
                        self.finish(&json!({}));
                    }
                    self.receive(message);
                    if steer {
                        break;
                    }
                }
            }
            _ => return Err(format!("unknown step \"{step}\"")),
        }
        Ok(())
    }

    fn has_flag(&self, flag: &str) -> bool {
        self.argv.iter().any(|a| a == flag)
    }
}

/// The usage of a message: `null` for the usual one, 0 for none, else the counts of an `end` step with `cost` as its total.
fn usage(counts: &Value) -> Value {
    let default = json!({ "input": 200, "output": 80, "cacheRead": 1000, "reasoning": 20, "cost": 0.0021 });
    let counts = if counts.is_null() { &default } else { counts };
    let n = |key: &str| counts[key].as_u64().unwrap_or(0);
    let mut out =
        json!({ "input": n("input"), "output": n("output"), "cacheRead": n("cacheRead"), "cacheWrite": n("cacheWrite") });
    for key in ["cacheWrite1h", "reasoning"] {
        if n(key) > 0 {
            out[key] = n(key).into();
        }
    }
    out["totalTokens"] = (n("input") + n("output") + n("cacheRead") + n("cacheWrite")).into();
    out["cost"] = json!({ "total": counts["cost"].as_f64().unwrap_or(0.0) });
    out
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |t| t.as_millis() as u64)
}
