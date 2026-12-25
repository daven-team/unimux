//! The rules of the thread list: how many threads an agent may keep open, when an idle thread is archived and what a thread
//! is called. Pure; `service.rs` and `actor.rs` apply them.
use crate::adapter::ChatErrorCode;
pub use crate::event::TitleSource;
use crate::orchestration::AutomationOrigin;
use crate::store::is_live;
use crate::thread::ChatThread;

/// Threads an agent may have open (not archived) at a time, besides the ones of routines and workflows.
pub const MAX_OPEN_PER_AGENT: usize = 50;
/// Of these, the ones other agents started.
pub const MAX_OPEN_AGENT_STARTED: usize = 8;
/// The longest title made from a message, in characters.
const TITLE_CHARS: usize = 60;
const DAY_MS: i64 = 86_400_000;

/// What the rules need to know about a thread.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ThreadFacts<'a> {
    pub id: &'a str,
    pub agent_ref: &'a str,
    pub archived: bool,
    pub started_by_agent: bool,
    /// It belongs to a routine or a workflow, which archive their own old threads.
    pub scheduled: bool,
    pub updated_at_ms: i64,
    /// A turn runs, the session starts or waits for the user, or a question to the user is open.
    pub busy: bool,
    pub title_source: TitleSource,
}

impl<'a> From<&'a ChatThread> for ThreadFacts<'a> {
    fn from(t: &'a ChatThread) -> Self {
        ThreadFacts {
            id: &t.id.0,
            agent_ref: &t.agent_ref,
            archived: t.archived,
            started_by_agent: t.spawn.is_some(),
            scheduled: is_scheduled(t.automation.as_ref()),
            updated_at_ms: t.updated_at,
            busy: is_live(t.status) || t.open_questions > 0,
            title_source: t.title_source,
        }
    }
}

/// Whether a thread belongs to a routine or a workflow. Such threads neither count for the open limit of their agent nor stop at
/// it: a schedule never keeps the user from a new thread.
pub fn is_scheduled(automation: Option<&AutomationOrigin>) -> bool {
    matches!(automation, Some(AutomationOrigin::Routine { .. } | AutomationOrigin::Workflow { .. }))
}

/// Whether `agent_ref` may get one more thread: `CapReached` with `MAX_OPEN_PER_AGENT` open ones, `Refused` when an agent
/// asks and `MAX_OPEN_AGENT_STARTED` of the open ones were started by agents.
pub fn check_open_limit(threads: &[ThreadFacts], agent_ref: &str, started_by_agent: bool) -> Result<(), ChatErrorCode> {
    let open = threads.iter().filter(|t| !t.archived && !t.scheduled && t.agent_ref == agent_ref);
    if open.clone().count() >= MAX_OPEN_PER_AGENT {
        return Err(ChatErrorCode::CapReached);
    }
    if started_by_agent && open.filter(|t| t.started_by_agent).count() >= MAX_OPEN_AGENT_STARTED {
        return Err(ChatErrorCode::Refused);
    }
    Ok(())
}

