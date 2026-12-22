//! fake-codex-app-server and fake-acp over their real stdio: handshakes, turns, client answers, interrupts and the rollout.

use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

use serde_json::{Value, json};

const CODEX: &str = env!("CARGO_BIN_EXE_fake-codex-app-server");
const ACP: &str = env!("CARGO_BIN_EXE_fake-acp");
/// How long a test waits for one message before it fails.
const PATIENCE: Duration = Duration::from_secs(20);

fn json_lines(text: &str) -> Vec<Value> {
    text.lines().map(|l| serde_json::from_str(l).unwrap_or_else(|e| panic!("{e}: {l}"))).collect()
}

/// Every file below `dir`; empty when it does not exist.
fn walk_files(dir: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(dir).into_iter().flatten() {
        let path = entry.unwrap().path();
        if path.is_dir() { out.extend(walk_files(&path)) } else { out.push(path) }
    }
    out
}

fn text(prompt: &str) -> Value {
    json!([{ "type": "text", "text": prompt }])
}

/// What is left of a fake after it exited.
struct Closed {
    log: Vec<Value>,
    code: Option<i32>,
    stderr: String,
}

/// A fake driven as its client.
struct RpcFake {
    child: Child,
    stdin: Option<ChildStdin>,
    lines: mpsc::Receiver<Value>,
    /// Messages read while waiting for another one.
    seen: VecDeque<Value>,
    next_id: i64,
    log: PathBuf,
    _dir: tempfile::TempDir,
}

impl RpcFake {
    fn start(bin: &str, scenario: &str, args: &[&str], env: &[(&str, &str)]) -> RpcFake {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("log.jsonl");
        let mut cmd = Command::new(bin);
        cmd.args(args).current_dir(dir.path()).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        for name in
            ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "UNIMUX_FAKE_SCENARIO_FILE", "UNIMUX_FAKE_PROVIDER", "UNIMUX_FAKE_ACP_HTTP"]
        {
            cmd.env_remove(name);
        }
        cmd.env("UNIMUX_FAKE_SCENARIO", scenario).env("UNIMUX_FAKE_LOG", &log).envs(env.iter().copied());
        let mut child = cmd.spawn().unwrap();
        let stdout = child.stdout.take().unwrap();
        let (tx, lines) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let _ = tx.send(serde_json::from_str(&line.unwrap()).unwrap());
            }
        });
        RpcFake { stdin: child.stdin.take(), child, lines, seen: VecDeque::new(), next_id: 0, log, _dir: dir }
    }

    fn send(&mut self, message: Value) {
        writeln!(self.stdin.as_mut().unwrap(), "{message}").unwrap();
    }

    /// The next message `wanted` accepts, with the ones before it kept for later.
    fn take(&mut self, wanted: impl Fn(&Value) -> bool) -> Value {
        if let Some(at) = self.seen.iter().position(&wanted) {
            return self.seen.remove(at).unwrap();
        }
        loop {
            let line = self.lines.recv_timeout(PATIENCE).unwrap_or_else(|e| panic!("{e} after {:?}", self.seen));
            if wanted(&line) {
                return line;
            }
            self.seen.push_back(line);
        }
    }

    fn call_no_wait(&mut self, method: &str, params: Value) -> i64 {
        self.next_id += 1;
        self.send(json!({ "jsonrpc": "2.0", "id": self.next_id, "method": method, "params": params }));
        self.next_id
    }

    fn answer_to(&mut self, id: i64) -> Value {
        self.take(|m| m["id"] == id && m.get("method").is_none())
    }

    fn wait_response(&mut self, id: i64) -> Value {
        let answer = self.answer_to(id);
        answer.get("result").unwrap_or_else(|| panic!("{answer}")).clone()
    }

    fn call(&mut self, method: &str, params: Value) -> Value {
        let id = self.call_no_wait(method, params);
        self.wait_response(id)
    }

    fn call_err(&mut self, method: &str, params: Value) -> Value {
        let id = self.call_no_wait(method, params);
        let answer = self.answer_to(id);
        answer.get("error").unwrap_or_else(|| panic!("{answer}")).clone()
    }

    fn notify(&mut self, method: &str, params: Value) {
        self.send(json!({ "jsonrpc": "2.0", "method": method, "params": params }));
    }

    fn respond(&mut self, id: Value, result: Value) {
        self.send(json!({ "jsonrpc": "2.0", "id": id, "result": result }));
    }

    /// The notifications up to and with the first `method`.
    fn messages_until(&mut self, method: &str) -> Vec<Value> {
        let mut out = Vec::new();
        loop {
            let message = self.take(|m| m.get("method").is_some() && m.get("id").is_none());
            let done = message["method"] == method;
            out.push(message);
            if done {
                return out;
            }
        }
    }

    fn notifications_until(&mut self, method: &str) -> Vec<String> {
        self.messages_until(method).iter().map(|m| m["method"].as_str().unwrap().to_string()).collect()
    }

    fn server_request(&mut self) -> Value {
        self.take(|m| m.get("method").is_some() && m.get("id").is_some())
    }

    fn next_server_request(&mut self) -> (Value, String) {
        let request = self.server_request();
        (request["id"].clone(), request["method"].as_str().unwrap().to_string())
    }

    fn handshake_and_thread(&mut self) -> String {
        self.call("initialize", json!({ "clientInfo": { "name": "unimux", "version": "1.3.0" } }));
        self.notify("initialized", json!({}));
        self.thread()
    }

    fn thread(&mut self) -> String {
        self.call("thread/start", json!({ "cwd": "/w" }))["thread"]["id"].as_str().unwrap().to_string()
    }

    /// Starts a Codex turn; returns its id.
    fn turn(&mut self, thread: &str, prompt: &str) -> String {
        let turn = self.call("turn/start", json!({ "threadId": thread, "input": text(prompt) }));
        turn["turn"]["id"].as_str().unwrap().to_string()
    }

    fn initialize_acp(&mut self) -> Value {
        let fs = json!({ "readTextFile": true, "writeTextFile": true });
        self.call("initialize", json!({ "protocolVersion": 1, "clientCapabilities": { "fs": fs, "terminal": false } }))
    }

    fn session(&mut self) -> String {
        self.call("session/new", json!({ "cwd": "/w", "mcpServers": [] }))["sessionId"].as_str().unwrap().to_string()
    }

    fn prompt(&mut self, session: &str, prompt: &str) -> i64 {
        self.call_no_wait("session/prompt", json!({ "sessionId": session, "prompt": text(prompt) }))
    }

    fn close(mut self) -> Closed {
        drop(self.stdin.take());
        let code = self.child.wait().unwrap().code();
        let mut stderr = String::new();
        self.child.stderr.take().unwrap().read_to_string(&mut stderr).unwrap();
        Closed { log: json_lines(&std::fs::read_to_string(&self.log).unwrap()), code, stderr }
    }
}

