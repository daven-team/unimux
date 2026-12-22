//! A JSON-RPC peer over a provider's stdio, one JSON object per line: calls matched to their answers by id, and the other
//! side's notifications and requests in the order they arrive. The messages carry no `jsonrpc` member, as the Codex
//! app-server writes them; one that arrives with it is read all the same.
//!
//! A line that is no message is counted ([`RpcPeer::unknown_count`]), never fatal. The writer closes once the last `Arc` of
//! the peer is gone, which ends the stdin of the process.

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::time::Duration;

use parking_lot::Mutex;
use serde_json::{Map, Value, json};
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt};
use tokio::sync::{mpsc, oneshot};
use unimux_exec::{LineReader, MAX_LINE};

/// A failed call: the other side's error, or one of our own (`TIMEOUT`, `CLOSED`).
#[derive(Debug, Clone, PartialEq, thiserror::Error)]
#[error("{message} ({code})")]
pub struct RpcError {
    pub code: i64,
    pub message: String,
    pub data: Option<Value>,
}

impl RpcError {
    /// No answer in time.
    pub const TIMEOUT: i64 = -1;
    /// The peer is closed.
    pub const CLOSED: i64 = -2;
    /// JSON-RPC: the method does not exist.
    pub const METHOD_NOT_FOUND: i64 = -32601;
    /// JSON-RPC: internal error; also the code of an error that arrives without one.
    pub const INTERNAL: i64 = -32603;

    pub fn new(code: i64, message: impl Into<String>) -> RpcError {
        RpcError { code, message: message.into(), data: None }
    }

    fn closed() -> RpcError {
        RpcError::new(RpcError::CLOSED, "the connection is closed")
    }

    fn read(error: &Value) -> RpcError {
        RpcError {
            code: error["code"].as_i64().unwrap_or(RpcError::INTERNAL),
            message: error["message"].as_str().unwrap_or("unknown error").to_string(),
            data: error.get("data").filter(|d| !d.is_null()).cloned(),
        }
    }

    fn write(self) -> Value {
        let mut out = json!({ "code": self.code, "message": self.message });
        if let Some(data) = self.data {
            out["data"] = data;
        }
        out
    }
}

/// What the other side sends on its own.
#[derive(Debug, Clone, PartialEq)]
pub enum Incoming {
    Notification {
        method: String,
        params: Value,
    },
    /// Answer it with [`RpcPeer::respond`] and the same id.
    Request {
        id: Value,
        method: String,
        params: Value,
    },
    /// The output ended; the last message of the channel.
    Closed,
}

type Answer = Result<Value, RpcError>;

struct Shared {
    /// The calls waiting for an answer; `None` once the peer is closed.
    pending: Mutex<Option<HashMap<u64, oneshot::Sender<Answer>>>>,
    next_id: AtomicU64,
    /// Lines that are no JSON-RPC message.
    invalid: AtomicU64,
    /// Lines over the length cap.
    skipped: AtomicU64,
    /// What the reader holds.
    line_bytes: Arc<AtomicUsize>,
}

impl Shared {
    /// Fails every waiting call and every later one.
    fn close(&self) {
        let pending = self.pending.lock().take();
        for reply in pending.into_iter().flat_map(HashMap::into_values) {
            let _ = reply.send(Err(RpcError::closed()));
        }
    }

    /// One line of the other side; an answer goes to its call, the rest is returned.
    fn receive(&self, line: &str) -> Option<Incoming> {
        if line.trim().is_empty() {
            return None;
        }
        let Ok(Value::Object(mut message)) = serde_json::from_str(line) else {
            self.invalid.fetch_add(1, Ordering::Relaxed);
            return None;
        };
        let id = message.remove("id").filter(|id| !id.is_null());
        if let Some(Value::String(method)) = message.remove("method") {
            let params = message.remove("params").unwrap_or(Value::Null);
            return Some(match id {
                Some(id) => Incoming::Request { id, method, params },
                None => Incoming::Notification { method, params },
            });
        }
        let answer = match (message.remove("error").filter(|e| !e.is_null()), message.remove("result")) {
            (Some(error), _) => Err(RpcError::read(&error)),
            (None, Some(result)) => Ok(result),
            (None, None) => {
                self.invalid.fetch_add(1, Ordering::Relaxed);
                return None;
            }
        };
        match id.as_ref().and_then(Value::as_u64) {
            Some(id) if id < self.next_id.load(Ordering::Relaxed) => {
                // No waiting call: its answer came after the timeout.
                if let Some(reply) = self.pending.lock().as_mut().and_then(|p| p.remove(&id)) {
                    let _ = reply.send(answer);
                }
            }
            _ => {
                self.invalid.fetch_add(1, Ordering::Relaxed);
            }
        }
        None
    }
}

