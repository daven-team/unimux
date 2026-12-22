//! Shared provider hosts: processes that serve many threads (one `codex app-server` per `(CODEX_HOME, env hash)`, one ACP
//! agent per `(provider, account home, project root, env hash)`). A pool only knows its hosts weakly: a host ends with its
//! last session.
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::PathBuf;

use crate::acp::AcpPool;

/// What one shared provider process stands for.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct HostKey {
    pub provider: String,
    /// The account's CLI home.
    pub home: Option<PathBuf>,
    pub root: Option<PathBuf>,
    pub env_hash: u64,
}

/// A hash of the spawn environment, whatever its order.
pub fn env_hash(env: &[(String, String)]) -> u64 {
    let mut sorted: Vec<_> = env.iter().collect();
    sorted.sort();
    let mut hasher = DefaultHasher::new();
    sorted.hash(&mut hasher);
    hasher.finish()
}

/// The provider processes shared between threads.
#[derive(Debug, Default)]
pub struct HostPools {
    pub acp: AcpPool,
}

impl HostPools {
    pub fn new() -> HostPools {
        HostPools::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn env_hash_ignores_the_order() {
        let pair = |a: &str, b: &str| (a.to_string(), b.to_string());
        let hash = env_hash(&[pair("A", "1"), pair("B", "2")]);
        assert_eq!(hash, env_hash(&[pair("B", "2"), pair("A", "1")]));
        assert_ne!(hash, env_hash(&[pair("A", "2"), pair("B", "1")]));
    }
}
