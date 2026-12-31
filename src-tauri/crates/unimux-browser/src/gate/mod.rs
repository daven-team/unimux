//! The gate: a small proxy on 127.0.0.1, the only way out of the pages. It looks every name up itself and connects to the address
//! it checked, never to one of this computer or of the network at home.
//!
//! [`address`] says what the internet is, [`local`] when a page of this computer may be opened after all, [`upstream`] gets
//! there, [`serve`] speaks with the browser, and [`check`] proves that the browser really comes by here. Whatever goes wrong,
//! nothing gets through: a gate that ended closes every connection, and the engine then closes the pages.

mod address;
mod check;
mod local;
mod serve;
mod upstream;

use std::collections::{HashMap, VecDeque};
use std::io;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures::future::BoxFuture;
use parking_lot::Mutex;
use tokio::net::{TcpListener, TcpSocket};
use tokio_util::sync::{CancellationToken, DropGuard};
use unimux_net::HttpClient;
use unimux_net::proxy::{ProxyResolver, SystemProxy};
use url::Url;

pub use address::{Net, is_near, is_page_port, is_public};
pub use check::Check;
pub use upstream::{Found, Lookup};

/// The ports of unimux itself: the tools of the agents, hooks, tunnels, previews, the gate, the ones for developers. No page gets
/// to them, whatever the user allowed. Asked at every request, so also those that were opened a moment ago are among them. Whoever
/// cannot find them out says all there are: then no page of this computer opens.
pub trait LocalPorts: Send + Sync {
    fn all(&self) -> Vec<u16>;
}

/// Who may use the gate: only the processes of its browser.
pub trait Peers: Send + Sync {
    /// Whether the connection from `peer` to `gate`, both on this computer, comes from one of them. Unknown is no.
    fn are_ours(&self, peer: SocketAddr, gate: SocketAddr) -> BoxFuture<'static, bool>;
}

/// The names of a test: nobody else is asked about them. Never in a release build.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Names {
    /// A site of the fake web. It counts as one on the internet, on every port.
    pub served: HashMap<String, SocketAddr>,
    /// What a name server would say. These addresses are checked like any other.
    pub resolved: HashMap<String, Vec<IpAddr>>,
}

#[cfg(any(test, feature = "testing"))]
impl Names {
    /// `MC_BROWSER_NAMES`: `shop.test=127.0.0.1:5000,rebind.test=127.0.0.1`, with a port for a site that is served.
    pub fn parse(text: &str) -> Option<Self> {
        let mut names = Self::default();
        for entry in text.split(',').filter(|entry| !entry.is_empty()) {
            let (name, at) = entry.split_once('=')?;
            if let Ok(at) = at.parse() {
                names.served.insert(name.into(), at);
            } else {
                names.resolved.entry(name.into()).or_default().push(at.parse().ok()?);
            }
        }
        Some(names)
    }
}

/// Every other name is unknown.
#[cfg(any(test, feature = "testing"))]
impl Lookup for Names {
    fn find(&self, name: &str) -> io::Result<Found> {
        match (self.served.get(name), self.resolved.get(name)) {
            (Some(at), _) => Ok(Found::Served(*at)),
            (None, Some(addresses)) => Ok(Found::Addresses(addresses.clone())),
            (None, None) => Err(io::ErrorKind::NotFound.into()),
        }
    }
}

/// Why something did not go through.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Why {
    /// This computer or the network at home.
    Private,
    /// A page of this computer that the user allowed, asked for by another page.
    Foreign,
    /// A port that is not for pages.
    Port,
    /// Another program than the browser.
    Stranger,
    /// Nobody knows the name.
    Unknown,
    /// The proxy of the system wants a password, or refused.
    Proxy,
    Unreachable,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refusal {
    pub host: String,
    pub port: u16,
    pub why: Why,
}

/// So many are remembered, and for so long they explain why a page did not open.
const REMEMBERED: usize = 256;
const EXPLAINS: Duration = Duration::from_secs(30);

struct Settings {
    peers: Arc<dyn Peers>,
    ports: Arc<dyn LocalPorts>,
    upstream: upstream::Upstream,
}

struct Shared {
    settings: Settings,
    address: SocketAddr,
    allowed: Mutex<local::Allowed>,
    check: Mutex<Option<Arc<check::Running>>>,
    refused: Mutex<VecDeque<(Instant, Refusal)>>,
    end: CancellationToken,
}

impl Shared {
    /// `None`: no page may ask there. Else what goes through ends with this.
    fn open_here(&self, port: u16) -> Option<CancellationToken> {
        let is_ours = port == self.address.port() || self.settings.ports.all().contains(&port);
        if is_ours { None } else { self.allowed.lock().open(port) }
    }

    fn refuse(&self, host: &str, port: u16, why: Why) {
        let mut refused = self.refused.lock();
        if refused.len() == REMEMBERED {
            refused.pop_front();
        }
        refused.push_back((Instant::now(), Refusal { host: host.into(), port, why }));
    }

    /// It ends with the gate at the latest.
    fn spawn(&self, work: impl Future<Output = ()> + Send + 'static) {
        let end = self.end.clone();
        tokio::spawn(async move { _ = end.run_until_cancelled(work).await });
    }
}

/// What a gate is made of.
pub struct Builder {
    settings: Settings,
}

impl Builder {
    /// Names, proxy and networks of the system. `Err`: the certificates of the system cannot be used.
    pub fn new(ports: Arc<dyn LocalPorts>, peers: Arc<dyn Peers>) -> io::Result<Self> {
        let upstream = upstream::Upstream {
            names: Arc::new(upstream::SystemNames),
            proxy: Arc::new(SystemProxy::new()),
            client: HttpClient::new().map_err(io::Error::other)?,
            near: address::own_networks,
            asked: upstream::Asked::default(),
        };
        Ok(Self { settings: Settings { peers, ports, upstream } })
    }

