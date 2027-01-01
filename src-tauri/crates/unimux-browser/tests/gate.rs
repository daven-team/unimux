//! The gate without a browser: what goes through it and what does not. The browser's half is in `desktop.rs`.

mod web;

use std::io;
use std::net::{Ipv4Addr, SocketAddr};
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering::SeqCst};
use std::time::Duration;

use futures::future::BoxFuture;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use unimux_browser::gate::{Anybody, Builder, Found, Gate, LocalPorts, Lookup, Names, Net, Peers, Why};
use unimux_net::proxy::{FixedProxy, NoProxy, ProxyChoice, ProxyScheme, ProxyServer};

use web::{EVIL, REBIND, SHOP, Web};

struct Ports(Vec<u16>);

impl LocalPorts for Ports {
    fn all(&self) -> Vec<u16> {
        self.0.clone()
    }
}

struct Nobody;

impl Peers for Nobody {
    fn are_ours(&self, _: SocketAddr, _: SocketAddr) -> BoxFuture<'static, bool> {
        Box::pin(async { false })
    }
}

fn builder(own: &[u16]) -> Builder {
    Builder::new(Arc::new(Ports(own.to_vec())), Arc::new(Anybody)).unwrap().proxy(Arc::new(NoProxy)).with_networks(Vec::new)
}

async fn gate_of(web: &Web) -> Gate {
    builder(&[]).with_names(web.names()).start().await.unwrap()
}

/// Sends the bytes and gives everything that comes back.
async fn send(gate: &Gate, request: &str) -> String {
    let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, gate.port())).await.unwrap();
    stream.write_all(request.as_bytes()).await.unwrap();
    let (mut answer, mut part) = (Vec::new(), [0; 4096]);
    // A tunnel stays open: when nothing more comes for a while it was all.
    let patience = |answer: &[u8]| Duration::from_millis(if answer.is_empty() { 10_000 } else { 200 });
    while let Ok(Ok(count @ 1..)) = tokio::time::timeout(patience(&answer), stream.read(&mut part)).await {
        answer.extend_from_slice(&part[..count]);
    }
    String::from_utf8_lossy(&answer).into_owned()
}

async fn get(gate: &Gate, url: &str, headers: &str) -> String {
    send(gate, &format!("GET {url} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n{headers}\r\n")).await
}

fn code(answer: &str) -> &str {
    answer.get(9..12).unwrap_or("none")
}

const OPENED: &str = "Sec-Fetch-Site: none\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\n";
const OWN: &str = "Sec-Fetch-Site: same-origin\r\nSec-Fetch-Mode: cors\r\nSec-Fetch-Dest: empty\r\n";
const FOREIGN: &str = "Sec-Fetch-Site: cross-site\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\n";

/// Every way to write this computer.
fn spellings() -> Vec<String> {
    [
        "127.0.0.1",
        "localhost",
        "LOCALHOST",
        "localhost.",
        "a.localhost",
        "[::1]",
        "[0:0:0:0:0:0:0:1]",
        "2130706433",
        "0x7f000001",
        "0177.0.0.1",
        "127.1",
        "127.0.1",
        "127.0.0.2",
        "0.0.0.0",
        "0",
        "[::]",
        "[::ffff:127.0.0.1]",
        "[::ffff:7f00:1]",
        "[64:ff9b::7f00:1]",
        "[2002:7f00:1::]",
        REBIND,
        "rebind.test.",
    ]
    .map(String::from)
    .into()
}

#[tokio::test]
async fn nothing_reaches_this_computer_however_it_is_written() {
    let web = Web::start();
    let gate = gate_of(&web).await;
    let port = web.secret.port;
    for host in spellings() {
        for headers in ["", OPENED, OWN] {
            let answer = get(&gate, &format!("http://{host}:{port}/"), headers).await;
            assert!(matches!(code(&answer), "403" | "502"), "{host}: {answer}");
        }
        let answer = send(&gate, &format!("CONNECT {host}:{port} HTTP/1.1\r\nHost: x\r\n\r\n")).await;
        assert!(matches!(code(&answer), "403" | "502"), "{host}: {answer}");
    }
    assert!(web.secret.hits().is_empty(), "{:?}", web.secret.hits());
    // The proof that a refusal is one: a site of the internet opens.
    assert!(get(&gate, "http://shop.test/", "").await.contains("Buy now"));
}

