//! `unimux --mcp-stdio-bridge <file>`: a stdio MCP server for agents that start nothing else. Every message on stdin goes to
//! the running app's MCP server over HTTP, every answer comes back as one line on stdout. The address and the token are in
//! the file, so the token never shows up in a command line; it is sent to this computer only.

use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, Shutdown, TcpStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

use parking_lot::{Condvar, Mutex};
use serde_json::{Value, json};
use unimux_core::js_json;

/// How long calls that still run may take to answer once the agent closed stdin.
const LAST_ANSWERS: Duration = Duration::from_secs(2);
/// How long the server has to take a message that gets no answer.
const ACCEPT_TIMEOUT: Duration = Duration::from_secs(10);
/// How long the server has to end the session.
const DELETE_TIMEOUT: Duration = Duration::from_secs(2);

/// JSON-RPC's own code, and the one of the MCP server for a failed request.
const PARSE_ERROR: i64 = -32700;
const REQUEST_FAILED: i64 = -32000;

/// The file after `--mcp-stdio-bridge`; without one an empty path, which [`run_bridge`] refuses (the app must not start).
pub fn bridge_arg() -> Option<PathBuf> {
    let mut args = std::env::args_os().skip(1);
    (args.next()? == "--mcp-stdio-bridge").then(|| args.next().unwrap_or_default().into())
}

/// Serves stdin and stdout until stdin closes. Returns the exit code.
pub fn run_bridge(token_file: &Path) -> i32 {
    run_bridge_io(token_file, io::stdin().lock(), io::stdout())
}

/// [`run_bridge`] on any streams: 0 at the end of `input`, 2 for a file without a server on this computer.
pub fn run_bridge_io(token_file: &Path, mut input: impl BufRead, output: impl Write + Send) -> i32 {
    let server = match Server::read(token_file) {
        Ok(server) => server,
        Err(e) => {
            log(&e);
            return 2;
        }
    };
    let bridge = Bridge {
        server,
        session: Mutex::new(None),
        calls: Mutex::new(Vec::new()),
        call_ended: Condvar::new(),
        output: Mutex::new(output),
    };
    std::thread::scope(|scope| {
        let mut line = Vec::new();
        for key in 0.. {
            line.clear();
            if !input.read_until(b'\n', &mut line).is_ok_and(|n| n > 0) {
                break;
            }
            let text = String::from_utf8_lossy(&line).trim().to_string();
            if text.is_empty() {
                continue;
            }
            let Ok(message) = js_json::parse(&text) else {
                bridge.write_error(&Value::Null, &Failure { code: PARSE_ERROR, message: "Parse error: invalid JSON.".into() });
                continue;
            };
            let ids = request_ids(&message);
            // The session starts with the first answer. Everything else that is answered runs beside the next lines: a call
            // may ask the user, and that answer, or its cancellation, comes on stdin.
            let beside = !ids.is_empty() && message["method"] != "initialize";
            bridge.calls.lock().push(Call { key, ids, stream: None });
            if beside {
                let bridge = &bridge;
                scope.spawn(move || bridge.forward(key, &text));
                continue;
            }
            let cancels = message["method"] == "notifications/cancelled";
            // Off the list first: the server ends a cancelled call without an answer, and the agent wants none.
            let cancelled = if cancels { bridge.take_call(&message["params"]["requestId"]) } else { None };
            bridge.forward(key, &text);
            // The server takes a cancellation only within a session, a closed connection always.
            if let Some(call) = cancelled {
                call.close();
            }
        }
        bridge.end_calls();
    });
    bridge.end_session();
    0
}

/// The agent shows or keeps stderr; nobody may be reading it.
fn log(text: &str) {
    let _ = writeln!(io::stderr(), "unimux MCP bridge: {text}");
}

/// The messages of a line: one, or a batch.
fn messages(line: &Value) -> &[Value] {
    line.as_array().map_or(std::slice::from_ref(line), Vec::as_slice)
}

/// The ids of the messages that get an answer.
fn request_ids(line: &Value) -> Vec<Value> {
    let requests = messages(line).iter().filter(|m| m["method"].is_string());
    requests.filter_map(|m| m.get("id")).filter(|id| !id.is_null()).cloned().collect()
}

