//! Per-thread event logs `<data>/chat/threads/<threadId>.jsonl`: one `PersistedEvent` per line, streaming deltas never
//! written, rolled at `ROLL_BYTES` to `<threadId>.1.jsonl` and read back from the end in `READ_CHUNK` blocks. A torn last
//! line (the app killed mid-write) is ignored by readers and never glued to the next line.
use std::collections::HashSet;
use std::fs::{File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;

use super::{ChatDirs, log_file_name, old_log_file_name, retry_transient};
use crate::event::{ApprovalQuestion, ApprovalRequest, ApprovedBy, ChatItem, ItemBody, QueuedMessage, ThreadEvent};
use crate::ids::{ItemId, ThreadId, TurnId};
use crate::notices::SESSION_EXPIRED;
use crate::thread::{PersistedEvent, ThreadPage};
use crate::thread_rules::is_command;

/// The size at which the current log is rolled to `<threadId>.1.jsonl`.
pub const ROLL_BYTES: u64 = 20 * 1024 * 1024;
/// The block size of reading a log from the end.
pub const READ_CHUNK: usize = 64 * 1024;
/// How often a running turn flushes its log (the thread actor drives it; a turn end flushes at once).
pub const FLUSH_EVERY: Duration = Duration::from_secs(5);
/// A buffer of this size is written without waiting for `FLUSH_EVERY`: a busy turn never sits in memory.
const FLUSH_BYTES: usize = 256 * 1024;

/// The writer of one thread's log. Appends are buffered until `flush`.
#[derive(Debug)]
pub struct EventLog {
    path: PathBuf,
    old_path: PathBuf,
    next_seq: u64,
    buf: Vec<u8>,
    /// Bytes of the current file on disk.
    file_len: u64,
    roll_bytes: u64,
    /// The file ends without a newline (a torn line): the next write starts a fresh line.
    needs_newline: bool,
}

#[derive(Serialize)]
struct PersistedEventRef<'a> {
    seq: u64,
    at: i64,
    event: &'a ThreadEvent,
}

impl EventLog {
    /// Opens the log of `thread` for appending; `next_seq` continues after the last readable event (of the rolled file
    /// when the current one has none).
    pub fn open(dirs: &ChatDirs, thread: &ThreadId) -> EventLog {
        let path = dirs.log(thread);
        let old_path = dirs.old_log(thread);
        let mut file_len = 0;
        let mut needs_newline = false;
        let mut last_seq = None;
        if let Ok(Some((mut lines, tail))) = ReverseLines::open(&path, None) {
            file_len = lines.len;
            if !tail.is_empty() {
                needs_newline = true;
                last_seq = parse_line(&tail).map(|e| e.seq);
            }
            if last_seq.is_none() {
                last_seq = last_event(&mut lines).map(|e| e.seq);
            }
        }
        if last_seq.is_none()
            && let Ok(Some((mut lines, _))) = ReverseLines::open(&old_path, None)
        {
            last_seq = last_event(&mut lines).map(|e| e.seq);
        }
        EventLog {
            path,
            old_path,
            next_seq: last_seq.map_or(1, |s| s + 1),
            buf: Vec::new(),
            file_len,
            roll_bytes: ROLL_BYTES,
            needs_newline,
        }
    }

    /// A smaller roll size (tests).
    pub fn with_roll_bytes(mut self, roll_bytes: u64) -> Self {
        self.roll_bytes = roll_bytes.max(1);
        self
    }

    /// Buffers one event and returns its `seq`; `None` for one that is never persisted, like the streaming deltas.
    pub fn append(&mut self, at_ms: i64, event: &ThreadEvent) -> Option<u64> {
        if !event.is_persisted() {
            return None;
        }
        let seq = self.next_seq;
        let start = self.buf.len();
        if serde_json::to_writer(&mut self.buf, &PersistedEventRef { seq, at: at_ms, event }).is_err() {
            self.buf.truncate(start);
            return None;
        }
        self.buf.push(b'\n');
        self.next_seq += 1;
        Some(seq)
    }

    /// Writes the buffered lines, rolling the current file to `<threadId>.1.jsonl` when the next line would pass the roll
    /// size. On an error the unwritten lines stay buffered for the next flush.
    pub fn flush(&mut self) -> io::Result<()> {
        if self.buf.is_empty() {
            return Ok(());
        }
        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let data = std::mem::take(&mut self.buf);
        let result = self.write_lines(&data);
        if let Err((written, e)) = result {
            // Only the lines not completely on disk go back to the buffer, so no line is written twice.
            let mut rest = data[written..].to_vec();
            rest.append(&mut self.buf);
            self.buf = rest;
            return Err(e);
        }
        Ok(())
    }

