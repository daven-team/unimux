//! fake-claude over its real stdio: the stream-json frames, the approval tool call, the running totals and the transcript.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex, mpsc};
use std::time::Duration;

use serde_json::{Value, json};
use unimux_fakeagents::transcript::claude_transcript_path;

const BIN: &str = env!("CARGO_BIN_EXE_fake-claude");
const SESSION: &str = "11111111-1111-4111-8111-111111111111";
const ARGS: &[&str] = &[
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--session-id",
    SESSION,
];
/// How long a test waits for one line or one connection before it fails.
const PATIENCE: Duration = Duration::from_secs(20);

fn user(text: &str) -> String {
    json!({ "type": "user", "message": { "role": "user", "content": [{ "type": "text", "text": text }] } }).to_string()
}

struct Run {
    out: Vec<Value>,
    log: Vec<Value>,
    code: Option<i32>,
    stderr: String,
}

fn json_lines(text: &str) -> Vec<Value> {
    text.lines().map(|l| serde_json::from_str(l).unwrap_or_else(|e| panic!("{e}: {l}"))).collect()
}

/// The fake as a child with a clean provider environment: only the given variables name a config folder.
fn fake(bin: &str, scenario: &str, args: &[&str], env: &[(&str, &str)], cwd: &Path, log: &Path) -> Child {
    let mut cmd = Command::new(bin);
    cmd.args(args).current_dir(cwd).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    for name in ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "UNIMUX_FAKE_SCENARIO_FILE"] {
        cmd.env_remove(name);
    }
    cmd.env("UNIMUX_FAKE_SCENARIO", scenario).env("UNIMUX_FAKE_LOG", log).envs(env.iter().copied());
    cmd.spawn().unwrap()
}

fn run_fake(bin: &str, scenario: &str, args: &[&str], lines: &[String]) -> Run {
    let cwd = tempfile::tempdir().unwrap();
    run_fake_in(bin, scenario, args, lines, &[], cwd.path())
}

fn run_fake_in(bin: &str, scenario: &str, args: &[&str], lines: &[String], env: &[(&str, &str)], cwd: &Path) -> Run {
    let dir = tempfile::tempdir().unwrap();
    let log = dir.path().join("log.jsonl");
    let mut child = fake(bin, scenario, args, env, cwd, &log);
    let mut stdin = child.stdin.take().unwrap();
    for line in lines {
        // A fake that crashes mid-turn may be gone before the last line.
        let _ = writeln!(stdin, "{line}");
    }
    drop(stdin);
    let output = child.wait_with_output().unwrap();
    Run {
        out: json_lines(&String::from_utf8(output.stdout).unwrap()),
        log: json_lines(&std::fs::read_to_string(&log).unwrap()),
        code: output.status.code(),
        stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
    }
}

/// A child driven line by line, for what must happen while a turn runs.
struct Live {
    child: Child,
    stdin: Option<ChildStdin>,
    lines: mpsc::Receiver<Value>,
    _dir: tempfile::TempDir,
}

impl Live {
    fn start(scenario: &str, args: &[&str]) -> Live {
        let dir = tempfile::tempdir().unwrap();
        let mut child = fake(BIN, scenario, args, &[], dir.path(), &dir.path().join("log.jsonl"));
        let stdout = child.stdout.take().unwrap();
        let (tx, lines) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let _ = tx.send(serde_json::from_str(&line.unwrap()).unwrap());
            }
        });
        Live { stdin: child.stdin.take(), child, lines, _dir: dir }
    }

    fn say(&mut self, line: &str) {
        writeln!(self.stdin.as_mut().unwrap(), "{line}").unwrap();
    }

    fn until(&self, found: impl Fn(&Value) -> bool) -> Vec<Value> {
        let mut seen = Vec::new();
        loop {
            let line = self.lines.recv_timeout(PATIENCE).unwrap_or_else(|e| panic!("{e} after {seen:?}"));
            let done = found(&line);
            seen.push(line);
            if done {
                return seen;
            }
        }
    }

    fn close(mut self) -> Option<i32> {
        drop(self.stdin.take());
        self.child.wait().unwrap().code()
    }
}

