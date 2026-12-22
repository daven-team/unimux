//! The newest published version of each provider's CLI (`update.versionSource` of the registry), asked at most every 6 hours
//! per provider and on demand, cached in `<data>/providers/versions.json`
//! (`{ "version": 1, "entries": { "<id>": { "version", "checkedAt", "source" } } }`). A failed lookup keeps the last value.
//! `MC_PROVIDER_VERSIONS_FILE` (check builds) answers instead of the network.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use futures::StreamExt;
use futures::future::BoxFuture;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use unimux_core::atomic_write::{AtomicWriteOptions, atomic_write};
use unimux_providers::registry;
use unimux_providers::version::{parse_latest, version_source_url};

use super::fetch::{FetchOutcome, JsonFetch};
use super::program_id;

/// Shortest time between two lookups of one provider (unless the user asks).
pub const LOOKUP_EVERY_MS: i64 = 6 * 3_600_000;
/// Lookups that run at once.
const PARALLEL: usize = 3;
const FILE_NAME: &str = "versions.json";
const NO_SOURCE: &str = "none";

/// Contract 7.3 `LatestVersion`: `version` null = not known, `checked_at` 0 = never looked up.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LatestVersion {
    pub version: Option<String>,
    pub checked_at: i64,
    pub source: String,
}

#[derive(Default)]
struct Cache {
    entries: BTreeMap<String, LatestVersion>,
    /// The last lookup of a provider (answered or not), so a failing network is not asked again on every call.
    attempts: BTreeMap<String, i64>,
    /// The file on disk has a newer format than this build knows: it is left as it is.
    read_only: bool,
}

fn load(file: &Path) -> Cache {
    let json = std::fs::read_to_string(file).ok().and_then(|text| serde_json::from_str::<Value>(&text).ok());
    let Some(json) = json else { return Cache::default() };
    let read_only = json.get("version").and_then(Value::as_u64).is_some_and(|v| v > 1);
    let mut entries = BTreeMap::new();
    for (id, entry) in json.get("entries").and_then(Value::as_object).into_iter().flatten() {
        // A provider whose source changed since is asked again.
        if let Ok(entry) = serde_json::from_value::<LatestVersion>(entry.clone())
            && entry.source == source_of(id)
        {
            entries.insert(id.clone(), entry);
        }
    }
    let attempts = entries.iter().map(|(id, e)| (id.clone(), e.checked_at)).collect();
    Cache { entries, attempts, read_only }
}

/// Where a provider publishes its versions; an endpoint runs OpenCode, the user's own command has no source.
fn source_of(id: &str) -> &'static str {
    registry().get(program_id(id)).map_or(NO_SOURCE, |d| d.update.version_source.as_str())
}

pub struct VersionStore {
    file: PathBuf,
    fetch: Arc<dyn JsonFetch>,
    override_file: Option<PathBuf>,
    cache: Mutex<Cache>,
}

impl VersionStore {
    /// `dir` is `<data>/providers`; the cache file is read once here. `override_file` replaces the lookups with a JSON map
    /// `{ "<id>": "<version>" }` (and leaves the cache file alone).
    pub fn new(dir: PathBuf, fetch: Arc<dyn JsonFetch>, override_file: Option<PathBuf>) -> Self {
        let file = dir.join(FILE_NAME);
        let cache = if override_file.is_some() { Cache::default() } else { load(&file) };
        Self { file, fetch, override_file, cache: Mutex::new(cache) }
    }

    /// What is known about `ids` without a lookup.
    pub fn cached(&self, ids: &[String]) -> BTreeMap<String, LatestVersion> {
        let cache = self.cache.lock();
        let unknown = |id: &str| LatestVersion { version: None, checked_at: 0, source: source_of(id).to_string() };
        ids.iter().map(|id| (id.clone(), cache.entries.get(id).cloned().unwrap_or_else(|| unknown(id)))).collect()
    }