    /// Whether the buffer should be written now.
    pub(crate) fn is_full(&self) -> bool {
        self.buf.len() >= FLUSH_BYTES
    }

    /// The bytes the write buffer holds in memory.
    pub fn buffered_bytes(&self) -> usize {
        self.buf.capacity()
    }

    /// The events waiting for the next flush (after a `flush` that failed, the ones not on disk).
    pub(crate) fn unflushed(&self) -> Vec<PersistedEvent> {
        self.buf.split(|&b| b == b'\n').filter_map(parse_line).collect()
    }

    /// The `seq` the next persisted event gets.
    pub fn next_seq(&self) -> u64 {
        self.next_seq
    }

    /// Writes `data` (whole lines); on an error returns the offset in `data` of the first line that is not completely on
    /// disk. `file_len` counts every byte written, and a line left partly written makes the next write start a fresh
    /// line.
    fn write_lines(&mut self, data: &[u8]) -> Result<(), (usize, io::Error)> {
        let mut file = open_append(&self.path).map_err(|e| (0, e))?;
        if self.needs_newline {
            file.write_all(b"\n").map_err(|e| (0, e))?;
            self.file_len += 1;
            self.needs_newline = false;
        }
        let mut can_roll = true;
        let mut start = 0;
        while start < data.len() {
            let mut end = start;
            while end < data.len() {
                let next = data[end..].iter().position(|&b| b == b'\n').map_or(data.len(), |i| end + i + 1);
                let before = self.file_len + (end - start) as u64;
                if can_roll && before > 0 && before + (next - end) as u64 > self.roll_bytes {
                    break;
                }
                end = next;
            }
            if end > start {
                self.write_counted(&mut file, data, start, end)?;
                start = end;
            }
            if start < data.len() {
                drop(file);
                if rename_with_retry(&self.path, &self.old_path).is_ok() {
                    self.file_len = 0;
                } else {
                    // Keep everything in the current file rather than lose events.
                    can_roll = false;
                }
                file = open_append(&self.path).map_err(|e| (start, e))?;
            }
        }
        Ok(())
    }

    /// Writes `data[start..end]` (whole lines), adding every byte that reaches the file to `file_len`. On an error the
    /// offset of the first incomplete line is returned, and a partly written line sets `needs_newline`.
    fn write_counted(&mut self, file: &mut impl Write, data: &[u8], start: usize, end: usize) -> Result<(), (usize, io::Error)> {
        let mut at = start;
        while at < end {
            let error = match file.write(&data[at..end]) {
                Ok(0) => io::Error::new(io::ErrorKind::WriteZero, "the chat log took no bytes"),
                Ok(n) => {
                    at += n;
                    self.file_len += n as u64;
                    continue;
                }
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => e,
            };
            let line_start = data[start..at].iter().rposition(|&b| b == b'\n').map_or(start, |i| start + i + 1);
            if line_start < at {
                self.needs_newline = true;
            }
            return Err((line_start, error));
        }
        Ok(())
    }
}

/// One page of a thread's events, oldest first. Without a cursor it ends at the newest event; with one it ends just
/// before the line the cursor names. A page continues from the start of `<threadId>.jsonl` into the end of
/// `<threadId>.1.jsonl`. Lines that fail to parse (a torn last line, a damaged line) are skipped.
pub fn read_page(dirs: &ChatDirs, thread: &ThreadId, cursor: Option<&str>, limit: usize) -> io::Result<ThreadPage> {
    read_before(dirs, thread, cursor, limit, u64::MAX)
}

/// The newest page of the events with a `seq` below `before_seq`.
pub(crate) fn read_tail(dirs: &ChatDirs, thread: &ThreadId, limit: usize, before_seq: u64) -> io::Result<ThreadPage> {
    read_before(dirs, thread, None, limit, before_seq)
}