/// How [`TinyMcp`] sends an answer.
#[derive(Clone, Copy, PartialEq)]
enum Framing {
    Json,
    /// `text/event-stream` in chunked encoding, with a comment line before the answer.
    Sse,
    /// Takes `tools/call` and never answers it.
    Silent,
}

/// A loopback MCP server that knows `initialize` and `tools/call`.
struct TinyMcp {
    port: u16,
    seen: Arc<Mutex<Vec<(String, Value)>>>,
    dir: tempfile::TempDir,
}

impl TinyMcp {
    fn answering(text: &'static str) -> TinyMcp {
        Self::with(text, Framing::Json)
    }

    fn with(text: &'static str, framing: Framing) -> TinyMcp {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                Self::serve(stream.unwrap(), text, framing, &log);
            }
        });
        TinyMcp { port, seen, dir: tempfile::tempdir().unwrap() }
    }

    fn serve(mut stream: TcpStream, text: &str, framing: Framing, seen: &Mutex<Vec<(String, Value)>>) {
        let mut reader = BufReader::new(stream.try_clone().unwrap());
        let mut head = String::new();
        while !head.ends_with("\r\n\r\n") {
            if reader.read_line(&mut head).unwrap() == 0 {
                return;
            }
        }
        let length =
            head.lines().find_map(|l| l.to_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse().unwrap()));
        let mut body = vec![0; length.unwrap()];
        reader.read_exact(&mut body).unwrap();
        let request: Value = serde_json::from_slice(&body).unwrap();
        let method = request["method"].as_str().unwrap().to_string();
        seen.lock().unwrap().push((head, request.clone()));
        let result = match method.as_str() {
            "initialize" => {
                json!({ "protocolVersion": request["params"]["protocolVersion"], "capabilities": { "tools": {} }, "serverInfo": { "name": "tiny", "version": "1" } })
            }
            "tools/call" => json!({ "content": [{ "type": "text", "text": text }] }),
            _ => return write!(stream, "HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\n\r\n").unwrap(),
        };
        let answer = json!({ "jsonrpc": "2.0", "id": request["id"], "result": result }).to_string();
        if method == "tools/call" && framing == Framing::Silent {
            // Until the client goes away.
            let _ = reader.read(&mut [0; 1]);
            seen.lock().unwrap().push(("closed".into(), Value::Null));
        } else if method == "tools/call" && framing == Framing::Sse {
            write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n").unwrap();
            let (a, b) = answer.split_at(answer.len() / 2);
            for chunk in [": keep-alive\n\n", "event: message\ndata: ", a, b, "\n\n"] {
                write!(stream, "{:x}\r\n{chunk}\r\n", chunk.len()).unwrap();
            }
            write!(stream, "0\r\n\r\n").unwrap();
        } else {
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nMcp-Session-Id: s1\r\nContent-Length: {}",
                answer.len()
            );
            write!(stream, "{head}\r\n\r\n{answer}").unwrap();
        }
    }

    fn write_claude_config(&self) -> PathBuf {
        let path = self.dir.path().join("mcp.json");
        let server = json!({ "type": "http", "url": format!("http://127.0.0.1:{}/mcp", self.port), "headers": { "Authorization": "Bearer t0k" } });
        std::fs::write(&path, json!({ "mcpServers": { "unimux": server } }).to_string()).unwrap();
        path
    }

    /// The `tools/call` requests so far.
    fn calls(&self) -> Vec<Value> {
        self.seen.lock().unwrap().iter().filter(|(_, r)| r["method"] == "tools/call").map(|(_, r)| r.clone()).collect()
    }

    fn heads(&self) -> Vec<String> {
        self.seen.lock().unwrap().iter().map(|(h, _)| h.clone()).collect()
    }
}

