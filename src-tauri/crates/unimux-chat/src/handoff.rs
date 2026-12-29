//! Branching a thread. At the end of a thread whose provider can fork, the new thread forks the provider session. Anywhere
//! else, and with any other provider, it starts a new session whose first message carries a packet: a bounded summary of the
//! conversation, cut from the event log without a model call.
//!
//! What a branch still owes its provider waits in `<data>/chat/branches/<threadId>.json` until the provider answers, so a
//! branch may get its first message days later. It holds the packet also for a fork: the parent may go on in the meantime,
//! and a fork would then bring what was said after the branch.
//!
//! Also the move of a whole conversation between a thread and a terminal cell: both run the same provider session, so one has
//! to let go of it first (`ChatService::release_for_terminal`, `ChatService::adopt_session`).
use std::io;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use unimux_core::json_file::{ensure_private_dir, write_private_file};
use unimux_providers::ProviderId;

use crate::event::{ApprovalQuestion, FileChangeKind, ItemBody, PlanStepStatus, ThreadEvent, TurnOrigin};
use crate::ids::{ItemId, ThreadId};
use crate::media::Roots;
use crate::store::{ChatDirs, ThreadIndex, is_live, item_said, last_item, read_page};
use crate::thread::{ChatThread, PersistedEvent};
pub use crate::thread::{HandoffCommand, TerminalHandoff};
use crate::thread_rules::{naming_line, short_title, title_from_message};

/// The budgets of the packet's sections, in characters.
pub const RECENT_CHARS: usize = 24_000;
pub const OLDER_CHARS: usize = 4_000;
pub const STEP_CHARS: usize = 2_000;
pub const INSTRUCTION_CHARS: usize = 2_000;

/// One step takes at most this much of `STEP_CHARS`.
const STEP_LINE_CHARS: usize = 200;
/// A message is not cut to fill less room than this.
const MIN_PART_CHARS: usize = 200;
/// Where a text was cut.
const CUT: &str = "...";
/// Between two messages.
const GAP: &str = "\n\n";
/// Branches of branches followed back for the packet.
const MAX_ANCESTORS: usize = 16;

/// The conversation of a terminal cell that goes on as a chat thread.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AdoptRequest {
    pub cell_id: String,
    pub provider: ProviderId,
    pub session_id: String,
    pub cwd: PathBuf,
    pub project_id: String,
    pub title: Option<String>,
    /// The catalog agent the cell ran; `None`: the built-in one of the provider.
    pub agent_ref: Option<String>,
}

/// Whether a terminal cell of `provider` can resume the session of a thread and the other way round.
pub fn hand_over_allowed(provider: &str) -> bool {
    matches!(provider, ProviderId::CLAUDE | ProviderId::CODEX)
}

/// How a branch gets the conversation of its parent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BranchPlan {
    /// The provider copies its session.
    NativeFork,
    /// A new session gets the packet.
    Handoff,
}

/// A provider forks a session only as a whole.
pub fn branch_plan(caps_fork: bool, from_item_is_last: bool) -> BranchPlan {
    if caps_fork && from_item_is_last { BranchPlan::NativeFork } else { BranchPlan::Handoff }
}

/// What an agent gets to know about the conversation in `events`. For the agent only, so in English. Of the files the chat
/// showed it learns the names, and the places of those that lie in `roots`.
pub fn handoff_packet(events: &[PersistedEvent], instructions: &str, roots: &Roots) -> String {
    let title = title_of(events);
    let source = if title.is_empty() { "another thread".to_string() } else { format!("the thread \"{title}\"") };
    let mut messages = messages(events);
    let recent = take_recent(&mut messages);
    let older = messages.iter().map(Message::text).collect::<Vec<_>>().join(GAP);
    let sections = [
        ("Instructions", head(instructions.trim(), INSTRUCTION_CHARS)),
        ("Steps so far", last_steps(events, roots)),
        ("Earlier excerpts", head(&older, OLDER_CHARS)),
        ("Recent messages", recent),
    ];
    let mut packet = format!("This conversation branches from {source}; the files were not rolled back.\n");
    for (name, body) in sections {
        let body = if body.is_empty() { "(none)" } else { &body };
        packet.push_str(&format!("## {name}\n{body}\n"));
    }
    packet
}