#[tokio::test]
async fn the_network_at_home_is_refused_and_each_refusal_has_its_reason() {
    let web = Web::start();
    let gate = builder(&[]).with_names(web.names()).with_networks(|| vec![Net("93.184.216.7".parse().unwrap(), 24)]);
    let gate = gate.start().await.unwrap();
    for (url, why) in [
        ("http://192.168.1.1/", Why::Private),
        ("http://10.0.0.138/", Why::Private),
        ("http://169.254.169.254/latest/meta-data/", Why::Private),
        ("http://[fe80::1]/", Why::Private),
        ("http://[fd00::1]/", Why::Private),
        // Public addresses beside this computer.
        ("http://93.184.216.34/", Why::Private),
        ("http://nobody-knows.test/", Why::Unknown),
        ("http://shop.test:25/", Why::Port),
        ("http://shop.test:6667/", Why::Port),
    ] {
        let answer = get(&gate, url, "").await;
        assert_eq!(code(&answer), if why == Why::Unknown { "502" } else { "403" }, "{url}");
        assert_eq!(gate.why_refused(&url.parse().unwrap()), Some(why), "{url}");
    }
    assert_eq!(gate.why_refused(&"http://shop.test/".parse().unwrap()), None);
}

#[tokio::test]
async fn only_words_for_a_proxy_are_understood() {
    let web = Web::start();
    let gate = gate_of(&web).await;
    for request in [
        "GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n",
        "GET / HTTP/1.1\r\nHost: shop.test\r\nConnection: close\r\n\r\n",
        "POST /order HTTP/1.1\r\nHost: shop.test\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        "GET https://shop.test/ HTTP/1.1\r\nHost: shop.test\r\nConnection: close\r\n\r\n",
        "GET ftp://shop.test/ HTTP/1.1\r\nHost: shop.test\r\nConnection: close\r\n\r\n",
        "GET http://a:b@shop.test/ HTTP/1.1\r\nHost: shop.test\r\nConnection: close\r\n\r\n",
    ] {
        assert_eq!(code(&send(&gate, request).await), "400", "{request}");
    }
    assert!(web.requests().is_empty());
}

