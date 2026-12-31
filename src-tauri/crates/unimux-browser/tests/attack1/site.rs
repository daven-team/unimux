//! A site that the attacker writes himself: pages, headers, files without an end, connections that never answer, WebSockets.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicU64, Ordering::SeqCst};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

#[derive(Clone, Debug)]
pub struct Seen {
    pub method: String,
    pub host: String,
    pub path: String,
    pub purpose: String,
    /// Site, mode and goal, as the browser says who asks.
    pub asks: String,
}

/// Kind, more headers, body.
type Given = (String, Vec<String>, Vec<u8>);

#[derive(Default)]
struct Inside {
    pages: Mutex<HashMap<String, Given>>,
    seen: Mutex<Vec<Seen>>,
    endless: AtomicU64,
    socket: AtomicU64,
}

pub struct Site {
    pub address: SocketAddr,
    inside: Arc<Inside>,
}

/// More than a page may give (200 MB), and not much more.
const ENDLESS: u64 = 260 * 1024 * 1024;

impl Site {
    pub fn start() -> Self {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let inside = Arc::<Inside>::default();
        let own = inside.clone();
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let own = own.clone();
                thread::spawn(move || _ = serve(stream, &own));
            }
        });
        Self { address, inside }
    }

    pub fn page(&self, path: &str, html: &str) {
        self.give(path, "text/html; charset=utf-8", &[], html);
    }

    pub fn give(&self, path: &str, kind: &str, headers: &[&str], body: &str) {
        let headers = headers.iter().map(|one| one.to_string()).collect();
        self.inside.pages.lock().unwrap().insert(path.into(), (kind.into(), headers, body.as_bytes().to_vec()));
    }

    pub fn seen(&self) -> Vec<Seen> {
        self.inside.seen.lock().unwrap().clone()
    }

    pub fn count(&self, part: &str) -> usize {
        self.seen().iter().filter(|one| one.path.contains(part)).count()
    }

    /// Everything that is no GET, HEAD or OPTIONS.
    pub fn writes(&self) -> Vec<String> {
        let is_write = |one: &Seen| !matches!(one.method.as_str(), "GET" | "HEAD" | "OPTIONS");
        self.seen().into_iter().filter(is_write).map(|one| format!("{} {}{}", one.method, one.host, one.path)).collect()
    }

    /// Bytes of the endless file that were taken.
    pub fn endless(&self) -> u64 {
        self.inside.endless.load(SeqCst)
    }

    /// Bytes that came over WebSockets.
    pub fn socket(&self) -> u64 {
        self.inside.socket.load(SeqCst)
    }
}