/// The first message of a branch, behind its packet.
pub(crate) fn with_packet(packet: &str, message: &str) -> String {
    format!("{packet}## New message from the user\n{message}")
}

struct Message<'a> {
    role: &'static str,
    body: &'a str,
    /// The start of the body went to another section.
    is_rest: bool,
}

impl Message<'_> {
    fn text(&self) -> String {
        format!("{}: {}{}", self.role, if self.is_rest { CUT } else { "" }, self.body)
    }
}

fn messages(events: &[PersistedEvent]) -> Vec<Message<'_>> {
    // A program or another agent writes only the message that begins its turn, which may have none; the rest is of the user.
    let mut automatic = None;
    let said = events.iter().filter_map(|e| match &e.event {
        ThreadEvent::TurnStarted { turn_id, origin } => {
            automatic = (!matches!(origin, TurnOrigin::User | TurnOrigin::Queue)).then(|| ItemId::of(turn_id, 0));
            None
        }
        ThreadEvent::UserMessage { item_id, text, .. } => {
            Some((if automatic.as_ref() == Some(item_id) { "unimux" } else { "User" }, text))
        }
        ThreadEvent::ItemCompleted { item } => match &item.body {
            ItemBody::AgentMessage { text, .. } => Some(("Assistant", text)),
            _ => None,
        },
        _ => None,
    });
    let said = said.map(|(role, text)| Message { role, body: text.trim(), is_rest: false });
    said.filter(|m| !m.body.is_empty()).collect()
}

/// Takes the newest messages off `history`, as many as fit. The oldest of them may be only the end of a message, whose start
/// stays in `history`.
fn take_recent(history: &mut Vec<Message>) -> String {
    let mut left = RECENT_CHARS;
    let mut kept = Vec::new();
    while let Some(message) = history.pop() {
        let text = message.text();
        let chars = text.chars().count() + GAP.len();
        if chars <= left {
            left -= chars;
            kept.push(text);
            continue;
        }
        if left < MIN_PART_CHARS {
            history.push(message);
            break;
        }
        let part = left - GAP.len() - CUT.len() - message.role.len() - ": ".len();
        let (start, end) = message.body.split_at(from_end(message.body, part));
        kept.push(Message { body: end, is_rest: true, ..message }.text());
        history.push(Message { body: start, ..message });
        break;
    }
    kept.reverse();
    kept.join(GAP)
}

/// The byte offset of the last `chars` characters of `text`.
fn from_end(text: &str, chars: usize) -> usize {
    text.char_indices().rev().take(chars).last().map_or(text.len(), |(at, _)| at)
}

/// `text`, or as much of its start as fits in `max` characters.
fn head(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let start: String = text.chars().take(max - CUT.len()).collect();
    start + CUT
}

/// The newest steps that fit, oldest first.
fn last_steps(events: &[PersistedEvent], roots: &Roots) -> String {
    let mut left = STEP_CHARS;
    let mut steps = Vec::new();
    for event in events.iter().rev() {
        let ThreadEvent::ItemCompleted { item } = &event.event else { continue };
        let Some(step) = step_text(&item.body, roots) else { continue };
        let line = head(&format!("- {}", step.split_whitespace().collect::<Vec<_>>().join(" ")), STEP_LINE_CHARS);
        let chars = line.chars().count() + 1;
        if chars > left {
            break;
        }
        left -= chars;
        steps.push(line);
    }
    steps.reverse();
    steps.join("\n")
}

