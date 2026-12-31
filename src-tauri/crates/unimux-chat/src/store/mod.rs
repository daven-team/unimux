//! The chat store under `<data>/chat` (contract 5.4): the thread index, the per-thread event logs, recovery after a hard
//! stop and orphan cleanup.
pub mod index;
pub mod log;
pub(crate) mod messages;
pub(crate) mod queue;

use std::collections::HashSet;
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub use index::*;
pub use log::*;

use crate::event::{ChatItem, ItemBody, QuestionState, SessionEndReason, ThreadEvent, TurnStatus};
use crate::ids::{ItemId, ThreadId};
use crate::said;
use crate::thread::{Standstill, ThreadStatus};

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

    /// `<data>/chat/channels.json`, the conductor channels.
    pub fn channels_json(&self) -> PathBuf {
        self.root.join("channels.json")
    }

    /// `<data>/chat/conductor.json`, the requests the members of the channels work on.
    pub fn conductor_json(&self) -> PathBuf {
        self.root.join("conductor.json")
    }

    /// `<data>/chat/consents.json`, what the user allowed for good.
    pub fn consents_json(&self) -> PathBuf {
        self.root.join("consents.json")
    }

    /// `<data>/chat/claude-auto.json`, the Claude `--settings` of every thread at the Auto level.
    pub fn claude_auto(&self) -> PathBuf {
        self.root.join("claude-auto.json")
    }

    /// `<data>/chat/claude-list.json`, the Claude `--settings` of a process that only tells its models.
    pub fn claude_list(&self) -> PathBuf {
        self.root.join("claude-list.json")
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

    /// `<data>/chat/branches/<threadId>.json`, what a branch still owes its provider (`handoff.rs`).
    pub fn branch(&self, thread: &ThreadId) -> PathBuf {
        self.root.join(BRANCHES_DIR).join(format!("{}.json", thread.0))
    }

    /// `<data>/chat/queues`, the folder of the queues.
    pub fn queues_dir(&self) -> PathBuf {
        self.root.join(QUEUES_DIR)
    }

    /// `<data>/chat/queues/<threadId>.json`, what waits in the queue of the thread (`queue.rs`).
    pub fn queue(&self, thread: &ThreadId) -> PathBuf {
        self.queues_dir().join(format!("{}.json", thread.0))
    }

    /// `<data>/chat/media`, the pictures and files of the chats: a folder for each thread, and `drafts` (`media/store.rs`).
    pub fn media_dir(&self) -> PathBuf {
        self.root.join("media")
    }

    /// `<data>/chat/marks/<threadId>.json`, the pins and reactions of the thread (`marks.rs`).
    pub fn marks(&self, thread: &ThreadId) -> PathBuf {
        self.root.join(MARKS_DIR).join(format!("{}.json", thread.0))
    }

    /// `<data>/chat/files.json`, the folders of the page Files (`files/store.rs`).
    pub fn files_json(&self) -> PathBuf {
        self.root.join("files.json")
    }

    /// `<data>/chat/media-open`, the copies other programs opened.
    pub fn media_open_dir(&self) -> PathBuf {
        self.root.join("media-open")
    }
}

const MCP_DIR: &str = "mcp";
const PROMPTS_DIR: &str = "prompts";
const BRIDGE_DIR: &str = "bridge";
const BRANCHES_DIR: &str = "branches";
const QUEUES_DIR: &str = "queues";
const MARKS_DIR: &str = "marks";

pub(crate) fn log_file_name(thread: &ThreadId) -> String {
    format!("{}.jsonl", thread.0)
}

pub(crate) fn old_log_file_name(thread: &ThreadId) -> String {
    format!("{}.1.jsonl", thread.0)
}

