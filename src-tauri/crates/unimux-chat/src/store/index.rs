//! The thread index `<data>/chat/threads.json` (`{ "version": 1, "threads": ChatThread[], "mainsSettled"?: true }`), written with `atomic_write`
//! and debounced by 500 ms. Statuses that need a live provider process load as `stopped`, and a file this build cannot
//! read is kept aside as `threads.json.unreadable-<ms>` before an empty index starts. When it cannot be kept aside (another
//! process holds it), no save overwrites it until it can.
//!
//! `threads.json.bak` is the last version that was read whole. It is never read back by itself: after a damaged file it is
//! kept as `threads.json.unreadable-<ms>.last-good`, for the user to put back.
//!
//! `threads.newer.json` has what 1.3.0 drops of a thread ([`unimux_core::newer_fields`]).
//!
//! A `threads.json` that is gone while files of threads are there leaves an empty `threads.json.unreadable-<ms>.gone`, so that
//! the later starts know of it too. It goes once the index knows every thread with files again.
use std::collections::{BTreeMap, HashSet};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use unimux_core::atomic_write::{AtomicWriteOptions, atomic_write};
use unimux_core::newer_fields;

use super::{ChatDirs, has_files_of_unknown, is_live, retry_transient};
use crate::ids::ThreadId;
use crate::talk::Talk;
use crate::thread::{AskKind, ChatThread, ThreadAsk, ThreadFilter, ThreadStatus};

/// The debounce of `schedule_save`.
pub const SAVE_DEBOUNCE: Duration = Duration::from_millis(500);

/// The `.bak` is refreshed by a save at most this often.
const BAK_REFRESH: Duration = Duration::from_secs(60 * 60);

/// The `version` of `threads.json` this build writes and reads.
pub const INDEX_VERSION: u64 = 1;

/// Called after every change with the threads that changed and the ids of the threads that were removed.
pub type IndexListener = Arc<dyn Fn(&[ChatThread], &[String]) + Send + Sync>;

/// `threads.json`, or threads in it, could not be read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IndexDamage {
    /// Some threads were read.
    pub partial: bool,
    /// The file was gone, and no last good version was left either: `kept` is only a note of it.
    pub is_gone: bool,
    /// Where the damaged file is kept: aside, at its place while it cannot be moved, or nowhere when it was gone.
    pub kept: PathBuf,
    /// Where its last version is that was read whole: put in the place of `threads.json` it brings the threads back.
    pub last_good: Option<PathBuf>,
}

/// The thread index; cheap to clone (all clones share one index).
#[derive(Clone)]
pub struct ThreadIndex {
    inner: Arc<Inner>,
}

struct Inner {
    path: PathBuf,
    threads: Mutex<BTreeMap<String, ChatThread>>,
    listeners: Mutex<Vec<IndexListener>>,
    save_pending: AtomicBool,
    /// Serializes writers, so an older snapshot never lands after a newer one.
    write_lock: Mutex<()>,
    /// `threads.json` holds threads this index did not load and no copy of it could be kept aside: a save first moves it
    /// aside and fails while that is not possible, so the original is never overwritten.
    original_unsaved: AtomicBool,
    damage: Option<IndexDamage>,
    is_sound: bool,
    /// See [`ThreadIndex::mains_settled`].
    mains_settled: AtomicBool,
    /// When a save refreshes the `.bak` next; `None` after a damaged file.
    bak_due: Mutex<Option<Instant>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct IndexFileOut<'a> {
    version: u64,
    threads: Vec<&'a ChatThread>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    mains_settled: bool,
}

#[derive(Deserialize)]
struct IndexFileIn {
    version: u64,
    threads: Vec<ChatThread>,
}

impl ThreadIndex {
    /// Reads `threads.json`. A missing file gives an empty index, which counts as damaged when files of threads are there. An
    /// unparsable file, a file of a newer version or one with threads this build cannot read is kept aside as
    /// `threads.json.unreadable-<ms>` (copied when some threads were still readable, and the readable threads are written back
    /// at once, so the next start is clean). A read that fails for a moment (a sharing violation) is retried first. When the
    /// file cannot be kept aside, saves refuse to overwrite it until it can. `starting`, `resuming`, `working` and `needsYou`
    /// load as `stopped`, and only a thread with an open question still needs the user: no process or approval survives a
    /// restart.
    pub fn load(dirs: &ChatDirs) -> ThreadIndex {
        let path = dirs.threads_json();
        let loaded = read_index(dirs, &path);
        let begins_anew = loaded.damage.is_some() && loaded.aside_kept;
        let is_sound = loaded.damage.is_none() && !has_kept_copy(&path);
        let index = ThreadIndex {
            inner: Arc::new(Inner {
                path,
                threads: Mutex::new(loaded.threads),
                listeners: Mutex::new(Vec::new()),
                save_pending: AtomicBool::new(false),
                write_lock: Mutex::new(()),
                original_unsaved: AtomicBool::new(!loaded.aside_kept),
                bak_due: Mutex::new(loaded.damage.is_none().then(|| Instant::now() + BAK_REFRESH)),
                is_sound,
                mains_settled: AtomicBool::new(loaded.mains_settled),
                damage: loaded.damage,
            }),
        };
        if begins_anew {
            // What is left, or an empty list: without a list the next start would take it for gone again, also once the user
            // removed the kept copy. A failed write leaves the original (and its copy) in place; the next save retries it.
            let _ = index.inner.flush();
        }
        index
    }