fn read_before(
    dirs: &ChatDirs,
    thread: &ThreadId,
    cursor: Option<&str>,
    limit: usize,
    before_seq: u64,
) -> io::Result<ThreadPage> {
    let current_name = log_file_name(thread);
    let old_name = old_log_file_name(thread);
    let (from_current, start) = match cursor {
        None => (true, None),
        Some(c) => {
            let invalid = || io::Error::new(io::ErrorKind::InvalidInput, format!("bad chat log cursor: {c}"));
            let (file, offset) = c.rsplit_once(':').ok_or_else(invalid)?;
            let offset: u64 = offset.parse().map_err(|_| invalid())?;
            if file == current_name {
                (true, Some(offset))
            } else if file == old_name {
                (false, Some(offset))
            } else {
                return Err(invalid());
            }
        }
    };
    let mut files = Vec::with_capacity(2);
    if from_current {
        files.push((dirs.log(thread), current_name, true, start));
        files.push((dirs.old_log(thread), old_name, false, None));
    } else {
        files.push((dirs.old_log(thread), old_name, false, start));
    }
    let mut events = Vec::new();
    let mut oldest: Option<(String, bool, u64)> = None;
    for (path, name, is_current, end) in files {
        if events.len() >= limit {
            break;
        }
        let Some((mut lines, _tail)) = ReverseLines::open(&path, end)? else { continue };
        while events.len() < limit {
            let Some((offset, line)) = lines.next_line()? else { break };
            if let Some(event) = parse_line(&line).filter(|e| e.seq < before_seq) {
                events.push(event);
                oldest = Some((name.clone(), is_current, offset));
            }
        }
    }
    events.reverse();
    let (cursor, has_older) = match oldest {
        None => (None, false),
        Some((name, is_current, offset)) => {
            let older = offset > 0 || (is_current && file_len(&dirs.old_log(thread)) > 0);
            (Some(format!("{name}:{offset}")), older)
        }
    };
    Ok(ThreadPage { thread_id: thread.clone(), events, cursor, has_older, wire_seq: None })
}

/// The turn the log leaves open: its last `turnStarted` when no `turnEnded` follows it.
pub(crate) fn open_turn(dirs: &ChatDirs, thread: &ThreadId) -> Option<TurnId> {
    for path in [dirs.log(thread), dirs.old_log(thread)] {
        let Ok(Some((mut lines, _))) = ReverseLines::open(&path, None) else { continue };
        while let Ok(Some((_, line))) = lines.next_line() {
            match parse_line(&line).map(|e| e.event) {
                Some(ThreadEvent::TurnEnded { .. }) => return None,
                Some(ThreadEvent::TurnStarted { turn_id, .. }) => return Some(turn_id),
                _ => {}
            }
        }
    }
    None
}

/// The queue as the logs last told of it. No turn starts past a message that waits, so before the turn that started last there
/// is no need to look further than to the start of the one before it.
pub(crate) fn last_queue(dirs: &ChatDirs, thread: &ThreadId) -> Vec<QueuedMessage> {
    let mut starts = 0;
    for path in [dirs.log(thread), dirs.old_log(thread)] {
        let Ok(Some((mut lines, _))) = ReverseLines::open(&path, None) else { continue };
        while let Ok(Some((_, line))) = lines.next_line() {
            match parse_line(&line).map(|e| e.event) {
                Some(ThreadEvent::QueueChanged { items }) => return items,
                Some(ThreadEvent::TurnStarted { .. }) if starts == 1 => return Vec::new(),
                Some(ThreadEvent::TurnStarted { .. }) => starts += 1,
                _ => {}
            }
        }
    }
    Vec::new()
}

/// The `seq` of the newest turn in the thread's logs (`<threadId>:<seq>` of the last `turnStarted` or `turnEnded`), 0 when
/// the thread has no turn yet. A thread actor continues numbering after it.
pub(crate) fn last_turn_seq(dirs: &ChatDirs, thread: &ThreadId) -> u32 {
    for path in [dirs.log(thread), dirs.old_log(thread)] {
        let Ok(Some((mut lines, _))) = ReverseLines::open(&path, None) else { continue };
        while let Ok(Some((_, line))) = lines.next_line() {
            if let Some(ThreadEvent::TurnStarted { turn_id, .. } | ThreadEvent::TurnEnded { turn_id, .. }) =
                parse_line(&line).map(|e| e.event)
            {
                return turn_id.0.rsplit(':').next().and_then(|s| s.parse().ok()).unwrap_or(0);
            }
        }
    }
    0
}

