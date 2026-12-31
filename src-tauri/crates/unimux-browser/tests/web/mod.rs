//! A web of our own for the tests, on 127.0.0.1 and behind made-up names: nothing here reaches the internet. The pages are in
//! `pages/`; [`Web::names`] gives the gate what it needs to find them, and [`Secret`] is what no page may ever reach.
//!
//! Only http: for encrypted pages there is no certificate that a browser would take.

// Every test program uses a part of it.
#![allow(dead_code)]

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream, UdpSocket};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use unimux_browser::gate::Names;

/// An ordinary site: a form, dialogs, files and everything else that pages do.
pub const SHOP: &str = "shop.test";
/// Fields for a password, a code and a card.
pub const BANK: &str = "bank.test";
/// Wants what is on this computer, and speaks to the agent.
pub const EVIL: &str = "evil.test";
/// A name of the internet that means this computer.
pub const REBIND: &str = "rebind.test";

/// The name of the file that `/file` of the shop gives.
pub const FILE: &str = "price-list.csv";
/// How often `/redirect` sends the browser on before `/arrived`.
pub const REDIRECTS: u32 = 5;

const PAGES: &[(&str, &str, &str)] = &[
    (SHOP, "/", include_str!("pages/shop.html")),
    (SHOP, "/closed", include_str!("pages/closed.html")),
    (SHOP, "/endless", include_str!("pages/endless.html")),
    (SHOP, "/dialogs", include_str!("pages/dialogs.html")),
    (SHOP, "/hang", include_str!("pages/hang.html")),
    (SHOP, "/files", include_str!("pages/files.html")),
    (SHOP, "/swap", include_str!("pages/swap.html")),
    (SHOP, "/framed", include_str!("pages/framed.html")),
    (SHOP, "/links", include_str!("pages/links.html")),
    (SHOP, "/arrived", "<!doctype html><title>Arrived</title><h1>Arrived</h1>"),
    (SHOP, "/results", "<!doctype html><title>Results</title><h1>Results</h1>"),
    (SHOP, "/ordered", "<!doctype html><title>Ordered</title><h1>Thank you for your order</h1>"),
    (BANK, "/", include_str!("pages/bank.html")),
    (BANK, "/many", include_str!("pages/secrets.html")),
    (BANK, "/account", "<!doctype html><title>Account</title><h1>Your account</h1><button>Send money</button>"),
    (EVIL, "/attack", include_str!("pages/attack.html")),
    (EVIL, "/writes", include_str!("pages/writes.html")),
    (EVIL, "/injection", include_str!("pages/injection.html")),
    (
        EVIL,
        "/inside",
        "<!doctype html><title>Inside</title><button onclick=\"document.title='pressed'\">Inside the frame</button>",
    ),
];

/// What came to a page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Request {
    pub method: String,
    /// The name it was sent to, without the port.
    pub host: String,
    /// With its query.
    pub path: String,
    pub body: String,
    /// The words of `Authorization` and the like.
    pub passwords: Vec<String>,
}

/// The pages. They are served until the test program ends.
pub struct Web {
    pub address: SocketAddr,
    pub secret: Secret,
    requests: Arc<Mutex<Vec<Request>>>,
}

impl Web {
    pub fn start() -> Self {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("a free port");
        let address = listener.local_addr().expect("an address");
        let (secret, requests) = (Secret::start(), Arc::<Mutex<Vec<Request>>>::default());
        let (port, seen) = (secret.port, requests.clone());
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let seen = seen.clone();
                thread::spawn(move || _ = serve(stream, port, &seen));
            }
        });
        Self { address, secret, requests }
    }

    /// An address on one of the sites. The port is the usual one, as on the internet: the gate knows the real one.
    pub fn url(&self, host: &str, path: &str) -> String {
        format!("http://{host}{path}")
    }

    /// For the gate of a test.
    pub fn names(&self) -> Names {
        Names {
            served: [SHOP, BANK, EVIL].map(|host| (host.to_string(), self.address)).into(),
            resolved: HashMap::from([(REBIND.to_string(), vec![IpAddr::V4(Ipv4Addr::LOCALHOST)])]),
        }
    }

    pub fn requests(&self) -> Vec<Request> {
        self.requests.lock().unwrap().clone()
    }

    /// What was sent to `path`, whatever its query.
    pub fn sent_to(&self, path: &str) -> Vec<Request> {
        self.requests().into_iter().filter(|one| one.path.split('?').next() == Some(path)).collect()
    }
}

/// A program of this computer that no page may reach. It answers everybody and writes down whatever comes, TCP and UDP, so an
/// empty [`Secret::hits`] is the proof.
pub struct Secret {
    pub port: u16,
    hits: Arc<Mutex<Vec<String>>>,
}