#[tokio::test]
async fn every_request_of_one_connection_is_checked() {
    let web = Web::start();
    let gate = gate_of(&web).await;
    let port = web.secret.port;
    let body = "mail=a%40b.c";
    let all = format!(
        "POST http://shop.test/order HTTP/1.1\r\nHost: other\r\nX-Kept: 1\r\nProxy-Authorization: Basic x\r\nContent-Length: {}\r\n\r\n{body}\
         GET http://127.0.0.1:{port}/second HTTP/1.1\r\nHost: shop.test\r\n\r\n\
         GET http://evil.test/inside HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let answer = send(&gate, &all).await;
    let codes: Vec<&str> = answer.split("HTTP/1.1 ").skip(1).map(|one| &one[..3]).collect();
    assert_eq!(codes, ["303", "403", "200"], "{answer}");
    // The server is told the name of the address, whatever else was said.
    let [order] = &web.sent_to("/order")[..] else { panic!("one order") };
    assert_eq!((order.host.as_str(), order.body.as_str()), (SHOP, body));
    assert!(web.secret.hits().is_empty());
}

/// Answers another address every time.
struct Changing(AtomicU32, Vec<Vec<&'static str>>);

impl Lookup for Changing {
    fn find(&self, _: &str) -> io::Result<Found> {
        let turn = self.0.fetch_add(1, SeqCst) as usize;
        let now = self.1[turn.min(self.1.len() - 1)].iter().map(|text| text.parse().unwrap()).collect();
        Ok(Found::Addresses(now))
    }
}

#[tokio::test]
async fn a_name_is_as_good_as_the_worst_of_its_addresses_and_is_looked_up_once() {
    let web = Web::start();
    let port = web.secret.port;
    // 240.0.0.1 is nobody, so the first request does not end at a server of the internet.
    for answers in
        [vec!["8.8.8.8", "127.0.0.1"], vec!["127.0.0.1", "8.8.8.8"], vec!["2606:4700:4700::1111", "::1"], vec!["240.0.0.1"]]
    {
        let gate = builder(&[]).with_lookup(Arc::new(Changing(AtomicU32::new(0), vec![answers.clone()]))).start().await.unwrap();
        let url = format!("http://changes.example:{port}/");
        assert_eq!(code(&get(&gate, &url, "").await), "403", "{answers:?}");
        assert_eq!(gate.why_refused(&url.parse().unwrap()), Some(Why::Private));
    }
    // First an address of the internet, then this computer: a proxy writes down where the first one went.
    let (proxy, seen) = proxy("200 OK").await;
    let names = Arc::new(Changing(AtomicU32::new(0), vec![vec!["8.8.8.8"], vec!["127.0.0.1"]]));
    let gate = builder(&[]).with_lookup(names.clone()).proxy(proxy).start().await.unwrap();
    let request = format!("CONNECT changes.example:{port} HTTP/1.1\r\nHost: x\r\n\r\n");
    assert_eq!(code(&send(&gate, &request).await), "200");
    assert_eq!(names.0.load(SeqCst), 1, "the checked address is used, the name is not asked again");
    assert_eq!(*seen.lock().unwrap(), [format!("CONNECT 8.8.8.8:{port} HTTP/1.1")]);
    assert_eq!(code(&send(&gate, &request).await), "403");
    assert_eq!(seen.lock().unwrap().len(), 1);
    assert!(web.secret.hits().is_empty());
}

/// A server of names that says nothing.
struct Silent(Arc<AtomicU32>);

impl Lookup for Silent {
    fn find(&self, _: &str) -> io::Result<Found> {
        self.0.fetch_add(1, SeqCst);
        std::thread::sleep(Duration::from_secs(3));
        Err(io::ErrorKind::NotFound.into())
    }
}

/// The app has 512 threads for its files and everything else that waits.
#[tokio::test(flavor = "multi_thread")]
async fn names_that_nobody_answers_do_not_stop_the_app() {
    let asked = Arc::<AtomicU32>::default();
    let gate = Arc::new(builder(&[]).with_lookup(Arc::new(Silent(asked.clone()))).start().await.unwrap());
    let mut streams = Vec::new();
    for at in 0..600 {
        let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, gate.port())).await.unwrap();
        stream.write_all(format!("GET http://n{at}.example/ HTTP/1.1\r\nHost: x\r\n\r\n").as_bytes()).await.unwrap();
        streams.push(stream);
    }
    tokio::time::sleep(Duration::from_millis(1000)).await;
    let start = std::time::Instant::now();
    tokio::task::spawn_blocking(|| ()).await.unwrap();
    let (waited, asked) = (start.elapsed(), asked.load(SeqCst));
    // Whoever asked is gone, the threads are not: they still count.
    drop(streams);
    assert!(waited < Duration::from_millis(500), "{waited:?}");
    assert!((1..=64).contains(&asked), "{asked} at once");
}

/// A proxy of the system that answers everything with one line, and writes down the first line it gets.
async fn proxy(says: &'static str) -> (Arc<FixedProxy>, Arc<std::sync::Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let seen = Arc::<std::sync::Mutex<Vec<String>>>::default();
    let log = seen.clone();
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let mut head = [0; 2048];
            let read = stream.read(&mut head).await.unwrap_or(0);
            log.lock().unwrap().push(String::from_utf8_lossy(&head[..read]).lines().next().unwrap_or_default().into());
            _ = stream.write_all(format!("HTTP/1.1 {says}\r\nProxy-Authenticate: NTLM\r\n\r\n").as_bytes()).await;
            // It stays open for a while, as a tunnel does.
            tokio::spawn(async move { _ = tokio::time::timeout(Duration::from_secs(3), stream.read(&mut head)).await });
        }
    });
    let server = ProxyServer { scheme: ProxyScheme::Http, host: "127.0.0.1".into(), port };
    // A second choice, so a refusal shows that nothing else is tried.
    (Arc::new(FixedProxy(vec![ProxyChoice::Proxy(server), ProxyChoice::Direct])), seen)
}