/// The requests that ran out without an answer since the last turn began, oldest first. Not one the agent repeated and the user
/// answered.
pub(crate) fn expired_requests(dirs: &ChatDirs, thread: &ThreadId) -> Vec<ApprovalRequest> {
    let (mut ids, mut answered, mut settled) = (HashSet::new(), HashSet::new(), HashSet::new());
    let mut found: Vec<ApprovalRequest> = Vec::new();
    'files: for path in [dirs.log(thread), dirs.old_log(thread)] {
        let Ok(Some((mut lines, _))) = ReverseLines::open(&path, None) else { continue };
        while let Ok(Some((_, line))) = lines.next_line() {
            match parse_line(&line).map(|e| e.event) {
                Some(ThreadEvent::TurnStarted { .. }) => break 'files,
                Some(ThreadEvent::ApprovalDone { request_id, decision }) if decision.by == ApprovedBy::Timeout => {
                    ids.insert(request_id);
                }
                Some(ThreadEvent::ApprovalDone { request_id, decision }) if decision.by == ApprovedBy::User => {
                    answered.insert(request_id);
                }
                Some(ThreadEvent::Approval { request }) if answered.contains(&request.request_id) => {
                    settled.insert(request.summary);
                }
                Some(ThreadEvent::Approval { request })
                    if ids.contains(&request.request_id) && !settled.contains(&request.summary) =>
                {
                    found.push(request);
                }
                _ => {}
            }
        }
    }
    found.reverse();
    found
}

/// Lines without this are of no question: looking for it is much faster than reading the whole line.
const QUESTION_MARK: &[u8] = b"\"question\"";

/// The newest `at_most` `question` items of the thread that are still open, oldest first. Reads no further back than to them.
pub(crate) fn open_questions(dirs: &ChatDirs, thread: &ThreadId, at_most: usize) -> Vec<ChatItem> {
    let (mut settled, mut found) = (HashSet::new(), Vec::new());
    'files: for path in [dirs.log(thread), dirs.old_log(thread)] {
        let Ok(Some((mut lines, _))) = ReverseLines::open(&path, None) else { continue };
        loop {
            if found.len() >= at_most {
                break 'files;
            }
            let Ok(Some((_, line))) = lines.next_line() else { break };
            if !line.windows(QUESTION_MARK.len()).any(|part| part == QUESTION_MARK) {
                continue;
            }
            match parse_line(&line).map(|e| e.event) {
                Some(ThreadEvent::ItemCompleted { item }) if matches!(item.body, ItemBody::Question { .. }) => {
                    settled.insert(item.id);
                }
                Some(ThreadEvent::ItemStarted { item })
                    if matches!(item.body, ItemBody::Question { .. }) && settled.insert(item.id.clone()) =>
                {
                    found.push(item);
                }
                _ => {}
            }
        }
    }
    found.reverse();
    found
}

/// The questions the agent waited for in the turn that ran last and that can stay open, oldest first.
pub(crate) fn waiting_questions(dirs: &ChatDirs, thread: &ThreadId) -> Vec<Vec<ApprovalQuestion>> {
    let (mut settled, mut found) = (HashSet::new(), Vec::new());
    'files: for path in [dirs.log(thread), dirs.old_log(thread)] {
        let Ok(Some((mut lines, _))) = ReverseLines::open(&path, None) else { continue };
        while let Ok(Some((_, line))) = lines.next_line() {
            match parse_line(&line).map(|e| e.event) {
                Some(ThreadEvent::TurnStarted { .. }) => break 'files,
                Some(ThreadEvent::ApprovalDone { request_id, .. }) => {
                    settled.insert(request_id);
                }
                Some(ThreadEvent::Approval { request }) if !settled.contains(&request.request_id) => {
                    found.extend(request.lasting_questions().map(<[_]>::to_vec));
                }
                _ => {}
            }
        }
    }
    found.reverse();
    found
}

/// Whether the provider session of the thread got only commands from the user so far ([`is_command`]). `false` when it got
/// nothing.
pub(crate) fn only_commands(dirs: &ChatDirs, thread: &ThreadId) -> bool {
    let mut found = false;
    'files: for path in [dirs.log(thread), dirs.old_log(thread)] {
        let Ok(Some((mut lines, _))) = ReverseLines::open(&path, None) else { continue };
        while let Ok(Some((_, line))) = lines.next_line() {
            match parse_line(&line).map(|e| e.event) {
                Some(ThreadEvent::UserMessage { text, .. }) if is_command(&text) => found = true,
                Some(ThreadEvent::UserMessage { .. }) => return false,
                Some(ThreadEvent::Notice { key, .. }) if key == SESSION_EXPIRED => break 'files,
                _ => {}
            }
        }
    }
    found
}