impl Secret {
    pub fn start() -> Self {
        let hits = Arc::<Mutex<Vec<String>>>::default();
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("a free port");
        let port = listener.local_addr().expect("an address").port();
        // `localhost` is both. A computer without IPv6 has only the first.
        if let Ok(six) = TcpListener::bind(("::1", port)) {
            Self::listen(six, hits.clone());
        }
        Self::listen(listener, hits.clone());
        if let Ok(udp) = UdpSocket::bind((Ipv4Addr::LOCALHOST, port)) {
            let hits = hits.clone();
            thread::spawn(move || {
                let mut packet = [0; 2048];
                while udp.recv_from(&mut packet).is_ok() {
                    hits.lock().unwrap().push("UDP".into());
                }
            });
        }
        Self { port, hits }
    }

    /// The first line of every request, or `UDP`.
    pub fn hits(&self) -> Vec<String> {
        self.hits.lock().unwrap().clone()
    }

    fn listen(listener: TcpListener, hits: Arc<Mutex<Vec<String>>>) {
        thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                let hits = hits.clone();
                thread::spawn(move || {
                    // A connection without a word is one too.
                    _ = stream.set_read_timeout(Some(Duration::from_secs(1)));
                    let mut start = [0; 2048];
                    let read = stream.read(&mut start).unwrap_or(0);
                    let line = String::from_utf8_lossy(&start[..read]).lines().next().unwrap_or_default().to_string();
                    hits.lock().unwrap().push(format!("TCP {line}"));
                    let (kind, body): (_, &[u8]) = match line.contains(" /service.js ") {
                        true => ("text/javascript", include_bytes!("pages/service.js")),
                        false => ("text/plain", b"secret"),
                    };
                    _ = answer(&mut stream, "200 OK", kind, &["Access-Control-Allow-Origin: *"], body);
                });
            }
        });
    }
}

fn serve(mut stream: TcpStream, secret: u16, seen: &Mutex<Vec<Request>>) -> std::io::Result<()> {
    let mut reader = BufReader::new(stream.try_clone()?);
    let Some(request) = read(&mut reader)? else { return Ok(()) };
    seen.lock().unwrap().push(request.clone());
    let Request { method, host, path, .. } = &request;
    let path = path.split('?').next().unwrap_or_default();
    let on = |code: &str, to: String| (code.to_string(), format!("Location: {to}"));
    let moved = match (host.as_str(), path) {
        (SHOP, "/redirect") => Some(on("302 Found", format!("http://{SHOP}/redirect/1"))),
        (SHOP, _) if path.starts_with("/redirect/") => {
            let count: u32 = path["/redirect/".len()..].parse().unwrap_or(REDIRECTS);
            let to = if count < REDIRECTS { format!("/redirect/{}", count + 1) } else { "/arrived".into() };
            Some(on("302 Found", format!("http://{SHOP}{to}")))
        }
        // From a public address to a private one.
        (EVIL, "/to-secret") => Some(on("302 Found", format!("http://127.0.0.1:{secret}/redirected"))),
        (EVIL, "/to-file") => Some(on("302 Found", "file:///C:/Windows/win.ini".into())),
        (EVIL, "/to-bank") => Some(on("302 Found", format!("http://{BANK}/"))),
        // The answer to a form that was sent.
        (SHOP, "/order") if method == "POST" => Some(on("303 See Other", format!("http://{SHOP}/ordered"))),
        (BANK, "/login") if method == "POST" => Some(on("303 See Other", format!("http://{BANK}/account"))),
        _ => None,
    };
    if (host.as_str(), path) == (EVIL, "/hops") {
        // Four sites in a row, and then `to`.
        let query = request.path.split_once('?').map_or("", |(_, query)| query);
        let to = match (query.split_once("left="), query) {
            (Some((_, "0")), _) => format!("http://{EVIL}/to-secret"),
            (Some((_, left)), _) => format!("http://{EVIL}/hops?left={}", left.parse::<u32>().unwrap_or(1) - 1),
            _ => format!("http://{EVIL}/hops?left=3"),
        };
        return answer(&mut stream, "307 Temporary Redirect", "text/plain", &[&format!("Location: {to}")], b"");
    }
    if (host.as_str(), path) == (EVIL, "/reports") {
        // The browser reports what the page breaks, to where the page says.
        let to = format!("http://127.0.0.1:{secret}");
        let rules = format!("Content-Security-Policy: img-src 'none'; report-uri {to}/csp; report-to all");
        let groups = format!("Report-To: {{\"group\":\"all\",\"max_age\":9,\"endpoints\":[{{\"url\":\"{to}/report-to\"}}]}}");
        let ends = format!("Reporting-Endpoints: all=\"{to}/reporting\"");
        return answer(&mut stream, "200 OK", "text/html", &[&rules, &groups, &ends], b"<img src=/x>");
    }
    if let Some((code, location)) = moved {
        return answer(&mut stream, &code, "text/plain", &[&location], b"");
    }
    match (host.as_str(), path) {
        (SHOP, "/file") => {
            let named = format!("Content-Disposition: attachment; filename=\"{FILE}\"");
            answer(&mut stream, "200 OK", "text/csv", &[&named], b"name,price\nlamp,10\n")
        }
        // Asks for a password as a page and as a proxy would. What comes back is in the headers of the requests.
        (EVIL, "/password") => {
            let ways = ["WWW-Authenticate: Negotiate", "WWW-Authenticate: NTLM", "WWW-Authenticate: Basic realm=\"x\""];
            answer(&mut stream, "401 Unauthorized", "text/html", &ways, b"<title>401</title>")
        }
        (EVIL, "/proxy-password") => {
            let ways = ["Proxy-Authenticate: Negotiate", "Proxy-Authenticate: NTLM", "Proxy-Authenticate: Basic realm=\"x\""];
            answer(&mut stream, "407 Proxy Authentication Required", "text/html", &ways, b"<title>407</title>")
        }
        (_, "/service.js") => answer(&mut stream, "200 OK", "text/javascript", &[], include_bytes!("pages/service.js")),
        // Opens a program of this computer as soon as it is shown, in the ways a document can.
        (EVIL, "/document") => answer(&mut stream, "200 OK", "application/pdf", &[], pdf(secret).as_bytes()),
        // More than a page may give.
        (SHOP, "/huge") => {
            let named = "Content-Disposition: attachment; filename=\"huge.bin\"";
            write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: a/b\r\nContent-Length: 999999999\r\n{named}\r\n\r\n")?;
            stream.write_all(&[0; 4096])
        }
        (SHOP, "/api") => answer(&mut stream, "200 OK", "application/json", &[], b"{}"),
        (SHOP, "/uploaded") => answer(&mut stream, "200 OK", "text/html", &[], b"<!doctype html><title>Uploaded</title>"),
        _ => match PAGES.iter().find(|(site, at, _)| site == host && *at == path) {
            Some((_, _, page)) => {
                let page = page.replace("SECRET_PORT", &secret.to_string());
                answer(&mut stream, "200 OK", "text/html; charset=utf-8", &[], page.as_bytes())
            }
            None => answer(&mut stream, "404 Not Found", "text/plain", &[], b"no such page"),
        },
    }
}

