//! The dashboard file `<data>/dashboard/dashboard-v1.json`: one lock over the dashboard in memory and its file, so the
//! changes are applied and written one after another.
//!
//! Every change is written at once, except the results of refresh scripts: they only mark the store dirty and
//! [`DashboardStore::flush_if_dirty`] writes them later (the caller does it at most every 60 s and at the quit).

use std::borrow::Cow;
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use parking_lot::Mutex;
use serde_json::Value;
use unimux_core::atomic_write::is_transient;
use unimux_core::json_file::{copy_aside, ensure_private_dir, write_private_file};

use crate::apply::{Actor, Change, ReadOnlyCause, Refusal, apply_change};
use crate::model::{Dashboard, decode_dashboard, empty_dashboard};

pub const FILE: &str = "dashboard-v1.json";

struct Inner {
    /// Its `damaged` mark goes away with the first write.
    dashboard: Dashboard,
    /// The file is older than `dashboard`.
    dirty: bool,
}

pub struct DashboardStore {
    dir: PathBuf,
    /// Set when the dashboard is read-only.
    read_only: Option<ReadOnlyCause>,
    inner: Mutex<Inner>,
}

impl DashboardStore {
    /// Reads `dir/dashboard-v1.json` (nothing is created). A file that is not a JSON object is kept as a backup next to it
    /// and gives an empty, `damaged` dashboard. The file of a newer version, and one that can be neither read nor backed up,
    /// gives a read-only dashboard, so nothing ever overwrites it.
    pub fn open(dir: &Path) -> DashboardStore {
        Self::open_with(dir, keep_backup)
    }

    fn open_with(dir: &Path, backup: fn(&Path, &[u8]) -> io::Result<()>) -> DashboardStore {
        let (dashboard, read_only) = load(&dir.join(FILE), backup);
        let dashboard = Dashboard { read_only: read_only.is_some(), read_only_cause: read_only, ..dashboard };
        DashboardStore { dir: dir.to_owned(), read_only, inner: Mutex::new(Inner { dashboard, dirty: false }) }
    }

    pub fn snapshot(&self) -> Dashboard {
        self.inner.lock().dashboard.clone()
    }

    /// Looks at the dashboard without a copy of it (pages can be large). `f` holds up every change, and must make none.
    pub fn read<T>(&self, f: impl FnOnce(&Dashboard) -> T) -> T {
        f(&self.inner.lock().dashboard)
    }

    /// Why every change is refused, if it is.
    pub fn read_only(&self) -> Option<ReadOnlyCause> {
        self.read_only
    }

    /// The file was damaged and nothing was written since.
    pub fn damaged(&self) -> bool {
        self.inner.lock().dashboard.damaged
    }

    /// Something still has to be written: a refresh result, or a change whose write failed.
    pub fn dirty(&self) -> bool {
        self.inner.lock().dirty
    }

    /// Applies a change and writes the file. A failed write does not undo the change: the store stays dirty and the next
    /// flush tries again.
    pub fn apply(&self, change: &Change, actor: &Actor, now_ms: i64) -> Result<Dashboard, Refusal> {
        self.apply_with(|_| Ok(Cow::Borrowed(change)), actor, now_ms)
    }