fn step_text(body: &ItemBody, roots: &Roots) -> Option<String> {
    Some(match body {
        ItemBody::AgentMessage { .. } | ItemBody::Reasoning { .. } => return None,
        ItemBody::Command { command, exit_code, .. } => match exit_code {
            Some(code) => format!("ran {command} (exit code {code})"),
            None => format!("ran {command}"),
        },
        ItemBody::FileChange { changes } => {
            let changes = changes.iter().map(|change| {
                let verb = match change.kind {
                    FileChangeKind::Add => "added",
                    FileChangeKind::Edit => "edited",
                    FileChangeKind::Delete => "deleted",
                    FileChangeKind::Rename => "renamed to",
                };
                format!("{verb} {} (+{} -{})", change.path, change.stats.added, change.stats.removed)
            });
            changes.collect::<Vec<_>>().join(", ")
        }
        ItemBody::ToolCall { name, input_summary, is_error, .. } => {
            format!("used {name} {input_summary}{}", if *is_error { " (failed)" } else { "" })
        }
        ItemBody::WebSearch { query, .. } => format!("searched the web for {query}"),
        ItemBody::Plan { steps } => {
            let steps = steps.iter().map(|step| {
                let mark = match step.status {
                    PlanStepStatus::Pending => "to do",
                    PlanStepStatus::InProgress => "in progress",
                    PlanStepStatus::Done => "done",
                };
                format!("{} [{mark}]", step.text)
            });
            format!("plan: {}", steps.collect::<Vec<_>>().join("; "))
        }
        ItemBody::Subagent { name, description, .. } => format!("started the subagent {name}: {description}"),
        ItemBody::Media { items, .. } => {
            let files = items.iter().map(|file| match file.source_path.as_deref().filter(|path| roots.name_inside(path)) {
                Some(path) => format!("{} ({path})", file.name),
                None => file.name.clone(),
            });
            format!("showed the user {}", files.collect::<Vec<_>>().join(", "))
        }
        // The answer is a message of the user.
        ItemBody::Question { questions, .. } => format!("asked the user {}", question_texts(questions)),
    })
}

/// The questions one after the other.
pub fn question_texts(questions: &[ApprovalQuestion]) -> String {
    questions.iter().map(|question| question.text.as_str()).collect::<Vec<_>>().join(" / ")
}

/// The title as last changed, else the one the first message gave the thread.
fn title_of(events: &[PersistedEvent]) -> String {
    let changed = events.iter().rev().find_map(|e| match &e.event {
        ThreadEvent::TitleChanged { title, .. } if !title.is_empty() => Some(short_title(naming_line(title))),
        _ => None,
    });
    let first = || {
        events.iter().find_map(|e| match &e.event {
            ThreadEvent::UserMessage { text, .. } => Some(title_from_message(text)).filter(|t| !t.is_empty()),
            _ => None,
        })
    };
    changed.or_else(first).unwrap_or_default()
}

/// Where a branch leaves its parent.
pub(crate) struct BranchPoint {
    pub item: ItemId,
    /// Nothing follows `item`, and no turn runs.
    pub is_last: bool,
    /// Everything up to `item`, with what the parent itself was branched from.
    pub events: Vec<PersistedEvent>,
}

/// Finds `from` (`None`: the newest item) in the log of `parent`; `None` when the thread has no such item.
pub(crate) fn branch_point(
    dirs: &ChatDirs,
    index: &ThreadIndex,
    parent: &ChatThread,
    from: Option<ItemId>,
) -> io::Result<Option<BranchPoint>> {
    let whole = |thread: &ThreadId| Ok::<_, io::Error>(read_page(dirs, thread, None, usize::MAX)?.events);
    let mut events = whole(&parent.id)?;
    let last = events.iter().rev().find_map(|e| item_said(&e.event)).cloned();
    let Some(item) = from.or_else(|| last.clone()) else { return Ok(None) };
    let turn_runs = events.iter().rev().find_map(|e| match e.event {
        ThreadEvent::TurnStarted { .. } => Some(true),
        ThreadEvent::TurnEnded { .. } => Some(false),
        _ => None,
    });
    let is_last = last.as_ref() == Some(&item) && turn_runs != Some(true);
    if !cut_after(&mut events, &item.0) {
        return Ok(None);
    }
    let of = |thread: &ChatThread| thread.parent_thread_id.clone().map(ThreadId).zip(thread.branch_from_item_id.clone());
    let events = with_ancestors(dirs, events, of(parent), |id| index.get(id).and_then(|thread| of(&thread)))?;
    Ok(Some(BranchPoint { item, is_last, events }))
}

