//! Single messages in the logs of a thread: finding one, the events of one turn, and taking one out for good.
//!
//! Taking one out is the only thing that ever changes a log that is written. It keeps every byte that is not of the message, and
//! every place in the file: a line that goes becomes one of spaces, which no reader takes for an event, so the cursors the windows
//! hold and the length the writer knows stay true. A log is never changed in place. Its new content goes to a file beside it,
//! that is flushed to the disk and then renamed over it, the older log first: whatever ends unimux in between leaves both logs
//! readable, with the whole message or without it, and the same call finishes the work.
use std::collections::HashSet;
use std::fs::{File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

use unimux_core::atomic_write::temp_path_for;

use super::log::{ReverseLines, parse_line, rename_with_retry};
use super::{ChatDirs, item_said};
use crate::event::{ItemBody, ThreadEvent};
use crate::ids::{ItemId, MediaId, ThreadId, TurnId};
use crate::thread::PersistedEvent;

/// The message `item` of the thread, as its log has it whole. `None` for one that is not there, and for what is no message: a
/// step, a picture, a question.
pub(crate) fn find_message(dirs: &ChatDirs, thread: &ThreadId, item: &ItemId) -> io::Result<Option<PersistedEvent>> {
    let mark = quoted(item);
    for path in [dirs.log(thread), dirs.old_log(thread)] {
        let mut found = None;
        for_each_line(&path, |_, line| {
            found = Some(line).filter(|line| has(line, &mark)).and_then(parse_line).filter(|e| is_message(&e.event, item));
            Ok(found.is_none())
        })?;
        if found.is_some() {
            return Ok(found);
        }
    }
    Ok(None)
}

/// The events of `turn` in their order, with what came of it after its end; empty when the logs do not have it.
pub(crate) fn events_of_turn(dirs: &ChatDirs, thread: &ThreadId, turn: &TurnId) -> io::Result<Vec<PersistedEvent>> {
    let is_its = |event: &ThreadEvent| match event {
        ThreadEvent::ItemStarted { item } | ThreadEvent::ItemCompleted { item } => &item.turn_id == turn,
        ThreadEvent::Usage { turn_id, .. } | ThreadEvent::TurnEnded { turn_id, .. } => turn_id == turn,
        _ => false,
    };
    let mut events: Vec<PersistedEvent> = Vec::new();
    let mut is_whole = false;
    for path in [dirs.log(thread), dirs.old_log(thread)] {
        for_each_line(&path, |_, line| {
            let Some(event) = parse_line(line) else { return Ok(true) };
            if let ThreadEvent::TurnStarted { turn_id, .. } = &event.event {
                is_whole = turn_id == turn;
                if !is_whole {
                    events.retain(|e| is_its(&e.event));
                    return Ok(true);
                }
            }
            events.push(event);
            Ok(!is_whole)
        })?;
        if is_whole {
            break;
        }
    }
    if !is_whole {
        events.retain(|e| is_its(&e.event));
    }
    events.reverse();
    Ok(events)
}

/// Taking one message out of the logs of a thread, worked out and not done yet.
#[derive(Debug)]
pub(crate) struct Removal {
    /// What was said right before it.
    pub before: Option<ItemId>,
    /// Neither the user nor the agent said anything after it.
    pub is_last_said: bool,
    /// The log ends with it, so the number of its event would be given again.
    pub is_last_event: bool,
    /// The pictures and files it has.
    pub media: Vec<MediaId>,
    /// The older log first.
    files: Vec<FileEdits>,
}

#[derive(Debug)]
struct FileEdits {
    path: PathBuf,
    /// How long the file was when it was read.
    len: u64,
    /// In the order of the file.
    edits: Vec<Edit>,
}

/// `new` stands in the place of `old`, and is as long.
#[derive(Debug)]
struct Edit {
    at: u64,
    old: Vec<u8>,
    new: Vec<u8>,
}

/// A point of the work at which unimux may end, for the test that ends it there.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Step {
    Made,
    Wrote,
    Synced,
    Renamed,
}

