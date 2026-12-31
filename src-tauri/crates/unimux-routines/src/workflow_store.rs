//! `<data>/automation/workflows.json`: the workflows and their older versions.

use crate::store::{Opened, open_file, read_list};
use crate::workflow::{Trigger, Workflow, validate_workflow};
use parking_lot::Mutex;
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};
use unimux_core::json_file::{ensure_private_dir, write_private_file};
use unimux_core::time::now_ms;

const FILE_VERSION: u32 = 1;
/// Saved versions of one workflow, the present one among them.
const KEPT_VERSIONS: usize = 50;

// Polish keys of `src/shared/orchestrationMessages.ts`.
const NOT_SAVED: &str = "Nie udało się zapisać przepływu pracy.";
const READ_ONLY: &str = "Przepływy pracy są tylko do odczytu: plik jest nieczytelny albo zapisała go nowsza wersja unimux.";

pub struct WorkflowStore {
    path: PathBuf,
    read_only: bool,
    damaged_copy: Option<PathBuf>,
    data: Mutex<Data>,
}

#[derive(Clone, Default, Serialize)]
struct Data {
    workflows: Vec<Workflow>,
    /// By workflow id, the newest first.
    history: BTreeMap<String, Vec<Workflow>>,
}

impl WorkflowStore {
    /// Reads the file (nothing is created). A damaged one is kept as a backup next to it; the file of a newer version, and one
    /// that cannot be read, is never written.
    pub fn open(path: PathBuf) -> WorkflowStore {
        let Opened { data, read_only, damaged_copy } = open_file(&path, FILE_VERSION, decode);
        WorkflowStore { path, read_only, damaged_copy, data: Mutex::new(data) }
    }

    /// The copy of the file when this start found it damaged.
    pub fn damaged_copy(&self) -> Option<&Path> {
        self.damaged_copy.as_deref()
    }

    pub fn read_only(&self) -> bool {
        self.read_only
    }

    pub fn list(&self, project_id: Option<&str>) -> Vec<Workflow> {
        let data = self.data.lock();
        data.workflows.iter().filter(|w| project_id.is_none_or(|id| w.project_id == id)).cloned().collect()
    }

    pub fn get(&self, id: &str) -> Option<Workflow> {
        self.data.lock().workflows.iter().find(|w| w.id == id).cloned()
    }

    /// Adds a workflow (an empty id gets a new one) or puts a new version in the place of the one with its id. `Err` is a
    /// Polish message key. Only a new layout goes into the version that is there.
    pub fn save(&self, w: Workflow) -> Result<Workflow, String> {
        self.save_over(w, None)
    }

    /// [`WorkflowStore::save`] of an editor that saves by itself: `goes_on` is the version that it made before, which the new
    /// one takes the place of. So an hour of work leaves one older version and not fifty.
    pub fn save_over(&self, mut w: Workflow, goes_on: Option<u32>) -> Result<Workflow, String> {
        validate_workflow(&w)?;
        if w.id.is_empty() {
            w.id = uuid::Uuid::new_v4().to_string();
        }
        w.updated_at = now_ms();
        self.edit(|data| {
            let Some(old) = data.workflows.iter_mut().find(|old| old.id == w.id) else {
                w.version = 1;
                data.workflows.push(w.clone());
                return w;
            };
            if old.layout != w.layout
                && *old
                    == (Workflow { version: old.version, updated_at: old.updated_at, layout: old.layout.clone(), ..w.clone() })
            {
                old.layout = w.layout;
                return old.clone();
            }
            w.version = old.version.saturating_add(1);
            let old = std::mem::replace(old, w.clone());
            if goes_on == Some(old.version) {
                return w;
            }
            let history = data.history.entry(w.id.clone()).or_default();
            history.insert(0, old);
            history.truncate(KEPT_VERSIONS - 1);
            w
        })
    }

