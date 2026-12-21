//! The version blocklist the app uses: the embedded list plus the online copy of `resources/provider-blocklist.json`,
//! cached in `<data>/providers/blocklist.json` (`{ "version": 1, "etag", "fetchedAt", "entries" }`) and refreshed at most
//! every 6 hours with `If-None-Match`. A 304 keeps the cache; an answer that does not parse keeps the cache and logs one line.

use std::path::PathBuf;
use std::sync::Arc;

use futures::future::BoxFuture;
use parking_lot::Mutex;
use unimux_core::atomic_write::{AtomicWriteOptions, atomic_write};
use unimux_core::dev_overrides::DevOverrides;
use unimux_providers::blocklist::{self, BlockEntry};

use super::fetch::{FetchOutcome, JsonFetch};

/// Where the online copy lives (contract: the only blocklist address the app asks).
pub const ONLINE_URL: &str = "https://raw.githubusercontent.com/daven-team/unimux/main/resources/provider-blocklist.json";
/// Shortest time between two online lookups.
pub const REFRESH_EVERY_MS: i64 = 6 * 3_600_000;
const FILE_NAME: &str = "blocklist.json";

/// `MC_PROVIDER_BLOCKLIST_URL` (dev overrides) or [`ONLINE_URL`].
pub fn blocklist_url(overrides: &DevOverrides) -> String {
    overrides.provider_blocklist_url.clone().unwrap_or_else(|| ONLINE_URL.to_string())
}

#[derive(Default)]
struct Cache {
    etag: Option<String>,
    fetched_at: Option<i64>,
    entries: Vec<BlockEntry>,
    /// The file on disk has a newer format than this build knows: it is left as it is.
    read_only: bool,
    /// The last lookup (answered or not), so a failing network is not asked again before 6 hours have passed.
    last_attempt: Option<i64>,
}

pub struct BlocklistStore {
    file: PathBuf,
    fetch: Arc<dyn JsonFetch>,
    url: String,
    cache: Mutex<Cache>,
}

/// The cache file, if there is a readable one.
fn load(file: &std::path::Path) -> Cache {
    let Ok(text) = std::fs::read_to_string(file) else { return Cache::default() };
    let Ok(json) = serde_json::from_str::<serde_json::Value>(&text) else { return Cache::default() };
    match json.get("version").and_then(serde_json::Value::as_u64) {
        Some(1) => {}
        Some(v) if v > 1 => return Cache { read_only: true, ..Cache::default() },
        _ => return Cache::default(),
    }
    let Ok(entries) = blocklist::parse(&text) else { return Cache::default() };
    let fetched_at = json.get("fetchedAt").and_then(serde_json::Value::as_i64);
    Cache {
        etag: json.get("etag").and_then(serde_json::Value::as_str).map(str::to_string),
        fetched_at,
        entries,
        read_only: false,
        last_attempt: fetched_at,
    }
}

impl BlocklistStore {
    /// `dir` is `<data>/providers`; the cache file is read once here.
    pub fn new(dir: PathBuf, fetch: Arc<dyn JsonFetch>, url: String) -> Self {
        let file = dir.join(FILE_NAME);
        let cache = Mutex::new(load(&file));
        Self { file, fetch, url, cache }
    }

    /// The embedded entries, then the online ones that are not already listed (same provider and range).
    pub fn entries(&self) -> Vec<BlockEntry> {
        let mut out: Vec<BlockEntry> = blocklist::embedded().to_vec();
        for entry in &self.cache.lock().entries {
            if !out.iter().any(|e| e.provider == entry.provider && e.versions == entry.versions) {
                out.push(entry.clone());
            }
        }
        out
    }