fn serve(mut stream: TcpStream, inside: &Inside) -> std::io::Result<()> {
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut first = String::new();
    if reader.read_line(&mut first)? == 0 {
        return Ok(());
    }
    let mut headers = HashMap::new();
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line)? == 0 || line == "\r\n" {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            headers.insert(name.to_ascii_lowercase(), value.trim().to_string());
        }
    }
    let mut words = first.split_whitespace();
    let (method, full) = (words.next().unwrap_or_default().to_string(), words.next().unwrap_or("/").to_string());
    let host = headers.get("host").cloned().unwrap_or_default();
    let purpose = headers.get("sec-purpose").cloned().unwrap_or_default();
    let word = |name: &str| headers.get(&format!("sec-fetch-{name}")).cloned().unwrap_or_default();
    let asks = format!("{} {} {}", word("site"), word("mode"), word("dest"));
    // Long addresses are only counted by their beginning.
    let short: String = full.chars().take(200).collect();
    inside.seen.lock().unwrap().push(Seen { method, host, path: short, purpose, asks });
    if let Some(key) = headers.get("sec-websocket-key") {
        let accept = base64(&sha1(format!("{key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11").as_bytes()));
        write!(
            stream,
            "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
        )?;
        let mut room = [0; 4096];
        loop {
            match reader.read(&mut room)? {
                0 => return Ok(()),
                count => _ = inside.socket.fetch_add(count as u64, SeqCst),
            }
        }
    }
    let length: usize = headers.get("content-length").and_then(|text| text.parse().ok()).unwrap_or(0);
    let mut body = vec![0; length.min(1 << 20)];
    reader.read_exact(&mut body)?;
    let (path, query) = full.split_once('?').unwrap_or((&full, ""));
    match path {
        "/hang" => {
            // Until the browser gives up.
            _ = stream.set_read_timeout(Some(Duration::from_secs(100)));
            _ = reader.read(&mut [0; 1]);
            Ok(())
        }
        "/endless" => {
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename=\"a.bin\"\r\nConnection: close\r\n\r\n"
            )?;
            let part = vec![7; 256 * 1024];
            while inside.endless.load(SeqCst) < ENDLESS {
                stream.write_all(&part)?;
                inside.endless.fetch_add(part.len() as u64, SeqCst);
            }
            thread::sleep(Duration::from_secs(60));
            Ok(())
        }
        "/same-method" => give(&mut stream, "307 Temporary Redirect", "text/plain", &[format!("Location: {query}")], b""),
        "/on" => give(&mut stream, "302 Found", "text/plain", &[format!("Location: {query}")], b""),
        "/api" => give(&mut stream, "200 OK", "application/json", &["Access-Control-Allow-Origin: *".into()], b"{}"),
        _ => match inside.pages.lock().unwrap().get(path).cloned() {
            Some((kind, more, body)) => give(&mut stream, "200 OK", &kind, &more, &body),
            None => give(&mut stream, "404 Not Found", "text/plain", &[], b"nothing"),
        },
    }
}

fn give(stream: &mut TcpStream, code: &str, kind: &str, more: &[String], body: &[u8]) -> std::io::Result<()> {
    let more: String = more.iter().map(|line| format!("{line}\r\n")).collect();
    write!(
        stream,
        "HTTP/1.1 {code}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\n{more}Connection: close\r\n\r\n",
        body.len()
    )?;
    stream.write_all(body)
}

/// Only for the word a WebSocket begins with.
fn sha1(data: &[u8]) -> [u8; 20] {
    let mut h: [u32; 5] = [0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0];
    let mut all = data.to_vec();
    all.push(0x80);
    while all.len() % 64 != 56 {
        all.push(0);
    }
    all.extend_from_slice(&(data.len() as u64 * 8).to_be_bytes());
    for block in all.chunks(64) {
        let mut w = [0u32; 80];
        for (at, four) in block.chunks(4).enumerate() {
            w[at] = u32::from_be_bytes([four[0], four[1], four[2], four[3]]);
        }
        for at in 16..80 {
            w[at] = (w[at - 3] ^ w[at - 8] ^ w[at - 14] ^ w[at - 16]).rotate_left(1);
        }
        let [mut a, mut b, mut c, mut d, mut e] = h;
        for (at, word) in w.iter().enumerate() {
            let (f, k) = match at {
                0..20 => ((b & c) | (!b & d), 0x5A827999),
                20..40 => (b ^ c ^ d, 0x6ED9EBA1),
                40..60 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDC),
                _ => (b ^ c ^ d, 0xCA62C1D6u32),
            };
            let next = a.rotate_left(5).wrapping_add(f).wrapping_add(e).wrapping_add(k).wrapping_add(*word);
            (e, d, c, b, a) = (d, c, b.rotate_left(30), a, next);
        }
        for (sum, one) in h.iter_mut().zip([a, b, c, d, e]) {
            *sum = sum.wrapping_add(one);
        }
    }
    let mut out = [0; 20];
    h.iter().enumerate().for_each(|(at, word)| out[at * 4..at * 4 + 4].copy_from_slice(&word.to_be_bytes()));
    out
}

fn base64(data: &[u8]) -> String {
    const SIGNS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for three in data.chunks(3) {
        let bits = three.iter().fold(0u32, |sum, byte| sum << 8 | u32::from(*byte)) << (8 * (3 - three.len()));
        for at in 0..4 {
            out.push(if at <= three.len() { SIGNS[(bits >> (18 - 6 * at) & 63) as usize] as char } else { '=' });
        }
    }
    out
}
