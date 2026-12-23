//! Shared provider hosts: processes that serve many threads (one `codex app-server` per `(CODEX_HOME, env hash)`, one ACP
//! agent per `(provider, account home, project root, env hash)`, or per thread for an agent whose sessions do not keep their MCP
//! servers apart, `AcpFlavor::own_mcp_servers`). A pool holds its hosts weakly: a host lives as long as a
//! session of it does.
//!
//! One process per key is the rule, but a key can have more of them for a while: when none of the running ones can take a
//! session (see `CodexHost::takes`), it gets another. The pool keeps them all, so new sessions still join the oldest.

use std::any::Any;
use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::PathBuf;
use std::sync::{Arc, Weak};

use parking_lot::Mutex;

use crate::acp::AcpPool;
use crate::ids::ThreadId;

/// What two sessions must share to share a process.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct HostKey {
    pub provider: String,
    /// The account home (`CODEX_HOME`); `None`: the CLI's default.
    pub home: Option<PathBuf>,
    /// The project root of a host that serves one project.
    pub root: Option<PathBuf>,
    /// [`env_hash`] of the process env.
    pub env_hash: u64,
    /// The thread of a host that serves only one.
    pub thread: Option<ThreadId>,
}

/// A hash of an env that does not depend on the order of its entries. It is only stable within one run of the app.
pub fn env_hash(env: &[(String, String)]) -> u64 {
    let mut sorted: Vec<&(String, String)> = env.iter().collect();
    sorted.sort();
    let mut hasher = DefaultHasher::new();
    sorted.hash(&mut hasher);
    hasher.finish()
}

/// The live hosts of one transport.
#[derive(Debug, Default)]
pub struct HostPool {
    /// The hosts of each key, oldest first.
    hosts: Mutex<HashMap<HostKey, Vec<WeakHost>>>,
}

type WeakHost = Weak<dyn Any + Send + Sync>;

/// The hosts that still run.
fn live<T: Any + Send + Sync>(hosts: &[WeakHost]) -> impl Iterator<Item = Arc<T>> {
    hosts.iter().filter_map(|host| host.upgrade()?.downcast().ok())
}

/// Drops the hosts that are gone.
fn prune(hosts: &mut HashMap<HostKey, Vec<WeakHost>>) {
    hosts.retain(|_, of_key| {
        of_key.retain(|host| host.strong_count() > 0);
        !of_key.is_empty()
    });
}

impl HostPool {
    /// The oldest live host of `key`.
    pub fn get<T: Any + Send + Sync>(&self, key: &HostKey) -> Option<Arc<T>> {
        live(self.hosts.lock().get(key)?).next()
    }

    /// The oldest live host of `key` that is `usable`, else a new one from `make`, kept next to the others. The flag tells
    /// whether the host is new.
    pub fn get_or_insert<T: Any + Send + Sync, E>(
        &self,
        key: &HostKey,
        usable: impl Fn(&T) -> bool,
        make: impl FnOnce() -> Result<Arc<T>, E>,
    ) -> Result<(Arc<T>, bool), E> {
        // Held over `make`: two sessions that start at the same time share one process.
        let mut hosts = self.hosts.lock();
        if let Some(host) = hosts.get(key).and_then(|of_key| live::<T>(of_key).find(|host| usable(host))) {
            return Ok((host, false));
        }
        let host = make()?;
        let any: Arc<dyn Any + Send + Sync> = host.clone();
        prune(&mut hosts);
        hosts.entry(key.clone()).or_default().push(Arc::downgrade(&any));
        Ok((host, true))
    }

    /// A live host of `provider` that is `usable`.
    pub fn find<T: Any + Send + Sync>(&self, provider: &str, usable: impl Fn(&T) -> bool) -> Option<Arc<T>> {
        let hosts = self.hosts.lock();
        let of_provider = hosts.iter().filter(|(key, _)| key.provider == provider);
        of_provider.flat_map(|(_, of_key)| live::<T>(of_key)).find(|host| usable(host))
    }

