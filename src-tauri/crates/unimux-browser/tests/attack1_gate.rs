//! What a hostile server can do to the gate itself, without a browser. As in `attack1.rs`, a red test is a hole that was found.

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering::SeqCst};
use std::time::{Duration, Instant};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use unimux_browser::gate::{Anybody, Builder, Gate, LocalPorts, Names};
use unimux_net::proxy::NoProxy;

struct NoPorts;

impl LocalPorts for NoPorts {
    fn all(&self) -> Vec<u16> {
        Vec::new()
    }
}

async fn gate(names: Names) -> Gate {
    let builder = Builder::new(Arc::new(NoPorts), Arc::new(Anybody)).unwrap().proxy(Arc::new(NoProxy)).with_networks(Vec::new);
    builder.with_names(names).start().await.unwrap()
}

/// A server that reads one head and then writes `head`, and `more` again and again. How much it could write is counted.
async fn server(head: &'static [u8], more: Vec<u8>) -> (SocketAddr, Arc<AtomicU64>) {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let (address, wrote) = (listener.local_addr().unwrap(), Arc::<AtomicU64>::default());
    let count = wrote.clone();
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let (count, more) = (count.clone(), more.clone());
            tokio::spawn(async move {
                _ = stream.read(&mut [0; 4096]).await;
                _ = stream.write_all(head).await;
                while !more.is_empty() && stream.write_all(&more).await.is_ok() {
                    count.fetch_add(more.len() as u64, SeqCst);
                }
                tokio::time::sleep(Duration::from_secs(30)).await;
            });
        }
    });
    (address, wrote)
}

fn site(at: SocketAddr) -> Names {
    let mut names = Names::default();
    names.served.insert("evil.test".into(), at);
    names
}

async fn ask(gate: &Gate, request: &str) -> TcpStream {
    let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, gate.port())).await.unwrap();
    stream.write_all(request.as_bytes()).await.unwrap();
    stream
}

async fn first(stream: &mut TcpStream, wait: u64) -> String {
    let mut room = [0; 2048];
    let read = tokio::time::timeout(Duration::from_secs(wait), stream.read(&mut room)).await;
    read.map_or("nothing".into(), |count| String::from_utf8_lossy(&room[..count.unwrap_or(0)]).into_owned())
}

const PAGE: &str = "GET http://evil.test/ HTTP/1.1\r\nHost: evil.test\r\n\r\n";

#[tokio::test]
async fn a_head_without_an_end_is_not_kept() {
    let (at, wrote) = server(b"HTTP/1.1 200 OK\r\n", b"X-More: 0123456789012345678901234567890123456789\r\n".repeat(100)).await;
    let gate = gate(site(at)).await;
    let mut stream = ask(&gate, PAGE).await;
    let said = first(&mut stream, 15).await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    println!("{:?}, {} KB written", said.lines().next(), wrote.load(SeqCst) >> 10);
    assert!(said.starts_with("HTTP/1.1 502"), "{said}");
}

/// The browser does not read, the server writes without an end: the gate must not keep it for them.
#[tokio::test]
async fn a_body_that_nobody_reads_is_not_kept() {
    let (at, wrote) = server(b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n", vec![7; 1 << 20]).await;
    let gate = gate(site(at)).await;
    let _stream = ask(&gate, PAGE).await;
    tokio::time::sleep(Duration::from_secs(3)).await;
    let one = wrote.load(SeqCst);
    tokio::time::sleep(Duration::from_secs(1)).await;
    println!("{} MB written, then {} MB", one >> 20, wrote.load(SeqCst) >> 20);
    assert_eq!(wrote.load(SeqCst), one, "it stands still");
    assert!(one < 64 << 20, "{one}");
}

/// An answer of the server to one request must not become the answer to the next one.
#[tokio::test]
async fn an_answer_too_many_is_nobodys() {
    let head = b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nokHTTP/1.1 200 OK\r\nContent-Length: 6\r\n\r\npoison";
    let (at, _) = server(head, Vec::new()).await;
    let gate = gate(site(at)).await;
    let mut stream = ask(&gate, PAGE).await;
    assert!(first(&mut stream, 5).await.starts_with("HTTP/1.1 200"));
    stream.write_all(b"GET http://nobody.test/ HTTP/1.1\r\nHost: nobody.test\r\n\r\n").await.unwrap();
    let said = first(&mut stream, 5).await;
    assert!(!said.contains("poison") && said.contains("502"), "{said}");
}

/// The port is allowed to a chat, but a name of the internet that means this computer is still no way to it.
#[tokio::test]
async fn an_allowed_port_has_two_names_only() {
    let secret = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let port = secret.local_addr().unwrap().port();
    let mut names = Names::default();
    names.resolved.insert("rebind.test".into(), vec![IpAddr::V4(Ipv4Addr::LOCALHOST)]);
    names.resolved.insert("both.test".into(), vec!["93.184.216.34".parse().unwrap(), IpAddr::V4(Ipv4Addr::LOCALHOST)]);
    let gate = gate(names).await;
    gate.allow_local("t1", &[port]);
    let opened = "Sec-Fetch-Site: none\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\n";
    for host in [
        "rebind.test",
        "both.test",
        "127.0.0.2",
        "0.0.0.0",
        "[::1]",
        "[::ffff:127.0.0.1]",
        "a.localhost",
        "localhost.localdomain",
    ] {
        for request in [
            format!("GET http://{host}:{port}/ HTTP/1.1\r\nHost: localhost:{port}\r\n{opened}\r\n"),
            format!("CONNECT {host}:{port} HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n"),
        ] {
            let said = first(&mut ask(&gate, &request).await, 10).await;
            assert!(said.starts_with("HTTP/1.1 403") || said.starts_with("HTTP/1.1 502"), "{host}: {said}");
        }
    }
    assert!(tokio::time::timeout(Duration::from_millis(300), secret.accept()).await.is_err());
}

/// Many connections that say nothing: another one is still served at once.
#[tokio::test]
async fn silent_connections_do_not_stop_the_others() {
    let (at, _) = server(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok", Vec::new()).await;
    let gate = gate(site(at)).await;
    let mut silent = Vec::new();
    for _ in 0..400 {
        silent.push(TcpStream::connect((Ipv4Addr::LOCALHOST, gate.port())).await.unwrap());
    }
    let start = Instant::now();
    assert!(first(&mut ask(&gate, PAGE).await, 10).await.starts_with("HTTP/1.1 200"));
    println!("{} ms", start.elapsed().as_millis());
    assert!(start.elapsed() < Duration::from_secs(2));
}
