//! The queue of a thread on disk, `<data>/chat/queues/<threadId>.json`, while something waits in it: the log is written with
//! a delay, may be long and does not say who sent a message. An actor starts with what the file has.
use std::collections::HashSet;
use std::io;

use serde::{Deserialize, Serialize};
use unimux_core::json_file::{ensure_private_dir, write_private_file};

use super::{ChatDirs, EventLog, ThreadIndex, last_queue, retry_transient};
use crate::adapter::PermissionLevel;
use crate::event::{NoticeLevel, QueuedMessage, ThreadEvent, TurnOrigin};
use crate::ids::ThreadId;
use crate::notices::STEP_NOT_SENT;
use crate::orchestration::AutomationOrigin;
use crate::talk::{is_from_chat, message_id};
use crate::thread::{ChatThread, Standstill};

/// What the message of a wait starts with (`unimux-app/src/routines/waits.rs`).
const WAIT_TEXT: &str = "unimux: wait \"";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct WaitingMessage {
    #[serde(flatten)]
    pub message: QueuedMessage,
    /// Who sent it; `None`: the user.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<TurnOrigin>,
    /// Nobody did, unimux itself goes on with it, or nobody knows who.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub is_alone: bool,
    /// Of a message of another agent: the level of the thread it was let through for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agreed: Option<PermissionLevel>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub(crate) struct SavedQueue {
    pub items: Vec<WaitingMessage>,
}

impl SavedQueue {
    /// `None` without a file, or with one that cannot be read.
    pub fn load(dirs: &ChatDirs, thread: &ThreadId) -> Option<SavedQueue> {
        serde_json::from_slice(&retry_transient(|| std::fs::read(dirs.queue(thread))).ok()?).ok()
    }

    /// Writes the file; an empty queue has none.
    pub fn save(&self, dirs: &ChatDirs, thread: &ThreadId) -> io::Result<()> {
        let file = dirs.queue(thread);
        if self.items.is_empty() {
            let removed = retry_transient(|| std::fs::remove_file(&file));
            return removed.or_else(|e| if e.kind() == io::ErrorKind::NotFound { Ok(()) } else { Err(e) });
        }
        ensure_private_dir(&dirs.queues_dir())?;
        write_private_file(&file, &serde_json::to_string(self)?)
    }
}

/// Puts the queues that an earlier run of unimux left at the end of their logs, where the newest page shows them. Runs once
/// at startup, before any thread actor exists. A step of a workflow is taken out: the workflow sends it again itself.
/// Without the folder (1.3.0 builds before it) the queues come from the logs.
pub(crate) fn recover_queues(dirs: &ChatDirs, index: &ThreadIndex, now_ms: i64) {
    let ids: Vec<String> = match std::fs::read_dir(dirs.queues_dir()) {
        Ok(files) => files.flatten().filter_map(|f| f.file_name().to_str()?.strip_suffix(".json").map(str::to_string)).collect(),
        Err(_) => index.ids().into_iter().collect(),
    };
    let mut waiting_threads = HashSet::new();
    for thread in ids.iter().filter_map(|id| index.get(&ThreadId(id.clone()))) {
        let id = &thread.id;
        let mut queue = SavedQueue::load(dirs, id).unwrap_or_else(|| queue_of_log(dirs, &thread));
        // The log does not say that these are of another agent, but they do.
        let is_of_agent = |text: &str| is_from_chat(text) || message_id(text).is_some();
        for item in queue.items.iter_mut().filter(|m| m.is_alone && m.origin.is_none() && is_of_agent(&m.message.text)) {
            (item.origin, item.is_alone) = (Some(TurnOrigin::Agent), false);
        }
        let waiting = queue.items.len();
        if waiting == 0 {
            continue;
        }
        queue.items.retain(|m| m.origin != Some(TurnOrigin::Workflow));
        let has_lost_step = queue.items.len() < waiting;
        queue.items.retain(|m| !crate::owing::ends_with_the_run(index, id, &m.message.text));
        let items = queue.items.iter().map(|m| m.message.clone()).collect();
        let mut log = EventLog::open(dirs, id);
        log.append(now_ms, &ThreadEvent::QueueChanged { items });
        if has_lost_step {
            let (level, key) = (NoticeLevel::Info, STEP_NOT_SENT.to_string());
            log.append(now_ms, &ThreadEvent::Notice { level, key, params: Default::default() });
        }
        if log.flush().is_ok() {
            let _ = queue.save(dirs, id);
        }
        if !queue.items.is_empty() {
            waiting_threads.insert(id.0.clone());
        }
    }
    note_standstills(index, &waiting_threads);
    if !ids.is_empty() {
        let _ = ensure_private_dir(&dirs.queues_dir());
    }
}

