//! The version each program printed last (`<data>/providers/program-versions.json`), for the providers whose arguments follow
//! it: a program that is too slow to answer keeps the version it told before, as long as its file is the same one.
//! `{ "version": 1, "programs": { "<path>": { "stamp": "...", "version": "1.19.6" } } }`. A file with `version > 1` is read but
//! never written.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use unimux_core::atomic_write::{AtomicWriteOptions, atomic_write};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Program {
    /// Where the file really is, its size and time ([`super::CliDeps::file_stamp`]).
    stamp: String,
    version: String,
}

#[derive(Default)]
struct File {
    read_only: bool,
    programs: BTreeMap<String, Program>,
}

/// Missing or unreadable is an empty, writable one.
fn load(path: &Path) -> File {
    let json = std::fs::read_to_string(path).ok().and_then(|text| serde_json::from_str::<Value>(&text).ok());
    let Some(json) = json else { return File::default() };
    let programs = json.get("programs").and_then(Value::as_object).into_iter().flatten();
    File {
        read_only: json.get("version").and_then(Value::as_u64).is_some_and(|v| v > 1),
        programs: programs.filter_map(|(path, p)| Some((path.clone(), serde_json::from_value(p.clone()).ok()?))).collect(),
    }
}

pub(super) struct KnownVersions {
    /// None: only for this run.
    path: Option<PathBuf>,
    /// Read on the first use.
    file: Mutex<Option<File>>,
}

impl KnownVersions {
    pub fn new(path: Option<PathBuf>) -> Self {
        Self { path, file: Mutex::new(None) }
    }

    fn with<T>(&self, run: impl FnOnce(&mut File) -> T) -> T {
        run(self.file.lock().get_or_insert_with(|| self.path.as_deref().map(load).unwrap_or_default()))
    }

    /// The version the program at `path` told while its file had this `stamp`.
    pub fn get(&self, path: &str, stamp: &str) -> Option<String> {
        self.with(|file| file.programs.get(path).filter(|p| p.stamp == stamp).map(|p| p.version.clone()))
    }

    /// A failed write keeps the version for this run only.
    pub fn set(&self, path: &str, stamp: &str, version: &str) {
        self.with(|file| {
            let program = Program { stamp: stamp.to_string(), version: version.to_string() };
            if file.programs.get(path) == Some(&program) {
                return;
            }
            file.programs.insert(path.to_string(), program);
            let Some(target) = self.path.as_deref().filter(|_| !file.read_only) else { return };
            let body = json!({ "version": 1, "programs": file.programs });
            let result = target.parent().map_or(Ok(()), std::fs::create_dir_all).and_then(|()| {
                let text = serde_json::to_string_pretty(&body).map_err(std::io::Error::other)?;
                atomic_write(target, text.as_bytes(), &AtomicWriteOptions::default())
            });
            if let Err(e) = result {
                eprintln!("program versions: not saved: {e}");
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_survive_a_restart_for_the_same_file_only_and_a_newer_list_is_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("providers").join("program-versions.json");
        let open = || KnownVersions::new(Some(path.clone()));
        open().set("/bin/opencode", "s1", "1.19.6");
        assert_eq!(open().get("/bin/opencode", "s1").as_deref(), Some("1.19.6"));
        assert_eq!(open().get("/bin/opencode", "s2"), None, "the file was replaced");
        assert_eq!(open().get("/opt/opencode", "s1"), None);

        let newer = r#"{"version":2,"programs":{"/bin/a":{"stamp":"s","version":"1.0.0","more":1},"/bin/b":7}}"#;
        std::fs::write(&path, newer).unwrap();
        let known = open();
        assert_eq!(known.get("/bin/a", "s").as_deref(), Some("1.0.0"));
        known.set("/bin/a", "s", "2.0.0");
        assert_eq!(known.get("/bin/a", "s").as_deref(), Some("2.0.0"));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), newer);

        std::fs::write(&path, "not json").unwrap();
        assert_eq!(open().get("/bin/a", "s"), None);
    }
}
