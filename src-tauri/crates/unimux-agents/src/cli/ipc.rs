//! IPC surface of the CLI detection (port of `createCliHandlers` in src/main/cliIpc.ts): validated, allow-listed. The renderer
//! only ever names a provider id; documentation addresses come from [`docs_url`] and the registry, never from the renderer.
//! Providers other than Claude and Codex are answered only while the `providers` feature is on; the user's own commands and
//! endpoints can be rechecked while the detector knows them, but have no documentation to open.

use std::collections::HashMap;
use std::sync::Arc;

use futures::FutureExt;
use futures::future::{BoxFuture, Shared};
use parking_lot::Mutex;
use serde_json::Value;

use unimux_providers::{ProviderId, registry};

use super::detector::CliDetector;
use super::status::{CliId, CliStatusMap, docs_url};

/// What a recheck needs of the detector (the detector itself, or a fake in tests).
pub trait RecheckSource: Send + Sync + 'static {
    fn snapshot(&self) -> CliStatusMap;
    /// None = Claude and Codex.
    fn recheck(&self, id: Option<ProviderId>) -> BoxFuture<'static, CliStatusMap>;
    /// Whether `id` is an enabled custom provider or endpoint of the user.
    fn knows_custom(&self, id: &ProviderId) -> bool;
}

impl RecheckSource for Arc<CliDetector> {
    fn snapshot(&self) -> CliStatusMap {
        CliDetector::snapshot(self)
    }
    fn recheck(&self, id: Option<ProviderId>) -> BoxFuture<'static, CliStatusMap> {
        let d = self.clone();
        async move { d.recheck_provider(id.as_ref()).await }.boxed()
    }
    fn knows_custom(&self, id: &ProviderId) -> bool {
        CliDetector::knows_custom(self, id.as_str())
    }
}

type Running = Shared<BoxFuture<'static, CliStatusMap>>;

pub struct CliHandlers<S: RecheckSource> {
    detector: S,
    open_external: Arc<dyn Fn(&str) + Send + Sync>,
    /// The `providers` feature: while it is off only Claude and Codex are answered.
    providers_on: Arc<dyn Fn() -> bool + Send + Sync>,
    /// Several "check again" clicks (or focus events) while one check runs share it; key = provider id or `*`.
    running: Arc<Mutex<HashMap<String, (u64, Running)>>>,
    next: Mutex<u64>,
}

/// `Unknown CLI.` (the text the renderer sees when a recheck names something else).
pub const UNKNOWN_CLI: &str = "Unknown CLI.";

impl<S: RecheckSource> CliHandlers<S> {
    /// Handlers for Claude and Codex only (the `providers` feature off); see [`Self::with_providers_on`].
    pub fn new(detector: S, open_external: impl Fn(&str) + Send + Sync + 'static) -> Self {
        Self {
            detector,
            open_external: Arc::new(open_external),
            providers_on: Arc::new(|| false),
            running: Arc::default(),
            next: Mutex::new(0),
        }
    }

    /// Answers every built-in provider while `on` returns true.
    pub fn with_providers_on(mut self, on: impl Fn() -> bool + Send + Sync + 'static) -> Self {
        self.providers_on = Arc::new(on);
        self
    }

    /// A built-in provider id the handlers answer: Claude and Codex always, the others only with the feature on.
    fn provider(&self, id: &Value) -> Option<ProviderId> {
        let id = ProviderId::new(id.as_str()?)?;
        if !id.is_builtin() {
            return None;
        }
        (CliId::from_provider(&id).is_some() || (self.providers_on)()).then_some(id)
    }

    /// A provider id a recheck answers: [`Self::provider`], and with the feature on the user's own ones the detector knows.
    fn recheckable(&self, id: &Value) -> Option<ProviderId> {
        self.provider(id).or_else(|| {
            let id = ProviderId::new(id.as_str()?)?;
            ((self.providers_on)() && self.detector.knows_custom(&id)).then_some(id)
        })
    }

    /// `cli:status`: the detector snapshot.
    pub fn status(&self) -> CliStatusMap {
        self.detector.snapshot()
    }

    /// `cli:recheck(id?)`: undefined / null = Claude and Codex; anything else that is not an answered provider id is refused.
    pub fn recheck(&self, id: &Value) -> Result<Running, &'static str> {
        let provider = if id.is_null() { None } else { Some(self.recheckable(id).ok_or(UNKNOWN_CLI)?) };
        let key = provider.as_ref().map(|p| p.as_str().to_string()).unwrap_or_else(|| "*".to_string());
        let mut running = self.running.lock();
        if let Some((_, run)) = running.get(&key) {
            return Ok(run.clone());
        }
        let n = {
            let mut next = self.next.lock();
            *next += 1;
            *next
        };
        let table = self.running.clone();
        let inner = self.detector.recheck(provider);
        let task_key = key.clone();
        let run = async move {
            let map = inner.await;
            let mut t = table.lock();
            if t.get(&task_key).is_some_and(|(i, _)| *i == n) {
                t.remove(&task_key);
            }
            map
        }
        .boxed()
        .shared();
        running.insert(key, (n, run.clone()));
        Ok(run)
    }

    /// `cli:openDocs(id)`: opens the allow-listed documentation (the registry is the allow-list); false for anything else.
    pub fn open_docs(&self, id: &Value) -> bool {
        let Some(provider) = self.provider(id) else { return false };
        let url = match CliId::from_provider(&provider) {
            Some(cli) => docs_url(cli),
            None => match registry().get(provider.as_str()) {
                Some(d) => d.docs_url.as_str(),
                None => return false,
            },
        };
        (self.open_external)(url);
        true
    }
}