    /// Provider id -> newest version, for every provider that has one.
    pub fn versions(&self) -> BTreeMap<String, String> {
        let cache = self.cache.lock();
        cache.entries.iter().filter_map(|(id, e)| Some((id.clone(), e.version.clone()?))).collect()
    }

    /// [`Self::cached`] after asking for the versions older than 6 hours (`force`: all of `ids`), three at a time.
    pub fn latest(&self, ids: &[String], force: bool, now_ms: i64) -> BoxFuture<'_, BTreeMap<String, LatestVersion>> {
        let ids = ids.to_vec();
        Box::pin(async move {
            let due = self.take_due(&ids, force, now_ms);
            if let Some(file) = &self.override_file {
                self.read_override(file, due, now_ms);
            } else if !due.is_empty() {
                let lookups = due.into_iter().map(|id| async move {
                    let version = self.look_up(source_of(&id)).await;
                    (id, version)
                });
                let answers: Vec<_> = futures::stream::iter(lookups).buffer_unordered(PARALLEL).collect().await;
                let mut changed = false;
                for (id, answer) in answers {
                    match answer {
                        Ok(version) => {
                            self.put(id, Some(version), now_ms);
                            changed = true;
                        }
                        Err(e) => eprintln!("provider versions: {id}: {e}"),
                    }
                }
                if changed {
                    self.save();
                }
            }
            self.cached(&ids)
        })
    }

    /// The ids to ask now, marked as asked, so a second call in the meantime does not ask again.
    fn take_due(&self, ids: &[String], force: bool, now_ms: i64) -> Vec<String> {
        let mut cache = self.cache.lock();
        let mut due = Vec::new();
        for id in ids.iter().filter(|id| source_of(id) != NO_SOURCE) {
            let recent = cache.attempts.get(id).is_some_and(|at| (now_ms - at).abs() < LOOKUP_EVERY_MS);
            if self.override_file.is_some() || force || !recent {
                cache.attempts.insert(id.clone(), now_ms);
                due.push(id.clone());
            }
        }
        due
    }

    fn put(&self, id: String, version: Option<String>, now_ms: i64) {
        let source = source_of(&id).to_string();
        self.cache.lock().entries.insert(id, LatestVersion { version, checked_at: now_ms, source });
    }

    fn read_override(&self, file: &Path, ids: Vec<String>, now_ms: i64) {
        let text = std::fs::read_to_string(file).unwrap_or_default();
        let map: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
        for id in ids {
            let version = map.get(&id).and_then(Value::as_str).map(str::to_string);
            self.put(id, version, now_ms);
        }
    }

    async fn look_up(&self, source: &str) -> Result<String, String> {
        let url = version_source_url(source).ok_or("no address for the version source")?;
        match self.fetch.get(&url, None).await? {
            FetchOutcome::Body { text, .. } => parse_latest(source, &text).ok_or_else(|| "no version in the answer".into()),
            FetchOutcome::NotModified => Err("unexpected 304".into()),
        }
    }

    fn save(&self) {
        let body = {
            let cache = self.cache.lock();
            if cache.read_only {
                return;
            }
            json!({ "version": 1, "entries": cache.entries })
        };
        let result = self.file.parent().map_or(Ok(()), std::fs::create_dir_all).and_then(|()| {
            let text = serde_json::to_string_pretty(&body).map_err(std::io::Error::other)?;
            atomic_write(&self.file, text.as_bytes(), &AtomicWriteOptions::default())
        });
        if let Err(e) = result {
            eprintln!("provider versions: cache not saved: {e}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::fetch::fake::FakeFetch;
    use super::*;

    fn body(text: &str) -> Result<FetchOutcome, String> {
        Ok(FetchOutcome::Body { text: text.into(), etag: None })
    }

    #[tokio::test]
    async fn latest_versions_are_cached_for_six_hours_and_can_come_from_a_file() {
        let dir = tempfile::tempdir().unwrap();
        let fake = Arc::new(FakeFetch::new(vec![body(r#"{"version":"0.12.0"}"#), body(r#"{"version":"0.13.0"}"#)]));
        let store = VersionStore::new(dir.path().to_path_buf(), fake.clone(), None);
        let ids = vec!["gemini".to_string()];
        assert_eq!(store.latest(&ids, false, 0).await["gemini"].version.as_deref(), Some("0.12.0"));
        assert_eq!(store.latest(&ids, false, 3_600_000).await["gemini"].version.as_deref(), Some("0.12.0"));
        assert_eq!(fake.calls(), 1);
        assert_eq!(store.latest(&ids, true, 3_600_001).await["gemini"].version.as_deref(), Some("0.13.0"));
        let file = dir.path().join("fake-versions.json");
        std::fs::write(&file, r#"{"gemini":"9.9.9"}"#).unwrap();
        let fixed = VersionStore::new(dir.path().join("b"), fake.clone(), Some(file));
        assert_eq!(fixed.latest(&ids, true, 0).await["gemini"].version.as_deref(), Some("9.9.9"));
        assert_eq!(fixed.latest(&["qwen".to_string()], false, 0).await["qwen"].version, None);
        assert_eq!(fake.calls(), 2, "the file replaces the network");
        assert!(!dir.path().join("b").exists(), "and leaves the cache file alone");
    }

    #[tokio::test]
    async fn a_failed_lookup_keeps_the_last_value_and_waits_for_the_next_window() {
        let dir = tempfile::tempdir().unwrap();
        let ids: Vec<String> = ["gemini", "cursor"].map(String::from).to_vec();
        let fake = Arc::new(FakeFetch::new(vec![body(r#"{"version":"0.12.0"}"#), Err("offline".into()), body("<html>")]));
        let store = VersionStore::new(dir.path().to_path_buf(), fake.clone(), None);
        let first = store.latest(&ids, false, 0).await;
        assert_eq!(first["cursor"], LatestVersion { version: None, checked_at: 0, source: "none".into() });
        assert_eq!(fake.calls(), 1, "a provider without a source is never asked");
        store.latest(&ids, false, LOOKUP_EVERY_MS).await;
        store.latest(&ids, false, LOOKUP_EVERY_MS + 1).await;
        assert_eq!(fake.calls(), 2, "the failed lookup counts for the next 6 hours");
        let kept = store.latest(&ids, true, LOOKUP_EVERY_MS + 2).await;
        assert_eq!((kept["gemini"].version.as_deref(), kept["gemini"].checked_at), (Some("0.12.0"), 0));

        let again = VersionStore::new(dir.path().to_path_buf(), fake.clone(), None);
        assert_eq!(again.versions(), BTreeMap::from([("gemini".to_string(), "0.12.0".to_string())]));
        assert_eq!(again.latest(&ids, false, 1).await["gemini"].version.as_deref(), Some("0.12.0"));
        assert_eq!(fake.calls(), 3, "the cache survives a restart");
    }

    #[tokio::test]
    async fn a_newer_file_is_read_but_never_written_and_a_changed_source_is_asked_again() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        let entry = |source: &str| json!({ "version": "0.1.0", "checkedAt": 5, "source": source });
        let newer = json!({ "version": 2, "entries": { "gemini": entry("npm:@google/gemini-cli"), "qwen": entry("npm:old") } });
        std::fs::write(&path, newer.to_string()).unwrap();
        let fake = Arc::new(FakeFetch::new(vec![body(r#"{"version":"0.2.0"}"#)]));
        let store = VersionStore::new(dir.path().to_path_buf(), fake.clone(), None);
        let found = store.latest(&["gemini".to_string(), "qwen".to_string()], false, 6).await;
        assert_eq!(found["gemini"].version.as_deref(), Some("0.1.0"));
        assert_eq!(found["qwen"].version.as_deref(), Some("0.2.0"));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), newer.to_string());
    }
}