/// Why a request has no answer, as a JSON-RPC error.
struct Failure {
    code: i64,
    message: String,
}

impl From<io::Error> for Failure {
    fn from(e: io::Error) -> Failure {
        Failure { code: REQUEST_FAILED, message: format!("No answer from unimux: {e}") }
    }
}

/// The MCP server of the running app.
struct Server {
    /// `host:port`, as in the `Host` header.
    authority: String,
    port: u16,
    path: String,
    token: String,
}

impl Server {
    /// The errors never quote the file: it holds the token.
    fn read(file: &Path) -> Result<Server, String> {
        let text = std::fs::read(file).map_err(|e| format!("cannot read the connection file: {e}"))?;
        let config: Value = serde_json::from_slice(&text).map_err(|_| "the connection file is not JSON")?;
        let (Some(url), Some(token)) = (config["url"].as_str(), config["token"].as_str()) else {
            return Err("the connection file has no url or token".into());
        };
        let url = url::Url::parse(url).map_err(|_| "the connection file has no valid url")?;
        let (Some(host @ ("127.0.0.1" | "localhost")), Some(port), "http") =
            (url.host_str(), url.port_or_known_default(), url.scheme())
        else {
            return Err("the server is not on this computer".into());
        };
        Ok(Server { authority: format!("{host}:{port}"), port, path: url.path().into(), token: token.into() })
    }

    /// Always the loopback address, whatever `localhost` means here.
    fn connect(&self) -> io::Result<TcpStream> {
        let stream = TcpStream::connect((Ipv4Addr::LOCALHOST, self.port))?;
        stream.set_nodelay(true)?;
        Ok(stream)
    }

    /// Sends a request and reads the head of the answer.
    fn request(&self, stream: TcpStream, method: &str, session: Option<&str>, body: &str) -> io::Result<Answer> {
        let session = session.map(|id| format!("Mcp-Session-Id: {id}\r\n")).unwrap_or_default();
        let head = format!(
            "{method} {} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\nAuthorization: Bearer {}\r\n{session}\
             Content-Type: application/json\r\nAccept: application/json, text/event-stream\r\nContent-Length: {}\r\n\r\n",
            self.path,
            self.authority,
            self.token,
            body.len(),
        );
        (&stream).write_all((head + body).as_bytes())?;
        Answer::read(BufReader::new(stream))
    }
}

/// A message on its way to the server.
struct Call {
    key: u64,
    /// The requests in it that have no answer yet.
    ids: Vec<Value>,
    stream: Option<TcpStream>,
}

impl Call {
    /// Closes the connection, which ends the call on the server too.
    fn close(self) {
        if let Some(stream) = self.stream {
            let _ = stream.shutdown(Shutdown::Both);
        }
    }
}

struct Bridge<W> {
    server: Server,
    session: Mutex<Option<String>>,
    /// The open calls; one that was cancelled is gone from here and says nothing more.
    calls: Mutex<Vec<Call>>,
    call_ended: Condvar,
    output: Mutex<W>,
}

impl<W: Write> Bridge<W> {
    /// Sends the message of call `key` and writes what comes back; a request without an answer gets an error.
    fn forward(&self, key: u64, text: &str) {
        let result = self.exchange(key, text);
        let call = {
            let mut calls = self.calls.lock();
            calls.iter().position(|c| c.key == key).map(|at| calls.remove(at))
        };
        self.call_ended.notify_all();
        let Some(call) = call else { return };
        match result {
            // The agent gets no word about a notification.
            Err(failure) if call.ids.is_empty() => log(&failure.message),
            Err(failure) => call.ids.iter().for_each(|id| self.write_error(id, &failure)),
            Ok(()) => {
                let message = "unimux closed the connection without an answer.".to_string();
                let failure = Failure { code: REQUEST_FAILED, message };
                call.ids.iter().for_each(|id| self.write_error(id, &failure));
            }
        }
    }

