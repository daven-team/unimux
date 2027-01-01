//! One connection of the browser to the gate, and what is asked over it. Each request stands for itself: the browser may ask for
//! another server over the same connection.

use std::convert::Infallible;
use std::io;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use bytes::Bytes;
use http::header::{CACHE_CONTROL, CONTENT_TYPE, HOST, HeaderName, HeaderValue};
use http::{HeaderMap, Method, Request, Response, StatusCode, Uri};
use http_body_util::combinators::BoxBody;
use http_body_util::{BodyExt, Empty, Full};
use hyper::body::Incoming;
use hyper::service::service_fn;
use hyper_util::rt::{TokioIo, TokioTimer};
use tokio::io::{AsyncReadExt, AsyncWriteExt, copy_bidirectional};
use tokio::net::TcpStream;
use tokio_util::sync::CancellationToken;
use url::Host;

use super::address::is_page_port;
use super::upstream::{No, Stream, direct};
use super::{Shared, Why, check, local};

type Body = BoxBody<Bytes, hyper::Error>;

/// How long a connection may stay without a request, and a head may take.
const HEAD: Duration = Duration::from_secs(60);
const MAX_HEAD: usize = 32 * 1024;

/// Where a request goes.
struct Target {
    host: Host<String>,
    port: u16,
}

impl Target {
    /// `None`: not a request to a proxy, or for something that is not of the web.
    fn of(method: &Method, uri: &Uri) -> Option<Self> {
        let authority = uri.authority()?;
        if authority.as_str().contains('@') {
            return None;
        }
        let port = match (*method == Method::CONNECT, uri.scheme_str()) {
            (true, None) => authority.port_u16()?,
            // A number that is too large is no missing one, though the library says so.
            (false, Some("http")) if authority.as_str() != authority.host() => authority.port_u16()?,
            (false, Some("http")) => 80,
            _ => return None,
        };
        // As the browser reads it: `2130706433` and `0x7f.1` are addresses, and `a.b.` is `a.b`.
        let host = match Host::parse(authority.host()).ok()? {
            Host::Domain(name) => Host::Domain(name.strip_suffix('.').unwrap_or(&name).to_string()),
            address => address,
        };
        Some(Self { host, port })
    }
}

pub async fn connection(shared: Arc<Shared>, stream: TcpStream) {
    let Ok(peer) = stream.peer_addr() else { return };
    if !shared.settings.peers.are_ours(peer, shared.address).await {
        return shared.refuse("", 0, Why::Stranger);
    }
    _ = stream.set_nodelay(true);
    let service = service_fn(move |request| {
        let shared = shared.clone();
        async move { Ok::<_, Infallible>(answer(&shared, request).await) }
    });
    _ = hyper::server::conn::http1::Builder::new()
        .timer(TokioTimer::new())
        .header_read_timeout(HEAD)
        .preserve_header_case(true)
        .serve_connection(TokioIo::new(stream), service)
        .with_upgrades()
        .await;
}

async fn answer(shared: &Arc<Shared>, request: Request<Incoming>) -> Response<Body> {
    if shared.end.is_cancelled() {
        return plain(StatusCode::FORBIDDEN);
    }
    let Some(target) = Target::of(request.method(), request.uri()) else { return plain(StatusCode::BAD_REQUEST) };
    let is_tunnel = request.method() == Method::CONNECT;
    if target.host == Host::Domain(check::HOST.to_string()) {
        return checked(shared, &request, target.port, is_tunnel);
    }
    match pass(shared, request, &target, is_tunnel).await {
        Ok(answer) => answer,
        Err(why) => {
            shared.refuse(&target.host.to_string(), target.port, why);
            let is_forbidden = !matches!(why, Why::Unknown | Why::Unreachable | Why::Proxy);
            plain(if is_forbidden { StatusCode::FORBIDDEN } else { StatusCode::BAD_GATEWAY })
        }
    }
}

