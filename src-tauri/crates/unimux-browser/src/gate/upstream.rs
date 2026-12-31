//! From the gate to the server: the names are looked up here, every address is checked, and the connection goes to a checked
//! address and never to the name again. With a proxy of the system it goes through that one, which gets the address too: a name
//! would be looked up there a second time, with another answer.

use std::io;
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use futures::FutureExt;
use futures::future::BoxFuture;
use futures::stream::{FuturesUnordered, StreamExt};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use unimux_net::HttpClient;
use unimux_net::proxy::{ProxyChoice, ProxyResolver, ProxyServer};
use url::{Host, Url};

use super::address::{Net, is_near, is_public, is_public_name};

pub trait Stream: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> Stream for T {}

/// Longest wait for a name or for a proxy script.
const LOOKUP: Duration = Duration::from_secs(15);
/// Longest wait for a connection.
const CONNECT: Duration = Duration::from_secs(20);
/// The next address is tried this long after the one before.
const STAGGER: Duration = Duration::from_millis(250);
/// Names that every name server of the internet knows.
const KNOWN: &[&str] = &["www.microsoft.com", "www.google.com", "one.one.one.one"];

/// What a name server says.
pub enum Found {
    Addresses(Vec<IpAddr>),
    /// The fake web of a test: it counts as a site of the internet.
    #[cfg(any(test, feature = "testing"))]
    Served(SocketAddr),
}

pub trait Lookup: Send + Sync {
    fn find(&self, name: &str) -> BoxFuture<'static, io::Result<Found>>;
}

/// The name server of the system.
pub struct SystemNames;

impl Lookup for SystemNames {
    fn find(&self, name: &str) -> BoxFuture<'static, io::Result<Found>> {
        // The dot at the end: a name is never completed with the domain of this network.
        let name = format!("{name}.");
        async move { Ok(Found::Addresses(tokio::net::lookup_host((name, 0)).await?.map(|at| at.ip()).collect())) }.boxed()
    }
}

/// Why nothing goes there.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum No {
    /// This computer, the network at home, or nobody.
    Private,
    /// Nobody knows the name.
    Unknown,
    /// The proxy of the system wants a password, or refused.
    Proxy,
    /// Nobody answered.
    Unreachable,
}

pub struct Upstream {
    pub names: Arc<dyn Lookup>,
    pub proxy: Arc<dyn ProxyResolver>,
    pub client: HttpClient,
    /// The networks this computer is in, asked every time: it may have moved.
    pub near: fn() -> Vec<Net>,
}

impl Upstream {
    /// A connection to a server of the internet. `is_tunnel`: what goes over it is not known (encrypted, or a WebSocket).
    pub async fn connect(&self, host: &Host<String>, port: u16, is_tunnel: bool) -> Result<Box<dyn Stream>, No> {
        let addresses = match host {
            Host::Ipv4(address) => Ok(vec![IpAddr::V4(*address)]),
            Host::Ipv6(address) => Ok(vec![IpAddr::V6(*address)]),
            Host::Domain(name) => match self.find(name).await {
                #[cfg(any(test, feature = "testing"))]
                Ok(Found::Served(at)) => return direct(&[at]).await,
                Ok(Found::Addresses(addresses)) if !addresses.is_empty() => Ok(addresses),
                _ => Err(name),
            },
        };
        if let Ok(addresses) = &addresses {
            let near = tokio::task::spawn_blocking(self.near).await.map_err(|_| No::Private)?;
            if addresses.iter().any(|address| !is_public(*address) || is_near(*address, &near)) {
                return Err(No::Private);
            }
        }
        let choices = self.choices(host, port, is_tunnel).await;
        let addresses = match addresses {
            Ok(addresses) => addresses,
            Err(name) => return self.by_name(name, port, &choices).await,
        };
        let mut why = No::Unreachable;
        for choice in &choices {
            let tried = match choice {
                ProxyChoice::Direct => {
                    let at: Vec<SocketAddr> = addresses.iter().map(|address| SocketAddr::new(*address, port)).collect();
                    direct(&at).await.map_err(|no| (no, true))
                }
                ProxyChoice::Proxy(proxy) => {
                    // Fewer proxies know IPv6 than IPv4.
                    let address = addresses.iter().find(|address| address.is_ipv4()).unwrap_or(&addresses[0]);
                    self.through(proxy, &address.to_string(), port).await
                }
            };
            match tried {
                Ok(stream) => return Ok(stream),
                Err((no, may_go_on)) => {
                    why = no;
                    if !may_go_on {
                        break;
                    }
                }
            }
        }
        Err(why)
    }

