//! Who needs the user: one rule for the list, the dock, the island, the tray and the taskbar. Pure. The window has the same
//! rule in `src/shared/chatList.ts`; both must give what `test/golden/attention.jsonl` says.
use serde::{Deserialize, Serialize};

use crate::event::FailKind;
use crate::thread::{ChatThread, Standstill, ThreadStatus};

/// A row stays among those that need the user for this long after the answer: what one has just clicked does not jump away.
pub const STAYS_MS: u64 = 2_000;

/// Where a row of the list belongs. The first that fits.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Section {
    NeedsYou,
    Working,
    /// It goes on by itself, once a limit is over.
    Waiting,
    /// An answer or an end that nobody saw.
    Unread,
    Done,
}

/// How a row stands on the screen.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Seen {
    /// A window with the focus shows the chat, the cell or the run: whoever reads it knows, so it does not count, and its row
    /// does not move.
    pub shown: bool,
    /// The row is among those that need the user already.
    pub in_group: bool,
    /// For so many milliseconds it needs nobody any more.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub over_for: Option<u64>,
}

/// The answer of the rule.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attention {
    /// `None`: it is in no list.
    pub section: Option<Section>,
    /// Whether the numbers count it (group, tile, dock, island, tray, taskbar).
    pub counts: bool,
}

/// What the rule reads of a chat.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadState {
    pub status: ThreadStatus,
    #[serde(default)]
    pub archived: bool,
    #[serde(default)]
    pub needs_you: bool,
    /// See [`ChatThread::missed`].
    #[serde(default, deserialize_with = "is_there")]
    pub missed: bool,
    #[serde(default)]
    pub unread: u32,
    #[serde(default)]
    pub unseen_failure: Option<FailKind>,
    #[serde(default)]
    pub standstill: Option<Standstill>,
    #[serde(default)]
    pub resume_at: Option<i64>,
}

/// `missed` is an object in the thread, as the window has it.
fn is_there<'de, D: serde::Deserializer<'de>>(from: D) -> Result<bool, D::Error> {
    let value = serde_json::Value::deserialize(from)?;
    Ok(!matches!(value, serde_json::Value::Null | serde_json::Value::Bool(false)))
}

impl From<&ChatThread> for ThreadState {
    fn from(t: &ChatThread) -> Self {
        ThreadState {
            status: t.status,
            archived: t.archived,
            needs_you: t.needs_you || t.asks.is_some(),
            missed: t.missed.is_some(),
            unread: t.unread,
            unseen_failure: t.unseen_failure,
            standstill: t.standstill,
            resume_at: t.resume_at,
        }
    }
}

/// What the rule reads of a cell of the terminal grid.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CellState {
    /// False for a shell or an SSH session: it is in no list.
    pub agent: bool,
    /// `idle`, `working`, `waiting` or `exited`.
    pub status: String,
    /// `WaitKind` of `src/shared/waiting.ts`.
    #[serde(default)]
    pub wait: Option<String>,
    /// The code of the failed turn.
    #[serde(default)]
    pub error: Option<String>,
    /// The user has looked at the cell since it waits.
    #[serde(default)]
    pub seen: bool,
    /// Prompts in its queue.
    #[serde(default)]
    pub queued: u32,
    /// Its alerts are off: it is listed, and never counts.
    #[serde(default)]
    pub muted: bool,
}

/// What the rule reads of a run of a workflow: its status as in `src/shared/workflows.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunState {
    pub status: String,
}

/// A sign-in or a version only the user can change; anything else may work with the next message. Once they have seen it they
/// know: it may be put right long before the next message shows that.
pub(crate) fn is_for_the_user(kind: FailKind) -> bool {
    matches!(kind, FailKind::Auth | FailKind::Version)
}

/// Failure codes of the CLIs in a terminal that end only with a new sign-in.
const SIGN_IN_CODES: [&str; 5] =
    ["authentication_failed", "oauth_org_not_allowed", "account_on_hold", "billing_error", "cloud_credential_error"];