impl Removal {
    /// Works out how `item` goes. `None` when the logs have no such message. `waiting`: the messages that still wait in the
    /// queue, by id, whose words stay. Only the actor of the thread may ask: nothing may be written into the logs until
    /// [`Removal::carry_out`] is done.
    pub fn plan(dirs: &ChatDirs, thread: &ThreadId, item: &ItemId, waiting: &HashSet<String>) -> io::Result<Option<Removal>> {
        let Some(message) = find_message(dirs, thread, item)? else { return Ok(None) };
        let (text, media) = match &message.event {
            ThreadEvent::UserMessage { text, attachments, .. } => {
                let copies = attachments.iter().flat_map(|a| a.media.iter().chain(&a.small));
                (Some(text.as_str()), copies.map(|media| media.id.clone()).collect())
            }
            ThreadEvent::ItemCompleted { item } => (None, item.body.media().iter().map(|media| media.id.clone()).collect()),
            _ => (None, Vec::new()),
        };
        let mark = quoted(item);
        let mut plan = Removal { before: None, is_last_said: true, is_last_event: true, media, files: Vec::new() };
        // Under which ids it waited in the queue: its words may have been others then.
        let mut queued = HashSet::new();
        let (mut is_reached, mut is_any_newer) = (false, false);
        for path in [dirs.log(thread), dirs.old_log(thread)] {
            let mut edits = Vec::new();
            let len = for_each_line(&path, |at, line| {
                let is_named = has(line, &mark);
                let is_queue = text.is_some() && has(line, b"\"queueChanged\"");
                if is_reached && plan.before.is_some() && !is_named && !is_queue {
                    return Ok(true);
                }
                let event = parse_line(line).map(|e| e.event);
                let blank = |line: &[u8]| Edit { at, old: line.to_vec(), new: vec![b' '; line.len()] };
                match &event {
                    // A line that was torn as unimux ended may hold its words too.
                    None if is_named => edits.push(blank(line)),
                    None => {}
                    Some(event) if is_message(event, item) || is_start_of(event, item) => {
                        plan.is_last_event &= !is_any_newer;
                        is_reached = true;
                        edits.push(blank(line));
                    }
                    Some(event) => {
                        is_any_newer |= !is_reached;
                        if is_reached && plan.before.is_none() {
                            plan.before = item_said(event).cloned();
                        }
                        if !is_reached && is_words(event) {
                            plan.is_last_said = false;
                        }
                        if let (Some(text), ThreadEvent::QueueChanged { .. }) = (text, event)
                            && let Some(new) = without_queued(line, text, waiting, &mut queued)
                        {
                            edits.push(Edit { at, old: line.to_vec(), new });
                        }
                    }
                }
                Ok(true)
            })?;
            edits.reverse();
            plan.files.insert(0, FileEdits { path, len, edits });
        }
        plan.files.retain(|file| !file.edits.is_empty());
        Ok(Some(plan))
    }

    /// Takes the message out. An error leaves it, or the words it had in the queue, where they are; asking again is safe.
    pub fn carry_out(&self) -> io::Result<()> {
        for file in &self.files {
            let temp = temp_path_for(&file.path);
            if let Err(e) = file.write_anew(&temp, &mut |_| {}) {
                let _ = std::fs::remove_file(&temp);
                return Err(e);
            }
        }
        Ok(())
    }
}

impl FileEdits {
    fn write_anew(&self, temp: &Path, at_step: &mut dyn FnMut(Step)) -> io::Result<()> {
        let changed = || io::Error::other("the chat log changed meanwhile");
        let mut from = File::open(&self.path)?;
        if from.metadata()?.len() != self.len {
            return Err(changed());
        }
        let mut to = OpenOptions::new().write(true).create_new(true).open(temp)?;
        at_step(Step::Made);
        let mut at = 0;
        for edit in &self.edits {
            io::copy(&mut Read::by_ref(&mut from).take(edit.at - at), &mut to)?;
            let mut old = vec![0; edit.old.len()];
            from.read_exact(&mut old)?;
            if old != edit.old || edit.new.len() != old.len() {
                return Err(changed());
            }
            to.write_all(&edit.new)?;
            at = edit.at + old.len() as u64;
            at_step(Step::Wrote);
        }
        io::copy(&mut from, &mut to)?;
        to.set_permissions(from.metadata()?.permissions())?;
        to.sync_all()?;
        if to.metadata()?.len() != self.len {
            return Err(changed());
        }
        drop((from, to));
        at_step(Step::Synced);
        rename_with_retry(temp, &self.path)?;
        at_step(Step::Renamed);
        Ok(())
    }
}

