//! `<data>/providers/models.json`: the last model list each provider's CLI reported,
//! `{ "version": 1, "providers": { "<id>": { "at": <ms>, "askedAt"?, "version"?, "account"?, "models": [ModelInfo...],
//! "others"?: [...] } } }`. `version` is that of the CLI, `account` a digest that tells one account and environment from the next.
//! `others` has the lists of the accounts before this one, the last first; earlier builds know only the first and drop them. A
//! file with `version > 1` is read but never written.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use parking_lot::Mutex;
use serde_json::{Map, Value, json};
use unimux_chat::{ModelInfo, ModelsOf, SavedModels};
use unimux_core::atomic_write::{AtomicWriteOptions, atomic_write};

const FILE_NAME: &str = "models.json";
/// Enough for the accounts a user moves between; a change of the settings makes one more.
const MAX_OTHERS: usize = 7;

#[derive(Default)]
struct File {
    read_only: bool,
    providers: Map<String, Value>,
    /// By provider and account whose list was told in this run.
    told: HashSet<(String, String)>,
}

/// Takes the entry of `account` out of those of a provider.
fn take_entry(entries: &mut Vec<Value>, account: &str) -> Option<Value> {
    let at = entries.iter().position(|entry| entry["account"] == account)?;
    Some(entries.remove(at))
}

/// The entries of a provider, that of its last account first.
fn entries_of(mut entry: Value) -> Vec<Value> {
    let others = entry.as_object_mut().and_then(|entry| entry.shift_remove("others"));
    let others = others.and_then(|mut others| others.as_array_mut().map(std::mem::take)).unwrap_or_default();
    std::iter::once(entry).chain(others).collect()
}

/// The file at `path`: missing or unreadable is an empty, writable one.
fn load(path: &Path) -> File {
    let json = std::fs::read_to_string(path).ok().and_then(|text| serde_json::from_str::<Value>(&text).ok());
    let Some(json) = json else { return File::default() };
    let Some(version @ 1..) = json.get("version").and_then(Value::as_u64) else { return File::default() };
    let providers = json.get("providers").and_then(Value::as_object).cloned().unwrap_or_default();
    File { read_only: version > 1, providers, told: HashSet::new() }
}

pub struct ModelStore {
    path: PathBuf,
    /// Read on the first use.
    file: Mutex<Option<File>>,
}

impl ModelStore {
    /// `dir` is `<data>/providers`.
    pub fn new(dir: PathBuf) -> Self {
        Self { path: dir.join(FILE_NAME), file: Mutex::new(None) }
    }

    /// The list of a provider that `account` got.
    pub fn get(&self, id: &str, account: &str) -> Option<SavedModels> {
        let mut file = self.file.lock();
        let file = file.get_or_insert_with(|| load(&self.path));
        let entry = take_entry(&mut entries_of(file.providers.get(id)?.clone()), account)?;
        // One model a newer version writes in another shape does not cost the others.
        let models = entry["models"].as_array()?.iter().filter_map(|m| serde_json::from_value(m.clone()).ok()).collect();
        Some(SavedModels {
            version: entry["version"].as_str().map(str::to_string),
            at: entry["at"].as_i64().unwrap_or(0),
            asked_at: entry["askedAt"].as_i64(),
            is_of_this_run: file.told.contains(&(id.into(), account.into())),
            models,
        })
    }

    /// Replaces the list of a provider for one account. A failed write keeps it for this run only.
    pub fn store(&self, id: &str, of: &ModelsOf, models: &[ModelInfo], now_ms: i64, asked_at: Option<i64>) {
        let mut entry = json!({ "at": now_ms, "account": of.account, "models": models });
        if let Some(version) = &of.version {
            entry["version"] = json!(version);
        }
        if let Some(asked_at) = asked_at {
            entry["askedAt"] = json!(asked_at);
        }
        let mut file = self.file.lock();
        let file = file.get_or_insert_with(|| load(&self.path));
        let mut others = file.providers.get(id).cloned().map(entries_of).unwrap_or_default();
        take_entry(&mut others, &of.account);
        // Written before the lists had an account: nobody gets it.
        others.retain(|other| other["account"].is_string());
        others.truncate(MAX_OTHERS);
        if !others.is_empty() {
            entry["others"] = json!(others);
        }
        file.providers.insert(id.to_string(), entry);
        file.told.insert((id.to_string(), of.account.clone()));
        self.write(file);
    }