    /// [`DashboardStore::apply`] of a change that depends on what is there: nothing else changes in between.
    pub fn apply_with<'a>(
        &self,
        make: impl FnOnce(&Dashboard) -> Result<Cow<'a, Change>, Refusal>,
        actor: &Actor,
        now_ms: i64,
    ) -> Result<Dashboard, Refusal> {
        if let Some(cause) = self.read_only {
            return Err(Refusal::ReadOnly(cause));
        }
        let mut inner = self.inner.lock();
        let change = make(&inner.dashboard)?;
        inner.dashboard = apply_change(&inner.dashboard, &change, actor, now_ms)?;
        inner.dirty = true;
        if !matches!(*change, Change::RefreshResult { .. }) {
            let _ = self.save(&mut inner);
        }
        Ok(inner.dashboard.clone())
    }

    /// Writes the file when something still has to be written; answers whether it did.
    pub fn flush_if_dirty(&self) -> io::Result<bool> {
        let mut inner = self.inner.lock();
        if !inner.dirty {
            return Ok(false);
        }
        self.save(&mut inner)?;
        Ok(true)
    }

    fn save(&self, inner: &mut Inner) -> io::Result<()> {
        // The mark is not part of the file.
        let damaged = std::mem::take(&mut inner.dashboard.damaged);
        let written = self.write(&inner.dashboard);
        inner.dashboard.damaged = damaged && written.is_err();
        inner.dirty = written.is_err();
        written
    }

    fn write(&self, dashboard: &Dashboard) -> io::Result<()> {
        ensure_private_dir(&self.dir)?;
        write_private_file(&self.dir.join(FILE), &serde_json::to_string(dashboard)?)
    }
}

/// The dashboard of the file and why it is read-only, if it is.
fn load(file: &Path, backup: fn(&Path, &[u8]) -> io::Result<()>) -> (Dashboard, Option<ReadOnlyCause>) {
    let bytes = match read(file) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return (empty_dashboard(), None),
        Err(_) => return (empty_dashboard(), Some(ReadOnlyCause::Unreadable)),
    };
    match serde_json::from_slice(&bytes) {
        Ok(Value::Object(mut raw)) => {
            // Marks of the wire: in a file they mean nothing.
            raw.remove("readOnly");
            raw.remove("damaged");
            let count = |key: &str| raw.get(key).and_then(Value::as_array).map_or(0, Vec::len);
            let counts = (count("cards"), count("pages"));
            let dashboard = decode_dashboard(&Value::Object(raw));
            // Without the marks only a newer version makes it read-only.
            if dashboard.read_only {
                return (dashboard, Some(ReadOnlyCause::NewerVersion));
            }
            // The first write leaves out what could not be read.
            let is_partial = counts.0 > dashboard.cards.len() || counts.1 > dashboard.pages.len();
            let cause = if is_partial { backup(file, &bytes).err().map(|_| ReadOnlyCause::NoBackup) } else { None };
            (dashboard, cause)
        }
        _ => {
            let cause = backup(file, &bytes).err().map(|_| ReadOnlyCause::NoBackup);
            (Dashboard { damaged: true, ..empty_dashboard() }, cause)
        }
    }
}

/// Reads the file; one that another program holds for a moment is tried again.
pub(crate) fn read(file: &Path) -> io::Result<Vec<u8>> {
    for wait_ms in [20, 40, 80, 160] {
        match std::fs::read(file) {
            Err(e) if is_transient(&e) => std::thread::sleep(Duration::from_millis(wait_ms)),
            result => return result,
        }
    }
    std::fs::read(file)
}

