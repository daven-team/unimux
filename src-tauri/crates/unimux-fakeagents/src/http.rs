//! A small HTTP/1.1 client for the app's MCP server on loopback: one request per connection, answers as JSON or as
//! `text/event-stream`. It refuses every other host, so a fake can never send a token off the machine.

use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{Shutdown, TcpStream};
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};

const PROTOCOL_VERSION: &str = "2025-06-18";

/// Stops a call from another thread by closing its connection.
#[derive(Clone, Default)]
pub struct Cancel(Arc<Mutex<Option<TcpStream>>>);

impl Cancel {
    pub fn cancel(&self) {
        if let Some(stream) = self.0.lock().unwrap().take() {
            let _ = stream.shutdown(Shutdown::Both);
        }
    }
}

/// One MCP server of a `--mcp-config` file.
pub struct McpClient {
    /// `host:port`, as in the `Host` header.
    authority: String,
    path: String,
    headers: Vec<(String, String)>,
    session: Option<String>,
    next_id: u64,
    cancel: Cancel,
}

impl McpClient {
    /// `server` is an entry of `mcpServers`: `{ "type": "http", "url", "headers" }`.
    pub fn new(server: &Value) -> Result<McpClient, String> {
        let url = server["url"].as_str().unwrap_or("");
        let rest = url.strip_prefix("http://").ok_or_else(|| format!("not an http:// MCP server: \"{url}\""))?;
        let (authority, path) = rest.split_at(rest.find('/').unwrap_or(rest.len()));
        let host = authority.rsplit_once(':').map_or(authority, |(h, _)| h);
        if !["127.0.0.1", "localhost", "[::1]"].contains(&host) {
            return Err(format!("not a loopback MCP server: \"{url}\""));
        }
        let headers = server["headers"].as_object().into_iter().flatten();
        let headers = headers.map(|(k, v)| (k.clone(), v.as_str().unwrap_or("").to_string())).collect();
        Ok(McpClient {
            authority: if authority == host { format!("{host}:80") } else { authority.to_string() },
            path: if path.is_empty() { "/".into() } else { path.to_string() },
            headers,
            session: None,
            next_id: 0,
            cancel: Cancel::default(),
        })
    }

    pub fn cancel_handle(&self) -> Cancel {
        self.cancel.clone()
    }

    /// Calls `tool`; the first call opens the MCP session. Returns the `tools/call` request and its JSON-RPC answer.
    pub fn call_tool(&mut self, tool: &str, arguments: Value) -> io::Result<(Value, Value)> {
        if self.next_id == 0 {
            let client = json!({ "name": "unimux-fake", "version": "1" });
            let params = json!({ "protocolVersion": PROTOCOL_VERSION, "capabilities": {}, "clientInfo": client });
            self.request("initialize", params)?;
            self.post(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }), None)?;
        }
        self.request("tools/call", json!({ "name": tool, "arguments": arguments }))
    }

    fn request(&mut self, method: &str, params: Value) -> io::Result<(Value, Value)> {
        self.next_id += 1;
        let request = json!({ "jsonrpc": "2.0", "id": self.next_id, "method": method, "params": params });
        let answer = self.post(&request, Some(self.next_id))?;
        Ok((request, answer.ok_or_else(|| io::Error::other(format!("no answer to {method}")))?))
    }

    /// Posts `message`; with an `id`, waits for the JSON-RPC answer to it.
    fn post(&mut self, message: &Value, id: Option<u64>) -> io::Result<Option<Value>> {
        let body = message.to_string();
        let mut head = format!(
            "POST {} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\nContent-Type: application/json\r\n\
             Accept: application/json, text/event-stream\r\nMCP-Protocol-Version: {PROTOCOL_VERSION}\r\nContent-Length: {}\r\n",
            self.path,
            self.authority,
            body.len(),
        );
        for (name, value) in &self.headers {
            head += &format!("{name}: {value}\r\n");
        }
        if let Some(session) = &self.session {
            head += &format!("Mcp-Session-Id: {session}\r\n");
        }
        let mut stream = TcpStream::connect(&self.authority)?;
        *self.cancel.0.lock().unwrap() = Some(stream.try_clone()?);
        stream.write_all(format!("{head}\r\n{body}").as_bytes())?;
        let mut reader = BufReader::new(stream);
        let head = Head::read(&mut reader)?;
        if let Some(session) = head.session.clone() {
            self.session = Some(session);
        }
        if !(200..300).contains(&head.status) {
            let mut text = String::new();
            head.body(reader).read_to_string(&mut text)?;
            return Err(io::Error::other(format!("HTTP {}: {text}", head.status)));
        }
        let Some(id) = id else { return Ok(None) };
        let sse = head.event_stream;
        let mut body = BufReader::new(head.body(reader));
        if sse { sse_answer(&mut body, id).map(Some) } else { Ok(Some(serde_json::from_reader(body)?)) }
    }
}