fn with_approval<'a>(config: &'a Path) -> Vec<&'a str> {
    let mut args = ARGS.to_vec();
    args.extend(["--mcp-config", config.to_str().unwrap(), "--permission-prompt-tool", "mcp__unimux__approval"]);
    args
}

fn is_result(line: &Value) -> bool {
    line["type"] == "result"
}

#[test]
fn stream_text_emits_init_deltas_and_a_result() {
    let run = run_fake(BIN, "stream-text", ARGS, &[user("hi")]);
    assert_eq!((run.out[0]["type"].as_str(), run.out[0]["subtype"].as_str()), (Some("system"), Some("init")));
    assert_eq!(run.out[0]["session_id"], SESSION);
    assert!(run.out.iter().any(|l| l["type"] == "stream_event"));
    assert_eq!(run.out.last().unwrap()["type"], "result");
    assert_eq!(run.log[0]["argv"][1], "-p");
    assert_eq!(run.code, Some(0));
    // The deltas add up to the final message, which arrives before its block stops.
    let deltas: String = run.out.iter().filter_map(|l| l["event"]["delta"]["text"].as_str()).collect();
    let at = |f: &dyn Fn(&Value) -> bool| run.out.iter().position(f).unwrap();
    let message = at(&|l| l["type"] == "assistant");
    assert_eq!(run.out[message]["message"]["content"][0]["text"], deltas.as_str());
    assert!(message < at(&|l| l["event"]["type"] == "content_block_stop"));
    assert!(run.log.iter().any(|l| l["in"]["type"] == "user"));
}

#[test]
fn a_scenario_directive_switches_the_turn_script() {
    let run = run_fake(BIN, "stream-text", ARGS, &[user("/scenario tool-calls\nlist files")]);
    assert!(run.out.iter().any(|l| l["type"] == "assistant" && l["message"]["content"][0]["type"] == "tool_use"));
}

#[test]
fn crash_mid_turn_exits_without_a_result() {
    let run = run_fake(BIN, "crash-mid-turn", ARGS, &[user("go")]);
    assert_ne!(run.code, Some(0));
    assert!(run.out.iter().all(|l| l["type"] != "result"));
    assert!(!run.stderr.is_empty());
}