    /// Whether a thread that is not in the index is really gone: `threads.json` was read whole, and no copy of a damaged one
    /// lies beside it (an earlier start may have lost threads, whose files are all that is left of them). Whatever is kept
    /// for a thread must stay while this is false, however long ago the damage was; removing the copy ends it at the next
    /// start.
    pub fn is_sound(&self) -> bool {
        self.inner.is_sound
    }

    /// Whether the threads of 1.3.0 were looked through once for the main chat of each agent (`mainsSettled` of the file).
    pub fn mains_settled(&self) -> bool {
        self.inner.mains_settled.load(Ordering::Acquire)
    }

    /// Notes that they were. Saving is up to the caller.
    pub fn set_mains_settled(&self) {
        self.inner.mains_settled.store(true, Ordering::Release);
    }

    /// What this load could not read.
    pub fn damage(&self) -> Option<&IndexDamage> {
        self.inner.damage.as_ref()
    }

    pub fn get(&self, id: &ThreadId) -> Option<ChatThread> {
        self.inner.threads.lock().get(&id.0).cloned()
    }

    /// Adds or replaces a thread and tells the listeners. Saving is up to the caller (`schedule_save` or `flush`).
    pub fn upsert(&self, thread: ChatThread) {
        self.inner.threads.lock().insert(thread.id.0.clone(), thread.clone());
        self.notify(&[thread], &[]);
    }

    /// Changes one thread in place; `None` when it is not in the index.
    pub fn update(&self, id: &ThreadId, change: impl FnOnce(&mut ChatThread)) -> Option<ChatThread> {
        let changed = {
            let mut threads = self.inner.threads.lock();
            let thread = threads.get_mut(&id.0)?;
            change(thread);
            thread.clone()
        };
        self.notify(std::slice::from_ref(&changed), &[]);
        Some(changed)
    }

    /// Changes what a thread owes to other agents, in one step: its actor and the service both do. Whether that changed it;
    /// only then the listeners hear of it.
    pub fn change_talk(&self, id: &ThreadId, change: impl FnOnce(&mut Talk)) -> bool {
        let changed = {
            let mut threads = self.inner.threads.lock();
            let Some(thread) = threads.get_mut(&id.0) else { return false };
            let before = thread.talk.clone();
            change(&mut thread.talk);
            if thread.talk == before {
                return false;
            }
            thread.clone()
        };
        self.notify(std::slice::from_ref(&changed), &[]);
        true
    }

    /// Drops a thread from the index and tells the listeners.
    pub fn remove(&self, id: &ThreadId) -> Option<ChatThread> {
        let removed = self.inner.threads.lock().remove(&id.0)?;
        self.notify(&[], std::slice::from_ref(&id.0));
        Some(removed)
    }

    /// The threads matching `filter`, most recently updated first; archived ones only with `include_archived`.
    pub fn list(&self, filter: &ThreadFilter) -> Vec<ChatThread> {
        let mut out: Vec<ChatThread> = self
            .inner
            .threads
            .lock()
            .values()
            .filter(|t| filter.include_archived || !t.archived)
            .filter(|t| filter.project_id.as_ref().is_none_or(|p| *p == t.project_id))
            .filter(|t| filter.agent_ref.as_ref().is_none_or(|a| *a == t.agent_ref))
            .cloned()
            .collect();
        sort_recent_first(&mut out);
        out
    }

    /// Every thread, archived ones included, most recently updated first.
    pub fn all(&self) -> Vec<ChatThread> {
        self.list(&ThreadFilter { include_archived: true, ..ThreadFilter::default() })
    }

    /// The threads that owe an answer to another agent ([`crate::talk`]), archived ones included.
    pub fn owing(&self) -> Vec<ChatThread> {
        self.inner.threads.lock().values().filter(|t| !t.talk.owed.is_empty()).cloned().collect()
    }

    /// The ids of every thread, archived ones included.
    pub fn ids(&self) -> HashSet<String> {
        self.inner.threads.lock().keys().cloned().collect()
    }

    /// Writes `threads.json` now (atomic write, parent folders created).
    pub fn flush(&self) -> io::Result<()> {
        self.inner.flush()
    }

    /// [`ThreadIndex::flush`] with the `.bak` too, which else still tells of a thread that was removed for good.
    pub fn flush_all(&self) -> io::Result<()> {
        if let Some(due) = self.inner.bak_due.lock().as_mut() {
            *due = Instant::now();
        }
        self.inner.flush()
    }