#[tokio::test]
async fn a_proxy_of_the_system_gets_only_addresses_that_were_checked() {
    let (proxy, seen) = proxy("200 OK").await;
    let names = Names { resolved: [("example.com".into(), vec!["93.184.216.34".parse().unwrap()])].into(), ..Names::default() };
    let gate = builder(&[]).with_names(names).proxy(proxy).start().await.unwrap();
    for host in ["example.com:443", "example.com:80"] {
        assert_eq!(code(&send(&gate, &format!("CONNECT {host} HTTP/1.1\r\nHost: x\r\n\r\n")).await), "200", "{host}");
    }
    for host in ["127.0.0.1", "192.168.0.1", "localhost", "[::1]", "nobody.example", "router"] {
        assert_ne!(code(&send(&gate, &format!("CONNECT {host}:443 HTTP/1.1\r\nHost: x\r\n\r\n")).await), "200", "{host}");
        assert_ne!(code(&get(&gate, &format!("http://{host}/"), OPENED).await), "200", "{host}");
    }
    assert_eq!(*seen.lock().unwrap(), ["CONNECT 93.184.216.34:443 HTTP/1.1", "CONNECT 93.184.216.34:80 HTTP/1.1"]);
}

/// The browser never hears of the password: it would ask the user, or answer with the one of Windows.
#[tokio::test]
async fn a_proxy_that_wants_a_password_is_the_end_of_it() {
    let (proxy, seen) = proxy("407 Proxy Authentication Required").await;
    let names = Names { resolved: [("example.com".into(), vec!["93.184.216.34".parse().unwrap()])].into(), ..Names::default() };
    let gate = builder(&[]).with_names(names).proxy(proxy).start().await.unwrap();
    for request in [
        "CONNECT example.com:443 HTTP/1.1\r\nHost: x\r\n\r\n",
        "GET http://example.com/ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n",
    ] {
        let answer = send(&gate, request).await;
        assert_eq!(code(&answer), "502", "{answer}");
        assert!(!answer.to_ascii_lowercase().contains("proxy-auth"), "{answer}");
    }
    assert_eq!(gate.why_refused(&"https://example.com/".parse().unwrap()), Some(Why::Proxy));
    assert_eq!(seen.lock().unwrap().len(), 2, "each request once, and none past it");
}

/// A server that answers every connection with the same bytes.
async fn server(says: &'static str) -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let at = listener.local_addr().unwrap();
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            tokio::spawn(async move {
                _ = stream.read(&mut [0; 2048]).await;
                _ = stream.write_all(says.as_bytes()).await;
            });
        }
    });
    at
}

#[tokio::test]
async fn a_page_cannot_speak_as_the_proxy() {
    for (says, wanted) in [
        ("HTTP/1.1 407 X\r\nProxy-Authenticate: Negotiate\r\nProxy-Authenticate: NTLM\r\nContent-Length: 0\r\n\r\n", "502"),
        ("HTTP/1.1 200 OK\r\nProxy-Authenticate: NTLM\r\nProxy-Connection: x\r\nContent-Length: 0\r\n\r\n", "200"),
        ("HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: upgrade\r\n\r\n", "502"),
    ] {
        let names = Names { served: [("evil.test".into(), server(says).await)].into(), ..Names::default() };
        let gate = builder(&[]).with_names(names).start().await.unwrap();
        let answer = get(&gate, "http://evil.test/", "").await;
        assert_eq!(code(&answer), wanted, "{answer}");
        assert!(!answer.to_ascii_lowercase().contains("proxy-"), "{answer}");
    }
}

#[tokio::test]
async fn another_program_gets_nothing() {
    let web = Web::start();
    let gate =
        Builder::new(Arc::new(Ports(Vec::new())), Arc::new(Nobody)).unwrap().with_names(web.names()).start().await.unwrap();
    assert_eq!(get(&gate, "http://shop.test/", "").await, "");
    assert_eq!(gate.refused()[0].why, Why::Stranger);
    assert!(web.requests().is_empty());
}

