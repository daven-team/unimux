//! The gate: a small proxy on 127.0.0.1, the only way out of the pages. It looks every name up itself and connects to the address
//! it checked, never to one of this computer or of the network at home.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};

/// The ports of unimux itself: the tools of the agents, hooks, tunnels, previews, the gate, the ones for developers. No page gets
/// to them, whatever the user allowed. Asked at every request.
pub trait LocalPorts: Send + Sync {
    fn all(&self) -> Vec<u16>;
}

/// The names of a test: nobody else is asked about them. Never in a release build.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Names {
    /// A site of the fake web. It counts as one on the internet, on every port.
    pub served: HashMap<String, SocketAddr>,
    /// What a name server would say. These addresses are checked like any other.
    pub resolved: HashMap<String, Vec<IpAddr>>,
}