    /// Saves within `SAVE_DEBOUNCE`; changes made meanwhile ride along with the pending save. Outside a tokio runtime the
    /// index is written at once.
    pub fn schedule_save(&self) {
        if self.inner.save_pending.swap(true, Ordering::AcqRel) {
            return;
        }
        let Ok(handle) = tokio::runtime::Handle::try_current() else {
            self.inner.save_pending.store(false, Ordering::Release);
            let _ = self.inner.flush();
            return;
        };
        let inner = Arc::clone(&self.inner);
        handle.spawn(async move {
            tokio::time::sleep(SAVE_DEBOUNCE).await;
            inner.save_pending.store(false, Ordering::Release);
            let writer = Arc::clone(&inner);
            if tokio::task::spawn_blocking(move || writer.flush()).await.is_err() {
                // The blocking pool is gone (runtime shutting down): write on this thread instead.
                let _ = inner.flush();
            }
        });
    }

    /// Adds a listener for changes (`upsert`, `update`, `remove`); loading does not call it.
    pub fn on_change(&self, listener: IndexListener) {
        self.inner.listeners.lock().push(listener);
    }

    fn notify(&self, changed: &[ChatThread], removed: &[String]) {
        let listeners = self.inner.listeners.lock().clone();
        for listener in listeners {
            listener(changed, removed);
        }
    }
}

impl Inner {
    fn flush(&self) -> io::Result<()> {
        let _writer = self.write_lock.lock();
        if self.original_unsaved.load(Ordering::Acquire) {
            set_aside(&self.path, false)?;
            self.original_unsaved.store(false, Ordering::Release);
        }
        let (bytes, newer) = {
            let threads = self.threads.lock();
            let mut list: Vec<&ChatThread> = threads.values().collect();
            list.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then_with(|| a.id.cmp(&b.id)));
            let mains_settled = self.mains_settled.load(Ordering::Acquire);
            let newer: Vec<_> = list.iter().map(|t| (t.id.0.clone(), newer_of(t))).collect();
            let bytes = serde_json::to_vec_pretty(&IndexFileOut { version: INDEX_VERSION, threads: list, mains_settled })
                .map_err(io::Error::other)?;
            (bytes, newer)
        };
        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        newer_fields::keep(&self.path, newer.into_iter())?;
        atomic_write(&self.path, &bytes, &AtomicWriteOptions::default())?;
        let mut bak_due = self.bak_due.lock();
        if bak_due.is_some_and(|due| Instant::now() >= due) {
            write_bak(&self.path, &bytes);
            *bak_due = Some(Instant::now() + BAK_REFRESH);
        }
        Ok(())
    }
}

/// What has to come back after 1.3.0 saved the list. Not that it waited for a free session: the user saw its message lie there.
fn newer_of(thread: &ChatThread) -> Map<String, Value> {
    let flags = [("isMain", thread.is_main), ("adopted", thread.adopted)].into_iter().filter(|(_, is)| *is);
    let group = thread.account_group.iter().map(|group| ("accountGroup".to_string(), Value::from(group.as_str())));
    flags.map(|(name, is)| (name.to_string(), Value::from(is))).chain(group).collect()
}

/// `<file>.bak`, the last version of the index that was read whole.
fn bak_of(path: &Path) -> PathBuf {
    with_suffix(path, ".bak")
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

/// A convenience: one that cannot be written stops nothing.
fn write_bak(path: &Path, bytes: &[u8]) {
    let bak = bak_of(path);
    if !std::fs::read(&bak).is_ok_and(|saved| saved == bytes) {
        let _ = atomic_write(&bak, bytes, &AtomicWriteOptions::default());
    }
}

/// The threads of the file as it is, for a run without the chat service: nothing is loaded or repaired. `None` when
/// some may be missing from it, by the rule of [`ThreadIndex::is_sound`]. Fails when the file, or a thread in it, cannot be
/// read: what it holds is not known then.
pub fn read_saved(dirs: &ChatDirs) -> io::Result<Option<Vec<ChatThread>>> {
    let path = dirs.threads_json();
    let raw = match retry_transient(|| std::fs::read(&path)) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            let is_new = !has_kept_copy(&path) && !was_there(dirs);
            return Ok(is_new.then(Vec::new));
        }
        raw => raw?,
    };
    let file: IndexFileIn = serde_json::from_slice(&raw)?;
    if !(1..=INDEX_VERSION).contains(&file.version) {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "threads.json is of a newer version"));
    }
    forget_gone(dirs, |id| file.threads.iter().any(|t| t.id.0 == id));
    Ok((!has_kept_copy(&path)).then_some(file.threads))
}

fn sort_recent_first(threads: &mut [ChatThread]) {
    threads.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then_with(|| a.id.cmp(&b.id)));
}

/// What `read_index` found.
struct Loaded {
    threads: BTreeMap<String, ChatThread>,
    damage: Option<IndexDamage>,
    /// False when the file held threads that were not loaded and could not be moved or copied aside.
    aside_kept: bool,
    mains_settled: bool,
}