/// Whether the provider session of the thread has answered anything: the logs have an item or a usage, and no notice after
/// it that the session was lost.
pub(crate) fn has_output(dirs: &ChatDirs, thread: &ThreadId) -> bool {
    for path in [dirs.log(thread), dirs.old_log(thread)] {
        let Ok(Some((mut lines, _))) = ReverseLines::open(&path, None) else { continue };
        while let Ok(Some((_, line))) = lines.next_line() {
            match parse_line(&line).map(|e| e.event) {
                Some(ThreadEvent::ItemCompleted { .. } | ThreadEvent::Usage { .. }) => return true,
                Some(ThreadEvent::Notice { key, .. }) if key == SESSION_EXPIRED => return false,
                _ => {}
            }
        }
    }
    false
}

/// The item an event brings whole: a message of the user or a finished item. Not a question: what became of it is told long
/// after the turn, and its answer is a message.
pub(crate) fn item_said(event: &ThreadEvent) -> Option<&ItemId> {
    match event {
        ThreadEvent::UserMessage { item_id, .. } => Some(item_id),
        ThreadEvent::ItemCompleted { item } if !matches!(item.body, ItemBody::Question { .. }) => Some(&item.id),
        _ => None,
    }
}

/// The newest item in the logs of the thread.
pub(crate) fn last_item(dirs: &ChatDirs, thread: &ThreadId) -> Option<ItemId> {
    for path in [dirs.log(thread), dirs.old_log(thread)] {
        let Ok(Some((mut lines, _))) = ReverseLines::open(&path, None) else { continue };
        while let Ok(Some((_, line))) = lines.next_line() {
            if let Some(event) = parse_line(&line)
                && let Some(item) = item_said(&event.event)
            {
                return Some(item.clone());
            }
        }
    }
    None
}

pub(super) fn parse_line(line: &[u8]) -> Option<PersistedEvent> {
    serde_json::from_slice(line).ok()
}

fn last_event(lines: &mut ReverseLines) -> Option<PersistedEvent> {
    while let Ok(Some((_, line))) = lines.next_line() {
        if let Some(event) = parse_line(&line) {
            return Some(event);
        }
    }
    None
}

