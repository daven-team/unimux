//! `<data>/desk.json`: what the user chose for this computer (`Behaviour` of src/shared/desk.ts). Not `state.json`: 1.2.8
//! never sees it, and a dragged dock does not send the whole state to every window. Keys this version does not know stay in
//! the file, also inside `dock` and `island`; a file that is no JSON is put aside and the defaults count.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use unimux_core::atomic_write::{AtomicWriteOptions, atomic_write};
use unimux_core::json_file::{JsonRead, backup_path, read_json_file};

/// Agents with a fixed seat; more than the dock can show would only grow the file.
const MAX_PINS: usize = 50;
/// The length of an agent ref or the name of a screen.
const MAX_TEXT: usize = 400;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Edge {
    Left,
    #[default]
    Right,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum KeepAwake {
    #[default]
    Working,
    Always,
    Never,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DockChoice {
    pub on: bool,
    /// `None`: nobody pinned anything yet. An empty list: the user wants none.
    pub pins: Option<Vec<String>>,
    /// The name of the monitor it was dragged to.
    pub screen: Option<String>,
    pub edge: Edge,
    /// Its middle on the free height, 0 (top) to 1 (bottom).
    pub offset: f64,
    /// It goes behind the edge when a window needs its place, and comes back under the pointer.
    pub auto_hide: bool,
    /// Epoch ms.
    pub hidden_until: i64,
}

impl Default for DockChoice {
    fn default() -> Self {
        Self { on: true, pins: None, screen: None, edge: Edge::default(), offset: 0.5, auto_hide: false, hidden_until: 0 }
    }
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IslandChoice {
    pub on: bool,
    /// Epoch ms.
    pub hidden_until: i64,
    /// The displays it is on: `None` for all of them, [`MAIN`] for the main one, else the name of one.
    pub screens: Option<String>,
}

/// The main display, whichever that is.
pub const MAIN: &str = "main";

impl Default for IslandChoice {
    fn default() -> Self {
        Self { on: true, hidden_until: 0, screens: None }
    }
}

/// The values in effect.
#[derive(Debug, Clone, PartialEq, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Behaviour {
    pub dock: DockChoice,
    pub island: IslandChoice,
    /// `None`: nobody chose.
    pub background: Option<bool>,
    pub keep_awake: KeepAwake,
    pub graphics: Option<String>,
    pub background_notice_seen: bool,
    pub dock_notice_seen: bool,
}

/// What a value has to be. A switch that is on by default stores only `false`.
enum Rule {
    OnUnlessFalse,
    Flag,
    OnlyTrue,
    OneOf(&'static [&'static str]),
    Text,
    Texts,
    /// 0 to 1.
    Share,
    Time,
}

const RULES: &[(&str, Option<&str>, Rule)] = &[
    ("dock", Some("on"), Rule::OnUnlessFalse),
    ("dock", Some("pins"), Rule::Texts),
    ("dock", Some("screen"), Rule::Text),
    ("dock", Some("edge"), Rule::OneOf(&["left", "right"])),
    ("dock", Some("offset"), Rule::Share),
    ("dock", Some("autoHide"), Rule::Flag),
    ("dock", Some("hiddenUntil"), Rule::Time),
    ("island", Some("on"), Rule::OnUnlessFalse),
    ("island", Some("hiddenUntil"), Rule::Time),
    ("island", Some("screens"), Rule::Text),
    ("background", None, Rule::Flag),
    ("keepAwake", None, Rule::OneOf(&["working", "always", "never"])),
    ("graphics", None, Rule::OneOf(&["off"])),
    ("backgroundNoticeSeen", None, Rule::OnlyTrue),
    ("dockNoticeSeen", None, Rule::OnlyTrue),
];

/// `value` as it is stored: `Ok(None)` for one that says the default, `Err` for one that does not fit.
fn stored(rule: &Rule, value: &Value) -> Result<Option<Value>, ()> {
    let text = |value: &Value| value.as_str().filter(|t| !t.is_empty() && t.len() <= MAX_TEXT).map(str::to_string);
    let kept = match rule {
        _ if value.is_null() => None,
        Rule::OnUnlessFalse => (!value.as_bool().ok_or(())?).then_some(json!(false)),
        Rule::Flag => Some(json!(value.as_bool().ok_or(())?)),
        Rule::OnlyTrue => Some(value.clone()).filter(|v| *v == json!(true)).ok_or(()).map(Some)?,
        Rule::OneOf(values) => {
            Some(value.clone()).filter(|v| v.as_str().is_some_and(|v| values.contains(&v))).ok_or(()).map(Some)?
        }
        Rule::Text => Some(json!(text(value).ok_or(())?)),
        Rule::Texts => {
            let mut all: Vec<String> = Vec::new();
            for one in value.as_array().ok_or(())? {
                let one = text(one).ok_or(())?;
                if !all.contains(&one) {
                    all.push(one);
                }
            }
            all.truncate(MAX_PINS);
            Some(json!(all))
        }
        Rule::Share => Some(json!(value.as_f64().filter(|v| (0.0..=1.0).contains(v)).ok_or(())?)),
        Rule::Time => Some(json!(value.as_i64().filter(|v| *v > 0).ok_or(())?)),
    };
    Ok(kept)
}

/// Only what this version knows and can use.
fn known(file: &Map<String, Value>) -> Value {
    let mut out = Map::new();
    for (group, field, rule) in RULES {
        let value = match field {
            Some(field) => file.get(*group).and_then(|g| g.get(*field)),
            None => file.get(*group),
        };
        let Some(value) = value.and_then(|value| stored(rule, value).ok().flatten()) else { continue };
        match field {
            Some(field) => out.entry(*group).or_insert_with(|| json!({}))[*field] = value,
            None => {
                out.insert((*group).to_string(), value);
            }
        }
    }
    Value::Object(out)
}

/// `patch` (`BehaviourPatch`) into the file: null puts a value back to its default. Nothing changes when a key or a value of
/// it is wrong.
fn patched(file: &Map<String, Value>, patch: &Value) -> Result<Map<String, Value>, String> {
    let mut next = file.clone();
    let rule_of =
        |group: &str, field: Option<&str>| RULES.iter().find(|(g, f, _)| *g == group && *f == field).map(|(_, _, rule)| rule);
    let put = |into: &mut Map<String, Value>, key: &str, value: Option<Value>| match value {
        Some(value) => into.insert(key.to_string(), value),
        None => into.remove(key),
    };
    for (key, value) in patch.as_object().ok_or("behaviour: not an object")? {
        if let Some(rule) = rule_of(key, None) {
            let value = stored(rule, value).map_err(|()| format!("behaviour: bad value of {key}"))?;
            put(&mut next, key, value);
            continue;
        }
        if !RULES.iter().any(|(group, ..)| group == key) {
            return Err(format!("behaviour: unknown key {key}"));
        }
        let mut group = next.get(key).and_then(Value::as_object).cloned().unwrap_or_default();
        if value.is_null() {
            group.retain(|field, _| rule_of(key, Some(field)).is_none());
        } else {
            for (field, value) in value.as_object().ok_or_else(|| format!("behaviour: {key} is not an object"))? {
                let rule = rule_of(key, Some(field)).ok_or_else(|| format!("behaviour: unknown key {key}.{field}"))?;
                let value = stored(rule, value).map_err(|()| format!("behaviour: bad value of {key}.{field}"))?;
                put(&mut group, field, value);
            }
        }
        put(&mut next, key, Some(Value::Object(group)).filter(|g| g.as_object().is_some_and(|g| !g.is_empty())));
    }
    Ok(next)
}

type Listener = Arc<dyn Fn(&Value) + Send + Sync>;

pub struct DeskStore {
    file: PathBuf,
    /// `None`: not read yet, or it could not be read now.
    kept: Mutex<Option<Map<String, Value>>>,
    listeners: Mutex<Vec<Listener>>,
}

impl DeskStore {
    /// Reads nothing yet.
    pub fn new(data_dir: &Path) -> Self {
        Self { file: data_dir.join("desk.json"), kept: Mutex::default(), listeners: Mutex::default() }
    }

    /// The file; `Err` for one that is there and cannot be read now: it must not be written over.
    fn read(&self) -> Result<Map<String, Value>, String> {
        match read_json_file(&self.file) {
            JsonRead::Value(Value::Object(file)) => Ok(file),
            JsonRead::Value(_) => {
                let _ = std::fs::rename(&self.file, backup_path(&self.file));
                Ok(Map::new())
            }
            JsonRead::Failed if self.file.exists() => Err("desk.json cannot be read".into()),
            JsonRead::Missing | JsonRead::Failed => Ok(Map::new()),
        }
    }

    /// What the user chose, as the windows get it.
    pub fn chosen(&self) -> Value {
        let mut kept = self.kept.lock();
        if kept.is_none() {
            *kept = self.read().ok();
        }
        kept.as_ref().map_or_else(|| json!({}), known)
    }

    #[cfg_attr(not(windows), allow(dead_code, reason = "read by the windows on the desktop"))]
    pub fn behaviour(&self) -> Behaviour {
        serde_json::from_value(self.chosen()).unwrap_or_default()
    }

    /// Writes the change, tells the listeners and answers with everything as it is now. Blocks on the disk.
    pub fn set(&self, patch: &Value) -> Result<Value, String> {
        let now = {
            let mut kept = self.kept.lock();
            let file = match kept.take() {
                Some(file) => file,
                None => self.read()?,
            };
            let next = match patched(&file, patch) {
                Ok(next) => next,
                Err(why) => {
                    *kept = Some(file);
                    return Err(why);
                }
            };
            if next == file {
                *kept = Some(file);
                return Ok(kept.as_ref().map_or_else(|| json!({}), known));
            }
            let mut next = next;
            next.entry("v").or_insert(json!(1));
            let text = serde_json::to_vec_pretty(&next).unwrap_or_default();
            if let Err(e) = atomic_write(&self.file, &text, &AtomicWriteOptions::default()) {
                *kept = Some(file);
                return Err(format!("desk.json: {e}"));
            }
            let now = known(&next);
            *kept = Some(next);
            now
        };
        let listeners = self.listeners.lock().clone();
        listeners.iter().for_each(|tell| tell(&now));
        Ok(now)
    }

    pub fn on_change(&self, f: impl Fn(&Value) + Send + Sync + 'static) {
        self.listeners.lock().push(Arc::new(f));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with_file(text: &str) -> (tempfile::TempDir, DeskStore) {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("desk.json"), text).unwrap();
        let store = DeskStore::new(dir.path());
        (dir, store)
    }
    fn on_disk(dir: &tempfile::TempDir) -> Value {
        serde_json::from_slice(&std::fs::read(dir.path().join("desk.json")).unwrap()).unwrap()
    }

    #[test]
    fn without_a_file_the_defaults_count_and_reading_writes_none() {
        let dir = tempfile::tempdir().unwrap();
        let store = DeskStore::new(dir.path());
        assert_eq!(store.chosen(), json!({}));
        let behaviour = store.behaviour();
        assert!(behaviour.dock.on && behaviour.island.on && !behaviour.dock.auto_hide && behaviour.island.screens.is_none());
        assert_eq!((behaviour.dock.edge, behaviour.dock.offset, behaviour.keep_awake), (Edge::Right, 0.5, KeepAwake::Working));
        assert!(std::fs::read_dir(dir.path()).unwrap().next().is_none());
    }

    #[test]
    fn a_change_is_kept_and_what_a_newer_unimux_wrote_stays() {
        let (dir, store) = with_file(
            r#"{ "v": 3, "wall": { "a": 1 }, "dock": { "pins": ["unimux:a"], "size": 2 }, "island": { "on": false }, "keepAwake": "sometimes" }"#,
        );
        assert_eq!(store.chosen(), json!({ "dock": { "pins": ["unimux:a"] }, "island": { "on": false } }));
        let now = store
            .set(&json!({ "dock": { "edge": "left", "offset": 0.25 }, "island": { "on": true }, "background": false }))
            .unwrap();
        assert_eq!(now, json!({ "dock": { "pins": ["unimux:a"], "edge": "left", "offset": 0.25 }, "background": false }));
        assert_eq!(
            on_disk(&dir),
            json!({
                "v": 3, "wall": { "a": 1 }, "keepAwake": "sometimes", "background": false,
                "dock": { "pins": ["unimux:a"], "size": 2, "edge": "left", "offset": 0.25 },
            })
        );
        // Nobody pinned yet, and everything unpinned: the dock tells the two apart.
        assert_eq!(store.set(&json!({ "dock": { "pins": [] } })).unwrap()["dock"]["pins"], json!([]));
        assert_eq!(store.behaviour().dock.pins, Some(vec![]));
        store.set(&json!({ "dock": { "pins": null } })).unwrap();
        assert_eq!(store.behaviour().dock.pins, None);
        store.set(&json!({ "dock": { "pins": ["unimux:a"] } })).unwrap();
        // A new start reads the same.
        assert_eq!(DeskStore::new(dir.path()).chosen(), now);
        store.set(&json!({ "dock": null, "background": null })).unwrap();
        assert_eq!(on_disk(&dir), json!({ "v": 3, "wall": { "a": 1 }, "keepAwake": "sometimes", "dock": { "size": 2 } }));
    }

    /// Whoever switched them off in 1.3.0 finds them off, and the switch works as it did.
    #[test]
    fn what_1_3_0_saved_counts_as_it_did() {
        let old = r#"{ "v": 1, "dock": { "on": false, "pins": ["builtin:codex"], "edge": "left" }, "island": { "on": false }, "hasWorked": true, "dockNoticeSeen": true }"#;
        let (dir, store) = with_file(old);
        let now = store.behaviour();
        assert!(!now.dock.on && !now.island.on && now.dock_notice_seen && !now.dock.auto_hide);
        assert_eq!((now.dock.edge, now.dock.pins), (Edge::Left, Some(vec!["builtin:codex".to_string()])));
        store.set(&json!({ "island": { "on": true, "screens": MAIN }, "dock": { "autoHide": true } })).unwrap();
        let now = store.behaviour();
        assert!(!now.dock.on && now.dock.auto_hide && now.island.on && now.island.screens.as_deref() == Some(MAIN));
        assert_eq!(on_disk(&dir)["hasWorked"], json!(true), "1.3.0 may come back and read it");
        store.set(&json!({ "island": { "screens": null }, "dock": { "autoHide": null } })).unwrap();
        assert_eq!(store.behaviour().island, IslandChoice::default());
    }

    #[test]
    fn a_wrong_value_changes_nothing() {
        let (dir, store) = with_file(r#"{ "v": 1, "background": true }"#);
        for wrong in [
            json!({ "background": false, "keepAwake": "sometimes" }),
            json!({ "dock": { "edge": "top" } }),
            json!({ "dock": { "offset": 1.5 } }),
            json!({ "dock": { "pins": [1] } }),
            json!({ "island": { "hiddenUntil": -1 } }),
            json!({ "dockNoticeSeen": false }),
            json!({ "dock": { "autoHide": "yes" } }),
            json!({ "island": { "screens": [] } }),
            json!({ "wall": 1 }),
            json!([]),
        ] {
            assert!(store.set(&wrong).is_err(), "{wrong}");
        }
        assert_eq!(on_disk(&dir), json!({ "v": 1, "background": true }));
        assert_eq!(store.chosen(), json!({ "background": true }));
    }

    #[test]
    fn a_broken_file_is_put_aside() {
        for broken in ["{ \"v\": 1, ", "[1]"] {
            let (dir, store) = with_file(broken);
            assert_eq!(store.chosen(), json!({}));
            store.set(&json!({ "dockNoticeSeen": true })).unwrap();
            assert_eq!(on_disk(&dir), json!({ "v": 1, "dockNoticeSeen": true }));
            let copy = unimux_core::json_file::newest_backup(&dir.path().join("desk.json")).unwrap();
            assert_eq!(std::fs::read_to_string(copy).unwrap(), broken);
        }
    }

    #[test]
    fn listeners_hear_a_change_once_and_no_change_never() {
        let dir = tempfile::tempdir().unwrap();
        let store = DeskStore::new(dir.path());
        let heard = Arc::new(Mutex::new(Vec::new()));
        let h = heard.clone();
        store.on_change(move |now| h.lock().push(now.clone()));
        store.set(&json!({ "dock": { "on": false } })).unwrap();
        store.set(&json!({ "dock": { "on": false } })).unwrap();
        assert_eq!(*heard.lock(), [json!({ "dock": { "on": false } })]);
    }
}
