//! The thread index `<data>/chat/threads.json` (`{ "version": 1, "threads": ChatThread[] }`), written with `atomic_write`
//! and debounced by 500 ms. Statuses that need a live provider process load as `stopped`, and a file this build cannot
//! read is kept aside as `threads.json.unreadable-<ms>` before an empty index starts.
use std::collections::{BTreeMap, HashSet};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use parking_lot::Mutex;
use serde::Serialize;
use serde_json::Value;
use unimux_core::atomic_write::{AtomicWriteOptions, atomic_write};

use super::{ChatDirs, is_live};
use crate::ids::ThreadId;
use crate::thread::{ChatThread, ThreadFilter, ThreadStatus};

/// The debounce of `schedule_save`.
pub const SAVE_DEBOUNCE: Duration = Duration::from_millis(500);

/// The `version` of `threads.json` this build writes and reads.
pub const INDEX_VERSION: u64 = 1;

/// Called after every change with the threads that changed and the ids of the threads that were removed.
pub type IndexListener = Arc<dyn Fn(&[ChatThread], &[String]) + Send + Sync>;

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
}

#[derive(Serialize)]
struct IndexFileOut<'a> {
    version: u64,
    threads: Vec<&'a ChatThread>,
}

impl ThreadIndex {
    /// Reads `threads.json`. A missing file gives an empty index. An unparsable file, a file of a newer version or one
    /// with threads this build cannot read is kept aside as `threads.json.unreadable-<ms>` (copied when some threads were
    /// still readable, so the next save does not lose the original). `starting`, `resuming`, `working` and `needsYou`
    /// load as `stopped`, and `needs_you` is cleared everywhere: no process or approval survives a restart.
    pub fn load(dirs: &ChatDirs) -> ThreadIndex {
        let path = dirs.threads_json();
        let threads = read_index(&path);
        ThreadIndex {
            inner: Arc::new(Inner {
                path,
                threads: Mutex::new(threads),
                listeners: Mutex::new(Vec::new()),
                save_pending: AtomicBool::new(false),
                write_lock: Mutex::new(()),
            }),
        }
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

    /// The ids of every thread, archived ones included.
    pub fn ids(&self) -> HashSet<String> {
        self.inner.threads.lock().keys().cloned().collect()
    }

    /// Writes `threads.json` now (atomic write, parent folders created).
    pub fn flush(&self) -> io::Result<()> {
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
        let bytes = {
            let threads = self.threads.lock();
            let mut list: Vec<&ChatThread> = threads.values().collect();
            list.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then_with(|| a.id.cmp(&b.id)));
            serde_json::to_vec_pretty(&IndexFileOut { version: INDEX_VERSION, threads: list }).map_err(io::Error::other)?
        };
        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        atomic_write(&self.path, &bytes, &AtomicWriteOptions::default())
    }
}

fn sort_recent_first(threads: &mut [ChatThread]) {
    threads.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then_with(|| a.id.cmp(&b.id)));
}

fn read_index(path: &Path) -> BTreeMap<String, ChatThread> {
    let raw = match std::fs::read(path) {
        Ok(raw) => raw,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return BTreeMap::new(),
        Err(_) => {
            keep_aside(path, false);
            return BTreeMap::new();
        }
    };
    let Ok(Value::Object(mut file)) = serde_json::from_slice::<Value>(&raw) else {
        keep_aside(path, false);
        return BTreeMap::new();
    };
    let version_ok = file.get("version").and_then(Value::as_u64).is_some_and(|v| (1..=INDEX_VERSION).contains(&v));
    let Some(Value::Array(entries)) = file.remove("threads").filter(|_| version_ok) else {
        keep_aside(path, false);
        return BTreeMap::new();
    };
    let mut threads = BTreeMap::new();
    let mut skipped = false;
    for entry in entries {
        match serde_json::from_value::<ChatThread>(entry) {
            Ok(mut thread) => {
                if is_live(thread.status) {
                    thread.status = ThreadStatus::Stopped;
                }
                thread.needs_you = false;
                threads.insert(thread.id.0.clone(), thread);
            }
            Err(_) => skipped = true,
        }
    }
    if skipped {
        keep_aside(path, true);
    }
    threads
}

/// Moves (or copies) an unreadable index to `threads.json.unreadable-<ms>`.
fn keep_aside(path: &Path, copy: bool) {
    let mut name = path.as_os_str().to_owned();
    name.push(format!(".unreadable-{}", unimux_core::time::now_ms()));
    let aside = PathBuf::from(name);
    if copy || std::fs::rename(path, &aside).is_err() {
        let _ = std::fs::copy(path, &aside);
    }
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::*;
    use crate::ids::ThreadId;
    use crate::store::test_support::thread;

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
    fn newer_or_damaged_index_files_are_kept_aside() {
        for body in [r#"{"version":2,"threads":[]}"#, "{ not json", r#"{"threads":[]}"#] {
            let dir = tempfile::tempdir().unwrap();
            let dirs = ChatDirs { root: dir.path().join("chat") };
            std::fs::create_dir_all(&dirs.root).unwrap();
            std::fs::write(dirs.threads_json(), body).unwrap();
            let idx = ThreadIndex::load(&dirs);
            assert!(idx.ids().is_empty());
            let aside: Vec<_> = std::fs::read_dir(&dirs.root)
                .unwrap()
                .flatten()
                .filter(|e| e.file_name().to_string_lossy().starts_with("threads.json.unreadable-"))
                .collect();
            assert_eq!(aside.len(), 1, "{body}");
            assert_eq!(std::fs::read_to_string(aside[0].path()).unwrap(), body);
        }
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
        tokio::time::sleep(SAVE_DEBOUNCE + Duration::from_millis(400)).await;
        assert_eq!(ThreadIndex::load(&dirs).ids(), HashSet::from(["a".to_string(), "b".to_string()]));
    }
}