fn file_len(path: &Path) -> u64 {
    std::fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

fn open_append(path: &Path) -> io::Result<File> {
    OpenOptions::new().create(true).append(true).open(path)
}

/// Renames the current log over the rolled one; a file another process holds for a moment is retried briefly.
pub(super) fn rename_with_retry(from: &Path, to: &Path) -> io::Result<()> {
    retry_transient(|| std::fs::rename(from, to))
}

/// Reads the complete lines of a file from a given end towards its start, `READ_CHUNK` bytes at a time.
pub(super) struct ReverseLines {
    file: File,
    /// The file offset of `buf[0]`.
    pos: u64,
    /// Unread bytes `[pos, pos + buf.len())`; empty or ending with a newline.
    buf: Vec<u8>,
    /// The length of the file when it was opened.
    len: u64,
}

impl ReverseLines {
    /// Opens `path` positioned at `end` (the file end when `None`, clamped to the length). The bytes after the last newline
    /// before `end` (a torn line) are returned separately and never yielded. `None` when the file does not exist.
    pub(super) fn open(path: &Path, end: Option<u64>) -> io::Result<Option<(ReverseLines, Vec<u8>)>> {
        let file = match File::open(path) {
            Ok(file) => file,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e),
        };
        let len = file.metadata()?.len();
        let mut lines = ReverseLines { file, pos: end.unwrap_or(len).min(len), buf: Vec::new(), len };
        loop {
            if let Some(i) = lines.buf.iter().rposition(|&b| b == b'\n') {
                let tail = lines.buf.split_off(i + 1);
                return Ok(Some((lines, tail)));
            }
            if lines.pos == 0 {
                let tail = std::mem::take(&mut lines.buf);
                return Ok(Some((lines, tail)));
            }
            lines.read_more()?;
        }
    }

    /// The length of the file when it was opened.
    pub(super) fn len(&self) -> u64 {
        self.len
    }

    /// The previous complete line (without its newline) and its offset; `None` at the start of the file.
    pub(super) fn next_line(&mut self) -> io::Result<Option<(u64, Vec<u8>)>> {
        loop {
            if self.buf.is_empty() {
                if self.pos == 0 {
                    return Ok(None);
                }
                self.read_more()?;
                continue;
            }
            let body_end = self.buf.len() - 1;
            if let Some(j) = self.buf[..body_end].iter().rposition(|&b| b == b'\n') {
                let line = self.buf[j + 1..body_end].to_vec();
                self.buf.truncate(j + 1);
                return Ok(Some((self.pos + j as u64 + 1, line)));
            }
            if self.pos == 0 {
                let mut line = std::mem::take(&mut self.buf);
                line.truncate(body_end);
                return Ok(Some((0, line)));
            }
            self.read_more()?;
        }
    }

    fn read_more(&mut self) -> io::Result<()> {
        let n = READ_CHUNK.min(self.pos as usize);
        self.pos -= n as u64;
        let mut chunk = vec![0u8; n + self.buf.len()];
        self.file.seek(SeekFrom::Start(self.pos))?;
        self.file.read_exact(&mut chunk[..n])?;
        chunk[n..].copy_from_slice(&self.buf);
        self.buf = chunk;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use super::*;
    use crate::event::ThreadEvent;
    use crate::ids::ItemId;
    use crate::store::test_support::{scratch, text_done};

    #[test]
    fn deltas_are_not_persisted_and_seq_is_monotonic() {
        let (dirs, t) = scratch();
        let mut log = EventLog::open(&dirs, &t);
        assert_eq!(log.append(1, &ThreadEvent::TextDelta { item_id: ItemId("x".into()), text: "he".into() }), None);
        assert_eq!(log.append(2, &text_done(&t, 1, "hello")), Some(1));
        assert_eq!(log.append(3, &text_done(&t, 1, "again")), Some(2));
        log.flush().unwrap();
        let page = read_page(&dirs, &t, None, 50).unwrap();
        assert_eq!(page.events.iter().map(|e| e.seq).collect::<Vec<_>>(), [1, 2]);
        assert!(!page.has_older);
    }

    #[test]
    fn read_page_walks_back_through_the_rolled_file() {
        let (dirs, t) = scratch();
        let mut log = EventLog::open(&dirs, &t).with_roll_bytes(4_096);
        for i in 0..200 {
            log.append(i, &text_done(&t, 1, &format!("message {i:03}")));
            log.flush().unwrap();
        }
        assert!(dirs.old_log(&t).exists());
        let mut cursor = None;
        let mut seen = Vec::new();
        loop {
            let page = read_page(&dirs, &t, cursor.as_deref(), 30).unwrap();
            seen.splice(0..0, page.events.iter().map(|e| e.seq));
            if !page.has_older {
                break;
            }
            cursor = page.cursor;
        }
        assert!(seen.windows(2).all(|w| w[0] + 1 == w[1]));
        assert_eq!(*seen.last().unwrap(), 200);
    }

    #[test]
    fn torn_last_line_is_ignored() {
        let (dirs, t) = scratch();
        let mut log = EventLog::open(&dirs, &t);
        log.append(1, &text_done(&t, 1, "kept"));
        log.flush().unwrap();
        std::fs::OpenOptions::new()
            .append(true)
            .open(dirs.log(&t))
            .unwrap()
            .write_all(b"{\"seq\":2,\"at\":2,\"event\":{\"type\":\"ite")
            .unwrap();
        let page = read_page(&dirs, &t, None, 50).unwrap();
        assert_eq!(page.events.len(), 1);
        assert_eq!(EventLog::open(&dirs, &t).next_seq(), 2);
    }

    #[test]
    fn small_pages_walk_both_files_through_cursors() {
        let (dirs, t) = scratch();
        let mut log = EventLog::open(&dirs, &t).with_roll_bytes(2_048);
        for i in 0..40 {
            log.append(i, &text_done(&t, 1, &format!("message {i:03}")));
        }
        log.flush().unwrap();
        assert!(dirs.old_log(&t).exists());
        let on_disk =
            [dirs.old_log(&t), dirs.log(&t)].iter().map(|p| std::fs::read_to_string(p).unwrap().lines().count()).sum::<usize>();
        let mut cursor: Option<String> = None;
        let mut seen = Vec::new();
        let mut pages = 0;
        loop {
            let page = read_page(&dirs, &t, cursor.as_deref(), 4).unwrap();
            pages += 1;
            assert!(page.events.len() <= 4);
            seen.splice(0..0, page.events.iter().map(|e| e.seq));
            if !page.has_older {
                break;
            }
            cursor = page.cursor;
        }
        assert!(pages > 2);
        assert_eq!(seen.len(), on_disk);
        assert!(seen.windows(2).all(|w| w[0] + 1 == w[1]));
        assert_eq!(*seen.last().unwrap(), 40);
        assert!(read_page(&dirs, &t, Some("other.jsonl:0"), 4).is_err());
    }

    #[test]
    fn append_after_a_torn_line_starts_a_fresh_line() {
        let (dirs, t) = scratch();
        let mut log = EventLog::open(&dirs, &t);
        log.append(1, &text_done(&t, 1, "kept"));
        log.flush().unwrap();
        std::fs::OpenOptions::new().append(true).open(dirs.log(&t)).unwrap().write_all(b"{\"seq\":2,\"at\"").unwrap();
        let mut log = EventLog::open(&dirs, &t);
        assert_eq!(log.append(3, &text_done(&t, 2, "after")), Some(2));
        log.flush().unwrap();
        let page = read_page(&dirs, &t, None, 50).unwrap();
        assert_eq!(page.events.iter().map(|e| e.seq).collect::<Vec<_>>(), [1, 2]);
        assert_eq!(EventLog::open(&dirs, &t).next_seq(), 3);
    }

    /// Takes `chunk` bytes per call until `budget` bytes are written, then fails like a full disk.
    struct FullDisk {
        out: Vec<u8>,
        budget: usize,
        chunk: usize,
    }

    impl Write for FullDisk {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            let n = buf.len().min(self.chunk).min(self.budget - self.out.len());
            if n == 0 {
                return Err(io::Error::new(io::ErrorKind::StorageFull, "disk full"));
            }
            self.out.extend_from_slice(&buf[..n]);
            Ok(n)
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn a_write_that_fails_partway_puts_back_only_the_incomplete_lines() {
        let (dirs, t) = scratch();
        let mut log = EventLog::open(&dirs, &t);
        for i in 0..4 {
            log.append(i, &text_done(&t, 1, &format!("message {i}")));
        }
        let data = std::mem::take(&mut log.buf);
        let first_two = data.iter().enumerate().filter(|(_, b)| **b == b'\n').nth(1).unwrap().0 + 1;
        let mut disk = FullDisk { out: Vec::new(), budget: first_two + 5, chunk: 7 };
        let (written, _) = log.write_counted(&mut disk, &data, 0, data.len()).unwrap_err();
        assert_eq!(written, first_two);
        assert_eq!(log.file_len, (first_two + 5) as u64);
        assert!(log.needs_newline);
        // What a retry adds after the torn bytes: a fresh line, then the lines put back.
        let mut file = disk.out;
        file.push(b'\n');
        file.extend_from_slice(&data[written..]);
        let seqs: Vec<u64> = file.split(|&b| b == b'\n').filter_map(parse_line).map(|e| e.seq).collect();
        assert_eq!(seqs, [1, 2, 3, 4]);
    }

    #[test]
    fn a_write_that_fails_on_a_line_boundary_needs_no_fresh_line() {
        let (dirs, t) = scratch();
        let mut log = EventLog::open(&dirs, &t);
        log.append(1, &text_done(&t, 1, "one"));
        let first = log.buf.len();
        log.append(2, &text_done(&t, 1, "two"));
        let data = std::mem::take(&mut log.buf);
        let mut disk = FullDisk { out: Vec::new(), budget: first, chunk: usize::MAX };
        assert_eq!(log.write_counted(&mut disk, &data, 0, data.len()).unwrap_err().0, first);
        assert_eq!(log.file_len, first as u64);
        assert!(!log.needs_newline);
    }

    #[test]
    fn an_empty_or_missing_log_reads_as_an_empty_page() {
        let (dirs, t) = scratch();
        let page = read_page(&dirs, &t, None, 10).unwrap();
        assert!(page.events.is_empty() && !page.has_older && page.cursor.is_none());
        assert_eq!(EventLog::open(&dirs, &t).next_seq(), 1);
    }
}
