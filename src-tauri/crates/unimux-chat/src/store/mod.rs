//! The chat store under `<data>/chat` (contract 5.4): the thread index, the per-thread event logs, recovery after a hard
//! stop, orphan cleanup and the archive sweep.
pub mod index;
pub mod log;

use std::collections::HashSet;
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub use index::*;
pub use log::*;

use crate::event::{SessionEndReason, ThreadEvent, TurnStatus};
use crate::ids::ThreadId;
use crate::thread::ThreadStatus;

const DAY_MS: i64 = 86_400_000;

/// The paths of the chat store; `root` is `<data>/chat`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatDirs {
    pub root: PathBuf,
}

impl ChatDirs {
    /// `<data_dir>/chat`.
    pub fn in_data_dir(data_dir: &Path) -> ChatDirs {
        ChatDirs { root: data_dir.join("chat") }
    }

    /// `<data>/chat/threads.json`.
    pub fn threads_json(&self) -> PathBuf {
        self.root.join("threads.json")
    }

    /// `<data>/chat/threads`, the folder of the event logs.
    pub fn threads_dir(&self) -> PathBuf {
        self.root.join("threads")
    }

    /// `<data>/chat/threads/<threadId>.jsonl`, the current event log.
    pub fn log(&self, thread: &ThreadId) -> PathBuf {
        self.threads_dir().join(log_file_name(thread))
    }

    /// `<data>/chat/threads/<threadId>.1.jsonl`, the older events after a roll.
    pub fn old_log(&self, thread: &ThreadId) -> PathBuf {
        self.threads_dir().join(old_log_file_name(thread))
    }

    /// `<data>/chat/mcp/<threadId>.json`, the Claude `--mcp-config` of the thread.
    pub fn mcp(&self, thread: &ThreadId) -> PathBuf {
        self.root.join(MCP_DIR).join(format!("{}.json", thread.0))
    }

    /// `<data>/chat/prompts/<threadId>.md`, the appended system prompt.
    pub fn prompt(&self, thread: &ThreadId) -> PathBuf {
        self.root.join(PROMPTS_DIR).join(format!("{}.md", thread.0))
    }

    /// `<data>/chat/bridge/<threadId>.token`, the stdio bridge token.
    pub fn bridge(&self, thread: &ThreadId) -> PathBuf {
        self.root.join(BRIDGE_DIR).join(format!("{}.token", thread.0))
    }
}

const MCP_DIR: &str = "mcp";
const PROMPTS_DIR: &str = "prompts";
const BRIDGE_DIR: &str = "bridge";

pub(crate) fn log_file_name(thread: &ThreadId) -> String {
    format!("{}.jsonl", thread.0)
}

pub(crate) fn old_log_file_name(thread: &ThreadId) -> String {
    format!("{}.1.jsonl", thread.0)
}

/// Closes the turns a hard stop left open: for every thread of the index whose log ends in a `turnStarted` without a
/// later `turnEnded`, appends `turnEnded { status: interrupted, durationMs: 0 }` and `sessionEnded { reason: crashed }`.
/// Runs once at startup, before any thread actor exists. Returns the number of threads repaired.
pub fn recover_open_turns(dirs: &ChatDirs, index: &ThreadIndex, now_ms: i64) -> usize {
    let mut ids: Vec<String> = index.ids().into_iter().collect();
    ids.sort();
    let mut repaired = 0;
    for id in ids {
        let thread = ThreadId(id);
        let Some(turn_id) = open_turn(dirs, &thread) else { continue };
        let mut log = EventLog::open(dirs, &thread);
        log.append(now_ms, &ThreadEvent::TurnEnded { turn_id, status: TurnStatus::Interrupted, duration_ms: 0 });
        log.append(now_ms, &ThreadEvent::SessionEnded { reason: SessionEndReason::Crashed });
        if log.flush().is_ok() {
            repaired += 1;
        }
    }
    repaired
}

/// Removes the `mcp/`, `prompts/` and `bridge/` files of threads that are not in `known` or are in `archived` (also
/// leftover temp files of an interrupted write: the thread id is the file name up to the first dot). Returns the number
/// of files removed.
pub fn cleanup_orphans(dirs: &ChatDirs, known: &HashSet<String>, archived: &HashSet<String>) -> usize {
    let mut removed = 0;
    for sub in [MCP_DIR, PROMPTS_DIR, BRIDGE_DIR] {
        let Ok(entries) = std::fs::read_dir(dirs.root.join(sub)) else { continue };
        for entry in entries.flatten() {
            if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
                continue;
            }
            let name = entry.file_name();
            let name = name.to_string_lossy();
            let id = name.split('.').next().unwrap_or_default();
            if (!known.contains(id) || archived.contains(id)) && std::fs::remove_file(entry.path()).is_ok() {
                removed += 1;
            }
        }
    }
    removed
}

/// The threads not touched for `days` days that the sweep archives (`days == 0`: never). Archived threads and threads
/// with a live status (`starting`, `resuming`, `working`, `needsYou`) are left alone. Oldest first.
pub fn due_for_archive(index: &ThreadIndex, now_ms: i64, days: u32) -> Vec<ThreadId> {
    if days == 0 {
        return Vec::new();
    }
    let max_age = i64::from(days) * DAY_MS;
    let mut due: Vec<_> = index
        .all()
        .into_iter()
        .filter(|t| !t.archived && !is_live(t.status) && now_ms.saturating_sub(t.updated_at) >= max_age)
        .map(|t| (t.updated_at, t.id))
        .collect();
    due.sort();
    due.into_iter().map(|(_, id)| id).collect()
}

