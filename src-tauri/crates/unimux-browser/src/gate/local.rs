//! Pages of this computer that the user allowed: `http://localhost:<port>` and `http://127.0.0.1:<port>`, and only for the page
//! itself. The browser says who asks (`Sec-Fetch-Site`, and `Origin` for a WebSocket); no script can change these headers.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};

use http::{HeaderMap, Method};
use tokio_util::sync::CancellationToken;
use url::Host;

/// The ports every chat may use.
#[derive(Debug, Default)]
pub struct Allowed {
    chats: HashMap<String, Vec<u16>>,
    /// What goes on at a port, as long as nobody loses it.
    open: HashMap<u16, CancellationToken>,
}

impl Allowed {
    /// Instead of what the chat had. A port that it loses is cut, also when another chat has it too: nobody knows here whose a
    /// connection is, and a page that stays opens a new one.
    pub fn set(&mut self, thread: &str, ports: &[u16]) {
        let had = if ports.is_empty() { self.chats.remove(thread) } else { self.chats.insert(thread.into(), ports.to_vec()) };
        for port in had.unwrap_or_default().iter().filter(|port| !ports.contains(port)) {
            if let Some(open) = self.open.remove(port) {
                open.cancel();
            }
        }
    }

    /// `None`: no chat has the port. Else what goes through ends with this.
    pub fn open(&mut self, port: u16) -> Option<CancellationToken> {
        let has = self.chats.values().flatten().any(|one| *one == port);
        has.then(|| self.open.entry(port).or_default().clone())
    }
}

/// Where a local page is; `None`: it is none, by its name. Every other way to write this computer is refused with the private
/// addresses.
pub fn places(host: &Host<String>, port: u16) -> Option<Vec<SocketAddr>> {
    let (four, six) = (IpAddr::V4(Ipv4Addr::LOCALHOST), IpAddr::V6(Ipv6Addr::LOCALHOST));
    let addresses: &[IpAddr] = match host {
        // Servers for developers often listen on one of the two only.
        Host::Domain(name) if name == "localhost" => &[four, six],
        Host::Ipv4(Ipv4Addr::LOCALHOST) => &[four],
        _ => return None,
    };
    Some(addresses.iter().map(|address| SocketAddr::new(*address, port)).collect())
}

/// Whether this fetches a service worker. It would outlive its page and the chat that has it, and the browser asks for it again
/// whenever it likes, for no tab: no page gets one.
pub fn is_of_service_worker(headers: &HeaderMap) -> bool {
    headers.contains_key("service-worker") || headers.get_all("sec-fetch-dest").iter().any(|dest| dest == "serviceworker")
}

/// Whether the page itself asks, or nobody but the user and the agent.
pub fn may_ask(method: &Method, headers: &HeaderMap) -> bool {
    let one = |name: &str| {
        let mut all = headers.get_all(name).iter();
        all.next().filter(|_| all.next().is_none()).and_then(|value| value.to_str().ok())
    };
    match one("sec-fetch-site") {
        Some("same-origin") => true,
        // An address that was opened, not one that a page asked for.
        Some("none") => {
            matches!(*method, Method::GET | Method::HEAD)
                && one("sec-fetch-mode") == Some("navigate")
                && one("sec-fetch-dest") == Some("document")
        }
        _ => false,
    }
}