    /// Nobody can tell whether the lists of a provider are still those of its user.
    pub fn forget(&self, id: &str) {
        let mut file = self.file.lock();
        let file = file.get_or_insert_with(|| load(&self.path));
        file.told.retain(|(of, _)| of != id);
        if file.providers.shift_remove(id).is_some() {
            self.write(file);
        }
    }

    fn write(&self, file: &File) {
        if file.read_only {
            return;
        }
        let body = json!({ "version": 1, "providers": file.providers });
        let result = self.path.parent().map_or(Ok(()), std::fs::create_dir_all).and_then(|()| {
            let text = serde_json::to_string_pretty(&body).map_err(std::io::Error::other)?;
            atomic_write(&self.path, text.as_bytes(), &AtomicWriteOptions::default())
        });
        if let Err(e) = result {
            eprintln!("provider models: not saved: {e}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn model(id: &str) -> ModelInfo {
        ModelInfo { id: id.into(), label: id.to_uppercase(), efforts: vec!["low".into()], ..ModelInfo::default() }
    }

    #[test]
    fn a_list_survives_a_restart_for_its_account_and_a_newer_file_is_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let store = || ModelStore::new(dir.path().join("providers"));
        let first = store();
        assert_eq!(first.get("gemini", "a"), None);
        first.store("gemini", &ModelsOf::new(Some("1.2.0"), "a"), &[model("m1")], 7, Some(6));
        let (version, models) = (Some("1.2.0".to_string()), vec![model("m1")]);
        let saved = SavedModels { version, at: 7, asked_at: Some(6), is_of_this_run: true, models };
        assert_eq!(first.get("gemini", "a"), Some(saved.clone()));
        assert_eq!(first.get("gemini", "b"), None, "another account has its own models");
        assert_eq!(store().get("gemini", "a"), Some(SavedModels { is_of_this_run: false, ..saved }));

        first.forget("gemini");
        assert_eq!((first.get("gemini", "a"), store().get("gemini", "a")), (None, None));

        let path = dir.path().join("providers").join(FILE_NAME);
        let newer = r#"{"version":2,"providers":{"gemini":{"account":"a","models":[{"id":"x","label":"X"},{"name":"y"}]}}}"#;
        std::fs::write(&path, newer).unwrap();
        let store = store();
        assert_eq!(store.get("gemini", "a").unwrap().models.len(), 1);
        store.store("gemini", &ModelsOf::default(), &[], 8, None);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), newer);
    }

    #[test]
    fn the_lists_of_the_accounts_before_stay_and_the_oldest_goes() {
        let dir = tempfile::tempdir().unwrap();
        let store = || ModelStore::new(dir.path().into());
        let first = store();
        let save = |account: &str, id: &str, now| {
            first.store("claude", &ModelsOf::new(None, account), &[model(id)], now, None);
        };
        save("a", "of-a", 1);
        save("b", "of-b", 2);
        save("a", "of-a2", 3);
        let ids = |store: &ModelStore, account: &str| store.get("claude", account).map(|saved| saved.models[0].id.clone());
        for store in [&first, &store()] {
            assert_eq!((ids(store, "a").as_deref(), ids(store, "b").as_deref()), (Some("of-a2"), Some("of-b")));
        }
        for n in 0..MAX_OTHERS as i64 {
            save(&format!("c{n}"), "of-c", 4 + n);
        }
        assert_eq!((ids(&first, "b"), ids(&first, "a").as_deref()), (None, Some("of-a2")));
        // What an earlier build reads is the list of the last account.
        let text = std::fs::read_to_string(dir.path().join(FILE_NAME)).unwrap();
        let json: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(json["providers"]["claude"]["account"], format!("c{}", MAX_OTHERS - 1));
        first.forget("claude");
        assert_eq!((ids(&first, "a"), ids(&store(), "c0")), (None, None));
    }

    /// Written before the lists had an account: nobody knows whose it is.
    #[test]
    fn a_list_without_an_account_is_not_shown() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join(FILE_NAME),
            r#"{"version":1,"providers":{"pi":{"at":7,"models":[{"id":"m","label":"M"}]}}}"#,
        )
        .unwrap();
        assert_eq!(ModelStore::new(dir.path().into()).get("pi", ""), None);
    }
}