    async fn find(&self, name: &str) -> io::Result<Found> {
        match tokio::time::timeout(LOOKUP, self.names.find(name)).await {
            Ok(found) => found,
            Err(_) => Err(io::ErrorKind::TimedOut.into()),
        }
    }

    /// The ways the settings of the system name, in their order.
    async fn choices(&self, host: &Host<String>, port: u16, is_tunnel: bool) -> Vec<ProxyChoice> {
        let scheme = if is_tunnel && port != 80 { "https" } else { "http" };
        let Ok(url) = Url::parse(&format!("{scheme}://{host}:{port}/")) else { return Vec::new() };
        let resolver = self.proxy.clone();
        let asked = tokio::task::spawn_blocking(move || resolver.resolve(&url));
        match tokio::time::timeout(LOOKUP + LOOKUP, asked).await {
            Ok(Ok(choices)) => choices,
            _ => Vec::new(),
        }
    }

    /// A name that nobody knows here. In some companies only the proxy knows the names of the internet, and there it gets the
    /// name. Where names are known here, somebody who gives none for his own wants the proxy to find another address: refused. So
    /// is a proxy on this computer, which would reach this computer.
    async fn by_name(&self, name: &str, port: u16, choices: &[ProxyChoice]) -> Result<Box<dyn Stream>, No> {
        let Some(ProxyChoice::Proxy(proxy)) = choices.first() else { return Err(No::Unknown) };
        if !is_public_name(name) || self.is_of_this_computer(&proxy.host).await || self.knows_names().await {
            return Err(No::Unknown);
        }
        self.through(proxy, name, port).await.map_err(|(no, _)| no)
    }

    async fn is_of_this_computer(&self, host: &str) -> bool {
        let Ok(at) = tokio::net::lookup_host((host, 0)).await else { return true };
        at.into_iter().any(|at| at.ip().to_canonical().is_loopback() || at.ip().is_unspecified())
    }

    async fn knows_names(&self) -> bool {
        let mut asked: FuturesUnordered<_> = KNOWN.iter().map(|name| self.find(name)).collect();
        while let Some(found) = asked.next().await {
            if matches!(found, Ok(Found::Addresses(addresses)) if !addresses.is_empty()) {
                return true;
            }
        }
        false
    }

    async fn through(&self, proxy: &ProxyServer, host: &str, port: u16) -> Result<Box<dyn Stream>, (No, bool)> {
        match tokio::time::timeout(CONNECT, self.client.tunnel(proxy, host, port)).await {
            Ok(Ok(stream)) => Ok(Box::new(stream)),
            Ok(Err(failed)) if !failed.try_next => Err((No::Proxy, false)),
            _ => Err((No::Unreachable, true)),
        }
    }
}

/// The first of the addresses that answers.
pub async fn direct(addresses: &[SocketAddr]) -> Result<Box<dyn Stream>, No> {
    let mut tried: FuturesUnordered<_> = addresses
        .iter()
        .zip(0u32..)
        .map(|(at, turn)| async move {
            tokio::time::sleep(STAGGER * turn).await;
            TcpStream::connect(at).await
        })
        .collect();
    let first = async {
        while let Some(stream) = tried.next().await {
            if let Ok(stream) = stream {
                _ = stream.set_nodelay(true);
                return Some(stream);
            }
        }
        None
    };
    match tokio::time::timeout(CONNECT, first).await {
        Ok(Some(stream)) => Ok(Box::new(stream)),
        _ => Err(No::Unreachable),
    }
}