    pub fn proxy(mut self, proxy: Arc<dyn ProxyResolver>) -> Self {
        self.settings.upstream.proxy = proxy;
        self
    }

    /// Only these names are known.
    #[cfg(any(test, feature = "testing"))]
    pub fn with_names(self, names: Names) -> Self {
        self.with_lookup(Arc::new(names))
    }

    #[cfg(any(test, feature = "testing"))]
    pub fn with_lookup(mut self, names: Arc<dyn Lookup>) -> Self {
        self.settings.upstream.names = names;
        self
    }

    #[cfg(any(test, feature = "testing"))]
    pub fn with_networks(mut self, near: fn() -> Vec<Net>) -> Self {
        self.settings.upstream.near = near;
        self
    }

    /// Begins on a free port of this computer.
    pub async fn start(self) -> io::Result<Gate> {
        let listener = listen()?;
        let shared = Arc::new(Shared {
            settings: self.settings,
            address: listener.local_addr()?,
            allowed: Mutex::default(),
            check: Mutex::default(),
            refused: Mutex::default(),
            end: CancellationToken::new(),
        });
        // Also when the task ends in another way than by its own will: then nothing goes on without it.
        let guard = shared.end.clone().drop_guard();
        tokio::spawn(accept(shared.clone(), listener, guard));
        Ok(Gate { shared })
    }
}

/// Nobody else can take the port while the gate has it, nor listen beside it.
fn listen() -> io::Result<TcpListener> {
    let socket = TcpSocket::new_v4()?;
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawSocket;
        use windows::Win32::Networking::WinSock::{SO_EXCLUSIVEADDRUSE, SOCKET, SOL_SOCKET, setsockopt};
        let on = 1i32.to_ne_bytes();
        // SAFETY: a live socket and a value of the size the option has.
        let code = unsafe { setsockopt(SOCKET(socket.as_raw_socket() as usize), SOL_SOCKET, SO_EXCLUSIVEADDRUSE, Some(&on)) };
        if code != 0 {
            return Err(io::Error::last_os_error());
        }
    }
    socket.bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0)))?;
    socket.listen(1024)
}

async fn accept(shared: Arc<Shared>, listener: TcpListener, _guard: DropGuard) {
    let end = shared.end.clone();
    let accepting = async {
        loop {
            match listener.accept().await {
                Ok((stream, _)) => shared.spawn(serve::connection(shared.clone(), stream)),
                // One connection that broke, or no room for a moment.
                Err(_) => tokio::time::sleep(Duration::from_millis(20)).await,
            }
        }
    };
    end.run_until_cancelled(accepting).await;
}

pub struct Gate {
    shared: Arc<Shared>,
}

impl Gate {
    pub fn port(&self) -> u16 {
        self.shared.address.port()
    }

    /// The pages of this computer that a chat may open, instead of the ones before.
    pub fn allow_local(&self, thread: &str, ports: &[u16]) {
        self.shared.allowed.lock().set(thread, ports);
    }

    /// Whether some chat may open a page of this computer there, for tests.
    #[cfg(any(test, feature = "testing"))]
    pub fn is_open_here(&self, port: u16) -> bool {
        self.shared.open_here(port).is_some()
    }

    /// A page to open in a browser that was just started; see [`check`]. Only one at a time.
    pub async fn check(&self) -> io::Result<Check> {
        let (running, check) = check::begin().await?;
        *self.shared.check.lock() = Some(running);
        Ok(check)
    }

    pub fn end_check(&self) {
        *self.shared.check.lock() = None;
    }

    /// Why `url` did not open, when the gate had something to do with it.
    pub fn why_refused(&self, url: &Url) -> Option<Why> {
        let host = url.host()?.to_string();
        let (host, port) = (host.strip_suffix('.').unwrap_or(&host), url.port_or_known_default()?);
        let refused = self.shared.refused.lock();
        let mut late = refused.iter().rev().take_while(|(at, _)| at.elapsed() < EXPLAINS);
        late.find(|(_, one)| one.host == host && one.port == port).map(|(_, one)| one.why)
    }

    /// The last ones, for tests and for finding out what is wrong.
    pub fn refused(&self) -> Vec<Refusal> {
        self.shared.refused.lock().iter().map(|(_, one)| one.clone()).collect()
    }

    /// Cuts every connection.
    pub fn stop(&self) {
        self.shared.end.cancel();
    }

    /// Comes back once nothing goes through any more, for whatever reason.
    pub fn ended(&self) -> impl Future<Output = ()> + Send + 'static {
        self.shared.end.clone().cancelled_owned()
    }
}

impl Drop for Gate {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Everybody on this computer, for tests without a browser.
#[cfg(any(test, feature = "testing"))]
pub struct Anybody;

#[cfg(any(test, feature = "testing"))]
impl Peers for Anybody {
    fn are_ours(&self, _: SocketAddr, _: SocketAddr) -> BoxFuture<'static, bool> {
        Box::pin(async { true })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_of_a_test_are_read_from_one_line() {
        let names = Names::parse("shop.test=127.0.0.1:5000,r.test=127.0.0.1,r.test=8.8.8.8").unwrap();
        assert_eq!(names.served["shop.test"], "127.0.0.1:5000".parse().unwrap());
        assert_eq!(names.resolved["r.test"].len(), 2);
        assert!(Names::parse("shop.test").is_none() && Names::parse("a=b").is_none());
        assert_eq!(Names::parse(""), Some(Names::default()));
    }
}
