//! `<data>/providers/models.json`: the last model list each provider's CLI reported,
//! `{ "version": 1, "providers": { "<id>": { "at": <ms>, "models": [ModelInfo...] } } }`. A file with `version > 1` is read
//! but never written.

use std::path::{Path, PathBuf};

use parking_lot::Mutex;
use serde_json::{Map, Value, json};
use unimux_core::atomic_write::{AtomicWriteOptions, atomic_write};

const FILE_NAME: &str = "models.json";

#[derive(Default)]
struct File {
    read_only: bool,
    providers: Map<String, Value>,
}

/// The file at `path`: missing or unreadable is an empty, writable one.
fn load(path: &Path) -> File {
    let json = std::fs::read_to_string(path).ok().and_then(|text| serde_json::from_str::<Value>(&text).ok());
    let Some(json) = json else { return File::default() };
    let Some(version @ 1..) = json.get("version").and_then(Value::as_u64) else { return File::default() };
    let providers = json.get("providers").and_then(Value::as_object).cloned().unwrap_or_default();
    File { read_only: version > 1, providers }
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

    /// The models of a provider; empty when none were stored.
    pub fn get(&self, id: &str) -> Vec<Value> {
        let mut file = self.file.lock();
        let file = file.get_or_insert_with(|| load(&self.path));
        file.providers.get(id).and_then(|p| p.get("models")).and_then(Value::as_array).cloned().unwrap_or_default()
    }

    /// Replaces the models of a provider. A failed write keeps the list for this run only.
    pub fn store(&self, id: &str, models: Vec<Value>, now_ms: i64) {
        let mut file = self.file.lock();
        let file = file.get_or_insert_with(|| load(&self.path));
        file.providers.insert(id.to_string(), json!({ "at": now_ms, "models": models }));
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

    #[test]
    fn models_survive_a_restart_and_a_newer_file_is_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let store = ModelStore::new(dir.path().join("providers"));
        assert!(store.get("gemini").is_empty());
        let models = vec![json!({ "id": "m1", "label": "M1", "default": true })];
        store.store("gemini", models.clone(), 7);
        let path = dir.path().join("providers").join(FILE_NAME);
        let text: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(text, json!({ "version": 1, "providers": { "gemini": { "at": 7, "models": models } } }));
        assert_eq!(ModelStore::new(dir.path().join("providers")).get("gemini"), models);

        let newer = r#"{"version":2,"providers":{"gemini":{"models":[{"id":"x"}]}}}"#;
        std::fs::write(&path, newer).unwrap();
        let store = ModelStore::new(dir.path().join("providers"));
        assert_eq!(store.get("gemini"), [json!({ "id": "x" })]);
        store.store("gemini", Vec::new(), 8);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), newer);
    }
}
