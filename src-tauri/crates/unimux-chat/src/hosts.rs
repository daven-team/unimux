//! Shared provider hosts: processes that serve many threads (one `codex app-server` per `(CODEX_HOME, env hash)`, one ACP
//! agent per `(provider, account home, project root, env hash)`). Created empty here; AG-4.1 fills the pools.

/// The provider processes shared between threads.
#[derive(Debug, Default)]
pub struct HostPools {}

impl HostPools {
    pub fn new() -> HostPools {
        HostPools::default()
    }
}