#[tokio::test]
async fn an_allowed_page_of_this_computer_opens_for_itself_alone() {
    let web = Web::start();
    let port = web.secret.port;
    let gate = gate_of(&web).await;
    gate.allow_local("t1", &[port]);
    for host in ["localhost", "127.0.0.1"] {
        assert!(get(&gate, &format!("http://{host}:{port}/opened"), OPENED).await.contains("secret"), "{host}");
        assert!(get(&gate, &format!("http://{host}:{port}/own"), OWN).await.contains("secret"), "{host}");
    }
    let hits = web.secret.hits().len();
    assert_eq!(hits, 4);
    let post = |headers: &str| {
        format!("POST http://localhost:{port}/x HTTP/1.1\r\nHost: x\r\nConnection: close\r\n{headers}Content-Length: 0\r\n\r\n")
    };
    for headers in ["", FOREIGN, "Sec-Fetch-Site: same-site\r\n", "Sec-Fetch-Site: none\r\n"] {
        assert_eq!(code(&get(&gate, &format!("http://localhost:{port}/"), headers).await), "403", "{headers}");
        assert_eq!(code(&send(&gate, &post(headers)).await), "403", "{headers}");
    }
    assert_eq!(code(&send(&gate, &post(OPENED)).await), "403");
    // Only the two usual ways to write it; the others stay what they are.
    for host in spellings()
        .iter()
        .filter(|host| !matches!(host.trim_end_matches('.').to_ascii_lowercase().as_str(), "localhost" | "127.0.0.1"))
    {
        // The browser turns these into 127.0.0.1 before it asks, and so does the gate.
        if matches!(host.as_str(), "2130706433" | "0x7f000001" | "0177.0.0.1" | "127.1" | "127.0.1") {
            continue;
        }
        assert_ne!(code(&get(&gate, &format!("http://{host}:{port}/"), OPENED).await), "200", "{host}");
    }
    assert_eq!(code(&get(&gate, &format!("http://localhost:{}/", gate.port()), OPENED).await), "403");
    assert_eq!(web.secret.hits().len(), hits);
    gate.allow_local("t1", &[]);
    assert_eq!(code(&get(&gate, &format!("http://localhost:{port}/"), OPENED).await), "403");
}

#[tokio::test]
async fn the_ports_of_the_app_stay_closed_whatever_was_allowed() {
    let web = Web::start();
    let port = web.secret.port;
    let gate = builder(&[port]).with_names(web.names()).start().await.unwrap();
    gate.allow_local("t1", &[port, gate.port()]);
    for port in [port, gate.port()] {
        assert_eq!(code(&get(&gate, &format!("http://localhost:{port}/"), OPENED).await), "403");
        assert_eq!(code(&send(&gate, &format!("CONNECT localhost:{port} HTTP/1.1\r\nHost: x\r\n\r\n")).await), "403");
    }
    assert!(web.secret.hits().is_empty());
}

#[tokio::test]
async fn a_socket_of_this_computer_is_for_its_own_page() {
    let socket = server("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\nhello").await;
    let web = Web::start();
    let gate = gate_of(&web).await;
    let secret = web.secret.port;
    gate.allow_local("t1", &[socket.port(), secret]);
    let open = |port: u16, origin: String, more: &str| {
        format!(
            "CONNECT localhost:{port} HTTP/1.1\r\nHost: x\r\n\r\nGET /s HTTP/1.1\r\nHost: localhost:{port}\r\n\
             Upgrade: websocket\r\nOrigin: {origin}\r\n{more}\r\n"
        )
    };
    let own = |port: u16| format!("http://localhost:{port}");
    let answer = send(&gate, &open(socket.port(), own(socket.port()), "")).await;
    assert!(answer.ends_with("\r\n\r\nhello"), "{answer}");
    for (origin, more) in [
        ("http://evil.test".to_string(), ""),
        ("null".into(), ""),
        (own(secret + 1), ""),
        (own(secret), "Origin: http://evil.test\r\n"),
    ] {
        assert!(!send(&gate, &open(secret, origin.clone(), more)).await.contains("secret"), "{origin}");
    }
    let plain =
        format!("CONNECT localhost:{secret} HTTP/1.1\r\nHost: x\r\n\r\nGET / HTTP/1.1\r\nHost: localhost:{secret}\r\n\r\n");
    assert!(!send(&gate, &plain).await.contains("secret"));
    assert!(web.secret.hits().is_empty(), "{:?}", web.secret.hits());
    // A server that knows no sockets: its answer goes nowhere, and no second request follows.
    let twice = open(secret, own(secret), "") + "GET /second HTTP/1.1\r\n\r\n";
    assert!(!send(&gate, &twice).await.contains("secret"));
    assert!(web.secret.hits().iter().all(|hit| !hit.contains("second")));
}