/// Closes the turns a hard stop left open: for every thread of the index whose log ends in a `turnStarted` without a
/// later `turnEnded`, appends `turnEnded { status: interrupted, durationMs: 0 }` and `sessionEnded { reason: crashed }`.
/// A question the agent waited for in that turn goes on as an open one, before them.
/// Runs once at startup, before any thread actor exists. Returns the number of threads repaired.
pub fn recover_open_turns(dirs: &ChatDirs, index: &ThreadIndex, now_ms: i64) -> usize {
    let mut ids: Vec<String> = index.ids().into_iter().collect();
    ids.sort();
    let mut repaired = 0;
    for id in ids {
        let thread = ThreadId(id);
        let Some(turn_id) = open_turn(dirs, &thread) else {
            note_first_question(dirs, index, &thread);
            continue;
        };
        let mut log = EventLog::open(dirs, &thread);
        let mut asked = 0;
        for questions in waiting_questions(dirs, &thread) {
            let body = ItemBody::Question { questions, state: QuestionState::Open, answers: None };
            let id = ItemId(uuid::Uuid::new_v4().to_string());
            let item = ChatItem { id, turn_id: turn_id.clone(), started_at: now_ms, ended_at: None, body };
            log.append(now_ms, &ThreadEvent::ItemStarted { item });
            asked += 1;
        }
        log.append(now_ms, &ThreadEvent::TurnEnded { turn_id, status: TurnStatus::Interrupted, duration_ms: 0 });
        log.append(now_ms, &ThreadEvent::SessionEnded { reason: SessionEndReason::Crashed });
        if log.flush().is_ok() {
            repaired += 1;
            let known = index.get(&thread).map_or(0, |t| t.open_questions);
            let questions = open_questions(dirs, &thread, asked + known as usize);
            // Without the secrets of the session that is gone: keys known by their form are masked.
            let asks = questions.first().and_then(|question| said::of_question(question, &[]));
            let open = u32::try_from(questions.len()).unwrap_or(u32::MAX);
            index.update(&thread, |t| {
                t.standstill = Some(Standstill::CutOff);
                if open != known || t.asks.is_none() {
                    (t.open_questions, t.needs_you, t.asks) = (open, open > 0, asks);
                }
            });
            index.schedule_save();
        }
    }
    repaired
}

/// An open question says what the thread asks, also when a permission that ended with the process stood before it.
fn note_first_question(dirs: &ChatDirs, index: &ThreadIndex, thread: &ThreadId) {
    let Some(known) = index.get(thread).filter(|t| t.open_questions > 0 && t.asks.is_none()) else { return };
    let questions = open_questions(dirs, thread, known.open_questions as usize);
    if let Some(asks) = questions.first().and_then(|question| said::of_question(question, &[])) {
        index.update(thread, |t| t.asks = Some(asks));
        index.schedule_save();
    }
}

/// Removes the `mcp/`, `prompts/` and `bridge/` files of threads that are not in `known` or are in `archived` (also
/// leftover temp files of an interrupted write: the thread id is the file name up to the first dot). An archived branch
/// keeps its `branches/` file: it holds the conversation the branch starts with. A thread archived for its age keeps its
/// queue and its marks. Without `known_is_sound` ([`ThreadIndex::is_sound`]) an unknown thread keeps all three: they exist nowhere
/// else, while the other files are written again at every start of a session. Returns the number of files removed.
pub fn cleanup_orphans(dirs: &ChatDirs, known: &HashSet<String>, known_is_sound: bool, archived: &HashSet<String>) -> usize {
    let mut removed = 0;
    for sub in [MCP_DIR, PROMPTS_DIR, BRIDGE_DIR, BRANCHES_DIR, QUEUES_DIR, MARKS_DIR] {
        let is_only_copy = sub == BRANCHES_DIR || sub == QUEUES_DIR || sub == MARKS_DIR;
        if is_only_copy && !known_is_sound {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(dirs.root.join(sub)) else { continue };
        for entry in entries.flatten() {
            if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
                continue;
            }
            let name = entry.file_name();
            let name = name.to_string_lossy();
            let id = name.split('.').next().unwrap_or_default();
            let unused = !known.contains(id) || (archived.contains(id) && !is_only_copy);
            if unused && std::fs::remove_file(entry.path()).is_ok() {
                removed += 1;
            }
        }
    }
    removed
}

/// Whether `id` is one unimux gives a thread, whose files have it as their name.
pub(crate) fn names_files(id: &str) -> bool {
    uuid::Uuid::parse_str(id).is_ok_and(|uuid| uuid.to_string() == id)
}