    /// Removes a workflow with its older versions.
    pub fn remove(&self, id: &str) -> bool {
        if self.get(id).is_none() {
            return false;
        }
        let removed = self.edit(|data| {
            data.workflows.retain(|w| w.id != id);
            data.history.remove(id);
        });
        removed.is_ok()
    }

    /// The older versions of a workflow, the newest first.
    pub fn versions(&self, id: &str) -> Vec<Workflow> {
        self.data.lock().history.get(id).cloned().unwrap_or_default()
    }

    /// The workflows that start with `trigger`.
    pub fn triggered_by(&self, trigger: &Trigger) -> Vec<Workflow> {
        self.data.lock().workflows.iter().filter(|w| w.trigger == *trigger).cloned().collect()
    }

    /// A change that cannot be written does not happen.
    fn edit<T>(&self, edit: impl FnOnce(&mut Data) -> T) -> Result<T, String> {
        if self.read_only {
            return Err(READ_ONLY.into());
        }
        let mut data = self.data.lock();
        let mut next = data.clone();
        let result = edit(&mut next);
        self.write(&next).map_err(|_| NOT_SAVED)?;
        *data = next;
        Ok(result)
    }

    fn write(&self, data: &Data) -> io::Result<()> {
        #[derive(Serialize)]
        struct File<'a> {
            version: u32,
            #[serde(flatten)]
            data: &'a Data,
        }
        ensure_private_dir(self.path.parent().unwrap_or(Path::new("")))?;
        write_private_file(&self.path, &serde_json::to_string(&File { version: FILE_VERSION, data })?)
    }
}