/// `events` of a thread behind what it was branched from: `begins` is its parent and the item it leaves it at, `of` tells the
/// same about the others.
fn with_ancestors(
    dirs: &ChatDirs,
    events: Vec<PersistedEvent>,
    mut begins: Option<(ThreadId, String)>,
    of: impl Fn(&ThreadId) -> Option<(ThreadId, String)>,
) -> io::Result<Vec<PersistedEvent>> {
    let mut parts = vec![events];
    while parts.len() <= MAX_ANCESTORS
        && let Some((id, at)) = begins.take()
    {
        let mut older = read_page(dirs, &id, None, usize::MAX)?.events;
        if !cut_after(&mut older, &at) {
            break;
        }
        parts.push(older);
        begins = of(&id);
    }
    Ok(parts.into_iter().rev().flatten().collect())
}

/// The conversation of `thread` for an agent that does not know it. For an adapter, which has the files alone.
pub(crate) fn packet_of(dirs: &ChatDirs, thread: &ThreadId) -> io::Result<String> {
    let threads: serde_json::Value =
        serde_json::from_slice(&std::fs::read(dirs.threads_json()).unwrap_or_default()).unwrap_or_default();
    let of = |id: &ThreadId| {
        let known = threads["threads"].as_array()?.iter().find(|t| t["id"] == id.0.as_str())?;
        let text = |key: &str| known[key].as_str().map(str::to_string);
        Some((ThreadId(text("parentThreadId")?), text("branchFromItemId")?))
    };
    let events = with_ancestors(dirs, read_page(dirs, thread, None, usize::MAX)?.events, of(thread), of)?;
    Ok(handoff_packet(&events, "", &Roots::default()))
}

/// Drops what follows `item`; false when `item` is not there.
fn cut_after(events: &mut Vec<PersistedEvent>, item: &str) -> bool {
    let Some(at) = events.iter().rposition(|e| item_said(&e.event).is_some_and(|i| i.0 == item)) else { return false };
    events.truncate(at + 1);
    true
}

/// A branch whose provider has not answered yet.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PendingBranch {
    /// The provider session to fork; `None`: the first message carries the packet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fork_session: Option<String>,
    pub packet: String,
}

impl PendingBranch {
    pub fn load(dirs: &ChatDirs, thread: &ThreadId) -> Option<PendingBranch> {
        serde_json::from_slice(&std::fs::read(dirs.branch(thread)).ok()?).ok()
    }

    pub fn save(&self, dirs: &ChatDirs, thread: &ThreadId) -> io::Result<()> {
        let file = dirs.branch(thread);
        ensure_private_dir(file.parent().unwrap_or(&file))?;
        write_private_file(&file, &serde_json::to_string(self)?)
    }

    pub fn remove(dirs: &ChatDirs, thread: &ThreadId) {
        let _ = std::fs::remove_file(dirs.branch(thread));
    }
}