/// Whether this is the beginning of a WebSocket that the page of the same address opens. `head` is the whole head of the first
/// request in a tunnel to `host:port`.
pub fn may_open_socket(head: &[u8], host: &Host<String>, port: u16) -> bool {
    let Some(text) = std::str::from_utf8(head).ok().and_then(|text| text.strip_suffix("\r\n\r\n")) else { return false };
    let mut lines = text.split("\r\n");
    let mut first = lines.next().unwrap_or_default().split(' ');
    if (first.next(), first.next().is_some_and(|path| path.starts_with('/')), first.next(), first.next())
        != (Some("GET"), true, Some("HTTP/1.1"), None)
    {
        return false;
    }
    let (mut origins, mut hosts, mut upgrades) = (Vec::new(), Vec::new(), Vec::new());
    for line in lines {
        let Some((name, value)) = line.split_once(':') else { return false };
        // A line that goes on, a space before the colon or a bare line end: some servers read them in another way than we do.
        if name.is_empty() || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') || value.contains(['\r', '\n']) {
            return false;
        }
        match name.to_ascii_lowercase().as_str() {
            "origin" => origins.push(value.trim()),
            "host" => hosts.push(value.trim()),
            "upgrade" => upgrades.push(value.trim().to_ascii_lowercase()),
            "content-length" | "transfer-encoding" => return false,
            _ => {}
        }
    }
    let address = if port == 80 { host.to_string() } else { format!("{host}:{port}") };
    origins == [format!("http://{address}")] && hosts == [address] && upgrades == ["websocket"]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(lines: &[(&'static str, &'static str)]) -> HeaderMap {
        let mut headers = HeaderMap::new();
        for (name, value) in lines {
            headers.append(*name, value.parse().unwrap());
        }
        headers
    }

    #[test]
    fn only_two_ways_to_write_it_are_local() {
        let at = |host: &str| places(&Host::parse(host).unwrap(), 3000).map(|places| places.len());
        assert_eq!((at("localhost"), at("127.0.0.1"), at("2130706433")), (Some(2), Some(1), Some(1)));
        for other in ["[::1]", "127.0.0.2", "a.localhost", "0.0.0.0", "[::ffff:127.0.0.1]", "192.168.0.1", "example.com"] {
            assert_eq!(at(other), None, "{other}");
        }
    }

    #[test]
    fn only_the_page_itself_asks() {
        let opened = [("sec-fetch-site", "none"), ("sec-fetch-mode", "navigate"), ("sec-fetch-dest", "document")];
        let own = [("sec-fetch-site", "same-origin"), ("sec-fetch-mode", "cors"), ("sec-fetch-dest", "empty")];
        assert!(may_ask(&Method::GET, &headers(&opened)));
        assert!(may_ask(&Method::POST, &headers(&own)));
        assert!(!may_ask(&Method::POST, &headers(&opened)));
        assert!(!is_of_service_worker(&headers(&own)));
        assert!(is_of_service_worker(&headers(&[own[0], own[1], ("sec-fetch-dest", "serviceworker")])));
        assert!(is_of_service_worker(&headers(&[own[0], own[1], own[2], ("service-worker", "script")])));
        for bad in [
            &[][..],
            &[("sec-fetch-site", "cross-site"), opened[1], opened[2]],
            &[("sec-fetch-site", "same-site"), own[1], own[2]],
            &[opened[0], own[1], own[2]],
            &[opened[0], opened[1], ("sec-fetch-dest", "iframe")],
            &[opened[0]],
            // Two answers are no answer.
            &[own[0], ("sec-fetch-site", "cross-site")],
            &[own[0], own[0]],
        ] {
            assert!(!may_ask(&Method::GET, &headers(bad)), "{bad:?}");
        }
    }

    #[test]
    fn a_socket_is_opened_by_its_own_page() {
        let host = Host::parse("localhost").unwrap();
        let head = |origin: &str, more: &str| {
            format!("GET /hmr HTTP/1.1\r\nHost: localhost:3000\r\nUpgrade: websocket\r\n{origin}{more}\r\n").into_bytes()
        };
        let own = "Origin: http://localhost:3000\r\n";
        assert!(may_open_socket(&head(own, "Sec-WebSocket-Version: 13\r\n"), &host, 3000));
        for (origin, more) in [
            ("", ""),
            ("Origin: http://evil.test\r\n", ""),
            ("Origin: https://localhost:3000\r\n", ""),
            ("Origin: http://localhost:3001\r\n", ""),
            ("Origin: http://127.0.0.1:3000\r\n", ""),
            ("Origin: null\r\n", ""),
            (own, "Origin: http://evil.test\r\n"),
            (own, "Content-Length: 5\r\n"),
            (own, "Transfer-Encoding: chunked\r\n"),
            (own, " folded\r\n"),
            (own, "Host: other\r\n"),
            (own, "X : y\r\n"),
            (own, "X: a\nOrigin: b\r\n"),
        ] {
            assert!(!may_open_socket(&head(origin, more), &host, 3000), "{origin}{more}");
        }
        assert!(!may_open_socket(&head(own, ""), &host, 3001), "another port than the tunnel's");
        assert!(!may_open_socket(
            b"POST / HTTP/1.1\r\nHost: localhost:3000\r\nOrigin: http://localhost:3000\r\nUpgrade: websocket\r\n\r\n",
            &host,
            3000
        ));
        // What an encrypted page begins with.
        assert!(!may_open_socket(b"\x16\x03\x01\x02\x00\x01", &host, 3000));
        let usual = b"GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: WebSocket\r\nOrigin: http://127.0.0.1\r\n\r\n";
        assert!(may_open_socket(usual, &Host::parse("127.0.0.1").unwrap(), 80));
    }

    #[test]
    fn a_port_is_allowed_as_long_as_one_chat_has_it() {
        let mut allowed = Allowed::default();
        allowed.set("a", &[3000, 5173]);
        allowed.set("b", &[3000]);
        let (both, one) = (allowed.open(3000).unwrap(), allowed.open(5173).unwrap());
        allowed.set("a", &[5173, 3000]);
        assert!(!both.is_cancelled() && !one.is_cancelled());
        // What was open ends, though the other chat still has the port.
        allowed.set("a", &[5173]);
        assert!(both.is_cancelled() && !one.is_cancelled());
        let again = allowed.open(3000).unwrap();
        allowed.set("a", &[]);
        assert!(one.is_cancelled() && !again.is_cancelled() && allowed.open(5173).is_none());
        allowed.set("b", &[]);
        assert!(again.is_cancelled() && allowed.open(3000).is_none());
    }
}