    fn exchange(&self, key: u64, text: &str) -> Result<(), Failure> {
        let stream = self.server.connect()?;
        {
            let mut calls = self.calls.lock();
            // Cancelled before it was sent.
            let Some(call) = calls.iter_mut().find(|c| c.key == key) else { return Ok(()) };
            call.stream = Some(stream.try_clone()?);
            // A call may run for as long as it likes.
            stream.set_read_timeout(call.ids.is_empty().then_some(ACCEPT_TIMEOUT))?;
        }
        let session = self.session.lock().clone();
        let mut answer = self.server.request(stream, "POST", session.as_deref(), text)?;
        if let Some(session) = answer.session.take() {
            *self.session.lock() = Some(session);
        }
        if answer.status == 202 {
            return Ok(());
        }
        if !(200..300).contains(&answer.status) {
            let mut body = Vec::new();
            let _ = answer.body.read_to_end(&mut body);
            let body: Value = serde_json::from_slice(&body).unwrap_or_default();
            let error = &body["error"];
            let message = error["message"].as_str().map(str::to_string);
            return Err(Failure {
                code: error["code"].as_i64().unwrap_or(REQUEST_FAILED),
                message: message.unwrap_or_else(|| format!("unimux refused the request (HTTP {}).", answer.status)),
            });
        }
        if !answer.event_stream {
            let mut body = String::new();
            answer.body.read_to_string(&mut body)?;
            return Ok(self.write_answer(key, &body)?);
        }
        let mut body = BufReader::new(answer.body);
        let mut data = String::new();
        while let Some(line) = read_line(&mut body)? {
            if let Some(part) = line.strip_prefix("data:") {
                data += part;
                data.push('\n');
            } else if line.is_empty() && !data.is_empty() {
                self.write_answer(key, &data)?;
                data.clear();
            }
        }
        Ok(())
    }

    /// Writes a message of the server for call `key` as one line.
    fn write_answer(&self, key: u64, text: &str) -> io::Result<()> {
        let message = js_json::parse(text)?;
        {
            let mut calls = self.calls.lock();
            let Some(call) = calls.iter_mut().find(|c| c.key == key) else { return Ok(()) };
            for answer in messages(&message).iter().filter(|m| m.get("method").is_none()) {
                call.ids.retain(|id| !js_json::js_equal(id, &answer["id"]));
            }
        }
        // As the server wrote it; a line break in JSON is always just space between its parts.
        self.write_line(&text.replace(['\r', '\n'], " "));
        Ok(())
    }

    fn write_error(&self, id: &Value, failure: &Failure) {
        let error = json!({ "code": failure.code, "message": failure.message });
        self.write_line(&json!({ "jsonrpc": "2.0", "id": id, "error": error }).to_string());
    }

    /// An agent that no longer reads closes stdin as well.
    fn write_line(&self, text: &str) {
        let mut output = self.output.lock();
        let _ = output.write_all(format!("{}\n", text.trim()).as_bytes()).and_then(|()| output.flush());
    }

    /// Takes request `id` off the list, and returns its call when nothing else in it waits for an answer.
    fn take_call(&self, id: &Value) -> Option<Call> {
        let mut calls = self.calls.lock();
        let at = calls.iter().position(|c| c.ids.iter().any(|i| js_json::js_equal(i, id)))?;
        calls[at].ids.retain(|i| !js_json::js_equal(i, id));
        calls[at].ids.is_empty().then(|| calls.remove(at))
    }

    /// The agent is gone: gives the open calls a moment, then ends them.
    fn end_calls(&self) {
        let mut calls = self.calls.lock();
        self.call_ended.wait_while_for(&mut calls, |calls| !calls.is_empty(), LAST_ANSWERS);
        calls.drain(..).for_each(Call::close);
    }

    fn end_session(&self) {
        let Some(session) = self.session.lock().take() else { return };
        let ended = self.server.connect().and_then(|stream| {
            stream.set_read_timeout(Some(DELETE_TIMEOUT))?;
            self.server.request(stream, "DELETE", Some(&session), "")
        });
        if let Err(e) = ended {
            log(&format!("cannot end the session: {e}"));
        }
    }
}

