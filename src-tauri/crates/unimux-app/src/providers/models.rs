//! `<data>/providers/models.json`: the last model list each provider's CLI reported,
//! `{ "version": 1, "providers": { "<id>": { "at": <ms>, "version"?, "account"?, "models": [ModelInfo...] } } }`. `version` is that
//! of the CLI, `account` a digest that tells one account and environment from the next. A file with `version > 1` is read but
//! never written.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use parking_lot::Mutex;
use serde_json::{Map, Value, json};
use unimux_chat::{ModelInfo, ModelsOf, SavedModels};
use unimux_core::atomic_write::{AtomicWriteOptions, atomic_write};

const FILE_NAME: &str = "models.json";

#[derive(Default)]
struct File {
    read_only: bool,
    providers: Map<String, Value>,
    /// Whose list was told in this run.
    told: HashSet<String>,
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
        let entry = file.providers.get(id).filter(|entry| entry["account"] == account)?;
        // One model a newer version writes in another shape does not cost the others.
        let models = entry["models"].as_array()?.iter().filter_map(|m| serde_json::from_value(m.clone()).ok()).collect();
        Some(SavedModels {
            version: entry["version"].as_str().map(str::to_string),
            at: entry["at"].as_i64().unwrap_or(0),
            is_of_this_run: file.told.contains(id),
            models,
        })
    }

    /// Replaces the list of a provider. A failed write keeps it for this run only.
    pub fn store(&self, id: &str, of: &ModelsOf, models: &[ModelInfo], now_ms: i64) {
        let mut entry = json!({ "at": now_ms, "account": of.account, "models": models });
        if let Some(version) = &of.version {
            entry["version"] = json!(version);
        }
        let mut file = self.file.lock();
        let file = file.get_or_insert_with(|| load(&self.path));
        file.providers.insert(id.to_string(), entry);
        file.told.insert(id.to_string());
        self.write(file);
    }

    /// Nobody can tell whether the list of a provider is still that of its user.
    pub fn forget(&self, id: &str) {
        let mut file = self.file.lock();
        let file = file.get_or_insert_with(|| load(&self.path));
        file.told.remove(id);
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
        first.store("gemini", &ModelsOf::new(Some("1.2.0"), "a"), &[model("m1")], 7);
        let saved = SavedModels { version: Some("1.2.0".into()), at: 7, is_of_this_run: true, models: vec![model("m1")] };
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
        store.store("gemini", &ModelsOf::default(), &[], 8);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), newer);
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