#[test]
fn approval_calls_the_mcp_tool_and_follows_the_branch() {
    let server = TinyMcp::answering(r#"{"behavior":"deny","message":"no"}"#);
    let config = server.write_claude_config();
    let run = run_fake(BIN, "approval", &with_approval(&config), &[user("rm it")]);
    assert_eq!(server.calls()[0]["params"]["name"], "approval");
    assert!(run.log.iter().any(|l| l["mcp"]["response"].to_string().contains("deny")));
    assert!(run.out.iter().any(|l| l["type"] == "user" && l["message"]["content"][0]["is_error"] == true));
    // The tool call the user sees is the one the approval names, and the denial is in the result.
    let tool = run.out.iter().find(|l| l["message"]["content"][0]["type"] == "tool_use").unwrap();
    let id = &tool["message"]["content"][0]["id"];
    assert_eq!(&server.calls()[0]["params"]["arguments"]["tool_use_id"], id);
    assert_eq!(&run.out.last().unwrap()["permission_denials"][0]["tool_use_id"], id);
    // The token goes to the server only.
    assert!(server.heads().iter().all(|h| h.contains("Authorization: Bearer t0k")));
    assert!(!run.log.iter().skip(1).any(|l| l.to_string().contains("t0k")));
}

#[test]
fn approval_reads_an_event_stream_answer_and_runs_the_allowed_tool() {
    let server = TinyMcp::with(r#"{"behavior":"allow","updatedInput":{"command":"ls"}}"#, Framing::Sse);
    let config = server.write_claude_config();
    let run = run_fake(BIN, "approval", &with_approval(&config), &[user("rm it")]);
    let results: Vec<&Value> = run.out.iter().filter(|l| l["message"]["content"][0]["type"] == "tool_result").collect();
    assert_eq!(results.len(), 1);
    assert_eq!(results[0]["message"]["content"][0]["is_error"], false);
    assert_eq!(run.out.last().unwrap()["permission_denials"], json!([]));
}

#[test]
fn an_unreadable_or_missing_approval_answer_denies_the_call() {
    let server = TinyMcp::answering("sure, go ahead");
    let config = server.write_claude_config();
    let run = run_fake(BIN, "approval", &with_approval(&config), &[user("rm it")]);
    let denied = |run: &Run| run.out.iter().any(|l| l["message"]["content"][0]["is_error"] == true);
    assert!(denied(&run));
    assert!(run.out.iter().any(|l| l.to_string().contains("Permission prompt tool returned an invalid result")));
    let run = run_fake(BIN, "approval", ARGS, &[user("rm it")]);
    assert!(denied(&run));
    assert_eq!(run.code, Some(0));
}

#[test]
fn an_interrupt_ends_the_turn_and_keeps_the_session() {
    let mut p = Live::start("slow-stream", ARGS);
    p.say(&user("go"));
    p.until(|l| l["event"]["type"] == "content_block_delta");
    p.say(&json!({ "type": "control_request", "request_id": "r1", "request": { "subtype": "interrupt" } }).to_string());
    let seen = p.until(is_result);
    let receipt = seen.iter().find(|l| l["type"] == "control_response").unwrap();
    assert_eq!((&receipt["response"]["subtype"], &receipt["response"]["request_id"]), (&json!("success"), &json!("r1")));
    assert_eq!(seen.last().unwrap()["subtype"], "error_during_execution");
    assert!(seen.iter().any(|l| l["type"] == "assistant" && l["aborted"] == true));
    p.say(&user("/scenario stream-text\nagain"));
    let seen = p.until(is_result);
    assert_eq!((&seen.last().unwrap()["subtype"], &seen.last().unwrap()["result_index"]), (&json!("success"), &json!(1)));
    assert_eq!(p.close(), Some(0));
}

#[test]
fn an_interrupt_reaches_a_turn_that_waits_for_an_approval() {
    let server = TinyMcp::with("", Framing::Silent);
    let config = server.write_claude_config();
    let mut p = Live::start("approval", &with_approval(&config));
    p.say(&user("rm it"));
    p.until(|l| l["message"]["content"][0]["type"] == "tool_use");
    while server.calls().is_empty() {
        std::thread::sleep(Duration::from_millis(5));
    }
    p.say(&json!({ "type": "control_request", "request_id": "r1", "request": { "subtype": "interrupt" } }).to_string());
    assert_eq!(p.until(is_result).last().unwrap()["terminal_reason"], "aborted_tools");
    let started = std::time::Instant::now();
    while !server.heads().iter().any(|h| h == "closed") {
        assert!(started.elapsed() < PATIENCE, "the open approval call is dropped");
        std::thread::sleep(Duration::from_millis(5));
    }
    p.close();
}

#[test]
fn control_requests_are_answered_between_turns() {
    let mut p = Live::start("stream-text", ARGS);
    for (id, subtype) in [("a", "initialize"), ("b", "interrupt"), ("c", "no_such_thing")] {
        p.say(&json!({ "type": "control_request", "request_id": id, "request": { "subtype": subtype } }).to_string());
        let answer = p.until(|l| l["type"] == "control_response").pop().unwrap();
        assert_eq!(answer["response"]["request_id"], id);
        assert_eq!(answer["response"]["subtype"], if id == "c" { "error" } else { "success" });
    }
    assert_eq!(p.close(), Some(0));
}

/// `dir` as a child process sees it as its working directory (macOS resolves /var to /private/var).
fn real(dir: &Path) -> PathBuf {
    if cfg!(windows) { dir.to_path_buf() } else { dir.canonicalize().unwrap() }
}

#[test]
fn usage_scenario_writes_the_transcript_under_the_scratch_config_dir_only() {
    let config = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let cwd = tempfile::tempdir().unwrap();
    let env = [
        ("CLAUDE_CONFIG_DIR", config.path().to_str().unwrap()),
        ("HOME", home.path().to_str().unwrap()),
        ("USERPROFILE", home.path().to_str().unwrap()),
    ];
    let run = run_fake_in(BIN, "usage", ARGS, &[user("one"), user("two")], &env, cwd.path());
    assert_eq!(run.code, Some(0));
    let file = claude_transcript_path(config.path(), &real(cwd.path()), SESSION);
    let lines = json_lines(&std::fs::read_to_string(&file).unwrap());
    let assistant: Vec<&Value> = lines.iter().filter(|l| l["type"] == "assistant").collect();
    assert_eq!(assistant.len(), 2);
    assert_ne!(assistant[0]["message"]["id"], assistant[1]["message"]["id"]);
    for a in &assistant {
        assert_eq!(a["sessionId"], SESSION);
        assert!(a["requestId"].is_string() && a["message"]["usage"]["output_tokens"].as_u64().unwrap() > 0);
        assert!(a["message"]["usage"]["cache_read_input_tokens"].is_u64() && a["message"]["usage"]["input_tokens"].is_u64());
    }
    let prompts: Vec<&Value> = lines.iter().filter(|l| l["type"] == "user").map(|l| &l["message"]["content"]).collect();
    assert_eq!(prompts, ["one", "two"]);
    assert!(!home.path().join(".claude").exists(), "nothing under the real-home stand-in");
}

#[test]
fn result_totals_run_across_the_turns_of_one_process() {
    let cwd = tempfile::tempdir().unwrap();
    let run = run_fake_in(BIN, "usage", ARGS, &[user("one"), user("two")], &[], cwd.path());
    let results: Vec<&Value> = run.out.iter().filter(|l| l["type"] == "result").collect();
    let out = |r: &Value| r["modelUsage"].as_object().unwrap().values().map(|m| m["outputTokens"].as_u64().unwrap()).sum::<u64>();
    // usage.jsonl gives every turn the same usage, so running totals double on the second turn.
    assert_eq!(out(results[1]), 2 * out(results[0]));
    assert!(results[1]["total_cost_usd"].as_f64().unwrap() > results[0]["total_cost_usd"].as_f64().unwrap());
    // `usage` is the turn's own (public SDK types and cost-tracking docs).
    assert_eq!(results[1]["usage"], results[0]["usage"]);
    assert!(run.log.iter().any(|l| l.get("transcript") == Some(&Value::Null)), "no CLAUDE_CONFIG_DIR: no transcript");
}

#[test]
fn a_resumed_or_forked_process_continues_the_saved_totals() {
    let config = tempfile::tempdir().unwrap();
    let cwd = tempfile::tempdir().unwrap();
    let env = [("CLAUDE_CONFIG_DIR", config.path().to_str().unwrap())];
    let run = |args: &[&str]| run_fake_in(BIN, "usage", args, &[user("x")], &env, cwd.path());
    let cost = |r: &Run| r.out.last().unwrap()["total_cost_usd"].as_f64().unwrap();
    let first = run(ARGS);
    let resumed = run(&["-p", "--resume", SESSION]);
    assert_eq!(resumed.out[0]["session_id"], SESSION);
    assert!((cost(&resumed) - 2.0 * cost(&first)).abs() < 1e-9);
    let forked = run(&["-p", "--resume", SESSION, "--fork-session"]);
    let id = forked.out[0]["session_id"].as_str().unwrap();
    assert_ne!(id, SESSION);
    assert!((cost(&forked) - 3.0 * cost(&first)).abs() < 1e-9);
    assert!(claude_transcript_path(config.path(), &real(cwd.path()), id).exists());
    // A resumed turn keeps its own message id, or a reader of the transcript would drop its usage as a repeat.
    let text = std::fs::read_to_string(claude_transcript_path(config.path(), &real(cwd.path()), SESSION)).unwrap();
    let lines = json_lines(&text);
    let ids: Vec<&Value> = lines.iter().filter(|l| l["type"] == "assistant").map(|l| &l["message"]["id"]).collect();
    assert_eq!(ids.len(), 2);
    assert_ne!(ids[0], ids[1]);
}

#[test]
fn resume_replies_with_the_resumed_session_id() {
    let run = run_fake(BIN, "resume", &["-p", "--resume", "old-session"], &[user("x")]);
    assert!(run.out.last().unwrap()["result"].as_str().unwrap().contains("old-session"));
    let run = run_fake(BIN, "resume", ARGS, &[user("x")]);
    assert!(!run.out.last().unwrap()["result"].as_str().unwrap().contains(SESSION));
}

#[test]
fn a_sign_in_error_ends_the_turn_like_the_cli() {
    let run = run_fake(BIN, "auth-required", ARGS, &[user("x")]);
    let result = run.out.last().unwrap();
    assert_eq!((&result["subtype"], &result["is_error"]), (&json!("success"), &json!(true)));
    assert!(result["result"].as_str().unwrap().contains("/login"));
    assert!(run.out.iter().any(|l| l["type"] == "assistant" && l["error"] == "authentication_failed"));
    assert_eq!(run.code, Some(1));
}

#[test]
fn subagent_lines_carry_the_call_that_started_them() {
    let run = run_fake(BIN, "subagent", ARGS, &[user("x")]);
    let call = run.out.iter().find(|l| l["message"]["content"][0]["input"]["subagent_type"].is_string()).unwrap();
    let id = &call["message"]["content"][0]["id"];
    assert!(call["parent_tool_use_id"].is_null());
    let inside: Vec<&Value> = run.out.iter().filter(|l| &l["parent_tool_use_id"] == id).collect();
    assert!(inside.iter().any(|l| l["type"] == "assistant") && inside.iter().any(|l| l["type"] == "user"));
    assert!(inside.iter().all(|l| l["type"] != "stream_event"));
}

#[test]
fn every_scenario_but_the_crash_ends_with_one_result() {
    for name in unimux_fakeagents::SCENARIO_NAMES.iter().filter(|n| !["crash-mid-turn", "slow-stream"].contains(n)) {
        let run = run_fake(BIN, name, ARGS, &[user("x")]);
        assert_eq!(run.out.iter().filter(|l| is_result(l)).count(), 1, "{name}: {}", run.stderr);
        assert!(is_result(run.out.last().unwrap()), "{name}");
        assert!(run.out.iter().all(|l| l["session_id"] == SESSION && l["uuid"].is_string()), "{name}");
        assert!(run.out.iter().all(|l| !l.to_string().contains('$')), "{name}: a placeholder is left");
    }
}

#[test]
fn a_scenario_file_replaces_the_embedded_one() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("own.jsonl");
    std::fs::write(
        &file,
        "{\"phase\":\"turn\",\"n\":\"*\",\"steps\":[{\"text\":\"own $n $prompt\",\"chunks\":2},{\"end\":{}}]}\n",
    )
    .unwrap();
    let env = [("UNIMUX_FAKE_SCENARIO_FILE", file.to_str().unwrap())];
    let run = run_fake_in(BIN, "stream-text", ARGS, &[user("a"), user("b")], &env, dir.path());
    let results: Vec<&Value> = run.out.iter().filter(|l| is_result(l)).map(|l| &l["result"]).collect();
    assert_eq!(results, ["own 1 a", "own 2 b"]);
}

#[test]
fn folder_names_match_the_app_encoding() {
    for p in ["C:\\Users\\a b\\proj", "/home/x/ząb%1", "D:\\p\\😀"] {
        let own = unimux_fakeagents::transcript::claude_project_dir_name(p);
        assert_eq!(own, unimux_agents::sessions::claude_project_dir_name(p), "{p}");
    }
}