#[tokio::test]
async fn a_port_that_is_taken_away_takes_its_connections_along() {
    // It stays open until the other side goes.
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let socket = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        _ = stream.read(&mut [0; 2048]).await;
        _ = stream.write_all(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\nhello").await;
        _ = stream.read(&mut [0; 1]).await;
    });
    let web = Web::start();
    let gate = gate_of(&web).await;
    gate.allow_local("t1", &[socket, 9]);
    let mut stream = TcpStream::connect(("127.0.0.1", gate.port())).await.unwrap();
    let ask = format!(
        "CONNECT localhost:{socket} HTTP/1.1\r\nHost: x\r\n\r\nGET /s HTTP/1.1\r\nHost: localhost:{socket}\r\n\
         Upgrade: websocket\r\nOrigin: http://localhost:{socket}\r\n\r\n"
    );
    stream.write_all(ask.as_bytes()).await.unwrap();
    let (mut got, mut part) = (Vec::new(), [0; 256]);
    while !got.ends_with(b"hello") {
        let count = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut part)).await.unwrap().unwrap();
        assert!(count > 0, "{}", String::from_utf8_lossy(&got));
        got.extend_from_slice(&part[..count]);
    }
    // Another port of the chat goes: this one stays.
    gate.allow_local("t1", &[socket]);
    assert!(tokio::time::timeout(Duration::from_millis(500), stream.read(&mut part)).await.is_err());
    gate.allow_local("t1", &[]);
    let left = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut part)).await.unwrap();
    assert!(matches!(left, Ok(0) | Err(_)), "{left:?}");
}

#[tokio::test]
async fn a_gate_that_ends_takes_its_connections_along() {
    let web = Web::start();
    let gate = gate_of(&web).await;
    let port = gate.port();
    let mut tunnel = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    tunnel.write_all(b"CONNECT evil.test:443 HTTP/1.1\r\nHost: x\r\n\r\n").await.unwrap();
    let mut part = [0; 256];
    assert!(tunnel.read(&mut part).await.unwrap() > 0);
    // Nobody else takes the port or listens beside the gate.
    #[cfg(windows)]
    {
        let other = tokio::net::TcpSocket::new_v4().unwrap();
        other.set_reuseaddr(true).unwrap();
        assert!(other.bind(SocketAddr::from(([127, 0, 0, 1], port))).is_err());
    }
    let ended = gate.ended();
    drop(gate);
    tokio::time::timeout(Duration::from_secs(5), ended).await.unwrap();
    let left = tokio::time::timeout(Duration::from_secs(5), tunnel.read(&mut part)).await.unwrap();
    assert!(matches!(left, Ok(0) | Err(_)), "{left:?}");
    assert!(TcpStream::connect(("127.0.0.1", port)).await.is_err());
}

#[tokio::test]
async fn the_check_passes_only_when_every_way_came_by() {
    let tunnel = |port: u16| format!("CONNECT unimux-gate.invalid:{port} HTTP/1.1\r\nHost: x\r\n\r\n");
    for (case, wanted) in [
        ("all", true),
        ("no encrypted", false),
        ("no socket", false),
        ("a direct knock", false),
        ("a call", false),
        ("udp", false),
    ] {
        let gate = builder(&[]).with_names(Names::default()).start().await.unwrap();
        let check = gate.check().await.unwrap();
        let url = check.url.clone();
        let page = get(&gate, &url, "").await;
        let probe: u16 = page.split("http://127.0.0.1:").nth(1).and_then(|rest| rest.split('/').next()).unwrap().parse().unwrap();
        assert_eq!(code(&get(&gate, "http://unimux-gate.invalid/", "").await), "403");
        if case != "no encrypted" {
            send(&gate, &tunnel(443)).await;
        }
        if case != "no socket" {
            send(&gate, &tunnel(80)).await;
        }
        assert_eq!(code(&get(&gate, &format!("http://127.0.0.1:{probe}/"), "").await), "403");
        if case == "a direct knock" {
            _ = TcpStream::connect(("127.0.0.1", probe)).await.unwrap();
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        if case == "udp" {
            let socket = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
            socket.send_to(b"x", ("127.0.0.1", probe)).await.unwrap();
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        get(&gate, &format!("{url}/done?candidates={}", u8::from(case == "a call")), "").await;
        assert_eq!(check.passed().await, wanted, "{case}");
        gate.end_check();
        assert_eq!(code(&get(&gate, &url, "").await), "403");
    }
    _ = EVIL;
}