/// The ids of the open threads that are not busy and were last used more than `days` days ago (`days == 0`: none).
pub fn archive_due<'a>(threads: &'a [ThreadFacts<'a>], now_ms: i64, days: u32) -> Vec<&'a str> {
    if days == 0 {
        return Vec::new();
    }
    let max_age = i64::from(days) * DAY_MS;
    let due = |t: &&ThreadFacts| !t.archived && !t.busy && now_ms.saturating_sub(t.updated_at_ms) > max_age;
    threads.iter().filter(due).map(|t| t.id).collect()
}

/// What a line of a quote says; None for any other line. The same rule as in the window (`agent/quotes.ts`).
fn quoted(line: &str) -> Option<&str> {
    line.strip_prefix("> ").or_else(|| (line == ">").then_some(""))
}

/// `line` without the signs of the quotes it is in: a quote may hold another one.
fn innermost(mut line: &str) -> &str {
    while let Some(said) = quoted(line) {
        line = said;
    }
    line
}

/// The quotes a message starts with, and what the user wrote below them. The two together are the message.
pub fn split_quotes(text: &str) -> (&str, &str) {
    let (mut at, mut says) = (0, false);
    for line in text.split_inclusive('\n') {
        match quoted(line.trim_end_matches(['\n', '\r'])) {
            Some(words) => says |= !words.trim().is_empty(),
            None if line.trim().is_empty() => {}
            None => break,
        }
        at += line.len();
    }
    text.split_at(if says { at } else { 0 })
}

/// Whether a message answers a question of the agent: the answer stands right below the quoted question, while an empty line
/// is between a quote the user chose and their words (`actor/questions.rs` and `withQuotes` in `agent/quotes.ts` write them).
pub fn is_answer(text: &str) -> bool {
    let (quotes, words) = split_quotes(text);
    !words.is_empty() && quotes.lines().next_back().is_some_and(|line| !line.trim().is_empty())
}

/// The line that names what a message is about, its first non-empty one. A quote the message starts with does so only when
/// nothing is written below it, and without its signs. Empty when the message has no text.
pub fn naming_line(text: &str) -> &str {
    let (quotes, words) = split_quotes(text);
    let mut lines = words.lines().chain(quotes.lines().map(innermost));
    lines.find(|line| !line.trim().is_empty()).unwrap_or_default()
}

/// The title a first message gives its thread: the line that names it with single spaces, cut to `TITLE_CHARS` characters
/// ("..." included). Empty when the message has no text.
pub fn title_from_message(text: &str) -> String {
    let line = naming_line(text);
    let title = line.split_whitespace().collect::<Vec<_>>().join(" ");
    if title.chars().count() <= TITLE_CHARS {
        return title;
    }
    let start: String = title.chars().take(TITLE_CHARS - 3).collect();
    format!("{}...", start.trim_end())
}

/// Whether an ACP agent or Pi may take `text` for a command of its own (`/init`, `/git:commit`, `$review`). It looks only at the
/// start of a prompt, so nothing may stand before one. A path or a sum of money is no command.
pub fn is_command(text: &str) -> bool {
    let word = text.split_whitespace().next().unwrap_or_default();
    let Some(name) = word.strip_prefix(['/', '$']) else { return false };
    name.starts_with(|c: char| c.is_alphabetic() || c == '_') && !name.contains(['/', '\\'])
}

/// Whether a title from `incoming` may replace one from `current`: the user's word is final, a message only names a thread
/// that has no title yet.
pub fn next_title(current: TitleSource, incoming: TitleSource) -> bool {
    match incoming {
        TitleSource::User => true,
        TitleSource::Agent => current != TitleSource::User,
        TitleSource::Auto => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn facts(id: &str, agent_started: bool) -> ThreadFacts<'_> {
        ThreadFacts {
            id,
            agent_ref: "builtin:claude",
            archived: false,
            started_by_agent: agent_started,
            scheduled: false,
            updated_at_ms: 0,
            busy: false,
            title_source: TitleSource::Auto,
        }
    }

    #[test]
    fn an_agent_has_at_most_50_open_threads() {
        let ids: Vec<String> = (0..50).map(|i| format!("t{i}")).collect();
        let mut open: Vec<_> = ids.iter().map(|i| facts(i, false)).collect();
        assert_eq!(check_open_limit(&open[..49], "builtin:claude", false), Ok(()));
        assert_eq!(check_open_limit(&open, "builtin:claude", false), Err(ChatErrorCode::CapReached));
        assert_eq!(check_open_limit(&open, "builtin:codex", false), Ok(()));
        open[0].archived = true;
        assert_eq!(check_open_limit(&open, "builtin:claude", false), Ok(()));
        open[0].archived = false;
        open[0].scheduled = true;
        assert_eq!(check_open_limit(&open, "builtin:claude", false), Ok(()), "a thread of a routine does not count");
    }

    #[test]
    fn agents_may_keep_only_8_threads_they_started_open() {
        let ids: Vec<String> = (0..8).map(|i| format!("a{i}")).collect();
        let open: Vec<_> = ids.iter().map(|i| facts(i, true)).collect();
        assert_eq!(check_open_limit(&open, "builtin:claude", true), Err(ChatErrorCode::Refused));
        assert_eq!(check_open_limit(&open[1..], "builtin:claude", true), Ok(()));
        assert_eq!(check_open_limit(&open, "builtin:claude", false), Ok(()));
    }

    #[test]
    fn a_command_is_told_from_a_path_and_a_sum() {
        for command in ["/init", "/memory show", "/git:commit now", "$review it", " /help"] {
            assert!(is_command(command), "{command}");
        }
        for text in ["", "/", "go /init", "/home/me/a.txt is broken", "$5 is too much", "$", "// a comment"] {
            assert!(!is_command(text), "{text}");
        }
    }

    #[test]
    fn idle_threads_archive_after_the_set_days() {
        let day = 86_400_000;
        let old = facts("old", false);
        let mut busy = facts("busy", false);
        busy.busy = true;
        let mut archived = facts("archived", false);
        archived.archived = true;
        let mut fresh = facts("fresh", false);
        fresh.updated_at_ms = 13 * day;
        let all = [old, busy, archived, fresh];
        assert_eq!(archive_due(&all, 14 * day + 1, 14), vec!["old"]);
        assert!(archive_due(&all, 400 * day, 0).is_empty());
    }

    #[test]
    fn a_message_is_its_quotes_and_the_words_below_them() {
        for (quotes, words) in [("", "a\n> b"), ("> a\n>\n\n> b\n\n", "@x go\n> c"), ("> a\r\n", "b"), ("> a", ""), ("", ">\nb")]
        {
            assert_eq!(split_quotes(&format!("{quotes}{words}")), (quotes, words));
        }
        for (text, is) in
            [("> a\nb", true), ("> a\r\nb", true), ("> a\n\nb", false), ("> a\n>\n\nb", false), ("> a", false), ("b", false)]
        {
            assert_eq!(is_answer(text), is, "{text:?}");
        }
    }

    #[test]
    fn titles_come_from_the_first_message_and_never_replace_a_user_title() {
        assert_eq!(title_from_message("\n  Fix   the login\nmore"), "Fix the login");
        assert_eq!(title_from_message(&"x".repeat(60)), "x".repeat(60));
        assert_eq!(title_from_message(&"ż".repeat(80)).chars().count(), 60);
        assert!(title_from_message(&"ż".repeat(80)).ends_with("..."));
        assert_eq!(title_from_message(" \n\t"), "");
        // The words of the user name the thread, not what they quote.
        assert_eq!(
            title_from_message("> Hi! How can I help?\n>\n> Tell me\n\n> two\r\n\r\nFix the login\nmore"),
            "Fix the login"
        );
        assert_eq!(title_from_message("> Which one?\nsqlite"), "sqlite");
        assert_eq!(title_from_message("\n>\n> > Hi  there\n> more\n\n"), "Hi there");
        // No quotes.
        assert_eq!(title_from_message(">= 5 is wrong\nx"), ">= 5 is wrong");
        assert_eq!(title_from_message(">\n  text"), ">");
        assert!(next_title(TitleSource::Auto, TitleSource::Agent));
        assert!(next_title(TitleSource::Agent, TitleSource::Agent));
        assert!(!next_title(TitleSource::Agent, TitleSource::Auto));
        assert!(!next_title(TitleSource::User, TitleSource::Agent));
        assert!(next_title(TitleSource::User, TitleSource::User));
    }
}