    /// Forgets every host of `provider`: the next sessions start new ones, the sessions of the old ones keep them.
    pub fn forget(&self, provider: &str) {
        self.hosts.lock().retain(|key, _| key.provider != provider);
    }

    /// Keeps `host` for the sessions of `key` (replacing the others) and forgets the hosts that are gone.
    pub fn insert<T: Any + Send + Sync>(&self, key: HostKey, host: &Arc<T>) {
        let host: Arc<dyn Any + Send + Sync> = host.clone();
        let mut hosts = self.hosts.lock();
        prune(&mut hosts);
        hosts.insert(key, vec![Arc::downgrade(&host)]);
    }

    /// Forgets the hosts of `key`: the next session starts a new one, the sessions of the old ones keep them.
    pub fn remove(&self, key: &HostKey) {
        self.hosts.lock().remove(key);
    }
}

/// The provider processes shared between threads. A Pi process serves one thread; the pool only finds one to ask for the
/// models.
#[derive(Debug, Default)]
pub struct HostPools {
    pub codex: HostPool,
    pub acp: AcpPool,
    pub pi: HostPool,
}

impl HostPools {
    pub fn new() -> HostPools {
        HostPools::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(home: &str, env: &[(&str, &str)]) -> HostKey {
        let env: Vec<(String, String)> = env.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        HostKey { provider: "codex".into(), home: Some(home.into()), root: None, env_hash: env_hash(&env), thread: None }
    }

    #[test]
    fn the_env_hash_ignores_the_order_but_not_the_values() {
        assert_eq!(key("/h", &[("A", "1"), ("B", "2")]), key("/h", &[("B", "2"), ("A", "1")]));
        assert_ne!(key("/h", &[("A", "1"), ("B", "2")]), key("/h", &[("A", "2"), ("B", "1")]));
        assert_ne!(key("/h", &[("A", "1B")]), key("/h", &[("A1", "B")]));
    }

    #[test]
    fn a_pool_shares_a_host_while_a_session_holds_it() {
        let pools = HostPools::new();
        let host = Arc::new("host".to_string());
        pools.codex.insert(key("/a", &[]), &host);
        assert!(Arc::ptr_eq(&pools.codex.get::<String>(&key("/a", &[])).unwrap(), &host));
        assert!(pools.codex.get::<String>(&key("/b", &[])).is_none());
        assert!(pools.pi.get::<String>(&key("/a", &[])).is_none());
        drop(host);
        assert!(pools.codex.get::<String>(&key("/a", &[])).is_none());
        let next = Arc::new("next".to_string());
        pools.codex.insert(key("/b", &[]), &next);
        assert_eq!(pools.codex.hosts.lock().len(), 1);
        pools.codex.remove(&key("/b", &[]));
        assert!(pools.codex.get::<String>(&key("/b", &[])).is_none());
    }

    #[test]
    fn a_host_that_is_not_usable_gets_another_next_to_it() {
        let pool = HostPool::default();
        let take = |busy: &[&str], name: &str| {
            let make = || Ok::<_, ()>(Arc::new(name.to_string()));
            pool.get_or_insert(&key("/a", &[]), |host: &String| !busy.contains(&host.as_str()), make).unwrap()
        };
        let (first, new) = take(&[], "first");
        assert!(new);
        assert!(!take(&[], "second").1);
        let (third, new) = take(&["first"], "third");
        assert_eq!((third.as_str(), new), ("third", true));
        // Both stay known: the oldest one that is usable takes the next session.
        assert_eq!(take(&[], "fourth"), (first.clone(), false));
        assert_eq!(take(&["first"], "fourth"), (third.clone(), false));
        assert_eq!(pool.find("codex", |host: &String| host == "third"), Some(third.clone()));
        assert_eq!(pool.find("codex", |_: &String| false), None);
        drop(third);
        assert_eq!(pool.find("codex", |_: &String| true), Some(first.clone()));
        pool.forget("other");
        assert!(pool.get::<String>(&key("/a", &[])).is_some());
        pool.forget("codex");
        assert!(pool.get::<String>(&key("/a", &[])).is_none());
    }
}