struct Head {
    status: u16,
    length: Option<u64>,
    chunked: bool,
    event_stream: bool,
    session: Option<String>,
}

impl Head {
    fn read(reader: &mut impl BufRead) -> io::Result<Head> {
        let status = read_line(reader)?;
        let status =
            status.split(' ').nth(1).and_then(|s| s.parse().ok()).ok_or_else(|| io::Error::other("not an HTTP answer"))?;
        let mut head = Head { status, length: None, chunked: false, event_stream: false, session: None };
        loop {
            let line = read_line(reader)?;
            let Some((name, value)) = line.split_once(':') else { return Ok(head) };
            let value = value.trim();
            match name.to_ascii_lowercase().as_str() {
                "content-length" => head.length = value.parse().ok(),
                "transfer-encoding" => head.chunked = value.eq_ignore_ascii_case("chunked"),
                "content-type" => head.event_stream = value.to_ascii_lowercase().starts_with("text/event-stream"),
                "mcp-session-id" => head.session = Some(value.to_string()),
                _ => {}
            }
        }
    }

    fn body<'a>(&self, reader: impl BufRead + 'a) -> Box<dyn Read + 'a> {
        match (self.chunked, self.length) {
            (true, _) => Box::new(Chunked { inner: reader, left: 0, done: false }),
            (false, Some(length)) => Box::new(reader.take(length)),
            (false, None) => Box::new(reader),
        }
    }
}

/// A line without its CRLF; the end of the stream is an error.
fn read_line(reader: &mut impl BufRead) -> io::Result<String> {
    let mut line = String::new();
    if reader.read_line(&mut line)? == 0 {
        return Err(io::ErrorKind::UnexpectedEof.into());
    }
    Ok(line.trim_end_matches(['\r', '\n']).to_string())
}

/// The body of a chunked answer.
struct Chunked<R> {
    inner: R,
    left: u64,
    done: bool,
}

impl<R: BufRead> Read for Chunked<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.done || buf.is_empty() {
            return Ok(0);
        }
        if self.left == 0 {
            let size = read_line(&mut self.inner)?;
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

/// The JSON-RPC answer to `id` among the events; comments, notifications and other answers are skipped.
fn sse_answer(reader: &mut impl BufRead, id: u64) -> io::Result<Value> {
    let mut data = String::new();
    loop {
        let line = read_line(reader)?;
        if let Some(part) = line.strip_prefix("data:") {
            if !data.is_empty() {
                data.push('\n');
            }
            data.push_str(part.strip_prefix(' ').unwrap_or(part));
        } else if line.is_empty() {
            if let Ok(message) = serde_json::from_str::<Value>(&data)
                && message["id"] == id
                && message.get("method").is_none()
            {
                return Ok(message);
            }
            data.clear();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_loopback_servers_are_accepted() {
        let new = |url: &str| McpClient::new(&json!({ "type": "http", "url": url }));
        for url in ["http://127.0.0.1:5000/mcp", "http://localhost/mcp", "http://[::1]:5000"] {
            assert!(new(url).is_ok(), "{url}");
        }
        for url in [
            "https://127.0.0.1/mcp",
            "http://example.com/mcp",
            "http://127.0.0.1.example.com:80/",
            "http://127.0.0.1@example.com/",
            "",
        ] {
            assert!(new(url).is_err(), "{url}");
        }
    }

    #[test]
    fn an_answer_is_found_among_other_events() {
        let text = ": hi\r\n\r\nevent: message\r\ndata: {\"method\":\"x\",\"id\":7}\r\n\r\ndata: {\"id\":7,\r\ndata: \"result\":1}\r\n\r\n";
        let chunked: String =
            text.as_bytes().chunks(9).map(|c| format!("9;x=1\r\n{}\r\n", std::str::from_utf8(c).unwrap())).collect();
        // The last chunk is shorter than 9 bytes.
        let last = text.len() % 9;
        let at = chunked.rfind("9;x=1").unwrap();
        let chunked = format!("{}{last:x}{}0\r\n\r\n", &chunked[..at], &chunked[at + 1..]);
        for body in [text.as_bytes().to_vec(), chunked.clone().into_bytes()] {
            let head = Head { status: 200, length: None, chunked: body != text.as_bytes(), event_stream: true, session: None };
            let mut reader = BufReader::new(head.body(body.as_slice()));
            assert_eq!(sse_answer(&mut reader, 7).unwrap()["result"], 1);
            assert!(sse_answer(&mut reader, 8).is_err(), "the stream ended");
        }
    }
}