/// Whether a thread that `is_known` does not know has a log, a queue or a branch file. What the system leaves there
/// (`.DS_Store`, `desktop.ini`) is no such file.
pub(crate) fn has_files_of_unknown(dirs: &ChatDirs, is_known: impl Fn(&str) -> bool) -> bool {
    let folders = [dirs.threads_dir(), dirs.queues_dir(), dirs.root.join(BRANCHES_DIR)];
    folders.into_iter().filter_map(|dir| std::fs::read_dir(dir).ok()).flatten().flatten().any(|entry| {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        let id = name.split('.').next().unwrap_or_default();
        let is_of_thread = names_files(id) && (name.ends_with(".jsonl") || name.ends_with(".json"));
        is_of_thread && !is_known(id) && entry.file_type().is_ok_and(|t| t.is_file())
    })
}

/// Runs a file operation again while it fails with an error another process causes for a moment (a sharing violation or
/// `EBUSY`, for example an antivirus scan): five more tries after 10, 20, 40, 80 and 160 ms.
pub fn retry_transient<T>(mut op: impl FnMut() -> io::Result<T>) -> io::Result<T> {
    let mut wait = 10;
    for _ in 0..5 {
        match op() {
            Err(e) if unimux_core::atomic_write::is_transient(&e) => {
                #[cfg(test)]
                test_support::BEFORE_RETRY.with(|f| drop(f.borrow_mut().take()));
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
    thread_local! {
        /// Dropped on this thread by the first failed try of `retry_transient`, for example the lock that made it fail.
        pub(crate) static BEFORE_RETRY: std::cell::RefCell<Option<std::fs::File>> = const { std::cell::RefCell::new(None) };
    }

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
            worktree_due: None,
            worktree_waits: false,
            title: id.into(),
            title_source: TitleSource::Auto,
            provider: ProviderId::new("claude").unwrap(),
            model: None,
            effort: None,
            effort_due: false,
            account_group: None,
            context: None,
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
            automation: None,
            unread: 0,
            needs_you: false,
            open_questions: 0,
            unseen_failure: None,
            failure: None,
            standstill: None,
            stopped: false,
            cost_usd: None,
            cost_partial: false,
            tokens: None,
            last_message: None,
            asks: None,
            missed: None,
            user_wrote: false,
            resume_at: None,
            resume_by_setting: false,
            talk: Default::default(),
            is_main: false,
            waits_for_place: false,
            unread_from: None,
            adopted: false,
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
                body: ItemBody::AgentMessage { text: text.into(), media: Vec::new() },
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
        assert_eq!(idx.get(&t).unwrap().standstill, Some(Standstill::CutOff));
        let types: Vec<_> = read_page(&dirs, &t, None, 10).unwrap().events.iter().map(|e| e.event.type_name()).collect();
        assert_eq!(types, ["turnStarted", "turnEnded", "sessionEnded"]);
    }

    #[test]
    fn files_of_unknown_and_archived_threads_are_removed() {
        let (dirs, t) = scratch();
        let gone = ThreadId("gone".into());
        for f in [
            dirs.mcp(&t),
            dirs.prompt(&t),
            dirs.branch(&t),
            dirs.bridge(&gone),
            dirs.branch(&gone),
            dirs.queue(&t),
            dirs.queue(&gone),
        ] {
            std::fs::create_dir_all(f.parent().unwrap()).unwrap();
            std::fs::write(f, b"x").unwrap();
        }
        let known = HashSet::from([t.0.clone()]);
        assert_eq!(cleanup_orphans(&dirs, &known, false, &HashSet::new()), 1, "only the token");
        assert!(dirs.branch(&gone).exists() && dirs.queue(&gone).exists());
        assert_eq!(cleanup_orphans(&dirs, &known, true, &HashSet::new()), 2);
        assert_eq!(cleanup_orphans(&dirs, &known, true, &known), 2);
        assert!(dirs.queue(&t).exists());
        assert!(dirs.branch(&t).exists(), "an archived branch may still get its first message");
    }
}