async fn pass(shared: &Arc<Shared>, request: Request<Incoming>, target: &Target, is_tunnel: bool) -> Result<Response<Body>, Why> {
    if !is_page_port(target.port) {
        return Err(Why::Port);
    }
    if local::is_of_service_worker(request.headers()) {
        return Err(Why::Foreign);
    }
    let places = local::places(&target.host, target.port);
    let ends = match &places {
        Some(_) => Some(shared.open_here(target.port).ok_or(Why::Private)?),
        None => None,
    };
    if let (Some(places), Some(ends), true) = (&places, &ends, is_tunnel) {
        return Ok(socket_here(shared, request, places.clone(), target, ends.clone()));
    }
    let server = match &places {
        Some(_) if !local::may_ask(request.method(), request.headers()) => return Err(Why::Foreign),
        Some(places) => direct(places).await,
        None => shared.settings.upstream.connect(&target.host, target.port, is_tunnel).await,
    };
    let server = server.map_err(|no| match no {
        No::Private => Why::Private,
        No::Unknown => Why::Unknown,
        No::Proxy => Why::Proxy,
        No::Unreachable => Why::Unreachable,
    })?;
    if is_tunnel {
        Ok(tunnel(shared, request, server))
    } else {
        forward(shared, request, target, server, ends.unwrap_or_default()).await
    }
}

/// Everything after this goes to the server as it is.
fn tunnel(shared: &Arc<Shared>, request: Request<Incoming>, mut server: Box<dyn Stream>) -> Response<Body> {
    shared.spawn(async move {
        if let Ok(client) = hyper::upgrade::on(request).await {
            _ = copy_bidirectional(&mut TokioIo::new(client), &mut server).await;
        }
    });
    plain(StatusCode::OK)
}

/// A tunnel to a page of this computer: only for the WebSocket of that very page, so its first request is read here.
fn socket_here(
    shared: &Arc<Shared>,
    request: Request<Incoming>,
    places: Vec<SocketAddr>,
    target: &Target,
    ends: CancellationToken,
) -> Response<Body> {
    let (host, port, told) = (target.host.clone(), target.port, shared.clone());
    let work = async move {
        let Ok(client) = hyper::upgrade::on(request).await else { return };
        let mut client = TokioIo::new(client);
        let Ok((head, rest)) = read_head(&mut client).await else { return told.refuse(&host.to_string(), port, Why::Foreign) };
        if !local::may_open_socket(&head, &host, port) || !rest.is_empty() {
            return told.refuse(&host.to_string(), port, Why::Foreign);
        }
        let Ok(mut server) = direct(&places).await else { return };
        _ = async {
            server.write_all(&head).await?;
            let (answer, rest) = read_head(&mut server).await?;
            // Anything but a WebSocket would leave the tunnel open for a second request.
            if !answer.starts_with(b"HTTP/1.1 101 ") {
                return Ok(());
            }
            client.write_all(&answer).await?;
            client.write_all(&rest).await?;
            copy_bidirectional(&mut client, &mut server).await.map(|_| ())
        }
        .await as io::Result<()>;
    };
    shared.spawn(async move { _ = ends.run_until_cancelled(work).await });
    plain(StatusCode::OK)
}

/// The head of a request or an answer with the empty line after it, and what came behind it.
async fn read_head(stream: &mut (impl AsyncReadExt + Unpin)) -> io::Result<(Vec<u8>, Vec<u8>)> {
    let read = async {
        let (mut head, mut part) = (Vec::new(), [0; 4096]);
        loop {
            let count = stream.read(&mut part).await?;
            if count == 0 || head.len() + count > MAX_HEAD {
                return Err(io::ErrorKind::InvalidData.into());
            }
            // The end may lie in two parts.
            let from = head.len().saturating_sub(3);
            head.extend_from_slice(&part[..count]);
            if let Some(end) = head[from..].windows(4).position(|four| four == b"\r\n\r\n") {
                let rest = head.split_off(from + end + 4);
                return Ok((head, rest));
            }
        }
    };
    tokio::time::timeout(HEAD, read).await.unwrap_or_else(|_| Err(io::ErrorKind::TimedOut.into()))
}

/// A page that is not encrypted: the request goes out as a browser without a proxy would send it. With `ends` it is cut.
async fn forward(
    shared: &Arc<Shared>,
    request: Request<Incoming>,
    target: &Target,
    server: Box<dyn Stream>,
    ends: CancellationToken,
) -> Result<Response<Body>, Why> {
    let (mut sender, connection) = hyper::client::conn::http1::Builder::new()
        .preserve_header_case(true)
        .handshake(TokioIo::new(server))
        .await
        .map_err(|_| Why::Unreachable)?;
    shared.spawn(async move { _ = ends.run_until_cancelled(connection).await });
    let (mut parts, body) = request.into_parts();
    let path = parts.uri.path_and_query().map_or("/", |path| path.as_str());
    parts.uri = path.parse().map_err(|_| Why::Unreachable)?;
    without_proxy_words(&mut parts.headers);
    let address = if target.port == 80 { target.host.to_string() } else { format!("{}:{}", target.host, target.port) };
    parts.headers.insert(HOST, HeaderValue::from_str(&address).map_err(|_| Why::Unreachable)?);
    parts.version = http::Version::HTTP_11;
    parts.extensions.clear();
    let answer = sender.send_request(Request::from_parts(parts, body)).await.map_err(|_| Why::Unreachable)?;
    let (mut parts, body) = answer.into_parts();
    // The browser would take it as a word of its proxy: a "password, please" of a page is answered with the user's name and
    // password of Windows, and a changed protocol is a way past the checks of the next request.
    if matches!(parts.status, StatusCode::PROXY_AUTHENTICATION_REQUIRED | StatusCode::SWITCHING_PROTOCOLS) {
        return Err(Why::Unreachable);
    }
    without_proxy_words(&mut parts.headers);
    parts.extensions.clear();
    Ok(Response::from_parts(parts, body.boxed()))
}

