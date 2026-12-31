use std::time::Instant as StdInstant;

use tokio::io::{AsyncBufReadExt, AsyncReadExt, DuplexStream};
use tokio::net::{TcpListener, TcpStream};
use unimux_agents::launch::user_mcp::{EnvPair, HeaderFromEnv, McpServerDef};

use super::*;

/// The far end of a stdio server played by a test.
struct Server {
    lines: tokio::io::Lines<BufReader<DuplexStream>>,
    out: DuplexStream,
}

impl Server {
    async fn read(&mut self) -> Value {
        serde_json::from_str(&self.lines.next_line().await.unwrap().unwrap()).unwrap()
    }

    async fn say(&mut self, line: &str) {
        self.out.write_all(format!("{line}\r\n").as_bytes()).await.unwrap();
    }

    async fn answer(&mut self, request: &Value, result: Value) {
        self.say(&json!({ "jsonrpc": "2.0", "id": request["id"], "result": result }).to_string()).await;
    }

    /// Up to the first `tools/list`, which it answers with.
    async fn hello(&mut self) -> Value {
        let hello = self.read().await;
        assert_eq!(hello["method"], "initialize");
        assert_eq!(hello["params"]["protocolVersion"], "2025-06-18");
        assert_eq!(hello["params"]["clientInfo"]["name"], "unimux");
        self.answer(&hello, json!({ "protocolVersion": "2025-06-18", "capabilities": { "tools": {} } })).await;
        let ready = self.read().await;
        assert_eq!((ready["method"].as_str(), ready.get("id")), (Some("notifications/initialized"), None));
        self.read().await
    }
}

/// The ends of the probe (reader, writer) and the server on the other side.
fn pipes() -> (BufReader<DuplexStream>, DuplexStream, Server) {
    let (stdout, out) = tokio::io::duplex(64 * 1024);
    let (stdin, input) = tokio::io::duplex(64 * 1024);
    (BufReader::new(stdout), stdin, Server { lines: BufReader::new(input).lines(), out })
}