pub fn of_thread(t: &ThreadState, seen: Seen) -> Attention {
    if t.archived {
        return Attention { section: None, counts: false };
    }
    let asks = t.needs_you || t.status == ThreadStatus::NeedsYou;
    let is_working = matches!(t.status, ThreadStatus::Working | ThreadStatus::Starting | ThreadStatus::Resuming);
    let failed = t.unseen_failure.is_some_and(is_for_the_user);
    let stands = matches!(t.standstill, Some(Standstill::Queue | Standstill::CutOff));
    let needs = asks || !is_working && (t.missed || failed || stands);
    let is_limited = t.standstill == Some(Standstill::Limit) || t.unseen_failure == Some(FailKind::Limit);
    let rest = if is_working || t.status == ThreadStatus::NeedsYou {
        Section::Working
    } else if is_limited || t.resume_at.is_some() {
        Section::Waiting
    } else if t.unread > 0 || t.unseen_failure.is_some() {
        Section::Unread
    } else {
        Section::Done
    };
    placed(needs, Some(rest), false, seen)
}

pub fn of_cell(cell: &CellState, seen: Seen) -> Attention {
    if !cell.agent {
        return Attention { section: None, counts: false };
    }
    let wait = cell.wait.as_deref();
    let asks = matches!(wait, Some("permission" | "question" | "elicitation" | "input"));
    let failed = matches!(wait, Some("error" | "failed"));
    // An error holds the queue until the user lets it go on. That of an agent that ended waits for nothing.
    let has_queue = cell.queued > 0 && cell.status != "exited";
    let is_sign_in = cell.error.as_deref().is_some_and(|code| SIGN_IN_CODES.contains(&code));
    let needs = asks || failed && (has_queue || is_sign_in && !cell.seen);
    let rest = if cell.status == "working" || asks {
        Section::Working
    } else if wait == Some("limit") {
        Section::Waiting
    } else if wait.is_some() && !cell.seen {
        Section::Unread
    } else if has_queue {
        Section::Waiting
    } else {
        Section::Done
    };
    placed(needs, Some(rest), cell.muted, seen)
}

/// A run is in the list only while it waits for a decision: it has a page of its own.
pub fn of_run(run: &RunState, seen: Seen) -> Attention {
    placed(run.status == "waitingApproval", None, false, seen)
}

/// `rest`: where the row is when it needs nobody.
fn placed(needs: bool, rest: Option<Section>, muted: bool, seen: Seen) -> Attention {
    let stays = seen.in_group && (needs || seen.over_for.is_some_and(|ms| ms < STAYS_MS));
    let is_in_group = needs && !seen.shown || stays;
    Attention { section: if is_in_group { Some(Section::NeedsYou) } else { rest }, counts: needs && !seen.shown && !muted }
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::*;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    enum Row {
        Thread(ThreadState),
        Cell(CellState),
        Run(RunState),
    }

    #[derive(Deserialize)]
    struct Line {
        case: String,
        #[serde(flatten)]
        row: Row,
        #[serde(default)]
        seen: Seen,
        section: Option<Section>,
        counts: bool,
    }

    #[test]
    fn attention_matches_the_golden() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../test/golden/attention.jsonl");
        let text = std::fs::read_to_string(path).unwrap();
        let lines: Vec<Line> = text.lines().map(|line| serde_json::from_str(line).expect(line)).collect();
        assert!(lines.len() > 40);
        for line in lines {
            let is = match &line.row {
                Row::Thread(thread) => of_thread(thread, line.seen),
                Row::Cell(cell) => of_cell(cell, line.seen),
                Row::Run(run) => of_run(run, line.seen),
            };
            assert_eq!(is, Attention { section: line.section, counts: line.counts }, "{}", line.case);
        }
    }

    #[test]
    fn the_state_of_a_thread_is_what_the_window_reads_from_it() {
        let mut thread = crate::store::test_support::thread("t");
        (thread.unread, thread.standstill) = (2, Some(Standstill::CutOff));
        thread.missed = Some(crate::thread::MissedAsk { text: "ls".into(), at: 1 });
        (thread.status, thread.failure) = (ThreadStatus::Error, Some(FailKind::Auth));
        thread.resume_at = Some(5);
        thread.unseen_failure = Some(FailKind::Auth);
        let of_json: Value = serde_json::to_value(&thread).unwrap();
        assert_eq!(serde_json::from_value::<ThreadState>(of_json).unwrap(), ThreadState::from(&thread));
    }
}