/// Forgets a call that timed out or whose future was dropped.
struct PendingCall<'a> {
    shared: &'a Shared,
    id: u64,
}

impl Drop for PendingCall<'_> {
    fn drop(&mut self) {
        if let Some(pending) = self.shared.pending.lock().as_mut() {
            pending.remove(&self.id);
        }
    }
}

/// Our end of the connection.
pub struct RpcPeer {
    out: mpsc::UnboundedSender<String>,
    shared: Arc<Shared>,
}

impl RpcPeer {
    /// Reads `reader` and writes to `writer` in two tasks; must run inside a tokio runtime. The reader goes on when the
    /// receiver is dropped, so the other side never blocks on a full pipe.
    pub fn start<W, R>(writer: W, reader: R) -> (Arc<RpcPeer>, mpsc::UnboundedReceiver<Incoming>)
    where
        W: AsyncWrite + Send + Unpin + 'static,
        R: AsyncRead + Send + Unpin + 'static,
    {
        let shared = Arc::new(Shared {
            pending: Mutex::new(Some(HashMap::new())),
            next_id: AtomicU64::new(1),
            invalid: AtomicU64::new(0),
            skipped: AtomicU64::new(0),
            line_bytes: Arc::default(),
        });
        let (out, lines) = mpsc::unbounded_channel();
        let (events, incoming) = mpsc::unbounded_channel();
        tokio::spawn(write_lines(writer, lines, shared.clone()));
        tokio::spawn(read_lines(reader, events, shared.clone()));
        (Arc::new(RpcPeer { out, shared }), incoming)
    }

    /// Calls `method` and waits for its answer, at most `timeout` (`None`: until the peer closes).
    pub async fn call(&self, method: &str, params: Value, timeout: Option<Duration>) -> Result<Value, RpcError> {
        let (reply, answer) = oneshot::channel();
        let id = self.shared.next_id.fetch_add(1, Ordering::Relaxed);
        match self.shared.pending.lock().as_mut() {
            Some(pending) => pending.insert(id, reply),
            None => return Err(RpcError::closed()),
        };
        let _forget = PendingCall { shared: &self.shared, id };
        self.write(message(Some(id), method, params));
        let answer = async { answer.await.unwrap_or_else(|_| Err(RpcError::closed())) };
        match timeout {
            None => answer.await,
            Some(limit) => tokio::time::timeout(limit, answer).await.unwrap_or_else(|_| {
                Err(RpcError::new(RpcError::TIMEOUT, format!("no answer to {method} within {} ms", limit.as_millis())))
            }),
        }
    }

    pub fn notify(&self, method: &str, params: Value) {
        self.write(message(None, method, params));
    }

    /// Answers a request of the other side.
    pub fn respond(&self, id: Value, result: Result<Value, RpcError>) {
        self.write(match result {
            Ok(result) => json!({ "id": id, "result": result }),
            Err(error) => json!({ "id": id, "error": error.write() }),
        });
    }

    /// The other side is gone; every call fails with `RpcError::CLOSED`.
    pub fn closed(&self) -> bool {
        self.shared.pending.lock().is_none()
    }

    /// Lines dropped because they were no JSON-RPC message or too long.
    pub fn unknown_count(&self) -> u64 {
        self.shared.invalid.load(Ordering::Relaxed) + self.shared.skipped.load(Ordering::Relaxed)
    }

    /// The bytes the reader holds in memory.
    pub fn buffered_bytes(&self) -> usize {
        self.shared.line_bytes.load(Ordering::Relaxed)
    }

    fn write(&self, message: Value) {
        // The writer task is gone only when the peer is closed.
        let _ = self.out.send(message.to_string());
    }
}