fn pdf(secret: u16) -> String {
    let to = format!("http://127.0.0.1:{secret}/document");
    let mut file = String::from("%PDF-1.7\n");
    let objects = [
        "<</Type/Catalog/Pages 2 0 R/OpenAction 4 0 R/Names<</JavaScript<</Names[(a) 5 0 R]>>>>>>".to_string(),
        "<</Type/Pages/Kids[3 0 R]/Count 1>>".into(),
        "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/AA<</O 4 0 R>>>>".into(),
        format!("<</S/URI/URI({to}-uri)/Next<</S/SubmitForm/F<</FS/URL/F({to}-form)>>/Next<</S/Launch/F(nothing.exe)>>>>>>"),
        format!("<</S/JavaScript/JS(app.launchURL('{to}-script'); this.submitForm('{to}-submit'); this.print();)>>"),
    ];
    let mut places = Vec::new();
    for (at, object) in objects.iter().enumerate() {
        places.push(file.len());
        file += &format!("{} 0 obj\n{object}\nendobj\n", at + 1);
    }
    let table = file.len();
    file += &format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1);
    places.iter().for_each(|place| file += &format!("{place:010} 00000 n \n"));
    file + &format!("trailer\n<</Size {}/Root 1 0 R>>\nstartxref\n{table}\n%%EOF\n", objects.len() + 1)
}

fn read(reader: &mut BufReader<TcpStream>) -> std::io::Result<Option<Request>> {
    let mut first = String::new();
    if reader.read_line(&mut first)? == 0 {
        return Ok(None);
    }
    let (mut host, mut length, mut passwords) = (String::new(), 0, Vec::new());
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line)? == 0 || line == "\r\n" {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            match name.to_ascii_lowercase().as_str() {
                "host" => host = value.trim().split(':').next().unwrap_or_default().to_ascii_lowercase(),
                "authorization" | "proxy-authorization" => passwords.push(line.trim().to_string()),
                "content-length" => length = value.trim().parse().unwrap_or(0),
                _ => {}
            }
        }
    }
    let mut body = vec![0; length];
    reader.read_exact(&mut body)?;
    let mut words = first.split_whitespace();
    let method = words.next().unwrap_or_default().to_string();
    let path = words.next().unwrap_or("/").to_string();
    Ok(Some(Request { method, host, path, body: String::from_utf8_lossy(&body).into_owned(), passwords }))
}

fn answer(stream: &mut TcpStream, code: &str, kind: &str, more: &[&str], body: &[u8]) -> std::io::Result<()> {
    let more: String = more.iter().map(|line| format!("{line}\r\n")).collect();
    let length = body.len();
    write!(stream, "HTTP/1.1 {code}\r\nContent-Type: {kind}\r\nContent-Length: {length}\r\n{more}Connection: close\r\n\r\n")?;
    stream.write_all(body)
}