fn decode(raw: &Value, is_broken: &mut bool) -> Data {
    let history = raw["history"].as_object().into_iter().flatten();
    Data {
        workflows: read_list(&raw["workflows"], is_broken),
        history: history.map(|(id, versions)| (id.clone(), read_list(versions, is_broken))).collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workflow::Place;
    use serde_json::json;

    fn sample() -> Workflow {
        serde_json::from_value(json!({ "id": "", "name": "Release", "projectId": "p", "steps": [
            { "kind": "notify", "id": "n", "title": "N", "text": "x" }
        ] }))
        .unwrap()
    }

    fn store(dir: &tempfile::TempDir) -> WorkflowStore {
        WorkflowStore::open(dir.path().join("automation").join("workflows.json"))
    }

    #[test]
    fn store_keeps_fifty_versions() {
        let dir = tempfile::tempdir().unwrap();
        let s = store(&dir);
        let mut w = sample();
        for _ in 0..60 {
            w = s.save(w).unwrap();
        }
        assert_eq!(w.version, 60);
        let older = s.versions(&w.id);
        assert_eq!((older.len(), older[0].version, older[48].version), (49, 59, 11));
        // After a restart too.
        let again = store(&dir);
        assert_eq!((again.list(None), again.versions(&w.id)), (vec![w.clone()], older));
        assert!(again.remove(&w.id) && !again.remove(&w.id));
        assert!(again.versions(&w.id).is_empty() && store(&dir).list(None).is_empty());
    }

    #[test]
    fn an_editor_that_saves_by_itself_leaves_one_older_version() {
        let dir = tempfile::tempdir().unwrap();
        let s = store(&dir);
        let first = s.save(sample()).unwrap();
        let mut w = first.clone();
        let mut goes_on = None;
        for name in ["R", "Re", "Rel"] {
            w = s.save_over(Workflow { name: name.into(), ..w }, goes_on).unwrap();
            goes_on = Some(w.version);
        }
        assert_eq!((w.version, s.get(&w.id).unwrap().name.as_str()), (4, "Rel"));
        assert_eq!(s.versions(&w.id), vec![first.clone()]);
        // An agent saved meanwhile: its version is not the one of the editor, so it is kept.
        let theirs = s.save(Workflow { name: "Theirs".into(), ..w.clone() }).unwrap();
        s.save_over(Workflow { name: "Mine".into(), ..w.clone() }, goes_on).unwrap();
        assert_eq!(s.versions(&w.id), vec![theirs, w, first]);
    }

    #[test]
    fn a_change_of_the_layout_alone_makes_no_version() {
        let dir = tempfile::tempdir().unwrap();
        let s = store(&dir);
        let first = s.save(sample()).unwrap();
        let place = |x| BTreeMap::from([("n".to_string(), Place { x, y: 0 })]);
        let moved = s.save(Workflow { layout: place(5), ..first.clone() }).unwrap();
        assert_eq!(moved, Workflow { layout: place(5), ..first.clone() });
        assert!(s.versions(&first.id).is_empty());
        assert_eq!(store(&dir).get(&first.id), Some(moved.clone()));
        let renamed = s.save(Workflow { name: "Other".into(), layout: place(6), ..moved.clone() }).unwrap();
        assert_eq!((renamed.version, s.versions(&first.id)), (2, vec![moved]));
    }

    #[test]
    fn workflows_are_found_by_project_and_trigger() {
        let dir = tempfile::tempdir().unwrap();
        let s = store(&dir);
        let of = |project: &str, trigger: Trigger| Workflow { project_id: project.into(), trigger, ..sample() };
        let first = s.save(of("p", Trigger::Routine("r1".into()))).unwrap();
        let second = s.save(of("q", Trigger::Wait("r1".into()))).unwrap();
        assert_eq!(s.list(Some("p")), vec![first.clone()]);
        assert_eq!(s.triggered_by(&Trigger::Routine("r1".into())), vec![first]);
        assert_eq!(s.triggered_by(&Trigger::Wait("r1".into())), vec![second]);
        assert_eq!(s.save(Workflow { name: " ".into(), ..sample() }), Err("Nazwa jest wymagana.".into()));
    }

    #[test]
    fn the_file_of_a_newer_unimux_is_not_written() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("workflows.json");
        let mut known = json!(Workflow { id: "w".into(), ..sample() });
        known["later"] = json!(1);
        let text = json!({ "version": 2, "workflows": [known, { "id": "x" }] }).to_string();
        std::fs::write(&path, &text).unwrap();
        let s = WorkflowStore::open(path.clone());
        assert_eq!((s.read_only(), s.list(None).len()), (true, 1));
        assert_eq!(s.save(sample()), Err(READ_ONLY.into()));
        assert!(!s.remove("w"));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
    }

    #[test]
    fn what_could_not_be_read_stays_in_a_copy_of_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("workflows.json");
        let known = json!(Workflow { id: "w".into(), ..sample() });
        let text = json!({ "version": 1, "workflows": [known, { "id": "lost" }] }).to_string();
        std::fs::write(&path, &text).unwrap();
        let s = WorkflowStore::open(path.clone());
        assert_eq!((s.read_only(), s.list(None).len()), (false, 1));
        let copy = s.damaged_copy().unwrap().to_path_buf();
        assert!(WorkflowStore::open(path.clone()).damaged_copy().is_none(), "the user is told once");
        s.save(sample()).unwrap();
        assert!(!std::fs::read_to_string(&path).unwrap().contains("lost"));
        assert_eq!(std::fs::read_to_string(copy).unwrap(), text);

        std::fs::write(&path, "{ half").unwrap();
        let s = WorkflowStore::open(path.clone());
        assert_eq!(std::fs::read_to_string(s.damaged_copy().unwrap()).unwrap(), "{ half");
        s.save(sample()).unwrap();
        assert!(WorkflowStore::open(path).damaged_copy().is_none());
    }

    #[test]
    fn what_cannot_be_written_does_not_happen() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("automation"), "in the way").unwrap();
        let s = WorkflowStore {
            path: dir.path().join("automation").join("w.json"),
            read_only: false,
            damaged_copy: None,
            data: Mutex::default(),
        };
        assert_eq!(s.save(sample()), Err(NOT_SAVED.into()));
        assert!(s.list(None).is_empty());
    }
}