#[tokio::test]
async fn probe_lists_tools_over_pipes() {
    let (reader, writer, mut server) = pipes();
    let play = async {
        let list = server.hello().await;
        assert_eq!(list["method"], "tools/list");
        // A question of the server in between gets its answer.
        server.say(r#"{"jsonrpc":"2.0","id":"p1","method":"ping"}"#).await;
        assert_eq!(server.read().await, json!({ "jsonrpc": "2.0", "id": "p1", "result": {} }));
        server.answer(&list, json!({ "tools": [{ "name": "a" }], "nextCursor": "more" })).await;
        let more = server.read().await;
        assert_eq!(more["params"]["cursor"], "more");
        server.answer(&more, json!({ "tools": [{ "name": "b" }] })).await;
    };
    let (tools, ()) = tokio::join!(probe_io(reader, writer), play);
    assert_eq!(tools.unwrap(), ["a", "b"]);
}

#[tokio::test]
async fn probe_stops_after_five_pages() {
    let (reader, writer, mut server) = pipes();
    let play = async {
        let mut list = server.hello().await;
        for page in 1..=5 {
            server.answer(&list, json!({ "tools": [{ "name": format!("t{page}") }], "nextCursor": "again" })).await;
            if page < 5 {
                list = server.read().await;
            }
        }
    };
    let (tools, ()) = tokio::join!(probe_io(reader, writer), play);
    assert_eq!(tools.unwrap(), ["t1", "t2", "t3", "t4", "t5"]);
}

#[tokio::test]
async fn probe_skips_non_json_lines() {
    let (reader, writer, mut server) = pipes();
    let play = async {
        server.say("npx: installed 1 package").await;
        server.say("\"text\"").await;
        server.say("").await;
        let list = server.hello().await;
        server.say("{ not json").await;
        server.answer(&list, json!({ "tools": [{ "name": "a" }] })).await;
    };
    let (tools, ()) = tokio::join!(probe_io(reader, writer), play);
    assert_eq!(tools.unwrap(), ["a"]);
}

#[tokio::test]
async fn probe_tells_the_error_of_the_server_and_its_end() {
    let (reader, writer, mut server) = pipes();
    let play = async {
        let hello = server.read().await;
        let error = json!({ "jsonrpc": "2.0", "id": hello["id"], "error": { "code": -32000, "message": "no token" } });
        server.say(&error.to_string()).await;
    };
    let (tools, ()) = tokio::join!(probe_io(reader, writer), play);
    assert_eq!(tools.unwrap_err(), "no token");

    let (reader, writer, server) = pipes();
    drop(server);
    assert_eq!(probe_io(reader, writer).await.unwrap_err(), ENDED);
}

/// A program that runs for a minute and never speaks MCP.
fn silent_server() -> ResolvedMcpServer {
    let (command, args) = if cfg!(windows) { ("ping", vec!["-n", "60", "127.0.0.1"]) } else { ("sleep", vec!["60"]) };
    let args = args.into_iter().map(String::from).collect();
    let def = McpServerDef { command: Some(command.into()), args, ..McpServerDef::default() };
    ResolvedMcpServer { def, secret_values: Vec::new() }
}

#[tokio::test(start_paused = true)]
async fn probe_times_out_and_kills() {
    assert_eq!(PROBE_TIMEOUT, Duration::from_secs(15));
    let child = start(&silent_server(), None).await.unwrap();
    let pid = child.pid();
    assert!(unimux_exec::process_alive(pid));
    let (outcome, ()) = tokio::join!(probe_child(child), tokio::time::advance(PROBE_TIMEOUT));
    let error = outcome.0.unwrap_err();
    assert!(error.contains("15 s"), "{error}");
    // On the real clock, and not asleep in the thread: on macOS a killed program is there until tokio collects it, which it does
    // while its runtime waits.
    tokio::time::resume();
    let started = StdInstant::now();
    while unimux_exec::process_alive(pid) && started.elapsed() < Duration::from_secs(5) {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(!unimux_exec::process_alive(pid));
}

#[test]
fn programs_are_found_in_the_folders_or_by_their_path() {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("zażółć bin");
    std::fs::create_dir(&bin).unwrap();
    let file = |name: &str| {
        std::fs::write(bin.join(name), "").unwrap();
        bin.join(name)
    };
    // The npm shims of Windows: the one without an extension is for POSIX shells.
    let (posix, tool) = (file("tool"), file("tool.cmd"));
    let dirs = [dir.path().to_string_lossy().into_owned(), bin.to_string_lossy().into_owned()];
    let find = |command: &str, cwd: Option<&Path>| find_program(command, &dirs, Some(".EXE;.CMD"), cwd);
    assert_eq!(find("tool", None), Some(if cfg!(windows) { tool.clone() } else { posix }));
    assert_eq!(find("tool.cmd", None), Some(tool.clone()));
    assert_eq!(find("./tool.cmd", Some(&bin)), Some(bin.join("./tool.cmd")));
    assert_eq!(find(&tool.to_string_lossy(), None), Some(tool));
    assert_eq!(find("./tool.cmd", Some(dir.path())), None);
    assert_eq!(find(" ", None), None);
}

#[tokio::test]
async fn a_missing_command_is_told() {
    let mut server = silent_server();
    server.def.command = Some("unimux-no-such-program".into());
    let http = HttpClient::new().unwrap();
    assert_eq!(probe(&server, None, &http).await, McpServerTestResult::failed(NOT_FOUND));
}

/// Reads one request; its head in lower case, and its body.
async fn read_request(socket: &mut TcpStream) -> (String, Value) {
    let mut bytes = Vec::new();
    let mut buf = [0u8; 4096];
    loop {
        let n = socket.read(&mut buf).await.unwrap();
        assert!(n > 0, "the request ends early");
        bytes.extend_from_slice(&buf[..n]);
        let text = String::from_utf8_lossy(&bytes).into_owned();
        let Some((head, body)) = text.split_once("\r\n\r\n") else { continue };
        let head = head.to_lowercase();
        let length = head.lines().find_map(|l| l.strip_prefix("content-length: ")).map_or(0, |l| l.trim().parse().unwrap());
        if body.len() >= length {
            return (head, serde_json::from_str(body).unwrap_or_default());
        }
    }
}

async fn http_server() -> (TcpListener, ResolvedMcpServer) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let def = McpServerDef {
        transport: McpTransport::Http,
        url: Some(format!("http://{}/mcp", listener.local_addr().unwrap())),
        secret_env: vec!["API_KEY".into()],
        headers_from_env: vec![HeaderFromEnv { header: "Authorization".into(), env: "API_KEY".into() }],
        ..McpServerDef::default()
    };
    let secret_values = vec![EnvPair { name: "API_KEY".into(), value: "Bearer s3cr3t-token".into() }];
    (listener, ResolvedMcpServer { def, secret_values })
}

#[tokio::test]
async fn http_probe_reads_sse_answers_and_session_id() {
    let (listener, server) = http_server().await;
    let play = async {
        let mut methods = Vec::new();
        loop {
            let (mut socket, _) = listener.accept().await.unwrap();
            let (head, body) = read_request(&mut socket).await;
            assert!(head.contains("authorization: bearer s3cr3t-token"), "{head}");
            if head.starts_with("delete ") {
                assert!(head.contains("mcp-session-id: s-1"));
                socket.write_all(b"HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\n\r\n").await.unwrap();
                return methods;
            }
            assert!(head.contains("accept: application/json, text/event-stream"), "{head}");
            let method = body["method"].as_str().unwrap().to_string();
            assert_eq!(head.contains("mcp-session-id: s-1"), method != "initialize", "{method}");
            assert_eq!(head.contains("mcp-protocol-version: 2025-06-18"), method != "initialize", "{method}");
            let result = match method.as_str() {
                "initialize" => json!({ "protocolVersion": "2025-06-18", "capabilities": {} }),
                "notifications/initialized" => {
                    socket.write_all(b"HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\n\r\n").await.unwrap();
                    methods.push(method);
                    continue;
                }
                _ => json!({ "tools": [{ "name": "search" }] }),
            };
            let answer = json!({ "jsonrpc": "2.0", "id": body["id"], "result": result });
            // No length, and the first event is not the answer. The connection stays open after it.
            let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\nMcp-Session-Id: s-1\r\n\r\n";
            let noise = "event: message\r\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/message\"}\r\n\r\n";
            socket.write_all(format!("{head}: hi\n\n{noise}id: 1\ndata: {answer}\n\n").as_bytes()).await.unwrap();
            methods.push(method);
            tokio::spawn(async move { while socket.read(&mut [0u8; 64]).await.is_ok_and(|n| n > 0) {} });
        }
    };
    let http = HttpClient::new().unwrap();
    let (result, methods) = tokio::join!(probe(&server, None, &http), play);
    let McpServerTestResult::Tools { tools, .. } = result else { panic!("{result:?}") };
    assert_eq!(tools, ["search"]);
    assert_eq!(methods, ["initialize", "notifications/initialized", "tools/list"]);
}

#[tokio::test]
async fn http_probe_fills_in_the_references_of_the_address_and_the_headers() {
    let (listener, mut server) = http_server().await;
    server.def.url = server.def.url.map(|url| format!("{url}/${{TEAM}}"));
    server.def.env = vec![EnvPair { name: "AUTH".into(), value: "Bearer ${API_KEY}".into() }];
    server.def.headers_from_env[0].env = "AUTH".into();
    server.def.secret_env.push("TEAM".into());
    server.secret_values = vec![
        EnvPair { name: "API_KEY".into(), value: "s3cr3t-token".into() },
        EnvPair { name: "TEAM".into(), value: "core".into() },
    ];
    let play = async {
        let (mut socket, _) = listener.accept().await.unwrap();
        let (head, _) = read_request(&mut socket).await;
        socket.write_all(b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n").await.unwrap();
        head
    };
    let http = HttpClient::new().unwrap();
    let (_, head) = tokio::join!(probe(&server, None, &http), play);
    assert!(head.starts_with("post /mcp/core ") && head.contains("authorization: bearer s3cr3t-token\r\n"), "{head}");
}

#[tokio::test]
async fn http_probe_tells_the_status_and_never_follows_to_another_server() {
    let answers = [
        ("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n", "HTTP 401"),
        ("HTTP/1.1 307 Temporary Redirect\r\nLocation: http://127.0.0.1:1/mcp\r\nContent-Length: 0\r\n\r\n", REDIRECTED),
        ("HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 4\r\n\r\n<p/>", NOT_MCP),
    ];
    let http = HttpClient::new().unwrap();
    for (answer, error) in answers {
        let (listener, server) = http_server().await;
        let play = async {
            let (mut socket, _) = listener.accept().await.unwrap();
            read_request(&mut socket).await;
            socket.write_all(answer.as_bytes()).await.unwrap();
        };
        let (result, ()) = tokio::join!(probe(&server, None, &http), play);
        assert_eq!(result, McpServerTestResult::failed(error));
    }
}

#[test]
fn test_result_redacts_secret_values() {
    let secret = |name: &str, value: &str| EnvPair { name: name.into(), value: value.into() };
    let secrets = [
        secret("A", "s3cr3t"),
        secret("B", "s3cr3t-longer"),
        secret("C", "Bearer tok_12345678"),
        secret("D", "C:\\key\"file"),
        secret("E", ""),
    ];
    let stderr = "\u{1b}[31ms3cr3t-longer\u{1b}[0m used\nretry with tok_12345678 {\"file\":\"C:\\\\key\\\"file\"}\n";
    let result = result_of(Err("bad token s3cr3t".into()), stderr, 7, &secrets);
    let stderr_tail = Some("*** used\nretry with *** {\"file\":\"***\"}".to_string());
    assert_eq!(result, McpServerTestResult::Failed { error: "bad token ***".into(), stderr_tail });
    assert_eq!(result.to_json()["ok"], false);
    assert!(result.to_json()["stderrTail"].as_str().unwrap().starts_with("*** used"));

    // The end of a long output, without a part of a value at the cut.
    let long = format!("{}s3cr3t end", "x".repeat(STDERR_SHOWN));
    let McpServerTestResult::Failed { stderr_tail: Some(tail), .. } = result_of(Err("e".into()), &long, 7, &secrets) else {
        panic!("no tail")
    };
    assert_eq!(tail.chars().count(), STDERR_SHOWN);
    assert!(tail.ends_with("x*** end"));

    let tools = result_of(Ok(vec!["a".into()]), "noise", 7, &secrets).to_json();
    assert_eq!(tools, json!({ "ok": true, "tools": ["a"], "ms": 7 }));
    assert_eq!(McpServerTestResult::failed("e").to_json(), json!({ "ok": false, "error": "e" }));
}