impl Drop for RpcFake {
    /// A failed test leaves no fake behind.
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// The turn of the `turn/completed` that ends `messages`.
fn completed(messages: &[Value]) -> &Value {
    &messages.last().unwrap()["params"]["turn"]
}

fn updates(messages: &VecDeque<Value>) -> Vec<Value> {
    messages.iter().filter(|m| m["method"] == "session/update").map(|m| m["params"]["update"].clone()).collect()
}

#[test]
fn codex_handshake_two_threads_and_a_turn() {
    let mut p = RpcFake::start(CODEX, "stream-text", &["app-server"], &[]);
    assert_eq!(p.call_err("thread/start", json!({ "cwd": "/w" }))["code"], -32600, "nothing before initialize");
    let a = p.handshake_and_thread();
    let b = p.thread();
    assert_ne!(a, b);
    p.turn(&a, "hi");
    let messages = p.messages_until("turn/completed");
    let methods: Vec<&str> = messages.iter().map(|m| m["method"].as_str().unwrap()).collect();
    assert!(methods.contains(&"item/agentMessage/delta"));
    assert_eq!(completed(&messages)["status"], "completed");
    // The deltas add up to the finished message.
    let deltas: String = messages.iter().filter_map(|m| m["params"]["delta"].as_str()).collect();
    let done = |m: &&Value| m["method"] == "item/completed" && m["params"]["item"]["type"] == "agentMessage";
    assert_eq!(messages.iter().find(done).unwrap()["params"]["item"]["text"], deltas.as_str());
    assert!(messages.iter().all(|m| m.get("jsonrpc").is_none()), "the app-server leaves the version out");
    assert_eq!(p.call_err("nope/nope", json!({}))["code"], -32601);
    let closed = p.close();
    assert_eq!(closed.log.iter().filter(|l| l.get("argv").is_some()).count(), 1);
    assert!(closed.log.iter().any(|l| l.get("transcript") == Some(&Value::Null)), "no CODEX_HOME: no rollout");
    assert_eq!(closed.code, Some(0));
}

#[test]
fn codex_approval_waits_for_the_client_decision() {
    let mut p = RpcFake::start(CODEX, "approval", &["app-server"], &[]);
    let t = p.handshake_and_thread();
    for (decision, status, turn) in [
        ("decline", "declined", "completed"),
        ("accept", "completed", "completed"),
        ("acceptForSession", "completed", "completed"),
        ("cancel", "declined", "interrupted"),
    ] {
        p.call_no_wait("turn/start", json!({ "threadId": t, "input": text("rm") }));
        let request = p.server_request();
        assert_eq!(request["method"], "item/commandExecution/requestApproval");
        assert_eq!(request["params"]["threadId"], t.as_str());
        p.respond(request["id"].clone(), json!({ "decision": decision }));
        let messages = p.messages_until("turn/completed");
        let command = |m: &&Value| m["method"] == "item/completed" && m["params"]["item"]["type"] == "commandExecution";
        let item = &messages.iter().find(command).unwrap()["params"]["item"];
        assert_eq!((&item["id"], &item["status"]), (&request["params"]["itemId"], &json!(status)), "{decision}");
        assert_eq!(completed(&messages)["status"], turn, "{decision}");
        p.seen.clear();
    }
}

#[test]
fn codex_threads_run_side_by_side_and_an_interrupt_ends_only_its_turn() {
    let mut p = RpcFake::start(CODEX, "slow-stream", &["app-server"], &[]);
    let a = p.handshake_and_thread();
    let b = p.thread();
    let running = p.turn(&a, "go");
    p.take(|m| m["method"] == "item/agentMessage/delta");
    // Another thread waits for an approval, and a third turn runs to its end meanwhile.
    p.turn(&b, "/scenario approval\nrm");
    let (approval, _) = p.next_server_request();
    p.respond(approval, json!({ "decision": "accept" }));
    let done = p.take(|m| m["method"] == "turn/completed");
    assert_eq!(done["params"]["threadId"], b.as_str());

    assert_eq!(p.call_err("turn/start", json!({ "threadId": a, "input": text("x") }))["code"], -32600);
    let steer = |turn: &str| json!({ "threadId": a, "input": text("left"), "expectedTurnId": turn });
    assert_eq!(p.call("turn/steer", steer(&running))["turnId"], running.as_str());
    assert_eq!(p.call_err("turn/steer", steer("other"))["code"], -32600);
    assert_eq!(p.call("turn/interrupt", json!({ "threadId": a, "turnId": running })), json!({}));
    let done = p.take(|m| m["method"] == "turn/completed");
    assert_eq!((&done["params"]["turn"]["id"], &done["params"]["turn"]["status"]), (&json!(running), &json!("interrupted")));
    assert_eq!(p.call_err("turn/interrupt", json!({ "threadId": a, "turnId": running }))["code"], -32600);
    p.turn(&a, "/scenario stream-text\nagain");
    assert_eq!(p.take(|m| m["method"] == "turn/completed")["params"]["turn"]["status"], "completed");
}

#[test]
fn codex_interrupt_reaches_a_turn_that_waits_for_an_approval() {
    let mut p = RpcFake::start(CODEX, "approval", &["app-server"], &[]);
    let t = p.handshake_and_thread();
    let turn = p.turn(&t, "rm");
    let (late, _) = p.next_server_request();
    p.call("turn/interrupt", json!({ "threadId": t, "turnId": turn }));
    assert_eq!(completed(&p.messages_until("turn/completed"))["status"], "interrupted");
    // An answer that comes too late changes nothing.
    p.respond(late, json!({ "decision": "accept" }));
    p.turn(&t, "/scenario stream-text\nx");
    assert_eq!(completed(&p.messages_until("turn/completed"))["status"], "completed");
}

#[test]
fn codex_question_answers_reach_the_reply() {
    let mut p = RpcFake::start(CODEX, "question", &["app-server"], &[]);
    let t = p.handshake_and_thread();
    p.turn(&t, "x");
    let request = p.server_request();
    assert_eq!(request["method"], "item/tool/requestUserInput");
    let id = request["params"]["questions"][0]["id"].as_str().unwrap();
    p.respond(request["id"].clone(), json!({ "answers": { id: { "answers": ["SQLite"] } } }));
    let messages = p.messages_until("turn/completed");
    assert!(messages.iter().any(|m| m["params"]["item"]["text"].as_str().is_some_and(|t| t.contains("SQLite"))));
}

#[test]
fn codex_account_calls_follow_the_sign_in() {
    let mut p = RpcFake::start(CODEX, "stream-text", &["app-server"], &[]);
    p.handshake_and_thread();
    assert_eq!(p.call("account/read", json!({}))["account"]["type"], "chatgpt");
    assert!(p.call("account/rateLimits/read", Value::Null)["rateLimits"]["primary"]["resetsAt"].is_u64());
    let models = p.call("model/list", json!({}));
    assert_eq!(models["data"].as_array().unwrap().iter().filter(|m| m["isDefault"] == true).count(), 1);

    let mut p = RpcFake::start(CODEX, "auth-required", &["app-server"], &[]);
    let t = p.handshake_and_thread();
    let account = p.call("account/read", json!({}));
    assert_eq!((&account["account"], &account["requiresOpenaiAuth"]), (&Value::Null, &json!(true)));
    p.call_err("account/rateLimits/read", Value::Null);
    p.turn(&t, "hi");
    let messages = p.messages_until("turn/completed");
    assert_eq!(completed(&messages)["error"]["codexErrorInfo"], "unauthorized");
    assert!(messages.iter().any(|m| m["method"] == "error"));
}

#[test]
fn a_crash_ends_the_process_for_every_thread() {
    for (bin, args) in [(CODEX, "app-server"), (ACP, "acp")] {
        let mut p = RpcFake::start(bin, "crash-mid-turn", &[args], &[]);
        if bin == CODEX {
            let t = p.handshake_and_thread();
            p.turn(&t, "x");
        } else {
            p.initialize_acp();
            let s = p.session();
            p.prompt(&s, "x");
        }
        let code = p.child.wait().unwrap().code();
        assert_eq!(code, Some(3), "{bin}");
        while let Ok(line) = p.lines.recv_timeout(PATIENCE) {
            assert!(line["method"] != "turn/completed" && line["result"].get("stopReason").is_none(), "{line}");
        }
        assert!(p.close().stderr.contains("simulated crash"));
    }
}

#[test]
fn acp_initialize_prompt_and_cancel() {
    let mut p = RpcFake::start(ACP, "slow-stream", &["acp"], &[("UNIMUX_FAKE_PROVIDER", "opencode")]);
    let init = p.initialize_acp();
    assert_eq!(init["agentCapabilities"]["loadSession"], true);
    let s = p.session();
    let prompt = p.prompt(&s, "go");
    p.take(|m| m["params"]["update"]["sessionUpdate"] == "agent_message_chunk");
    assert_eq!(p.call_err("session/prompt", json!({ "sessionId": s, "prompt": text("x") }))["code"], -32600);
    p.notify("session/cancel", json!({ "sessionId": s }));
    assert_eq!(p.wait_response(prompt)["stopReason"], "cancelled");
    let again = p.prompt(&s, "/scenario stream-text\ngo");
    assert_eq!(p.wait_response(again)["stopReason"], "end_turn");
}

#[test]
fn acp_cline_reports_a_lost_session() {
    let mut p = RpcFake::start(ACP, "resume", &["--acp"], &[("UNIMUX_FAKE_PROVIDER", "cline")]);
    p.initialize_acp();
    let old = json!({ "sessionId": "old", "cwd": "/w", "mcpServers": [] });
    assert_eq!(p.call_err("session/load", old.clone())["code"], -32002);
    let mut p = RpcFake::start(ACP, "resume", &["acp"], &[("UNIMUX_FAKE_PROVIDER", "devin")]);
    p.initialize_acp();
    let error = p.call_err("session/load", old);
    assert_eq!(error["code"], -32016);
    assert!(error["data"]["errorKind"].is_string());
}

#[test]
fn acp_load_replays_the_history_and_the_session_goes_on() {
    let mut p = RpcFake::start(ACP, "resume", &["acp"], &[]);
    p.initialize_acp();
    let id = p.call_no_wait("session/load", json!({ "sessionId": "old", "cwd": "/w", "mcpServers": [] }));
    let answer = p.wait_response(id);
    assert!(answer.get("sessionId").is_none() && answer["modes"]["currentModeId"].is_string());
    let kinds: Vec<Value> = updates(&p.seen).iter().map(|u| u["sessionUpdate"].clone()).collect();
    assert_eq!(kinds, ["user_message_chunk", "agent_message_chunk"], "the replay comes before the answer");
    p.seen.clear();
    let prompt = p.prompt("old", "x");
    p.wait_response(prompt);
    let reply: String = updates(&p.seen).iter().filter_map(|u| u["content"]["text"].as_str()).collect();
    assert!(reply.contains("old"), "{reply}");
}

#[test]
fn acp_permission_answers_pick_the_branch() {
    let mut p = RpcFake::start(ACP, "approval", &["acp"], &[]);
    p.initialize_acp();
    let s = p.session();
    for (option, status) in [("allow-once", "completed"), ("reject-once", "failed")] {
        let prompt = p.prompt(&s, "x");
        let request = p.server_request();
        assert_eq!(request["method"], "session/request_permission");
        let call = request["params"]["toolCall"]["toolCallId"].clone();
        assert!(request["params"]["options"].as_array().unwrap().iter().any(|o| o["optionId"] == option));
        p.respond(request["id"].clone(), json!({ "outcome": { "outcome": "selected", "optionId": option } }));
        assert_eq!(p.wait_response(prompt)["stopReason"], "end_turn");
        let last = updates(&p.seen).into_iter().rfind(|u| u["sessionUpdate"] == "tool_call_update").unwrap();
        assert_eq!((&last["toolCallId"], &last["status"]), (&call, &json!(status)));
        p.seen.clear();
    }
    // A cancel while the agent waits: the open call fails, then the prompt ends.
    let prompt = p.prompt(&s, "x");
    let (id, _) = p.next_server_request();
    p.notify("session/cancel", json!({ "sessionId": s }));
    p.respond(id, json!({ "outcome": { "outcome": "cancelled" } }));
    assert_eq!(p.wait_response(prompt)["stopReason"], "cancelled");
    assert_eq!(updates(&p.seen).last().unwrap()["status"], "failed");
}

#[test]
fn acp_file_edit_writes_through_the_client() {
    let mut p = RpcFake::start(ACP, "file-edit", &["acp"], &[]);
    p.initialize_acp();
    let s = p.session();
    for refused in [false, true] {
        let prompt = p.prompt(&s, "edit");
        let read = p.server_request();
        assert_eq!(read["method"], "fs/read_text_file");
        assert!(read["params"]["path"].as_str().unwrap().starts_with("/w"));
        p.respond(read["id"].clone(), json!({ "content": "old\n" }));
        let write = p.server_request();
        assert_eq!((write["method"].as_str(), &write["params"]["path"]), (Some("fs/write_text_file"), &read["params"]["path"]));
        let content = write["params"]["content"].as_str().unwrap();
        assert!(content.starts_with("old\n") && content.contains("hello"));
        if refused {
            p.send(json!({ "jsonrpc": "2.0", "id": write["id"], "error": { "code": -32602, "message": "outside" } }));
        } else {
            p.respond(write["id"].clone(), json!({}));
        }
        p.wait_response(prompt);
        let last = updates(&p.seen).into_iter().rfind(|u| u["sessionUpdate"] == "tool_call_update").unwrap();
        assert_eq!(last["status"], if refused { "failed" } else { "completed" });
        assert_eq!(last["content"][0]["type"] == "diff", !refused);
        assert!(refused || (last["content"][0]["oldText"] == "old\n" && last["content"][0]["newText"] == content));
        p.seen.clear();
    }
}

#[test]
fn acp_sign_in_modes_and_models() {
    let new = json!({ "cwd": "/w", "mcpServers": [] });
    let mut p = RpcFake::start(ACP, "auth-required", &["acp"], &[]);
    let method = p.initialize_acp()["authMethods"][0]["id"].clone();
    assert_eq!(p.call_err("session/new", new.clone())["code"], -32000);
    assert_eq!(p.call_err("authenticate", json!({ "methodId": "nope" }))["code"], -32602);
    p.call("authenticate", json!({ "methodId": method }));
    let session = p.call("session/new", new.clone());
    let s = &session["sessionId"];
    p.call("session/set_mode", json!({ "sessionId": s, "modeId": session["modes"]["availableModes"][1]["id"] }));
    assert_eq!(p.call_err("session/set_mode", json!({ "sessionId": s, "modeId": "nope" }))["code"], -32602);
    p.call("session/set_model", json!({ "sessionId": s, "modelId": session["models"]["availableModels"][1]["modelId"] }));

    let mut p = RpcFake::start(ACP, "stream-text", &["--acp"], &[("UNIMUX_FAKE_PROVIDER", "gemini")]);
    p.initialize_acp();
    for _ in 0..2 {
        assert_eq!(p.call_err("session/new", new.clone())["code"], -32000);
    }
    p.session();
}

#[test]
fn acp_providers_answer_like_their_recordings() {
    let http = |init: &Value| init["agentCapabilities"]["mcpCapabilities"]["http"].clone();
    for (provider, name, has_http) in [
        ("opencode", "OpenCode", json!(true)),
        ("gemini", "gemini-cli", json!(true)),
        ("qwen", "qwen-code", json!(true)),
        ("copilot", "Copilot", json!(true)),
        ("cline", "cline", Value::Null),
        ("goose", "fake-acp", json!(true)),
    ] {
        let mut p = RpcFake::start(ACP, "stream-text", &["acp"], &[("UNIMUX_FAKE_PROVIDER", provider)]);
        let init = p.initialize_acp();
        assert_eq!((&init["agentInfo"]["name"], http(&init)), (&json!(name), has_http), "{provider}");
        assert_eq!(init["protocolVersion"], 1);
    }
    for (value, has) in [("0", false), ("1", true)] {
        let env = [("UNIMUX_FAKE_PROVIDER", "cline"), ("UNIMUX_FAKE_ACP_HTTP", value)];
        assert_eq!(http(&RpcFake::start(ACP, "stream-text", &["--acp"], &env).initialize_acp()), has);
    }
    // OpenCode offers its model and mode as config options.
    let mut p = RpcFake::start(ACP, "stream-text", &["acp"], &[("UNIMUX_FAKE_PROVIDER", "opencode")]);
    p.initialize_acp();
    let session = p.call("session/new", json!({ "cwd": "/w", "mcpServers": [] }));
    assert!(session.get("modes").is_none());
    let set = json!({ "sessionId": session["sessionId"], "configId": "mode", "value": "plan" });
    let options = p.call("session/set_config_option", set)["configOptions"].clone();
    assert_eq!(options.as_array().unwrap().iter().find(|o| o["id"] == "mode").unwrap()["currentValue"], "plan");
}

#[test]
fn codex_usage_turns_are_written_to_a_rollout_under_codex_home_only() {
    let codex_home = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let env = [
        ("CODEX_HOME", codex_home.path().to_str().unwrap()),
        ("HOME", home.path().to_str().unwrap()),
        ("USERPROFILE", home.path().to_str().unwrap()),
    ];
    let mut p = RpcFake::start(CODEX, "usage", &["app-server"], &env);
    let t = p.handshake_and_thread();
    for text in ["one", "two"] {
        p.turn(&t, text);
        assert!(p.notifications_until("turn/completed").contains(&"thread/tokenUsage/updated".to_string()));
    }
    p.close();
    let files = walk_files(&codex_home.path().join("sessions"));
    assert_eq!(files.len(), 1);
    let name = files[0].file_name().unwrap().to_str().unwrap();
    assert!(name.starts_with("rollout-") && name.ends_with(&format!("-{t}.jsonl")), "{name}");
    let day = files[0].parent().unwrap().strip_prefix(codex_home.path().join("sessions")).unwrap();
    assert_eq!(day.components().count(), 3, "YYYY/MM/DD");
    let read = || json_lines(&std::fs::read_to_string(&files[0]).unwrap());
    let lines = read();
    assert_eq!((lines[0]["type"].as_str(), lines[0]["payload"]["id"].as_str()), (Some("session_meta"), Some(t.as_str())));
    assert!(lines.iter().all(|l| l["timestamp"].is_string()));
    let counts = |lines: &[Value]| -> Vec<(u64, u64)> {
        let info = lines.iter().filter(|l| l["payload"]["type"] == "token_count").map(|l| &l["payload"]["info"]);
        let total = |i: &Value, k: &str| i[k]["total_tokens"].as_u64().unwrap();
        info.map(|i| (total(i, "last_token_usage"), total(i, "total_token_usage"))).collect()
    };
    let before = counts(&lines);
    assert_eq!(before.len(), 2);
    assert!(before[0].0 > 0);
    assert_eq!(before[1].1, before[0].1 + before[1].0);
    assert!(!home.path().join(".codex").exists(), "nothing under the real-home stand-in");

    // A new process goes on in the same file, with the thread's totals; a fork gets its own file.
    let mut p = RpcFake::start(CODEX, "usage", &["app-server"], &env);
    p.call("initialize", json!({ "clientInfo": { "name": "unimux", "version": "1.3.0" } }));
    assert_eq!(p.call("thread/resume", json!({ "threadId": t }))["thread"]["id"], t.as_str());
    p.turn(&t, "three");
    p.notifications_until("turn/completed");
    let fork = p.call("thread/fork", json!({ "threadId": t }))["thread"].clone();
    assert_eq!(fork["forkedFromId"], t.as_str());
    p.close();
    let after = counts(&read());
    assert_eq!((after.len(), after[2].1), (3, before[1].1 + after[2].0));
    assert_eq!(walk_files(&codex_home.path().join("sessions")).len(), 2);
}

#[test]
fn every_scenario_ends_its_turn_and_leaves_no_placeholder() {
    let ends = |n: &&&str| !["crash-mid-turn", "slow-stream"].contains(*n);
    for name in unimux_fakeagents::SCENARIO_NAMES.iter().filter(ends) {
        let mut p = RpcFake::start(CODEX, name, &["app-server"], &[]);
        let t = p.handshake_and_thread();
        p.turn(&t, "x");
        let mut all = Vec::new();
        loop {
            let message = p.take(|m| m.get("method").is_some());
            let answer = match message["method"].as_str().unwrap() {
                "item/tool/requestUserInput" => json!({ "answers": {} }),
                _ => json!({ "decision": "accept" }),
            };
            if let Some(id) = message.get("id") {
                p.respond(id.clone(), answer);
            }
            let done = message["method"] == "turn/completed";
            all.push(message);
            if done {
                break;
            }
        }
        assert!(all.iter().all(|m| !m.to_string().contains('$')), "codex {name}: a placeholder is left");
        assert_eq!(completed(&all)["status"] == "failed", ["error", "auth-required"].contains(name), "codex {name}");
    }
    for name in unimux_fakeagents::SCENARIO_NAMES.iter().filter(ends) {
        if unimux_fakeagents::load("fake-acp", name).is_err() {
            assert!(["rate-limits", "subagent"].contains(name), "{name}");
            continue;
        }
        let mut p = RpcFake::start(ACP, name, &["acp"], &[]);
        let method = p.initialize_acp()["authMethods"][0]["id"].clone();
        p.call("authenticate", json!({ "methodId": method }));
        let s = p.session();
        let prompt = p.prompt(&s, "x");
        let mut all = Vec::new();
        loop {
            let message = p.take(|_| true);
            if let (Some(id), Some(method)) = (message.get("id").cloned(), message["method"].as_str()) {
                let option =
                    json!({ "outcome": { "outcome": "selected", "optionId": message["params"]["options"][0]["optionId"] } });
                p.respond(id, if method.starts_with("fs/") { json!({ "content": "" }) } else { option });
            }
            let done = message["id"] == prompt && message.get("method").is_none();
            all.push(message);
            if done {
                break;
            }
        }
        assert!(all.iter().all(|m| !m.to_string().contains('$')), "acp {name}: a placeholder is left");
        assert_eq!(all.last().unwrap().get("error").is_some(), *name == "error", "acp {name}");
    }
}