#[cfg(test)]
mod tests {
    //! test/cli-ipc.test.ts "cli IPC handlers" ported.
    use super::*;
    use crate::cli::status::{CliState, CliStatus};
    use serde_json::json;

    struct FakeDetector {
        map: CliStatusMap,
        calls: Arc<Mutex<Vec<Option<ProviderId>>>>,
        gate: Arc<tokio::sync::Semaphore>,
        block: bool,
    }

    impl RecheckSource for Arc<FakeDetector> {
        fn snapshot(&self) -> CliStatusMap {
            self.map.clone()
        }
        fn recheck(&self, cli: Option<ProviderId>) -> BoxFuture<'static, CliStatusMap> {
            self.calls.lock().push(cli);
            let map = self.map.clone();
            let gate = self.gate.clone();
            let block = self.block;
            async move {
                if block {
                    let _ = gate.acquire().await;
                }
                map
            }
            .boxed()
        }
        fn knows_custom(&self, id: &ProviderId) -> bool {
            id.as_str() == "custom-known"
        }
    }

    fn map() -> CliStatusMap {
        [("claude".to_string(), CliStatus::new(CliId::Claude, CliState::Missing, None, 1))].into()
    }

    type Opened = Arc<Mutex<Vec<String>>>;

    fn make(block: bool) -> (Arc<FakeDetector>, Opened, CliHandlers<Arc<FakeDetector>>) {
        let d =
            Arc::new(FakeDetector { map: map(), calls: Arc::default(), gate: Arc::new(tokio::sync::Semaphore::new(0)), block });
        let opened: Arc<Mutex<Vec<String>>> = Arc::default();
        let o = opened.clone();
        let h = CliHandlers::new(d.clone(), move |url: &str| o.lock().push(url.to_string()));
        (d, opened, h)
    }

    #[test]
    fn answers_the_status_from_the_detector_snapshot() {
        let (_, _, h) = make(false);
        assert_eq!(h.status(), map());
    }

    #[tokio::test]
    async fn validates_the_cli_id_of_a_recheck() {
        let (d, _, h) = make(false);
        h.recheck(&Value::Null).unwrap().await;
        h.recheck(&json!("codex")).unwrap().await;
        assert_eq!(*d.calls.lock(), vec![None, Some(CliId::Codex.into())]);
        // Other providers and the user's own ones wait for the `providers` feature.
        for bad in [
            json!("shell"),
            json!("claude;calc"),
            json!(42),
            json!({}),
            json!(["claude"]),
            json!("gemini"),
            json!("custom-known"),
        ] {
            assert_eq!(h.recheck(&bad).err(), Some(UNKNOWN_CLI), "{bad}");
        }
        assert_eq!(d.calls.lock().len(), 2);
    }

    #[tokio::test]
    async fn shares_a_running_recheck_between_repeated_requests() {
        let (d, _, h) = make(true);
        let a = h.recheck(&json!("claude")).unwrap();
        let b = h.recheck(&json!("claude")).unwrap();
        assert!(a.ptr_eq(&b));
        assert_eq!(d.calls.lock().len(), 1);
        d.gate.add_permits(1);
        assert_eq!(a.await, map());
        assert_eq!(b.await, map());
        // a finished recheck is forgotten: the next one runs again
        let _c = h.recheck(&json!("claude")).unwrap();
        assert_eq!(d.calls.lock().len(), 2);
    }

    #[test]
    fn opens_only_allow_listed_documentation_never_an_address_from_the_renderer() {
        let (_, opened, h) = make(false);
        assert!(h.open_docs(&json!("claude")));
        assert!(h.open_docs(&json!("codex")));
        assert_eq!(*opened.lock(), vec!["https://code.claude.com/docs/en/setup", "https://github.com/openai/codex"]);
        for bad in [json!("https://evil.example"), json!("shell"), Value::Null, json!(7), json!({"toString": "claude"})] {
            assert!(!h.open_docs(&bad), "{bad}");
        }
        assert_eq!(opened.lock().len(), 2);
        assert!(!h.open_docs(&json!("gemini")), "providers off");
    }

    #[tokio::test]
    async fn answers_every_builtin_provider_while_the_providers_feature_is_on() {
        let d = Arc::new(FakeDetector {
            map: map(),
            calls: Arc::default(),
            gate: Arc::new(tokio::sync::Semaphore::new(0)),
            block: false,
        });
        let opened: Opened = Arc::default();
        let o = opened.clone();
        let h = CliHandlers::new(d.clone(), move |url: &str| o.lock().push(url.to_string())).with_providers_on(|| true);
        h.recheck(&json!("gemini")).unwrap().await;
        h.recheck(&json!("custom-known")).unwrap().await;
        let asked = ["gemini", "custom-known"].map(|id| Some(ProviderId::new(id).unwrap()));
        assert_eq!(*d.calls.lock(), asked);
        assert!(!h.open_docs(&json!("custom-known")));
        assert_eq!(h.recheck(&json!("custom-x")).err(), Some(UNKNOWN_CLI));
        assert_eq!(h.recheck(&json!("nope")).err(), Some(UNKNOWN_CLI));
        assert!(h.open_docs(&json!("gemini")));
        assert!(!h.open_docs(&json!("custom-x")));
        let gemini_docs = registry().get("gemini").unwrap().docs_url.clone();
        assert_eq!(*opened.lock(), vec![gemini_docs]);
    }
}