/// Brings the index in line with the queues: it is saved a little later than they are, and earlier builds did not have it.
fn note_standstills(index: &ThreadIndex, waiting: &HashSet<String>) {
    for id in index.ids() {
        let thread = ThreadId(id.clone());
        let Some(known) = index.get(&thread) else { continue };
        // One that waits for a free session goes on by itself.
        let stands = (waiting.contains(&id) && !known.waits_for_place).then_some(Standstill::Queue);
        let known = Some(known.standstill);
        if known.is_some_and(|known| known != stands && matches!(known, None | Some(Standstill::Queue))) {
            index.update(&thread, |t| t.standstill = stands);
            index.schedule_save();
        }
    }
}

/// What the log says is waiting. It does not name the senders, so a message that may be of an automation counts as its.
fn queue_of_log(dirs: &ChatDirs, thread: &ChatThread) -> SavedQueue {
    let of_thread = match &thread.automation {
        _ if thread.channel_id.is_some() => Some(TurnOrigin::Conductor),
        Some(AutomationOrigin::Workflow { .. }) => Some(TurnOrigin::Workflow),
        Some(AutomationOrigin::Routine { .. }) => Some(TurnOrigin::Routine),
        Some(AutomationOrigin::Conductor { .. }) => Some(TurnOrigin::Conductor),
        None => thread.spawn.as_ref().map(|_| TurnOrigin::Agent),
    };
    let of = |text: &str| if text.starts_with(WAIT_TEXT) { Some(TurnOrigin::Wait) } else { of_thread };
    let waiting = |message: QueuedMessage| {
        let origin = of(&message.text);
        // Perhaps of the user, and that is no proof.
        WaitingMessage { is_alone: origin.is_none(), origin, message, agreed: None }
    };
    SavedQueue { items: last_queue(dirs, &thread.id).into_iter().map(waiting).collect() }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::event::TurnStatus;
    use crate::ids::TurnId;
    use crate::store::read_page;
    use crate::store::test_support::{scratch, text_done, thread};

    fn message(text: &str) -> QueuedMessage {
        QueuedMessage { id: text.into(), text: text.into(), attachments: vec![], created_at: 1, unseen: vec![], parked: false }
    }

    /// The log of a build without the file: `queue` waits behind a turn that the quit ended.
    fn write_log(dirs: &ChatDirs, id: &ThreadId, queue: &[&str]) {
        let mut log = EventLog::open(dirs, id);
        log.append(1, &ThreadEvent::QueueChanged { items: vec![message("sent")] });
        log.append(1, &ThreadEvent::QueueChanged { items: queue.iter().map(|text| message(text)).collect() });
        log.append(1, &ThreadEvent::TurnStarted { turn_id: TurnId::of(id, 1), origin: TurnOrigin::Queue });
        log.append(1, &text_done(id, 1, "x"));
        log.append(1, &ThreadEvent::TurnEnded { turn_id: TurnId::of(id, 1), status: TurnStatus::Interrupted, duration_ms: 1 });
        log.flush().unwrap();
    }

    fn saved(dirs: &ChatDirs, id: &ThreadId) -> Vec<(String, Option<TurnOrigin>)> {
        SavedQueue::load(dirs, id).unwrap_or_default().items.into_iter().map(|m| (m.message.text, m.origin)).collect()
    }

    #[test]
    fn the_queues_of_builds_without_the_file_come_from_the_logs_once() {
        let (dirs, mine) = scratch();
        let member = ThreadId("member".into());
        let index = ThreadIndex::load(&dirs);
        index.upsert(thread(&mine.0));
        index.upsert(ChatThread { channel_id: Some("c".into()), ..thread(&member.0) });
        let wait = "unimux: wait \"build\" (w1) woke up.";
        let asked = crate::talk::message_text("m1", "cell-1", "Ann", false, "Hi");
        write_log(&dirs, &mine, &["mine", wait, &asked]);
        write_log(&dirs, &member, &["task"]);
        recover_queues(&dirs, &index, 9);
        assert_eq!(
            saved(&dirs, &mine),
            [("mine".into(), None), (wait.into(), Some(TurnOrigin::Wait)), (asked, Some(TurnOrigin::Agent))]
        );
        assert_eq!(saved(&dirs, &member), [("task".into(), Some(TurnOrigin::Conductor))]);
        let is_alone = |id| SavedQueue::load(&dirs, id).unwrap().items.into_iter().map(|m| m.is_alone).collect::<Vec<_>>();
        assert_eq!((is_alone(&mine), is_alone(&member)), (vec![true, false, false], vec![false]));
        assert_eq!(index.get(&mine).unwrap().standstill, Some(Standstill::Queue));

        // From then on the files count.
        SavedQueue::default().save(&dirs, &mine).unwrap();
        recover_queues(&dirs, &index, 10);
        assert!(!dirs.queue(&mine).exists());
        assert_eq!(index.get(&mine).unwrap().standstill, None);
        // A limit says more than the queue behind it.
        index.update(&member, |t| t.standstill = Some(Standstill::Limit));
        recover_queues(&dirs, &index, 11);
        assert_eq!(index.get(&member).unwrap().standstill, Some(Standstill::Limit));
    }

    #[cfg(windows)]
    #[test]
    fn a_briefly_locked_queue_is_read_and_removed_after_a_retry() {
        use crate::store::test_support::BEFORE_RETRY;
        use std::os::windows::fs::OpenOptionsExt;

        let (dirs, t) = scratch();
        SavedQueue { items: vec![WaitingMessage { message: message("sent"), origin: None, is_alone: false, agreed: None }] }
            .save(&dirs, &t)
            .unwrap();
        // No sharing at all, until the first try has failed on it.
        let lock = || {
            let file = std::fs::OpenOptions::new().read(true).share_mode(0).open(dirs.queue(&t)).unwrap();
            BEFORE_RETRY.with(|f| *f.borrow_mut() = Some(file));
        };
        lock();
        assert_eq!(saved(&dirs, &t), [("sent".into(), None)]);
        lock();
        SavedQueue::default().save(&dirs, &t).unwrap();
        assert!(!dirs.queue(&t).exists());
    }

    #[test]
    fn a_step_of_a_workflow_is_taken_out_and_the_thread_says_so() {
        let (dirs, t) = scratch();
        let index = ThreadIndex::load(&dirs);
        index.upsert(thread(&t.0));
        let waiting = |text: &str, origin| WaitingMessage { message: message(text), origin, is_alone: false, agreed: None };
        let items = vec![waiting("step", Some(TurnOrigin::Workflow)), waiting("mine", None)];
        SavedQueue { items }.save(&dirs, &t).unwrap();
        recover_queues(&dirs, &index, 9);
        assert_eq!(saved(&dirs, &t), [("mine".to_string(), None)]);
        let events: Vec<_> = read_page(&dirs, &t, None, 10).unwrap().events.into_iter().map(|e| e.event).collect();
        let params = Default::default();
        let notice = ThreadEvent::Notice { level: NoticeLevel::Info, key: STEP_NOT_SENT.into(), params };
        assert_eq!(events, [ThreadEvent::QueueChanged { items: vec![message("mine")] }, notice]);
    }
}