/// Whether there was an index, now that `threads.json` is gone.
fn was_there(dirs: &ChatDirs) -> bool {
    bak_of(&dirs.threads_json()).exists() || has_files_of_unknown(dirs, |_| false)
}

fn read_index(dirs: &ChatDirs, path: &Path) -> Loaded {
    let damaged = |threads: BTreeMap<String, ChatThread>, partial: bool| {
        let aside = set_aside(path, partial);
        let aside_kept = aside.is_ok();
        let (kept, last_good) = aside.unwrap_or_else(|_| (path.to_path_buf(), Some(bak_of(path)).filter(|bak| bak.exists())));
        let damage = Some(IndexDamage { partial, is_gone: false, kept, last_good });
        Loaded { threads, damage, aside_kept, mains_settled: false }
    };
    let raw = match retry_transient(|| std::fs::read(path)) {
        Ok(raw) => raw,
        // With a last good version there was a file.
        Err(e) if e.kind() == io::ErrorKind::NotFound && !bak_of(path).exists() => {
            // After a kept copy the user heard of it, and nothing was saved since.
            let is_lost = !has_kept_copy(path) && was_there(dirs);
            let (damage, aside_kept) = if is_lost { note_gone(path) } else { (None, true) };
            return Loaded { threads: BTreeMap::new(), damage, aside_kept, mains_settled: false };
        }
        Err(_) => return damaged(BTreeMap::new(), false),
    };
    let Ok(Value::Object(mut file)) = serde_json::from_slice::<Value>(&raw) else {
        return damaged(BTreeMap::new(), false);
    };
    let version_ok = file.get("version").and_then(Value::as_u64).is_some_and(|v| (1..=INDEX_VERSION).contains(&v));
    let Some(Value::Array(mut entries)) = file.remove("threads").filter(|_| version_ok) else {
        return damaged(BTreeMap::new(), false);
    };
    newer_fields::put_back(path, &mut entries);
    let mains_settled = file.get("mainsSettled") == Some(&Value::Bool(true));
    let mut threads = BTreeMap::new();
    let mut partial = false;
    for entry in entries {
        match serde_json::from_value::<ChatThread>(entry) {
            Ok(mut thread) => {
                if is_live(thread.status) {
                    thread.status = ThreadStatus::Stopped;
                }
                // Of what waits for the user only a question does without a process.
                thread.needs_you = thread.open_questions > 0;
                let is_question = |ask: &ThreadAsk| ask.kind == AskKind::Question;
                thread.asks = thread.asks.filter(|ask| thread.needs_you && is_question(ask));
                threads.insert(thread.id.0.clone(), thread);
            }
            Err(_) => partial = true,
        }
    }
    if partial {
        return Loaded { mains_settled, ..damaged(threads, true) };
    }
    write_bak(path, &raw);
    forget_gone(dirs, |id| threads.contains_key(id));
    Loaded { threads, damage: None, aside_kept: true, mains_settled }
}

/// [`keep_aside`] for the index, with its last good version beside the copy: the next good load writes a new one. Answers
/// where both are now.
fn set_aside(path: &Path, copy: bool) -> io::Result<(PathBuf, Option<PathBuf>)> {
    let kept = keep_aside(path, copy)?;
    let good = with_suffix(&kept, ".last-good");
    let bak = bak_of(path);
    let has_good = retry_transient(|| std::fs::rename(&bak, &good)).or_else(|_| std::fs::copy(&bak, &good).map(drop)).is_ok();
    Ok((kept, has_good.then_some(good)))
}

/// The extension of the note that the file was gone.
const GONE: &str = "gone";

/// Notes for the later starts that the file was gone with its last good version. Whether the note is there comes second:
/// without it only this start knows.
fn note_gone(path: &Path) -> (Option<IndexDamage>, bool) {
    let note = with_suffix(path, &format!(".unreadable-{}.{GONE}", unimux_core::time::now_ms()));
    let is_noted = atomic_write(&note, b"", &AtomicWriteOptions::default()).is_ok();
    (Some(IndexDamage { partial: false, is_gone: true, kept: note, last_good: None }), is_noted)
}

/// Removes that note once the list knows every thread with files again.
fn forget_gone(dirs: &ChatDirs, is_known: impl Fn(&str) -> bool) {
    let path = dirs.threads_json();
    let copies = kept_copies(&path).filter(|copy| copy.extension().is_some_and(|ext| ext == GONE));
    let mut notes = copies.peekable();
    if notes.peek().is_some() && !has_files_of_unknown(dirs, is_known) {
        notes.for_each(|note| {
            let _ = std::fs::remove_file(note);
        });
    }
}

/// Whether [`keep_aside`] once kept a copy of the file, or it was gone ([`note_gone`]).
pub(crate) fn has_kept_copy(path: &Path) -> bool {
    kept_copies(path).next().is_some()
}