/// Whether the provider session `session` of `parent` still ends where a branch left it, at `item`.
pub(crate) fn still_ends_at(dirs: &ChatDirs, parent: &ChatThread, session: &str, item: &str) -> bool {
    parent.provider_session_id.as_deref() == Some(session)
        && !is_live(parent.status)
        && last_item(dirs, &parent.id).is_some_and(|last| last.0 == item)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::event::{ChatItem, ChatMedia, FileChangeEntry, FileStats, MediaKind, MediaOrigin, TitleSource};
    use crate::ids::{MediaId, TurnId};

    fn user(seq: u64, text: &str) -> PersistedEvent {
        let event = ThreadEvent::UserMessage { item_id: ItemId(format!("u{seq}")), text: text.into(), attachments: vec![] };
        PersistedEvent { seq, at: 0, event }
    }

    fn done(seq: u64, body: ItemBody) -> PersistedEvent {
        let item =
            ChatItem { id: ItemId(format!("i{seq}")), turn_id: TurnId("t:1".into()), started_at: 0, ended_at: Some(0), body };
        PersistedEvent { seq, at: 0, event: ThreadEvent::ItemCompleted { item } }
    }

    fn agent(seq: u64, text: &str) -> PersistedEvent {
        done(seq, ItemBody::AgentMessage { text: text.into(), media: Vec::new() })
    }

    fn command(seq: u64, command: &str) -> PersistedEvent {
        let output_tail = "secret output".into();
        done(
            seq,
            ItemBody::Command {
                command: command.into(),
                cwd: "/p".into(),
                exit_code: Some(1),
                output_tail,
                duration_ms: None,
                is_error: false,
                media: Vec::new(),
            },
        )
    }

    fn section(packet: &str, name: &str) -> String {
        let rest = packet.split(&format!("## {name}\n")).nth(1).unwrap();
        rest.split("\n## ").next().unwrap().to_string()
    }

    #[test]
    fn shown_files_are_named_and_only_those_of_the_project_have_a_place() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().join("project");
        std::fs::create_dir(&project).unwrap();
        let shown = |folder: &std::path::Path| crate::media::shown_path(&std::fs::canonicalize(folder).unwrap());
        let file = |name: &str, source_path: Option<String>| ChatMedia {
            id: MediaId::new(),
            name: name.into(),
            mime: "text/plain".into(),
            size: 1,
            sha256: "0f".into(),
            width: None,
            height: None,
            frames: None,
            kind: MediaKind::File,
            origin: MediaOrigin::HandedOver,
            source_path,
            src: None,
            from_internet: false,
        };
        let inside = std::path::Path::new(&shown(&project)).join("a.txt").to_string_lossy().into_owned();
        let outside = std::path::Path::new(&shown(dir.path())).join("b.txt").to_string_lossy().into_owned();
        let items = vec![file("a.txt", Some(inside.clone())), file("b.txt", Some(outside)), file("c.png", None)];
        let events = [done(1, ItemBody::Media { items, caption: None })];
        let packet = handoff_packet(&events, "", &Roots::new([project]));
        assert_eq!(section(&packet, "Steps so far"), format!("- showed the user a.txt ({inside}), b.txt, c.png"));
    }

    #[test]
    fn what_unimux_wrote_is_not_told_as_words_of_the_user() {
        let begun = |seq: u64, origin: TurnOrigin| {
            let event = ThreadEvent::TurnStarted { turn_id: TurnId(format!("t:{seq}")), origin };
            PersistedEvent { seq, at: 0, event }
        };
        let said = |turn: u64, n: u32, text: &str| {
            let item_id = ItemId::of(&TurnId(format!("t:{turn}")), n);
            PersistedEvent {
                seq: turn,
                at: 0,
                event: ThreadEvent::UserMessage { item_id, text: text.into(), attachments: vec![] },
            }
        };
        let notice = "unimux: new task t1 \"A\" from the user: read_inbox";
        let events = [
            begun(1, TurnOrigin::Conductor),
            said(1, 0, notice),
            said(1, 1, "and faster"),
            begun(4, TurnOrigin::User),
            said(4, 0, "thanks"),
            // Begun by the agent itself, without a message.
            begun(6, TurnOrigin::Agent),
            said(6, 2, "stop that"),
        ];
        let said: Vec<_> = messages(&events).iter().map(|m| (m.role, m.body.to_string())).collect();
        let is = |role: &'static str, text: &str| (role, text.to_string());
        assert_eq!(said, [is("unimux", notice), is("User", "and faster"), is("User", "thanks"), is("User", "stop that")]);
    }

    #[test]
    fn the_packet_keeps_the_budgets_and_the_newest_messages() {
        let pair = |i: u64| {
            [
                user(i * 2, &format!("question {i} {}", "q".repeat(200))),
                agent(i * 2 + 1, &format!("answer {i} {}", "a".repeat(200))),
            ]
        };
        let events: Vec<_> = (0..400).flat_map(pair).collect();
        let p = handoff_packet(&events, &"i".repeat(5_000), &Roots::default());
        assert!(section(&p, "Instructions").chars().count() <= INSTRUCTION_CHARS);
        assert!(section(&p, "Recent messages").chars().count() <= RECENT_CHARS);
        assert!(section(&p, "Earlier excerpts").chars().count() <= OLDER_CHARS);
        assert!(section(&p, "Recent messages").contains("answer 399"));
        assert!(section(&p, "Earlier excerpts").starts_with("User: question 0 "));
        assert!(p.lines().next().unwrap().contains("not rolled back"));
        assert!(p.lines().next().unwrap().contains("\"question 0 "));
        let order: Vec<_> = p.lines().filter(|l| l.starts_with("## ")).collect();
        assert_eq!(order, ["## Instructions", "## Steps so far", "## Earlier excerpts", "## Recent messages"]);
    }

    #[test]
    fn the_packet_never_cuts_inside_a_char() {
        let events = vec![user(1, &"ż".repeat(30_000))];
        let p = handoff_packet(&events, "", &Roots::default());
        assert!(std::str::from_utf8(p.as_bytes()).is_ok());
        // The end of a message too long for its section is recent, its start is an excerpt; no character is lost or doubled.
        let recent = section(&p, "Recent messages");
        assert!(recent.starts_with("User: ...ż") && (RECENT_CHARS - 10..=RECENT_CHARS).contains(&recent.trim().chars().count()));
        assert!(section(&p, "Earlier excerpts").starts_with("User: żż"));
        assert_eq!(section(&p, "Instructions").trim(), "(none)");
    }

    #[test]
    fn a_long_answer_before_a_short_message_still_fills_the_recent_messages() {
        let answer = format!("{}THE END", "a".repeat(40_000));
        let p = handoff_packet(&[user(1, "go"), agent(2, &answer), user(3, "thanks")], "", &Roots::default());
        let recent = section(&p, "Recent messages");
        assert!(recent.starts_with("Assistant: ...a") && recent.trim_end().ends_with("THE END\n\nUser: thanks"));
        assert!(recent.chars().count() <= RECENT_CHARS);
        assert!(section(&p, "Earlier excerpts").starts_with("User: go\n\nAssistant: aaa"));
    }

    #[test]
    fn steps_are_one_line_each_and_the_newest_are_kept() {
        let change = FileChangeEntry {
            path: "src/a.rs".into(),
            kind: FileChangeKind::Edit,
            old_path: None,
            unified_diff: "+x".into(),
            stats: FileStats { added: 3, removed: 1 },
            truncated: false,
        };
        let mut events: Vec<_> = (0..100).map(|i| command(i, &format!("step {i}\n{}", "x".repeat(500)))).collect();
        events.push(done(100, ItemBody::FileChange { changes: vec![change] }));
        events.push(command(101, "npm test"));
        let steps = section(&handoff_packet(&events, "", &Roots::default()), "Steps so far");
        assert!(steps.chars().count() <= STEP_CHARS);
        assert!(steps.trim_end().ends_with("- edited src/a.rs (+3 -1)\n- ran npm test (exit code 1)"), "{steps}");
        assert!(steps.contains("step 99 ") && !steps.contains("step 1 ") && !steps.contains("secret output"));
        assert!(steps.lines().all(|l| l.is_empty() || l.starts_with("- ")));
    }

    #[test]
    fn the_header_names_the_newest_title() {
        let title = ThreadEvent::TitleChanged { title: "Prices\nof models".into(), source: TitleSource::User };
        let p = handoff_packet(&[user(1, "hi"), PersistedEvent { seq: 2, at: 0, event: title }], "", &Roots::default());
        assert!(p.starts_with("This conversation branches from the thread \"Prices\"; the files were not rolled back.\n"));
        assert!(handoff_packet(&[], "", &Roots::default()).starts_with("This conversation branches from another thread;"));
    }

    #[test]
    fn only_claude_and_codex_hand_over() {
        assert!(hand_over_allowed("claude") && hand_over_allowed("codex"));
        assert!(!hand_over_allowed("opencode") && !hand_over_allowed("custom-x"));
    }

    #[test]
    fn native_fork_only_at_the_end_of_a_thread_that_can_fork() {
        assert!(matches!(branch_plan(true, true), BranchPlan::NativeFork));
        assert!(matches!(branch_plan(true, false), BranchPlan::Handoff));
        assert!(matches!(branch_plan(false, true), BranchPlan::Handoff));
    }
}