/// Runs a file operation again while it fails with an error another process causes for a moment (a sharing violation or
/// `EBUSY`, for example an antivirus scan): five more tries after 10, 20, 40, 80 and 160 ms.
pub(crate) fn retry_transient<T>(mut op: impl FnMut() -> io::Result<T>) -> io::Result<T> {
    let mut wait = 10;
    for _ in 0..5 {
        match op() {
            Err(e) if unimux_core::atomic_write::is_transient(&e) => {
                std::thread::sleep(Duration::from_millis(wait));
                wait *= 2;
            }
            other => return other,
        }
    }
    op()
}

/// Statuses that only exist while a provider process runs; a loaded index turns them into `stopped`.
pub(crate) fn is_live(status: ThreadStatus) -> bool {
    matches!(status, ThreadStatus::Starting | ThreadStatus::Resuming | ThreadStatus::Working | ThreadStatus::NeedsYou)
}

#[cfg(test)]
pub(crate) mod test_support {
    use super::ChatDirs;
    use crate::adapter::PermissionLevel;
    use crate::event::{ChatItem, ItemBody, ThreadEvent, TitleSource};
    use crate::ids::{ItemId, ThreadId, TurnId};
    use crate::thread::{ChatThread, ThreadStatus};
    use unimux_providers::ProviderId;

    pub fn thread(id: &str) -> ChatThread {
        ChatThread {
            id: ThreadId(id.into()),
            agent_ref: "builtin:claude".into(),
            project_id: "p1".into(),
            cwd: "/work".into(),
            worktree: None,
            title: id.into(),
            title_source: TitleSource::Auto,
            provider: ProviderId::new("claude").unwrap(),
            model: None,
            provider_session_id: None,
            permission: PermissionLevel::Ask,
            status: ThreadStatus::Idle,
            created_at: 1,
            updated_at: 1,
            archived: false,
            parent_thread_id: None,
            branch_from_item_id: None,
            channel_id: None,
            spawn: None,
            unread: 0,
            needs_you: false,
            cost_usd: None,
            tokens: None,
        }
    }

    pub fn text_done(thread: &ThreadId, turn: u32, text: &str) -> ThreadEvent {
        let turn_id = TurnId::of(thread, turn);
        ThreadEvent::ItemCompleted {
            item: ChatItem {
                id: ItemId::of(&turn_id, 1),
                turn_id,
                started_at: 1,
                ended_at: Some(2),
                body: ItemBody::AgentMessage { text: text.into() },
            },
        }
    }

    /// A scratch `<tmp>/chat` and a thread id; the temp dir lives as long as the test process.
    pub fn scratch() -> (ChatDirs, ThreadId) {
        let dir = tempfile::tempdir().unwrap().keep();
        (ChatDirs { root: dir.join("chat") }, ThreadId("3f2b8c1e-5d4a-4e6b-9c2d-1a7e8f9b0c3d".into()))
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use super::test_support::{scratch, thread};
    use super::*;
    use crate::event::{ThreadEvent, TurnOrigin};
    use crate::ids::{ThreadId, TurnId};
    use crate::thread::{ChatThread, ThreadStatus};

    #[test]
    fn open_turn_is_closed_on_load() {
        let (dirs, t) = scratch();
        let idx = ThreadIndex::load(&dirs);
        idx.upsert(ChatThread { status: ThreadStatus::Working, needs_you: true, ..thread(&t.0) });
        idx.flush().unwrap();
        let mut log = EventLog::open(&dirs, &t);
        log.append(1, &ThreadEvent::TurnStarted { turn_id: TurnId::of(&t, 1), origin: TurnOrigin::User });
        log.flush().unwrap();
        let idx = ThreadIndex::load(&dirs);
        assert_eq!(idx.get(&t).unwrap().status, ThreadStatus::Stopped);
        assert!(!idx.get(&t).unwrap().needs_you);
        assert_eq!(recover_open_turns(&dirs, &idx, 99), 1);
        let types: Vec<_> = read_page(&dirs, &t, None, 10).unwrap().events.iter().map(|e| e.event.type_name()).collect();
        assert_eq!(types, ["turnStarted", "turnEnded", "sessionEnded"]);
    }

    #[test]
    fn orphan_files_are_removed_and_archive_is_due_after_days() {
        let (dirs, t) = scratch();
        for f in [dirs.mcp(&t), dirs.prompt(&t), dirs.bridge(&ThreadId("gone".into()))] {
            std::fs::create_dir_all(f.parent().unwrap()).unwrap();
            std::fs::write(f, b"x").unwrap();
        }
        let known = HashSet::from([t.0.clone()]);
        assert_eq!(cleanup_orphans(&dirs, &known, &HashSet::new()), 1);
        assert_eq!(cleanup_orphans(&dirs, &known, &known), 2);
        let idx = ThreadIndex::load(&dirs);
        idx.upsert(ChatThread { updated_at: 0, ..thread(&t.0) });
        assert_eq!(due_for_archive(&idx, 15 * 86_400_000, 14), vec![t.clone()]);
        assert!(due_for_archive(&idx, 15 * 86_400_000, 0).is_empty());
    }
}