fn kept_copies(path: &Path) -> impl Iterator<Item = PathBuf> {
    let prefix = path.file_name().map(|name| format!("{}.unreadable-", name.to_string_lossy()));
    let entries = path.parent().and_then(|dir| std::fs::read_dir(dir).ok());
    let is_copy = move |entry: &std::fs::DirEntry| {
        prefix.as_ref().is_some_and(|prefix| entry.file_name().to_string_lossy().starts_with(prefix))
    };
    entries.into_iter().flatten().flatten().filter(is_copy).map(|entry| entry.path())
}

/// Moves (or copies) a file that cannot be read to `<file>.unreadable-<ms>`, retrying a file another process holds for a
/// moment, and answers the new path. A file that is gone counts as kept aside: there is nothing left to overwrite.
pub(crate) fn keep_aside(path: &Path, copy: bool) -> io::Result<PathBuf> {
    #[cfg(test)]
    if tests::KEEP_ASIDE_FAILS.with(|f| f.get()) {
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, "keep aside failed (test)"));
    }
    let aside = with_suffix(path, &format!(".unreadable-{}", unimux_core::time::now_ms()));
    if !copy {
        match retry_transient(|| std::fs::rename(path, &aside)) {
            Ok(()) => return Ok(aside),
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(aside),
            Err(_) => {}
        }
    }
    match retry_transient(|| std::fs::copy(path, &aside)) {
        Ok(_) => Ok(aside),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(aside),
        Err(e) => Err(e),
    }
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use serde_json::Value;

    use super::*;
    use crate::ids::ThreadId;
    #[cfg(windows)]
    use crate::store::test_support::BEFORE_RETRY;
    use crate::store::test_support::thread;

    thread_local! {
        /// Makes `keep_aside` fail on this thread, as when another process holds `threads.json`.
        pub(super) static KEEP_ASIDE_FAILS: Cell<bool> = const { Cell::new(false) };
    }

    fn aside_files(dirs: &ChatDirs) -> Vec<PathBuf> {
        std::fs::read_dir(&dirs.root)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().starts_with("threads.json.unreadable-"))
            .map(|e| e.path())
            .collect()
    }

    #[test]
    fn index_round_trips_and_writes_version_1() {
        let dir = tempfile::tempdir().unwrap();
        let dirs = ChatDirs { root: dir.path().join("chat") };
        let idx = ThreadIndex::load(&dirs);
        idx.upsert(thread("t1"));
        idx.flush().unwrap();
        let raw: Value = serde_json::from_str(&std::fs::read_to_string(dirs.threads_json()).unwrap()).unwrap();
        assert_eq!(raw["version"], 1);
        assert_eq!(ThreadIndex::load(&dirs).get(&ThreadId("t1".into())).unwrap().title, "t1");
    }

    #[test]
    fn a_list_without_settled_mains_is_written_back_as_it_was_and_the_mark_comes_back() {
        let dir = tempfile::tempdir().unwrap();
        let dirs = ChatDirs { root: dir.path().join("chat") };
        std::fs::create_dir_all(&dirs.root).unwrap();
        // As 1.3.0 wrote it.
        let entry = serde_json::json!({
            "id": "t", "agentRef": "builtin:claude", "projectId": "p1", "cwd": "/work", "title": "", "titleSource": "auto",
            "provider": "claude", "model": null, "permission": "ask", "status": "idle", "createdAt": 1, "updatedAt": 2,
            "archived": false, "unread": 0, "needsYou": false
        });
        let old = serde_json::to_string_pretty(&serde_json::json!({ "version": 1, "threads": [entry] })).unwrap();
        std::fs::write(dirs.threads_json(), &old).unwrap();
        let idx = ThreadIndex::load(&dirs);
        assert!(!idx.mains_settled());
        idx.upsert(idx.get(&ThreadId("t".into())).unwrap());
        idx.flush().unwrap();
        assert_eq!(std::fs::read_to_string(dirs.threads_json()).unwrap(), old);
        idx.set_mains_settled();
        idx.flush().unwrap();
        assert!(ThreadIndex::load(&dirs).mains_settled());
    }

    #[test]
    fn the_saved_threads_are_read_without_touching_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let dirs = ChatDirs { root: dir.path().join("chat") };
        assert!(read_saved(&dirs).unwrap().unwrap().is_empty());
        assert!(!dirs.root.exists());
        let idx = ThreadIndex::load(&dirs);
        idx.upsert(thread("t1"));
        idx.flush().unwrap();
        assert_eq!(read_saved(&dirs).unwrap().unwrap()[0].id.0, "t1");
        for body in [r#"{"version":2,"threads":[]}"#, "{ not json", r#"{"version":1,"threads":[{"id":"x"}]}"#] {
            std::fs::write(dirs.threads_json(), body).unwrap();
            assert!(read_saved(&dirs).is_err(), "{body}");
            assert_eq!(std::fs::read_to_string(dirs.threads_json()).unwrap(), body);
        }
        assert!(aside_files(&dirs).is_empty());
    }

    #[test]
    fn newer_or_damaged_index_files_are_kept_aside() {
        for body in [r#"{"version":2,"threads":[]}"#, "{ not json", r#"{"threads":[]}"#] {
            let dir = tempfile::tempdir().unwrap();
            let dirs = ChatDirs { root: dir.path().join("chat") };
            std::fs::create_dir_all(&dirs.root).unwrap();
            std::fs::write(dirs.threads_json(), body).unwrap();
            let idx = ThreadIndex::load(&dirs);
            assert!(idx.ids().is_empty() && !idx.is_sound());
            let aside: Vec<_> = std::fs::read_dir(&dirs.root)
                .unwrap()
                .flatten()
                .filter(|e| e.file_name().to_string_lossy().starts_with("threads.json.unreadable-"))
                .collect();
            assert_eq!(aside.len(), 1, "{body}");
            assert_eq!(std::fs::read_to_string(aside[0].path()).unwrap(), body);
            assert_eq!(
                idx.damage(),
                Some(&IndexDamage { partial: false, is_gone: false, kept: aside[0].path(), last_good: None })
            );
        }
    }

    #[test]
    fn the_bak_is_the_last_good_version_and_no_damaged_one_replaces_it() {
        let dir = tempfile::tempdir().unwrap();
        let dirs = ChatDirs { root: dir.path().join("chat") };
        let bak = dirs.root.join("threads.json.bak");
        let load_two = || {
            let idx = ThreadIndex::load(&dirs);
            idx.upsert(thread("t1"));
            idx.upsert(thread("t2"));
            idx.flush().unwrap();
            assert!(ThreadIndex::load(&dirs).damage().is_none());
            std::fs::read(&bak).unwrap()
        };
        let good = load_two();
        assert_eq!(good, std::fs::read(dirs.threads_json()).unwrap());

        let one = serde_json::to_value(thread("t1")).unwrap();
        let partial = serde_json::json!({ "version": 1, "threads": [one, { "id": "t2" }] }).to_string();
        for damaged in ["{ not json", partial.as_str()] {
            std::fs::write(dirs.threads_json(), damaged).unwrap();
            let idx = ThreadIndex::load(&dirs);
            let IndexDamage { kept, last_good, .. } = idx.damage().unwrap().clone();
            idx.upsert(thread("new"));
            idx.flush().unwrap();
            assert!(!bak.exists(), "a save after a damaged file refreshes nothing");
            // A good start later writes a new one; the threads that were lost are still in the old one.
            ThreadIndex::load(&dirs);
            assert_eq!(std::fs::read(last_good.unwrap()).unwrap(), good);
            assert_eq!(std::fs::read_to_string(&kept).unwrap(), damaged);
            for file in aside_files(&dirs) {
                std::fs::remove_file(file).unwrap();
            }
            std::fs::remove_file(dirs.threads_json()).unwrap();
            std::fs::remove_file(&bak).unwrap();
            assert_eq!(load_two(), good);
        }

        // The index itself is gone.
        std::fs::remove_file(dirs.threads_json()).unwrap();
        let idx = ThreadIndex::load(&dirs);
        assert!(idx.ids().is_empty() && !idx.is_sound());
        assert_eq!(std::fs::read(idx.damage().unwrap().last_good.as_ref().unwrap()).unwrap(), good);
    }

    /// The first session leaves no `.bak`, so only the files of the threads say that there was a list.
    #[test]
    fn an_index_that_is_gone_is_not_sound_while_threads_have_files() {
        const ID: &str = "00000000-0000-4000-8000-000000000001";
        for file in [ChatDirs::log, ChatDirs::queue, ChatDirs::branch] {
            let dir = tempfile::tempdir().unwrap();
            let dirs = ChatDirs { root: dir.path().join("chat") };
            let idx = ThreadIndex::load(&dirs);
            assert!(idx.is_sound() && idx.damage().is_none(), "a first start");
            idx.upsert(thread(ID));
            idx.flush().unwrap();
            let file = file(&dirs, &ThreadId(ID.into()));
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, "x").unwrap();
            let list = std::fs::read(dirs.threads_json()).unwrap();
            std::fs::remove_file(dirs.threads_json()).unwrap();
            assert!(read_saved(&dirs).unwrap().is_none());

            let idx = ThreadIndex::load(&dirs);
            assert!(!idx.is_sound() && idx.damage().is_some_and(|damage| damage.is_gone));
            // Told once, and still known, also from a list without the thread.
            assert!(read_saved(&dirs).unwrap().is_none());
            let idx = ThreadIndex::load(&dirs);
            assert!(!idx.is_sound() && idx.damage().is_none());
            idx.upsert(thread("new"));
            idx.flush().unwrap();
            assert!(!ThreadIndex::load(&dirs).is_sound());

            // The user puts the file back. What the system left in the folder is no thread.
            std::fs::write(dirs.threads_json(), &list).unwrap();
            for name in [".DS_Store", "desktop.ini", "Notes.json"] {
                std::fs::write(file.with_file_name(name), "x").unwrap();
            }
            let copy = aside_files(&dirs).remove(0);
            let idx = ThreadIndex::load(&dirs);
            assert!(idx.is_sound() && idx.ids().contains(ID) && aside_files(&dirs).is_empty());
            // The same without the chat service.
            std::fs::write(&copy, "").unwrap();
            assert_eq!(read_saved(&dirs).unwrap().unwrap().len(), 1);
            assert!(aside_files(&dirs).is_empty());
        }
    }

    /// The user does without the threads that are missing: the list is whole from then on, whatever happened to it.
    #[test]
    fn a_list_without_its_kept_copy_is_whole_again() {
        for body in [None, Some("{ not json")] {
            let dir = tempfile::tempdir().unwrap();
            let dirs = ChatDirs { root: dir.path().join("chat") };
            let log = dirs.log(&ThreadId("00000000-0000-4000-8000-000000000001".into()));
            std::fs::create_dir_all(log.parent().unwrap()).unwrap();
            std::fs::write(&log, "x").unwrap();
            if let Some(body) = body {
                std::fs::write(dirs.threads_json(), body).unwrap();
            }
            assert!(!ThreadIndex::load(&dirs).is_sound());
            assert!(read_saved(&dirs).unwrap().is_none());
            for copy in aside_files(&dirs) {
                std::fs::remove_file(copy).unwrap();
            }
            assert!(read_saved(&dirs).unwrap().is_some());
            let idx = ThreadIndex::load(&dirs);
            assert!(idx.is_sound() && idx.damage().is_none() && aside_files(&dirs).is_empty());
        }
    }

    #[test]
    fn a_save_refreshes_the_bak_once_it_is_due() {
        let dir = tempfile::tempdir().unwrap();
        let dirs = ChatDirs { root: dir.path().join("chat") };
        let bak = dirs.root.join("threads.json.bak");
        let idx = ThreadIndex::load(&dirs);
        idx.upsert(thread("t1"));
        idx.flush().unwrap();
        assert!(!bak.exists());
        *idx.inner.bak_due.lock() = Some(Instant::now());
        idx.flush().unwrap();
        assert_eq!(std::fs::read(&bak).unwrap(), std::fs::read(dirs.threads_json()).unwrap());
    }

    #[test]
    fn readable_threads_survive_a_damaged_entry() {
        let dir = tempfile::tempdir().unwrap();
        let dirs = ChatDirs { root: dir.path().join("chat") };
        std::fs::create_dir_all(&dirs.root).unwrap();
        let good = serde_json::to_value(thread("t1")).unwrap();
        let body = serde_json::json!({ "version": 1, "threads": [good, { "id": 5 }] }).to_string();
        std::fs::write(dirs.threads_json(), &body).unwrap();
        let idx = ThreadIndex::load(&dirs);
        assert_eq!(idx.ids(), HashSet::from(["t1".to_string()]));
        assert!(dirs.threads_json().exists());
        assert_eq!(std::fs::read_dir(&dirs.root).unwrap().count(), 2);
        assert_eq!(std::fs::read_to_string(&aside_files(&dirs)[0]).unwrap(), body);
        // The cleaned index was written back, so the next start keeps no second copy.
        let raw: Value = serde_json::from_str(&std::fs::read_to_string(dirs.threads_json()).unwrap()).unwrap();
        assert_eq!(raw["threads"].as_array().unwrap().len(), 1);
        assert_eq!(ThreadIndex::load(&dirs).ids(), HashSet::from(["t1".to_string()]));
        assert_eq!(aside_files(&dirs).len(), 1);
    }

    #[test]
    fn an_index_that_cannot_be_kept_aside_is_never_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let dirs = ChatDirs { root: dir.path().join("chat") };
        std::fs::create_dir_all(&dirs.root).unwrap();
        for body in ["{ not json".to_string(), serde_json::json!({ "version": 1, "threads": [{ "id": 5 }] }).to_string()] {
            std::fs::write(dirs.threads_json(), &body).unwrap();
            KEEP_ASIDE_FAILS.with(|f| f.set(true));
            let idx = ThreadIndex::load(&dirs);
            assert!(idx.ids().is_empty());
            idx.upsert(thread("new"));
            assert!(idx.flush().is_err());
            KEEP_ASIDE_FAILS.with(|f| f.set(false));
            assert_eq!(std::fs::read_to_string(dirs.threads_json()).unwrap(), body);
            assert!(aside_files(&dirs).is_empty());
            // Once the file can be moved aside, the save goes through and the original survives next to it.
            idx.flush().unwrap();
            let aside = aside_files(&dirs);
            assert_eq!(aside.len(), 1);
            assert_eq!(std::fs::read_to_string(&aside[0]).unwrap(), body);
            assert_eq!(ThreadIndex::load(&dirs).ids(), HashSet::from(["new".to_string()]));
            std::fs::remove_file(&aside[0]).unwrap();
            // The good load just now wrote it.
            std::fs::remove_file(bak_of(&dirs.threads_json())).unwrap();
        }
    }

    #[cfg(windows)]
    #[test]
    fn a_briefly_locked_index_is_read_after_a_retry() {
        use std::os::windows::fs::OpenOptionsExt;

        let dir = tempfile::tempdir().unwrap();
        let dirs = ChatDirs { root: dir.path().join("chat") };
        let idx = ThreadIndex::load(&dirs);
        idx.upsert(thread("t1"));
        idx.flush().unwrap();
        // No sharing at all: reads, renames and copies fail with a sharing violation while it is open.
        let lock = std::fs::OpenOptions::new().read(true).share_mode(0).open(dirs.threads_json()).unwrap();
        assert!(std::fs::read(dirs.threads_json()).is_err());
        // The lock goes once the first read has failed on it.
        BEFORE_RETRY.with(|f| *f.borrow_mut() = Some(lock));
        assert_eq!(ThreadIndex::load(&dirs).ids(), HashSet::from(["t1".to_string()]));
        assert!(BEFORE_RETRY.with(|f| f.borrow().is_none()));
        assert!(aside_files(&dirs).is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn a_locked_index_is_kept_until_it_can_be_moved_aside() {
        use std::os::windows::fs::OpenOptionsExt;

        let dir = tempfile::tempdir().unwrap();
        let dirs = ChatDirs { root: dir.path().join("chat") };
        let idx = ThreadIndex::load(&dirs);
        idx.upsert(thread("t1"));
        idx.flush().unwrap();
        let original = std::fs::read(dirs.threads_json()).unwrap();
        let lock = std::fs::OpenOptions::new().read(true).share_mode(0).open(dirs.threads_json()).unwrap();
        let idx = ThreadIndex::load(&dirs);
        assert!(idx.ids().is_empty());
        idx.upsert(thread("t2"));
        assert!(idx.flush().is_err());
        drop(lock);
        assert_eq!(std::fs::read(dirs.threads_json()).unwrap(), original);
        idx.flush().unwrap();
        let aside = aside_files(&dirs);
        assert_eq!(aside.len(), 1);
        assert_eq!(std::fs::read(&aside[0]).unwrap(), original);
    }

    #[test]
    fn list_filters_and_sorts_by_recent_update() {
        let dir = tempfile::tempdir().unwrap();
        let idx = ThreadIndex::load(&ChatDirs { root: dir.path().join("chat") });
        idx.upsert(ChatThread { updated_at: 5, ..thread("a") });
        idx.upsert(ChatThread { updated_at: 9, ..thread("b") });
        idx.upsert(ChatThread { updated_at: 7, archived: true, ..thread("c") });
        idx.upsert(ChatThread { updated_at: 8, project_id: "p2".into(), ..thread("d") });
        let ids = |f: &ThreadFilter| idx.list(f).into_iter().map(|t| t.id.0).collect::<Vec<_>>();
        assert_eq!(ids(&ThreadFilter::default()), ["b", "d", "a"]);
        assert_eq!(ids(&ThreadFilter { include_archived: true, ..Default::default() }), ["b", "d", "c", "a"]);
        assert_eq!(ids(&ThreadFilter { project_id: Some("p1".into()), ..Default::default() }), ["b", "a"]);
    }

    #[test]
    fn listeners_hear_upserts_updates_and_removals() {
        let dir = tempfile::tempdir().unwrap();
        let idx = ThreadIndex::load(&ChatDirs { root: dir.path().join("chat") });
        let heard = Arc::new(Mutex::new(Vec::<String>::new()));
        let sink = Arc::clone(&heard);
        idx.on_change(Arc::new(move |changed, removed| {
            sink.lock().extend(changed.iter().map(|t| format!("+{}:{}", t.id.0, t.unread)));
            sink.lock().extend(removed.iter().map(|id| format!("-{id}")));
        }));
        idx.upsert(thread("a"));
        assert!(idx.update(&ThreadId("a".into()), |t| t.unread = 3).is_some());
        assert!(idx.update(&ThreadId("zz".into()), |t| t.unread = 3).is_none());
        assert!(idx.remove(&ThreadId("a".into())).is_some());
        assert_eq!(*heard.lock(), ["+a:0", "+a:3", "-a"]);
    }

    #[tokio::test]
    async fn schedule_save_writes_once_after_the_debounce() {
        let dir = tempfile::tempdir().unwrap();
        let dirs = ChatDirs { root: dir.path().join("chat") };
        let idx = ThreadIndex::load(&dirs);
        idx.upsert(thread("a"));
        idx.schedule_save();
        idx.upsert(thread("b"));
        idx.schedule_save();
        assert!(!dirs.threads_json().exists());
        let end = std::time::Instant::now() + Duration::from_secs(20);
        while !dirs.threads_json().exists() && std::time::Instant::now() < end {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert_eq!(ThreadIndex::load(&dirs).ids(), HashSet::from(["a".to_string(), "b".to_string()]));
    }
}