/// An HTTP answer up to its body.
struct Answer {
    status: u16,
    session: Option<String>,
    event_stream: bool,
    body: Box<dyn Read>,
}

impl Answer {
    fn read(mut reader: impl BufRead + 'static) -> io::Result<Answer> {
        let status = read_line(&mut reader)?.ok_or(io::ErrorKind::UnexpectedEof)?;
        let status =
            status.split(' ').nth(1).and_then(|s| s.parse().ok()).ok_or_else(|| io::Error::other("not an HTTP answer"))?;
        let (mut session, mut event_stream, mut chunked, mut length) = (None, false, false, None);
        loop {
            let line = read_line(&mut reader)?.ok_or(io::ErrorKind::UnexpectedEof)?;
            let Some((name, value)) = line.split_once(':') else { break };
            let value = value.trim();
            match name.to_ascii_lowercase().as_str() {
                "mcp-session-id" => session = Some(value.to_string()),
                "content-type" => event_stream = value.starts_with("text/event-stream"),
                "transfer-encoding" => chunked = value.eq_ignore_ascii_case("chunked"),
                "content-length" => length = value.parse().ok(),
                _ => {}
            }
        }
        let body: Box<dyn Read> = match length {
            _ if chunked => Box::new(Chunked { inner: reader, left: 0, done: false }),
            Some(length) => Box::new(reader.take(length)),
            None => Box::new(reader),
        };
        Ok(Answer { status, session, event_stream, body })
    }
}

/// A line without its line end; `None` at the end of the stream.
fn read_line(reader: &mut impl BufRead) -> io::Result<Option<String>> {
    let mut line = String::new();
    let read = reader.read_line(&mut line)?;
    line.truncate(line.trim_end_matches(['\r', '\n']).len());
    Ok((read > 0).then_some(line))
}

/// The body of a chunked answer.
struct Chunked<R> {
    inner: R,
    /// What is left of the current chunk.
    left: u64,
    done: bool,
}

impl<R: BufRead> Read for Chunked<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.done || buf.is_empty() {
            return Ok(0);
        }
        if self.left == 0 {
            let size = read_line(&mut self.inner)?.ok_or(io::ErrorKind::UnexpectedEof)?;
            let size = size.split(';').next().unwrap_or("").trim();
            self.left = u64::from_str_radix(size, 16).map_err(|_| io::Error::other("bad chunk size"))?;
            if self.left == 0 {
                self.done = true;
                return Ok(0);
            }
        }
        let n = (&mut self.inner).take(self.left).read(buf)?;
        if n == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        self.left -= n as u64;
        if self.left == 0 {
            // The line end after the chunk.
            read_line(&mut self.inner)?;
        }
        Ok(n)
    }
}

#[cfg(test)]
mod tests {
    use std::io::{BufReader, pipe};
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use serde_json::json;
    use unimux_mcp::server::{Config, McpServer};
    use unimux_mcp::tools::{BoxFuture, CallCtx, CallError, ToolHost};

    use super::*;

    /// `echo` answers its arguments, `ask` what the user picked, `hang` waits until its call is cancelled.
    #[derive(Default)]
    struct TestHost {
        hanging: AtomicUsize,
        cancelled: AtomicUsize,
    }