    /// Asks for the online copy unless the last lookup was less than 6 hours ago.
    pub fn refresh(&self, now_ms: i64) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            let etag = {
                let mut cache = self.cache.lock();
                if cache.last_attempt.is_some_and(|t| (now_ms - t).abs() < REFRESH_EVERY_MS) {
                    return;
                }
                cache.last_attempt = Some(now_ms);
                cache.etag.clone()
            };
            match self.fetch.get(&self.url, etag.as_deref()).await {
                Ok(FetchOutcome::NotModified) => {
                    self.cache.lock().fetched_at = Some(now_ms);
                    self.save();
                }
                Ok(FetchOutcome::Body { text, etag }) => match blocklist::parse(&text) {
                    Ok(entries) => {
                        {
                            let mut cache = self.cache.lock();
                            cache.entries = entries;
                            cache.etag = etag;
                            cache.fetched_at = Some(now_ms);
                        }
                        self.save();
                    }
                    Err(e) => eprintln!("provider blocklist: online copy ignored: {e}"),
                },
                Err(e) => eprintln!("provider blocklist: lookup failed: {e}"),
            }
        })
    }

    fn save(&self) {
        let body = {
            let cache = self.cache.lock();
            if cache.read_only {
                return;
            }
            serde_json::json!({
                "version": 1,
                "etag": cache.etag,
                "fetchedAt": cache.fetched_at.unwrap_or(0),
                "entries": cache.entries,
            })
        };
        let result = self.file.parent().map_or(Ok(()), std::fs::create_dir_all).and_then(|()| {
            let text = serde_json::to_string_pretty(&body).map_err(std::io::Error::other)?;
            atomic_write(&self.file, text.as_bytes(), &AtomicWriteOptions::default())
        });
        if let Err(e) = result {
            eprintln!("provider blocklist: cache not saved: {e}");
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;

    use super::*;

    struct FakeFetch {
        answers: Mutex<VecDeque<Result<FetchOutcome, String>>>,
        calls: Mutex<usize>,
        last_etag: Mutex<Option<String>>,
    }

    impl FakeFetch {
        fn new(answers: Vec<Result<FetchOutcome, String>>) -> Self {
            Self { answers: Mutex::new(answers.into()), calls: Mutex::new(0), last_etag: Mutex::new(None) }
        }

        fn calls(&self) -> usize {
            *self.calls.lock()
        }

        fn last_etag(&self) -> Option<String> {
            self.last_etag.lock().clone()
        }
    }

    impl JsonFetch for FakeFetch {
        fn get(&self, _url: &str, etag: Option<&str>) -> BoxFuture<'static, Result<FetchOutcome, String>> {
            *self.calls.lock() += 1;
            *self.last_etag.lock() = etag.map(str::to_string);
            let answer = self.answers.lock().pop_front().unwrap_or_else(|| Err("no answer".into()));
            Box::pin(async move { answer })
        }
    }

    #[tokio::test]
    async fn online_copy_is_cached_with_etag_and_refreshed_at_most_every_six_hours() {
        let dir = tempfile::tempdir().unwrap();
        let fake = Arc::new(FakeFetch::new(vec![
            Ok(FetchOutcome::Body {
                text: r#"{"version":1,"entries":[{"provider":"qwen","versions":"<0.2.0","reason":"x","since":"2026-12-01"}]}"#
                    .into(),
                etag: Some("\"e1\"".into()),
            }),
            Ok(FetchOutcome::NotModified),
        ]));
        let store = BlocklistStore::new(dir.path().to_path_buf(), fake.clone(), "https://example.invalid/b.json".into());
        store.refresh(0).await;
        assert!(store.entries().iter().any(|e| e.provider == "qwen"));
        store.refresh(60_000).await;
        assert_eq!(fake.calls(), 1, "second refresh inside 6 h does not fetch");
        store.refresh(6 * 3_600_000 + 1).await;
        assert_eq!(fake.last_etag().as_deref(), Some("\"e1\""));
        let again = BlocklistStore::new(dir.path().to_path_buf(), fake.clone(), "https://example.invalid/b.json".into());
        assert!(again.entries().iter().any(|e| e.provider == "qwen"), "cache survives a restart");
    }

    #[tokio::test]
    async fn a_broken_answer_keeps_the_cache_and_a_newer_file_is_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let fake = Arc::new(FakeFetch::new(vec![
            Ok(FetchOutcome::Body {
                text: r#"{"version":1,"entries":[{"provider":"qwen","versions":"<0.2.0","reason":"x","since":"2026-12-01"}]}"#
                    .into(),
                etag: None,
            }),
            Ok(FetchOutcome::Body { text: "[]".into(), etag: Some("\"e2\"".into()) }),
        ]));
        let store = BlocklistStore::new(dir.path().to_path_buf(), fake.clone(), "u".into());
        store.refresh(0).await;
        store.refresh(REFRESH_EVERY_MS).await;
        assert_eq!(fake.calls(), 2);
        assert!(store.entries().iter().any(|e| e.provider == "qwen"));
        let saved: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(dir.path().join("blocklist.json")).unwrap()).unwrap();
        assert_eq!(saved["etag"], serde_json::Value::Null);

        let newer = r#"{"version":2,"rules":[]}"#;
        std::fs::write(dir.path().join("blocklist.json"), newer).unwrap();
        let fake = Arc::new(FakeFetch::new(vec![Ok(FetchOutcome::NotModified)]));
        let store = BlocklistStore::new(dir.path().to_path_buf(), fake, "u".into());
        store.refresh(0).await;
        assert_eq!(std::fs::read_to_string(dir.path().join("blocklist.json")).unwrap(), newer);
    }

    #[test]
    fn the_url_comes_from_the_override_or_the_contract() {
        assert_eq!(blocklist_url(&DevOverrides::default()), ONLINE_URL);
        let o = DevOverrides { provider_blocklist_url: Some("http://127.0.0.1:9/b.json".into()), ..DevOverrides::default() };
        assert_eq!(blocklist_url(&o), "http://127.0.0.1:9/b.json");
    }
}