/// Copies the damaged file aside: it stays until the first write.
fn keep_backup(file: &Path, bytes: &[u8]) -> io::Result<()> {
    copy_aside(file, bytes).map(drop)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::apply::RefreshResult;
    use crate::model::{BodyFrom, CardBody, CardSize, OwnerKind, ParseMode, RefreshSpec};
    use serde_json::json;

    fn text(markdown: &str) -> CardBody {
        CardBody::Text { markdown: markdown.into() }
    }

    fn add(id: &str) -> Change {
        Change::Add {
            id: id.into(),
            project_id: Some("p".into()),
            title: "T".into(),
            request: String::new(),
            size: Some(CardSize::Small),
            cols: None,
            rows: None,
            body: text("x"),
            position: None,
        }
    }

    fn agent() -> Actor {
        Actor::agent(OwnerKind::Cell, "c1")
    }

    fn file_json(dir: &Path) -> Value {
        serde_json::from_slice(&std::fs::read(dir.join(FILE)).unwrap()).unwrap()
    }

    fn other_files(dir: &Path) -> Vec<PathBuf> {
        std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().path()).filter(|p| p.file_name().unwrap() != FILE).collect()
    }

    #[test]
    fn missing_file_is_an_empty_dashboard_and_apply_writes_atomically() {
        let dir = tempfile::tempdir().unwrap();
        // The folder is made by the first write, not by the read.
        let folder = dir.path().join("dashboard");
        let store = DashboardStore::open(&folder);
        assert_eq!(store.snapshot().cards.len(), 0);
        assert!(!folder.exists());
        store.apply(&add("a"), &agent(), 10).unwrap();
        let file = file_json(&folder);
        assert_eq!(file["version"], 1);
        assert_eq!(file["revision"], 1);
        assert!(file.get("readOnly").is_none());
        assert!(other_files(&folder).is_empty());
        assert_eq!(DashboardStore::open(&folder).snapshot(), store.snapshot());
    }

    #[test]
    fn damaged_file_is_backed_up() {
        let dir = tempfile::tempdir().unwrap();
        for damaged in ["{\"version\":1,\"cards\":[", "", "[]", "\u{0}\u{0}\u{0}"] {
            let dir = tempfile::tempdir_in(dir.path()).unwrap();
            std::fs::write(dir.path().join(FILE), damaged).unwrap();
            let store = DashboardStore::open(dir.path());
            assert!(store.damaged());
            assert!(store.snapshot().damaged);
            assert_eq!(store.snapshot().cards.len(), 0);
            // A second start before anything was written makes no second copy.
            assert!(DashboardStore::open(dir.path()).damaged());
            let backups = other_files(dir.path());
            assert_eq!(backups.len(), 1);
            assert_eq!(std::fs::read_to_string(&backups[0]).unwrap(), damaged);

            let written = store.apply(&add("a"), &agent(), 1).unwrap();
            assert!(!written.damaged && !store.damaged());
            assert!(file_json(dir.path()).get("damaged").is_none());
            assert!(!DashboardStore::open(dir.path()).damaged());
        }
    }

    #[test]
    fn newer_version_is_read_only_and_untouched() {
        let dir = tempfile::tempdir().unwrap();
        let text = "{\"version\":2,\"revision\":9,\"cards\":[],\"pages\":[],\"layouts\":{}}";
        std::fs::write(dir.path().join(FILE), text).unwrap();
        let store = DashboardStore::open(dir.path());
        assert!(store.snapshot().read_only);
        assert_eq!(serde_json::to_value(store.snapshot()).unwrap()["readOnlyCause"], "newerVersion");
        assert!(matches!(store.apply(&add("a"), &agent(), 1), Err(Refusal::ReadOnly(ReadOnlyCause::NewerVersion))));
        assert!(!store.flush_if_dirty().unwrap());
        assert_eq!(std::fs::read_to_string(dir.path().join(FILE)).unwrap(), text);
        assert!(other_files(dir.path()).is_empty());
    }

    #[test]
    fn a_file_that_cannot_be_read_is_never_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        // A folder with the file's name: it exists, but reading it fails.
        std::fs::create_dir(dir.path().join(FILE)).unwrap();
        let store = DashboardStore::open(dir.path());
        assert!(store.snapshot().read_only);
        assert_eq!(store.snapshot().read_only_cause, Some(ReadOnlyCause::Unreadable));
        assert!(matches!(store.apply(&add("a"), &agent(), 1), Err(Refusal::ReadOnly(ReadOnlyCause::Unreadable))));
    }

    #[test]
    fn a_damaged_file_without_a_backup_is_read_only_and_says_so() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(FILE);
        std::fs::write(&file, "{").unwrap();
        let store = DashboardStore::open_with(dir.path(), |_, _| Err(io::Error::other("the disk is full")));
        assert!(store.snapshot().read_only && store.damaged());
        assert_eq!(store.snapshot().read_only_cause, Some(ReadOnlyCause::NoBackup));
        let refusal = store.apply(&add("a"), &agent(), 1).unwrap_err();
        assert_eq!(refusal, Refusal::ReadOnly(ReadOnlyCause::NoBackup));
        assert!(refusal.detail().contains("damaged") && !refusal.detail().contains("newer"), "{}", refusal.detail());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "{");
    }

    #[test]
    fn wire_marks_in_the_file_mean_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let file = json!({ "version": 1, "revision": 3, "cards": [], "pages": [], "readOnly": true, "readOnlyCause": "off", "damaged": true });
        std::fs::write(dir.path().join(FILE), file.to_string()).unwrap();
        let snapshot = DashboardStore::open(dir.path()).snapshot();
        assert_eq!((snapshot.revision, snapshot.read_only, snapshot.read_only_cause, snapshot.damaged), (3, false, None, false));
    }

    #[test]
    fn a_card_that_could_not_be_read_stays_in_a_copy_of_the_file() {
        let dir = tempfile::tempdir().unwrap();
        DashboardStore::open(dir.path()).apply(&add("a"), &agent(), 1).unwrap();
        let mut json = file_json(dir.path());
        json["cards"].as_array_mut().unwrap().push(serde_json::json!({ "id": "lost" }));
        std::fs::write(dir.path().join(FILE), json.to_string()).unwrap();
        let copies = || {
            let names = std::fs::read_dir(dir.path()).unwrap().map(|e| e.unwrap().path());
            names.filter(|path| path.to_string_lossy().contains(".bak-")).collect::<Vec<_>>()
        };

        assert_eq!(DashboardStore::open(dir.path()).snapshot().cards.len(), 1);
        let store = DashboardStore::open(dir.path());
        store.apply(&add("b"), &agent(), 2).unwrap();
        assert_eq!(copies().len(), 1, "two starts keep one copy");
        assert!(std::fs::read_to_string(&copies()[0]).unwrap().contains("lost"));
        DashboardStore::open(dir.path());
        assert_eq!(copies().len(), 1, "a whole file needs none");
    }

    #[test]
    fn refresh_results_mark_dirty_without_writing() {
        let dir = tempfile::tempdir().unwrap();
        let store = DashboardStore::open(dir.path());
        store.apply(&add("a"), &agent(), 1).unwrap();
        let refresh = RefreshSpec { argv: vec!["node".into()], every_seconds: 60, parse: ParseMode::Auto };
        store.apply(&Change::SetRefresh { id: "a".into(), refresh: Some(refresh) }, &agent(), 2).unwrap();
        assert!(!store.dirty());
        assert!(!store.flush_if_dirty().unwrap());

        let result = Change::RefreshResult { id: "a".into(), at: 3, result: RefreshResult::Ok { body: text("y") } };
        let next = store.apply(&result, &Actor::runner(), 3).unwrap();
        assert_eq!((next.revision, next.cards[0].body_from), (3, Some(BodyFrom::Script)));
        assert!(store.dirty());
        assert_eq!(file_json(dir.path())["revision"], 2);
        assert!(store.flush_if_dirty().unwrap());
        assert_eq!(file_json(dir.path())["cards"][0]["body"]["markdown"], "y");
        assert!(!store.flush_if_dirty().unwrap());
    }

    #[test]
    fn a_failed_write_keeps_the_change_for_the_next_flush() {
        let dir = tempfile::tempdir().unwrap();
        // A file where the folder belongs: nothing can be written into it.
        let folder = dir.path().join("dashboard");
        let store = DashboardStore::open(&folder);
        std::fs::write(&folder, "x").unwrap();
        store.apply(&add("a"), &agent(), 1).unwrap();
        assert!(store.dirty());
        assert!(store.flush_if_dirty().is_err());
        std::fs::remove_file(&folder).unwrap();
        assert!(store.flush_if_dirty().unwrap());
        assert_eq!(file_json(&folder)["cards"][0]["id"], "a");
    }
}