/// Removes what a [`Removal::carry_out`] left beside the logs when unimux ended in the middle of it. Before any thread runs.
pub(crate) fn drop_unfinished(dirs: &ChatDirs) {
    for entry in std::fs::read_dir(dirs.threads_dir()).into_iter().flatten().flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.contains(".jsonl.") && name.ends_with(".tmp") && entry.file_type().is_ok_and(|t| t.is_file()) {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// The line of a `queueChanged` without the message that says `text` or has one of the ids in `queued`, which learns those of the
/// former; as long as it was. `None` when it stays as it is.
fn without_queued(line: &[u8], text: &str, waiting: &HashSet<String>, queued: &mut HashSet<String>) -> Option<Vec<u8>> {
    let mut whole: serde_json::Value = serde_json::from_slice(line).ok()?;
    let items = whole["event"]["items"].as_array_mut()?;
    let before = items.len();
    items.retain(|message| {
        let id = message["id"].as_str().unwrap_or_default();
        if waiting.contains(id) {
            return true;
        }
        if message["text"] == text {
            queued.insert(id.to_string());
        }
        !queued.contains(id)
    });
    if items.len() == before {
        return None;
    }
    // Spaces behind the last bracket are no part of the event. One that would be longer goes whole: it tells of a queue of the past.
    let mut new = serde_json::to_vec(&whole).ok().filter(|new| new.len() <= line.len()).unwrap_or_default();
    new.resize(line.len(), b' ');
    Some(new)
}

/// Whether `event` brings the message `item` whole.
fn is_message(event: &ThreadEvent, item: &ItemId) -> bool {
    match event {
        ThreadEvent::UserMessage { item_id, .. } => item_id == item,
        ThreadEvent::ItemCompleted { item: said } => &said.id == item && matches!(said.body, ItemBody::AgentMessage { .. }),
        _ => false,
    }
}

fn is_start_of(event: &ThreadEvent, item: &ItemId) -> bool {
    matches!(event, ThreadEvent::ItemStarted { item: said } if &said.id == item && matches!(said.body, ItemBody::AgentMessage { .. }))
}

/// Whether `event` may be the last message a list shows of the thread.
fn is_words(event: &ThreadEvent) -> bool {
    match event {
        ThreadEvent::UserMessage { .. } => true,
        ThreadEvent::ItemCompleted { item } => matches!(item.body, ItemBody::AgentMessage { .. } | ItemBody::Media { .. }),
        _ => false,
    }
}

/// An id as it stands in a line: with its quotes, so `t:1:1` is not found in `t:1:10`.
fn quoted(item: &ItemId) -> Vec<u8> {
    serde_json::to_vec(item).unwrap_or_default()
}

/// Looking for a part of a line is much faster than reading it.
fn has(line: &[u8], part: &[u8]) -> bool {
    !part.is_empty() && line.windows(part.len()).any(|at| at == part)
}

/// Runs `read` with every line of `path` and where it begins, the last one first, until it answers `false`. A last line without
/// its end counts too. The length of the file, 0 when there is none.
fn for_each_line(path: &Path, mut read: impl FnMut(u64, &[u8]) -> io::Result<bool>) -> io::Result<u64> {
    let Some((mut lines, tail)) = ReverseLines::open(path, None)? else { return Ok(0) };
    let len = lines.len();
    if !tail.is_empty() && !read(len - tail.len() as u64, &tail)? {
        return Ok(len);
    }
    while let Some((at, line)) = lines.next_line()? {
        if !read(at, &line)? {
            break;
        }
    }
    Ok(len)
}

#[cfg(test)]
mod tests {
    use std::process::Command;

    use super::*;
    use crate::adapter::Attachment;
    use crate::event::{ChatItem, QueuedMessage, TurnOrigin, TurnStatus};
    use crate::store::test_support::{scratch, text_done};
    use crate::store::{EventLog, last_queue, open_turn, read_page};

    const SECRET: &str = "the words that go";

    fn user(turn: &TurnId, text: &str) -> ThreadEvent {
        ThreadEvent::UserMessage { item_id: ItemId::of(turn, 0), text: text.into(), attachments: Vec::new() }
    }

    fn queue(items: &[(&str, &str)]) -> ThreadEvent {
        let message = |&(id, text): &(&str, &str)| QueuedMessage {
            id: id.into(),
            text: text.into(),
            attachments: Vec::<Attachment>::new(),
            created_at: 1,
            unseen: Vec::new(),
            parked: false,
        };
        ThreadEvent::QueueChanged { items: items.iter().map(message).collect() }
    }

    /// Turn `n`: `asked`, a remark and `answer`, whose start the log has too.
    fn turn(t: &ThreadId, n: u32, asked: &str, answer: &str) -> Vec<ThreadEvent> {
        let id = TurnId::of(t, n);
        let ThreadEvent::ItemCompleted { item } = text_done(t, n, answer) else { unreachable!() };
        let empty = ItemBody::AgentMessage { text: String::new(), media: Vec::new() };
        vec![
            ThreadEvent::TurnStarted { turn_id: id.clone(), origin: TurnOrigin::User },
            user(&id, asked),
            ThreadEvent::ItemStarted { item: ChatItem { ended_at: None, body: empty, ..item.clone() } },
            ThreadEvent::ItemCompleted { item },
            ThreadEvent::TurnEnded { turn_id: id, status: TurnStatus::Completed, duration_ms: 5 },
        ]
    }

    fn write(dirs: &ChatDirs, t: &ThreadId, events: &[ThreadEvent], roll: u64) -> EventLog {
        let mut log = EventLog::open(dirs, t).with_roll_bytes(roll);
        for event in events {
            log.append(1, event);
            log.flush().unwrap();
        }
        log
    }

    fn on_disk(dirs: &ChatDirs, t: &ThreadId) -> [Vec<u8>; 2] {
        [dirs.old_log(t), dirs.log(t)].map(|path| std::fs::read(path).unwrap_or_default())
    }

    fn all(dirs: &ChatDirs, t: &ThreadId) -> Vec<PersistedEvent> {
        read_page(dirs, t, None, usize::MAX).unwrap().events
    }

    fn remove(dirs: &ChatDirs, t: &ThreadId, item: &ItemId) -> Removal {
        let plan = Removal::plan(dirs, t, item, &HashSet::new()).unwrap().expect("the message is there");
        plan.carry_out().unwrap();
        plan
    }

    /// The items 1 and 10 of a turn, whose ids begin alike, and a queue over a log that was rolled.
    #[test]
    fn a_message_goes_from_both_logs_and_everything_else_stays_where_it_was() {
        let (dirs, t) = scratch();
        let mut events = vec![
            queue(&[("q", "an earlier wording")]),
            queue(&[("q", SECRET), ("r", "another one")]),
            queue(&[("r", "another one")]),
        ];
        events.extend(turn(&t, 1, SECRET, "answer one"));
        events.extend((2..=10).flat_map(|n| turn(&t, n, &format!("question {n}"), &format!("answer {n}"))));
        let written: usize = events.iter().map(|e| serde_json::to_vec(e).unwrap().len() + 30).sum();
        write(&dirs, &t, &events, written as u64 * 2 / 3);
        assert!(dirs.old_log(&t).exists() && dirs.log(&t).exists());
        let (before, bytes) = (all(&dirs, &t), on_disk(&dirs, &t));
        assert_eq!(before.len(), events.len());

        let first = ItemId::of(&TurnId::of(&t, 1), 0);
        let plan = remove(&dirs, &t, &first);
        assert_eq!((plan.before, plan.is_last_said, plan.is_last_event), (None, false, false));
        let after = on_disk(&dirs, &t);
        assert_eq!(after.each_ref().map(Vec::len), bytes.each_ref().map(Vec::len), "every place in the files stays");
        for file in &after {
            let text = String::from_utf8_lossy(file);
            assert!(!text.contains(SECRET) && !text.contains("an earlier wording"), "{text}");
        }
        let left: Vec<PersistedEvent> = all(&dirs, &t);
        let same = |e: &&PersistedEvent| !matches!(&e.event, ThreadEvent::QueueChanged { .. }) && !is_message(&e.event, &first);
        assert_eq!(left.iter().filter(same).collect::<Vec<_>>(), before.iter().filter(same).collect::<Vec<_>>());
        assert_eq!(left.len(), before.len() - 1);
        assert_eq!(
            left[..3].iter().map(|e| e.event.clone()).collect::<Vec<_>>(),
            [queue(&[]), queue(&[("r", "another one")]), queue(&[("r", "another one")])]
        );

        let answer = ItemId::of(&TurnId::of(&t, 1), 1);
        let plan = remove(&dirs, &t, &answer);
        assert_eq!(plan.before, None, "what was said before it is gone too");
        let left = all(&dirs, &t);
        assert_eq!(left.len(), before.len() - 3, "its start went with it");
        assert!(left.iter().any(|e| is_message(&e.event, &ItemId::of(&TurnId::of(&t, 10), 1))));
        assert!(Removal::plan(&dirs, &t, &answer, &HashSet::new()).unwrap().is_none(), "it is gone");
    }

    #[test]
    fn the_numbers_go_on_and_the_log_is_written_on() {
        let (dirs, t) = scratch();
        let mut log = write(&dirs, &t, &turn(&t, 1, "hi", "answer one"), u64::MAX);
        let next = log.next_seq();
        remove(&dirs, &t, &ItemId::of(&TurnId::of(&t, 1), 1));
        assert_eq!(EventLog::open(&dirs, &t).next_seq(), next);
        for event in turn(&t, 2, "and now", "answer two") {
            log.append(2, &event);
        }
        log.flush().unwrap();
        let seqs: Vec<u64> = all(&dirs, &t).iter().map(|e| e.seq).collect();
        assert_eq!(seqs, [1, 2, 5, 6, 7, 8, 9, 10]);
        assert_eq!(open_turn(&dirs, &t), None);
        let plan = Removal::plan(&dirs, &t, &ItemId::of(&TurnId::of(&t, 2), 1), &HashSet::new()).unwrap().unwrap();
        assert_eq!((plan.before, plan.is_last_said, plan.is_last_event), (Some(ItemId::of(&TurnId::of(&t, 2), 0)), true, false));
    }

    #[test]
    fn a_page_read_before_goes_on_where_it_was() {
        let (dirs, t) = scratch();
        let events: Vec<ThreadEvent> =
            (1..=20).flat_map(|n| turn(&t, n, &format!("question {n}"), &format!("answer {n}"))).collect();
        write(&dirs, &t, &events, 12_000);
        assert!(dirs.old_log(&t).exists());
        let page = read_page(&dirs, &t, None, 13).unwrap();
        let older = |cursor: &str| read_page(&dirs, &t, Some(cursor), 9).unwrap();
        let before = older(page.cursor.as_deref().unwrap());
        let said = |n: u32| ItemId::of(&TurnId::of(&t, n), 0);
        remove(&dirs, &t, &said(20));
        remove(&dirs, &t, &said(2));
        assert_eq!(older(page.cursor.as_deref().unwrap()).events, before.events);
    }

    #[test]
    fn what_still_waits_in_the_queue_keeps_its_words() {
        let (dirs, t) = scratch();
        let mut events = vec![queue(&[("sent", "go on"), ("waits", "go on")]), queue(&[("waits", "go on")])];
        events.extend(turn(&t, 1, "go on", "done"));
        write(&dirs, &t, &events, u64::MAX);
        let waiting = HashSet::from(["waits".to_string()]);
        let plan = Removal::plan(&dirs, &t, &ItemId::of(&TurnId::of(&t, 1), 0), &waiting).unwrap().unwrap();
        plan.carry_out().unwrap();
        assert_eq!(last_queue(&dirs, &t).iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["waits"]);
        assert_eq!(all(&dirs, &t)[0].event, queue(&[("waits", "go on")]));
    }

    #[test]
    fn a_torn_line_with_its_words_goes_too_and_a_step_is_no_message() {
        let (dirs, t) = scratch();
        let id = TurnId::of(&t, 1);
        write(&dirs, &t, &turn(&t, 1, SECRET, "one"), u64::MAX);
        let torn =
            format!("{{\"seq\":9,\"at\":1,\"event\":{{\"type\":\"userMessage\",\"itemId\":\"{}:0\",\"text\":\"{SECRET}", id.0);
        OpenOptions::new().append(true).open(dirs.log(&t)).unwrap().write_all(torn.as_bytes()).unwrap();
        remove(&dirs, &t, &ItemId::of(&id, 0));
        assert!(!String::from_utf8_lossy(&on_disk(&dirs, &t)[1]).contains(SECRET));
        let mut log = EventLog::open(&dirs, &t);
        let step = ItemBody::Reasoning { text: "hm".into() };
        let item = ChatItem { id: ItemId("step".into()), turn_id: id, started_at: 1, ended_at: Some(2), body: step };
        log.append(3, &ThreadEvent::ItemCompleted { item });
        log.flush().unwrap();
        assert_eq!(all(&dirs, &t).last().unwrap().seq, 6);
        assert!(Removal::plan(&dirs, &t, &ItemId("step".into()), &HashSet::new()).unwrap().is_none());
    }

    #[test]
    fn a_log_that_changed_after_the_plan_is_left_alone() {
        let (dirs, t) = scratch();
        let mut log = write(&dirs, &t, &turn(&t, 1, "hi", "one"), u64::MAX);
        let plan = Removal::plan(&dirs, &t, &ItemId::of(&TurnId::of(&t, 1), 0), &HashSet::new()).unwrap().unwrap();
        log.append(2, &text_done(&t, 2, "late"));
        log.flush().unwrap();
        let before = on_disk(&dirs, &t);
        assert!(plan.carry_out().is_err());
        assert_eq!(on_disk(&dirs, &t), before);
        assert_eq!(std::fs::read_dir(dirs.threads_dir()).unwrap().count(), 1, "nothing is left beside it");
    }

    /// Where the process of the test below finds the logs, and at which step it ends.
    const DIES_IN: &str = "UNIMUX_TEST_REMOVAL_DIES_IN";
    const DIES_AT: &str = "UNIMUX_TEST_REMOVAL_DIES_AT";

    /// No test by itself: [`unimux_may_end_at_every_step`] runs it in a process of its own, which ends without any clean-up.
    #[test]
    fn dies_while_a_message_goes() {
        let (Ok(root), Ok(at)) = (std::env::var(DIES_IN), std::env::var(DIES_AT)) else { return };
        let (dirs, t) = (ChatDirs { root: root.into() }, scratch().1);
        let mut left: usize = at.parse().unwrap();
        let plan = Removal::plan(&dirs, &t, &ItemId::of(&TurnId::of(&t, 3), 0), &HashSet::new()).unwrap().unwrap();
        for file in &plan.files {
            let mut dies = |_| {
                if left == 0 {
                    std::process::exit(9);
                }
                left -= 1;
            };
            file.write_anew(&temp_path_for(&file.path), &mut dies).unwrap();
        }
    }

    #[test]
    fn unimux_may_end_at_every_step() {
        let (_, t) = scratch();
        // Its words are in both logs: as queued ones in the older, and as the message in the newer.
        let mut events: Vec<ThreadEvent> =
            (1..=2).flat_map(|n| turn(&t, n, &format!("question {n}"), &format!("answer {n}"))).collect();
        events.extend([queue(&[("q", SECRET)]), queue(&[])]);
        let older = events.len();
        events.extend(turn(&t, 3, SECRET, "answer three"));
        let gone = ItemId::of(&TurnId::of(&t, 3), 0);
        let mut ends = 0;
        for at in 0.. {
            let (dirs, _) = scratch();
            write(&dirs, &t, &events[..older], u64::MAX);
            std::fs::rename(dirs.log(&t), dirs.old_log(&t)).unwrap();
            write(&dirs, &t, &events[older..], u64::MAX);
            let (before, bytes) = (all(&dirs, &t), on_disk(&dirs, &t));
            assert_eq!(before.len(), events.len());
            let child = Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "store::messages::tests::dies_while_a_message_goes", "--test-threads=1"])
                .envs([(DIES_IN, dirs.root.as_os_str()), (DIES_AT, at.to_string().as_ref())])
                .output()
                .unwrap();
            let is_done = child.status.success();
            assert!(is_done || child.status.code() == Some(9), "step {at}: {}", String::from_utf8_lossy(&child.stdout));

            // Each log is the old one or the new one, never a part, and nothing but the message is missing.
            let after = on_disk(&dirs, &t);
            assert_eq!(after.each_ref().map(Vec::len), bytes.each_ref().map(Vec::len), "step {at}");
            let left = all(&dirs, &t);
            let is_there = left.iter().any(|e| is_message(&e.event, &gone));
            assert_eq!(left.len(), before.len() - usize::from(!is_there), "step {at}");
            assert!(!is_done || !is_there);
            let rest = |events: &[PersistedEvent]| {
                let is_other =
                    |e: &&PersistedEvent| !matches!(e.event, ThreadEvent::QueueChanged { .. }) && !is_message(&e.event, &gone);
                events.iter().filter(is_other).cloned().collect::<Vec<_>>()
            };
            assert_eq!(rest(&left), rest(&before), "step {at}");

            // The next start clears up, the chat goes on, and the same call finishes the work.
            drop_unfinished(&dirs);
            assert_eq!(std::fs::read_dir(dirs.threads_dir()).unwrap().count(), 2, "step {at}");
            write(&dirs, &t, &turn(&t, 4, "later", "answer four"), u64::MAX);
            if is_there {
                remove(&dirs, &t, &gone);
            }
            assert!(on_disk(&dirs, &t).iter().all(|file| !String::from_utf8_lossy(file).contains(SECRET)), "step {at}");
            assert_eq!(all(&dirs, &t).len(), before.len() - 1 + 5, "step {at}");
            if is_done {
                break;
            }
            ends += 1;
        }
        // Both files were made, written, flushed and renamed.
        assert_eq!(ends, 8);
    }

    #[test]
    fn the_events_of_a_turn_come_with_what_followed_its_end() {
        let (dirs, t) = scratch();
        let mut events = turn(&t, 1, "a", "b");
        events.extend(turn(&t, 2, "c", "d"));
        let ThreadEvent::ItemCompleted { item } = text_done(&t, 1, "late") else { unreachable!() };
        events.insert(8, ThreadEvent::ItemCompleted { item: ChatItem { id: ItemId("late".into()), ..item } });
        write(&dirs, &t, &events, 1_200);
        assert!(dirs.old_log(&t).exists());
        let of =
            |n| events_of_turn(&dirs, &t, &TurnId::of(&t, n)).unwrap().iter().map(|e| e.event.type_name()).collect::<Vec<_>>();
        let whole = ["turnStarted", "userMessage", "itemStarted", "itemCompleted", "turnEnded"];
        assert_eq!(of(1), [&whole[..], &["itemCompleted"]].concat());
        assert_eq!(of(2).len(), 6, "the late one stands in it");
        assert!(of(3).is_empty());
    }
}