/// A call or a notification; `null` params are left out.
fn message(id: Option<u64>, method: &str, params: Value) -> Value {
    let mut out = Map::new();
    if let Some(id) = id {
        out.insert("id".into(), id.into());
    }
    out.insert("method".into(), method.into());
    if !params.is_null() {
        out.insert("params".into(), params);
    }
    out.into()
}

async fn write_lines<W: AsyncWrite + Unpin>(mut writer: W, mut lines: mpsc::UnboundedReceiver<String>, shared: Arc<Shared>) {
    while let Some(mut line) = lines.recv().await {
        line.push('\n');
        if writer.write_all(line.as_bytes()).await.is_err() || writer.flush().await.is_err() {
            // Nothing reaches the other side any more: a call would wait for ever.
            shared.close();
            return;
        }
    }
    let _ = writer.shutdown().await;
}

async fn read_lines<R: AsyncRead + Unpin>(reader: R, events: mpsc::UnboundedSender<Incoming>, shared: Arc<Shared>) {
    let mut lines = LineReader::with_gauge(reader, MAX_LINE, shared.line_bytes.clone());
    while let Some(Ok(line)) = lines.next_line().await {
        shared.skipped.store(lines.skipped(), Ordering::Relaxed);
        if let Some(incoming) = shared.receive(&line) {
            let _ = events.send(incoming);
        }
    }
    shared.skipped.store(lines.skipped(), Ordering::Relaxed);
    shared.close();
    let _ = events.send(Incoming::Closed);
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncBufReadExt, BufReader, DuplexStream, Lines, ReadHalf, WriteHalf, duplex, split};

    use super::*;

    struct Client {
        writer: WriteHalf<DuplexStream>,
        reader: ReadHalf<DuplexStream>,
    }

    /// The other side of the peer under test.
    struct Server {
        lines: Lines<BufReader<ReadHalf<DuplexStream>>>,
        writer: WriteHalf<DuplexStream>,
    }

    fn duplex_pair() -> (Client, Server) {
        let (ours, theirs) = duplex(64 * 1024);
        let (reader, writer) = split(ours);
        let (server_reader, server_writer) = split(theirs);
        (Client { writer, reader }, Server { lines: BufReader::new(server_reader).lines(), writer: server_writer })
    }

    #[tokio::test]
    async fn a_line_that_is_still_coming_is_counted() {
        let (client, mut server) = duplex_pair();
        let (peer, _incoming) = RpcPeer::start(client.writer, client.reader);
        server.writer.write_all(&[b'x'; 50_000]).await.unwrap();
        let counted = async {
            while peer.buffered_bytes() < 50_000 {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        };
        tokio::time::timeout(Duration::from_secs(10), counted).await.expect("the half line is counted");
    }

    impl Server {
        async fn read_request(&mut self) -> Value {
            serde_json::from_str(&self.lines.next_line().await.unwrap().expect("a line")).unwrap()
        }

        async fn send_raw(&mut self, line: &str) {
            self.writer.write_all(format!("{line}\n").as_bytes()).await.unwrap();
        }

        async fn reply(&mut self, request: &Value, result: Value) {
            self.send_raw(&json!({ "id": request["id"], "result": result }).to_string()).await;
        }

        /// Ends the stream in both directions.
        fn close(self) {}
    }

    #[tokio::test]
    async fn call_matches_responses_by_id_out_of_order() {
        let (client, mut server) = duplex_pair();
        let (peer, _rx) = RpcPeer::start(client.writer, client.reader);
        let (a, b) = (peer.clone(), peer.clone());
        let ta = tokio::spawn(async move { a.call("a", json!({}), None).await });
        let tb = tokio::spawn(async move { b.call("b", json!({}), None).await });
        let (ra, rb) = (server.read_request().await, server.read_request().await);
        server.reply(&rb, json!("B")).await;
        server.reply(&ra, json!("A")).await;
        assert_eq!((ta.await.unwrap().unwrap(), tb.await.unwrap().unwrap()), (json!("A"), json!("B")));
    }

    #[tokio::test(start_paused = true)]
    async fn timeouts_and_a_closed_peer_fail_pending_calls() {
        let (client, mut server) = duplex_pair();
        let (peer, mut rx) = RpcPeer::start(client.writer, client.reader);
        assert_eq!(peer.call("slow", json!({}), Some(Duration::from_secs(5))).await.unwrap_err().code, -1);
        let p = peer.clone();
        let pending = tokio::spawn(async move { p.call("never", json!({}), None).await });
        server.read_request().await;
        server.read_request().await;
        server.close();
        assert_eq!(pending.await.unwrap().unwrap_err().code, -2);
        assert!(matches!(rx.recv().await, Some(Incoming::Closed)));
        assert!(peer.closed());
        assert_eq!(peer.call("late", json!({}), None).await.unwrap_err().code, -2);
    }

    #[tokio::test]
    async fn server_requests_and_notifications_arrive_in_order() {
        let (client, mut server) = duplex_pair();
        let (_peer, mut rx) = RpcPeer::start(client.writer, client.reader);
        server.send_raw(r#"{"jsonrpc":"2.0","method":"n1","params":{}}"#).await;
        server.send_raw(r#"{"jsonrpc":"2.0","id":7,"method":"r1","params":{}}"#).await;
        server.send_raw("garbage").await;
        assert!(matches!(rx.recv().await, Some(Incoming::Notification { method, .. }) if method == "n1"));
        assert!(matches!(rx.recv().await, Some(Incoming::Request { method, .. }) if method == "r1"));
    }

    #[tokio::test(start_paused = true)]
    async fn only_lines_that_are_no_message_are_counted() {
        let (client, mut server) = duplex_pair();
        let (peer, mut rx) = RpcPeer::start(client.writer, client.reader);
        assert_eq!(peer.call("slow", json!({}), Some(Duration::from_secs(1))).await.unwrap_err().code, RpcError::TIMEOUT);
        let late = server.read_request().await;
        server.reply(&late, json!("too late")).await;
        for line in ["garbage", "[1]", r#"{"id":1}"#, r#"{"id":99,"result":{}}"#, ""] {
            server.send_raw(line).await;
        }
        server.send_raw(r#"{"method":"after"}"#).await;
        assert_eq!(rx.recv().await, Some(Incoming::Notification { method: "after".into(), params: Value::Null }));
        assert_eq!(peer.unknown_count(), 4);
    }

    #[tokio::test]
    async fn messages_carry_no_version_and_answers_keep_the_id() {
        let (client, mut server) = duplex_pair();
        let (peer, _rx) = RpcPeer::start(client.writer, client.reader);
        peer.notify("initialized", Value::Null);
        peer.respond(json!("r-1"), Ok(json!({ "decision": "accept" })));
        peer.respond(json!(0), Err(RpcError::new(RpcError::METHOD_NOT_FOUND, "no such method")));
        assert_eq!(server.read_request().await, json!({ "method": "initialized" }));
        assert_eq!(server.read_request().await, json!({ "id": "r-1", "result": { "decision": "accept" } }));
        let refused = json!({ "id": 0, "error": { "code": -32601, "message": "no such method" } });
        assert_eq!(server.read_request().await, refused);
        let p = peer.clone();
        let call = tokio::spawn(async move { p.call("x", json!({ "a": 1 }), None).await });
        assert_eq!(server.read_request().await, json!({ "id": 1, "method": "x", "params": { "a": 1 } }));
        server.send_raw(r#"{"id":1,"error":{"code":-32600,"message":"bad","data":{"b":2}}}"#).await;
        let error = RpcError { code: -32600, message: "bad".into(), data: Some(json!({ "b": 2 })) };
        assert_eq!(call.await.unwrap(), Err(error));
    }

    #[tokio::test]
    async fn dropping_the_peer_ends_the_other_sides_input() {
        let (ours, theirs) = duplex(1024);
        let (output, _keep) = duplex(1024);
        let (peer, _rx) = RpcPeer::start(ours, output);
        peer.notify("bye", Value::Null);
        drop(peer);
        let mut lines = BufReader::new(theirs).lines();
        assert_eq!(lines.next_line().await.unwrap().as_deref(), Some(r#"{"method":"bye"}"#));
        assert_eq!(lines.next_line().await.unwrap(), None);
    }
}
