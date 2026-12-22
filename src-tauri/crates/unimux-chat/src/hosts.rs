//! Shared provider hosts: processes that serve many threads (one `codex app-server` per `(CODEX_HOME, env hash)`, one ACP
//! agent per `(provider, account home, project root, env hash)`). A pool holds its hosts weakly: a host lives as long as a
//! session of it does.

use std::any::Any;
use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::PathBuf;
use std::sync::{Arc, Weak};

use parking_lot::Mutex;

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
    hosts: Mutex<HashMap<HostKey, Weak<dyn Any + Send + Sync>>>,
}

impl HostPool {
    /// The live host of `key`.
    pub fn get<T: Any + Send + Sync>(&self, key: &HostKey) -> Option<Arc<T>> {
        let host = self.hosts.lock().get(key)?.upgrade()?;
        host.downcast().ok()
    }

    /// The live host of `key` if it is `usable`, else a new one from `make`, which takes its place: the sessions of the old
    /// one keep it. The flag tells whether the host is new.
    pub fn get_or_insert<T: Any + Send + Sync, E>(
        &self,
        key: &HostKey,
        usable: impl FnOnce(&T) -> bool,
        make: impl FnOnce() -> Result<Arc<T>, E>,
    ) -> Result<(Arc<T>, bool), E> {
        // Held over `make`: two sessions that start at the same time share one process.
        let mut hosts = self.hosts.lock();
        let live = hosts.get(key).and_then(Weak::upgrade).and_then(|host| host.downcast::<T>().ok());
        if let Some(host) = live.filter(|host| usable(host)) {
            return Ok((host, false));
        }
        let host = make()?;
        let any: Arc<dyn Any + Send + Sync> = host.clone();
        hosts.retain(|_, h| h.strong_count() > 0);
        hosts.insert(key.clone(), Arc::downgrade(&any));
        Ok((host, true))
    }

    /// A live host of `provider` that is `usable`.
    pub fn find<T: Any + Send + Sync>(&self, provider: &str, usable: impl Fn(&T) -> bool) -> Option<Arc<T>> {
        let hosts = self.hosts.lock();
        let of_provider = hosts.iter().filter(|(key, _)| key.provider == provider);
        of_provider.filter_map(|(_, host)| host.upgrade()?.downcast::<T>().ok()).find(|host| usable(host))
    }

    /// Forgets every host of `provider`: the next sessions start new ones, the sessions of the old ones keep them.
    pub fn forget(&self, provider: &str) {
        self.hosts.lock().retain(|key, _| key.provider != provider);
    }

    /// Keeps `host` for the sessions of `key` (replacing another one) and forgets the hosts that are gone.
    pub fn insert<T: Any + Send + Sync>(&self, key: HostKey, host: &Arc<T>) {
        let host: Arc<dyn Any + Send + Sync> = host.clone();
        let mut hosts = self.hosts.lock();
        hosts.retain(|_, h| h.strong_count() > 0);
        hosts.insert(key, Arc::downgrade(&host));
    }

    /// Forgets the host of `key`: the next session starts a new one, the sessions of the old one keep it.
    pub fn remove(&self, key: &HostKey) {
        self.hosts.lock().remove(key);
    }
}

/// The provider processes shared between threads.
#[derive(Debug, Default)]
pub struct HostPools {
    pub codex: HostPool,
    pub acp: HostPool,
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
        HostKey { provider: "codex".into(), home: Some(home.into()), root: None, env_hash: env_hash(&env) }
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
        assert!(pools.acp.get::<String>(&key("/a", &[])).is_none());
        drop(host);
        assert!(pools.codex.get::<String>(&key("/a", &[])).is_none());
        let next = Arc::new("next".to_string());
        pools.codex.insert(key("/b", &[]), &next);
        assert_eq!(pools.codex.hosts.lock().len(), 1);
        pools.codex.remove(&key("/b", &[]));
        assert!(pools.codex.get::<String>(&key("/b", &[])).is_none());
    }

    #[test]
    fn a_host_that_is_not_usable_is_replaced() {
        let pool = HostPool::default();
        let take = |usable: bool, name: &str| {
            let make = || Ok::<_, ()>(Arc::new(name.to_string()));
            pool.get_or_insert(&key("/a", &[]), |_: &String| usable, make).unwrap()
        };
        let (first, new) = take(true, "first");
        assert!(new);
        assert!(!take(true, "second").1);
        let (third, new) = take(false, "third");
        assert_eq!((third.as_str(), first.as_str(), new), ("third", "first", true));
        assert_eq!(pool.find("codex", |_: &String| true), Some(third.clone()));
        assert_eq!(pool.find("codex", |_: &String| false), None);
        pool.forget("other");
        assert!(pool.get::<String>(&key("/a", &[])).is_some());
        pool.forget("codex");
        assert!(pool.get::<String>(&key("/a", &[])).is_none());
    }
}