/// Takes away what is said between two neighbours on the way, and not between the browser and the server.
fn without_proxy_words(headers: &mut HeaderMap) {
    let named: Vec<HeaderName> = headers
        .get_all("connection")
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .filter_map(|name| name.trim().parse().ok())
        .collect();
    let all: Vec<HeaderName> = headers.keys().filter(|name| name.as_str().starts_with("proxy-")).cloned().collect();
    for name in named.iter().chain(&all) {
        headers.remove(name);
    }
    for name in ["connection", "keep-alive", "te", "trailer", "transfer-encoding", "upgrade"] {
        headers.remove(name);
    }
}

fn checked(shared: &Shared, request: &Request<Incoming>, port: u16, is_tunnel: bool) -> Response<Body> {
    let Some(running) = shared.check.lock().clone() else { return plain(StatusCode::FORBIDDEN) };
    if is_tunnel {
        running.tunnel(port);
        return plain(StatusCode::FORBIDDEN);
    }
    match running.request(request.uri().path_and_query().map_or("/", |path| path.as_str())) {
        check::Answer::Page(page) => {
            let mut answer = Response::new(Full::new(Bytes::from(page)).map_err(|never| match never {}).boxed());
            let headers = answer.headers_mut();
            headers.insert(CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
            headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
            answer
        }
        check::Answer::Nothing => plain(StatusCode::FORBIDDEN),
    }
}

fn plain(status: StatusCode) -> Response<Body> {
    let mut answer = Response::new(Empty::new().map_err(|never| match never {}).boxed());
    *answer.status_mut() = status;
    if status != StatusCode::OK {
        answer.headers_mut().insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    answer
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_target_is_read_as_the_browser_reads_it() {
        let of = |method: Method, uri: &str| {
            Target::of(&method, &uri.parse().unwrap()).map(|target| format!("{} {}", target.host, target.port))
        };
        for (method, uri, target) in [
            (Method::GET, "http://example.com/a", Some("example.com 80")),
            (Method::GET, "http://EXAMPLE.com.:8080/a", Some("example.com 8080")),
            (Method::GET, "http://2130706433:3000/", Some("127.0.0.1 3000")),
            (Method::GET, "http://0x7f.1/", Some("127.0.0.1 80")),
            (Method::GET, "http://[::1]:3000/", Some("[::1] 3000")),
            (Method::CONNECT, "example.com:443", Some("example.com 443")),
            (Method::CONNECT, "[::ffff:7f00:1]:443", Some("[::ffff:7f00:1] 443")),
            // Another program or a page that takes the port for a server.
            (Method::GET, "/", None),
            (Method::OPTIONS, "*", None),
            (Method::GET, "https://example.com/", None),
            (Method::GET, "ftp://example.com/", None),
            (Method::GET, "http://user@example.com/", None),
            (Method::GET, "http://example.com:99999/", None),
            (Method::CONNECT, "example.com", None),
        ] {
            assert_eq!(of(method.clone(), uri).as_deref(), target, "{method} {uri}");
        }
    }

    #[test]
    fn words_between_neighbours_stay_here() {
        let mut headers = HeaderMap::new();
        for (name, value) in [
            ("connection", "x-own, keep-alive"),
            ("x-own", "1"),
            ("proxy-connection", "keep-alive"),
            ("proxy-authenticate", "NTLM"),
            ("upgrade", "h2c"),
            ("cookie", "a=b"),
        ] {
            headers.append(HeaderName::from_static(name), HeaderValue::from_static(value));
        }
        without_proxy_words(&mut headers);
        assert_eq!(headers.keys().map(HeaderName::as_str).collect::<Vec<_>>(), ["cookie"]);
    }
}