    impl ToolHost for TestHost {
        fn instructions(&self, _cell: &str) -> String {
            String::new()
        }
        fn tools(&self, _cell: &str) -> Vec<Value> {
            vec![json!({ "name": "echo", "inputSchema": { "type": "object" } })]
        }
        fn supports_task(&self, _name: &str) -> bool {
            false
        }
        fn call(
            self: Arc<Self>,
            name: String,
            args: Option<Value>,
            ctx: CallCtx,
        ) -> BoxFuture<'static, Result<Value, CallError>> {
            Box::pin(async move {
                match (name.as_str(), ctx.elicit) {
                    ("echo", _) => Ok(args.unwrap_or_default()),
                    ("ask", Some(elicit)) => {
                        let schema = json!({ "type": "object", "properties": { "ok": { "type": "boolean" } } });
                        Ok(json!(format!("{:?}", elicit("Sure?".into(), schema).await)))
                    }
                    _ => {
                        /// Counts the call as cancelled also when the server drops it.
                        struct Ended(Arc<TestHost>);
                        impl Drop for Ended {
                            fn drop(&mut self) {
                                self.0.cancelled.fetch_add(1, Ordering::SeqCst);
                            }
                        }
                        self.hanging.fetch_add(1, Ordering::SeqCst);
                        let _ended = Ended(self);
                        ctx.cancel.cancelled().await;
                        Err(CallError::Aborted)
                    }
                }
            })
        }
    }

    async fn start_test_server(cell: &str) -> (Arc<McpServer>, Arc<TestHost>, String, String) {
        let host = Arc::new(TestHost::default());
        let server = McpServer::new(host.clone(), Config::default());
        server.start().await.unwrap();
        let (url, token) = (server.url().unwrap(), server.issue_token(cell));
        (Arc::new(server), host, url, token)
    }

    fn bridge_file(dir: &tempfile::TempDir, url: &str, token: &str) -> PathBuf {
        let file = dir.path().join("t1.token");
        std::fs::write(&file, json!({ "url": url, "token": token }).to_string()).unwrap();
        file
    }

    fn initialize(capabilities: Value) -> Value {
        let client = json!({ "name": "t", "version": "1" });
        let params = json!({ "protocolVersion": "2025-06-18", "capabilities": capabilities, "clientInfo": client });
        json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": params })
    }

    fn call(id: u64, tool: &str) -> Value {
        json!({ "jsonrpc": "2.0", "id": id, "method": "tools/call", "params": { "name": tool, "arguments": { "a": 1 } } })
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn the_bridge_forwards_initialize_and_tool_calls() {
        let (server, _, url, token) = start_test_server("thread:t1").await;
        let dir = tempfile::tempdir().unwrap();
        let file = bridge_file(&dir, &url, &token);
        let input = [
            initialize(json!({})),
            json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
            json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }),
        ];
        let input: String = input.iter().map(|v| v.to_string() + "\n").collect();
        let run = tokio::task::spawn_blocking(move || {
            let mut out = Vec::new();
            (run_bridge_io(&file, input.as_bytes(), &mut out), out)
        });
        let (code, out) = run.await.unwrap();
        let out = String::from_utf8(out).unwrap();
        let lines: Vec<Value> = out.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        assert_eq!((code, lines.len()), (0, 2));
        assert_eq!(lines[0]["result"]["serverInfo"]["name"], "unimux");
        assert_eq!(lines[1]["result"]["tools"][0]["name"], "echo");
        assert!(!out.contains(&token));
        server.stop();
    }

    #[test]
    fn the_bridge_refuses_remote_urls_and_missing_files() {
        let dir = tempfile::tempdir().unwrap();
        for url in ["http://example.com/mcp", "http://127.0.0.1@example.com/mcp", "https://127.0.0.1:1/mcp", ""] {
            let file = bridge_file(&dir, url, "t");
            assert_eq!(run_bridge_io(&file, &b""[..], &mut Vec::new()), 2, "{url}");
        }
        assert_eq!(run_bridge_io(&dir.path().join("missing"), &b""[..], &mut Vec::new()), 2);
        let file = bridge_file(&dir, "http://localhost:1/mcp", "t");
        assert_eq!(run_bridge_io(&file, &b""[..], &mut Vec::new()), 0);
    }

    /// A running bridge and the agent's ends of its pipes.
    struct Agent {
        input: std::io::PipeWriter,
        output: BufReader<std::io::PipeReader>,
        bridge: std::thread::JoinHandle<i32>,
    }

    impl Agent {
        fn start(file: PathBuf) -> Agent {
            let ((stdin, input), (output, stdout)) = (pipe().unwrap(), pipe().unwrap());
            let bridge = std::thread::spawn(move || run_bridge_io(&file, BufReader::new(stdin), stdout));
            Agent { input, output: BufReader::new(output), bridge }
        }
        fn send(&mut self, message: Value) {
            self.input.write_all(format!("{message}\n").as_bytes()).unwrap();
        }
        fn receive(&mut self) -> Value {
            let mut line = String::new();
            self.output.read_line(&mut line).unwrap();
            serde_json::from_str(&line).unwrap()
        }
        fn end(self) -> i32 {
            drop(self.input);
            self.bridge.join().unwrap()
        }
    }

    fn until(count: &AtomicUsize, n: usize) {
        let deadline = std::time::Instant::now() + Duration::from_secs(20);
        while count.load(Ordering::SeqCst) < n {
            assert!(std::time::Instant::now() < deadline, "{n} calls");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_running_call_can_ask_be_cancelled_and_end_with_the_agent() {
        // The server keeps a session only for a client that can ask the user.
        for (capabilities, sessions) in [(json!({ "elicitation": {} }), 1), (json!({}), 0)] {
            let (server, host, url, token) = start_test_server("thread:t1").await;
            let dir = tempfile::tempdir().unwrap();
            let file = bridge_file(&dir, &url, &token);
            let open = server.clone();
            let run = move || {
                let mut agent = Agent::start(file);
                agent.send(initialize(capabilities));
                assert_eq!(agent.receive()["id"], 1);
                agent.send(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }));
                assert_eq!(open.session_count(), sessions);
                if sessions == 1 {
                    agent.send(call(2, "ask"));
                    let question = agent.receive();
                    assert_eq!(question["method"], "elicitation/create");
                    let answer = json!({ "action": "accept", "content": { "ok": true } });
                    agent.send(json!({ "jsonrpc": "2.0", "id": question["id"], "result": answer }));
                    let result = agent.receive();
                    assert_eq!(result["id"], 2);
                    assert!(result.to_string().contains("ccept"), "{result}");
                }
                agent.send(call(3, "hang"));
                agent.send(call(4, "echo"));
                assert_eq!(agent.receive()["id"], 4);
                until(&host.hanging, 1);
                agent.send(json!({ "jsonrpc": "2.0", "method": "notifications/cancelled", "params": { "requestId": 3 } }));
                until(&host.cancelled, 1);
                // A cancelled call gets no answer.
                agent.send(call(5, "echo"));
                assert_eq!(agent.receive()["id"], 5);
                // One that still runs when the agent goes ends with it, and so does the session.
                agent.send(call(6, "hang"));
                agent.send(call(7, "echo"));
                assert_eq!(agent.receive()["id"], 7);
                until(&host.hanging, 2);
                assert_eq!(agent.end(), 0);
                until(&host.cancelled, 2);
                assert_eq!(open.session_count(), 0);
            };
            tokio::task::spawn_blocking(run).await.unwrap();
            server.stop();
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn every_request_gets_an_answer_when_the_server_gives_none() {
        let (server, _, url, _) = start_test_server("thread:t1").await;
        let dir = tempfile::tempdir().unwrap();
        let file = bridge_file(&dir, &url, "tok-secret");
        let stopping = server.clone();
        let run = move || {
            let mut agent = Agent::start(file);
            agent.send(json!({ "jsonrpc": "2.0", "id": "a", "method": "tools/list" }));
            let refused = agent.receive();
            assert_eq!((&refused["id"], &refused["error"]["code"]), (&json!("a"), &json!(-32000)));
            assert!(refused["error"]["message"].as_str().unwrap().contains("401"), "{refused}");
            agent.input.write_all(b"\r\n{oops\r\n").unwrap();
            let bad = agent.receive();
            assert_eq!((&bad["id"], &bad["error"]["code"]), (&Value::Null, &json!(-32700)));
            stopping.stop();
            agent.send(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }));
            agent.send(json!([{ "jsonrpc": "2.0", "id": 8, "method": "ping" }, { "jsonrpc": "2.0", "id": 9, "method": "ping" }]));
            let gone = [agent.receive(), agent.receive()];
            assert_eq!((&gone[0]["id"], &gone[1]["id"]), (&json!(8), &json!(9)));
            assert!(gone.iter().all(|g| g["error"]["message"].is_string()));
            assert!(!format!("{refused}{gone:?}").contains("tok-secret"));
            assert_eq!(agent.end(), 0);
        };
        tokio::task::spawn_blocking(run).await.unwrap();
    }
}
