//! The rules of the thread list: how many threads an agent may keep open, when an idle thread is archived and what a thread
//! is called. Pure; `service.rs` and `actor.rs` apply them.
use std::sync::LazyLock;

use regex::Regex;

use crate::adapter::ChatErrorCode;
pub use crate::event::TitleSource;
use crate::orchestration::AutomationOrigin;
use crate::store::is_live;
use crate::thread::{ChatThread, Standstill};

/// Threads an agent may have open (not archived) at a time, besides the ones of routines and workflows.
pub const MAX_OPEN_PER_AGENT: usize = 50;
/// Of these, the ones other agents started.
pub const MAX_OPEN_AGENT_STARTED: usize = 8;
/// The longest title made from a message, in characters.
const TITLE_CHARS: usize = 40;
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
    /// When somebody last said something in it ([`ChatThread::ordered_at`]).
    pub said_at_ms: i64,
    /// A turn runs, the session starts or waits for the user, or a question to the user is open.
    pub busy: bool,
    /// The user has not seen its end, or it goes on once they or the time let it: it leaves the list only by their hand.
    pub waits: bool,
    /// It has a worktree or is to get one.
    pub has_worktree: bool,
    /// It is a member of a group.
    pub in_group: bool,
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
            said_at_ms: t.ordered_at(),
            busy: is_live(t.status) || t.open_questions > 0,
            waits: is_waiting(t),
            has_worktree: t.worktree.is_some() || t.worktree_due.is_some(),
            in_group: t.channel_id.is_some(),
            title_source: t.title_source,
        }
    }
}

/// Whether something in the thread waits for the user. An answer that a program or another agent asked for is no letter to the
/// user, so it does not keep the thread, unless they wrote in it themselves.
fn is_waiting(t: &ChatThread) -> bool {
    let is_theirs = t.user_wrote || t.spawn.is_none() && t.automation.is_none();
    let stands = matches!(t.standstill, Some(Standstill::Queue | Standstill::CutOff));
    t.unread > 0 && is_theirs || t.unseen_failure.is_some() || t.missed.is_some() || t.resume_at.is_some() || stands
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
    // First: nobody makes room for a thread that is refused all the same.
    if started_by_agent && open.clone().filter(|t| t.started_by_agent).count() >= MAX_OPEN_AGENT_STARTED {
        return Err(ChatErrorCode::Refused);
    }
    if open.count() >= MAX_OPEN_PER_AGENT {
        return Err(ChatErrorCode::CapReached);
    }
    Ok(())
}

/// The ids of the open threads that were last used more than `days` days ago (`days == 0`: none). Never one that is busy, in
/// which something waits for the user, or that `is_kept` (a window shows it, or the user has text for it).
pub fn archive_due<'a>(threads: &'a [ThreadFacts<'a>], now_ms: i64, days: u32, is_kept: impl Fn(&str) -> bool) -> Vec<&'a str> {
    if days == 0 {
        return Vec::new();
    }
    let max_age = i64::from(days) * DAY_MS;
    let is_old = |t: &ThreadFacts| now_ms.saturating_sub(t.updated_at_ms) > max_age;
    let due = |t: &&ThreadFacts| !t.archived && !t.busy && !t.waits && is_old(t) && !is_kept(t.id);
    threads.iter().filter(due).map(|t| t.id).collect()
}

/// The thread of `agent_ref` that leaves the list so that the next one has room: the finished one in which nobody said
/// anything for the longest time. Never one the rules of [`archive_due`] keep, one with a worktree or a member of a group.
pub fn makes_room<'a>(threads: &'a [ThreadFacts<'a>], agent_ref: &str, is_kept: impl Fn(&str) -> bool) -> Option<&'a str> {
    let counts = |t: &&ThreadFacts| !t.archived && !t.scheduled && t.agent_ref == agent_ref;
    let may_go = |t: &&ThreadFacts| !t.busy && !t.waits && !t.has_worktree && !t.in_group && !is_kept(t.id);
    threads.iter().filter(counts).filter(may_go).min_by_key(|t| (t.said_at_ms, t.updated_at_ms)).map(|t| t.id)
}

/// What a line of a quote says; None for any other line. The same rule as in the window (`agent/quotes.ts`).
fn quoted(line: &str) -> Option<&str> {
    line.strip_prefix("> ").or_else(|| (line == ">").then_some(""))
}

/// `line` without the signs of the quotes it is in: a quote may hold another one.
pub(crate) fn innermost(mut line: &str) -> &str {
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

/// `text` without its quoted lines, wherever they stand.
pub(crate) fn without_quotes(text: &str) -> String {
    text.split_inclusive('\n').filter(|line| quoted(line.trim_end()).is_none()).collect()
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

/// Greetings of the languages of the app, as people type them.
const GREETINGS: [&str; 47] = [
    "hej",
    "hejka",
    "heja",
    "cześć",
    "czesc",
    "siema",
    "siemka",
    "siemanko",
    "elo",
    "witam",
    "witam serdecznie",
    "serdecznie witam",
    "witaj",
    "witajcie",
    "halo",
    "dzień dobry",
    "dzien dobry",
    "dobry wieczór",
    "dobry wieczor",
    "hi",
    "hello",
    "hey",
    "hiya",
    "good morning",
    "good afternoon",
    "good evening",
    "hallo",
    "guten tag",
    "guten morgen",
    "guten abend",
    "moin",
    "servus",
    "hola",
    "buenos días",
    "buenos dias",
    "buenas tardes",
    "buenas noches",
    "buenas",
    "bonjour",
    "bonsoir",
    "salut",
    "coucou",
    "olá",
    "oi",
    "bom dia",
    "boa tarde",
    "boa noite",
];
/// Whom a greeting may name.
const GREETED: [&str; 19] = [
    "there",
    "all",
    "everyone",
    "team",
    "wszystkim",
    "zusammen",
    "a todos",
    "todos",
    "à tous",
    "tout le monde",
    "claude",
    "claude code",
    "codex",
    "codex cli",
    "gemini",
    "gemini cli",
    "copilot",
    "github copilot",
    "opencode",
];
/// What may follow a greeting before a sign or a name. Before anything else it says how to do what comes next.
const AGAIN: [&str; 6] = ["ponownie", "jeszcze raz", "again", "nochmal", "de nuevo", "de novo"];
/// Short forms with a dot behind which a sentence goes on, also with a capital letter.
const SHORT_FORMS: [&str; 24] = [
    "abs", "approx", "bspw", "bzw", "etc", "evtl", "fig", "ggf", "godz", "inkl", "itd", "itp", "núm", "pág", "pkt", "prof",
    "rys", "sog", "str", "tzn", "tzw", "usw", "vgl", "zob",
];

/// `text` behind the words of `list` it starts with, whole words only.
fn behind<'a>(text: &'a str, list: &[&str]) -> Option<&'a str> {
    let after = |words: &&str| {
        let mut rest = text.char_indices();
        // A capital letter may have another length than its small one.
        for expected in words.chars() {
            rest.next().filter(|(_, c)| c.to_lowercase().eq([expected]))?;
        }
        let rest = rest.as_str();
        let ends = rest.trim_start_matches([',', '.', '!', '?', ':', ';']);
        (ends.is_empty() || ends.starts_with(char::is_whitespace)).then_some(ends)
    };
    list.iter().filter_map(after).min_by_key(|rest| rest.len())
}

/// `line` without the greeting it starts with, and without a smile or a dash behind it.
fn without_greeting(line: &str) -> &str {
    let mut line = line.trim();
    while let Some(rest) = behind(line, &GREETINGS) {
        // The program everybody writes first.
        if behind(rest.trim_start(), &["world"]).is_some() {
            return line;
        }
        let rest = rest.trim_start();
        let again = |after: &&str| {
            let has_sign = !rest[..rest.len() - after.len()].ends_with(char::is_alphanumeric);
            has_sign || after.is_empty() || behind(after.trim_start(), &GREETED).is_some()
        };
        let rest = behind(rest, &AGAIN).filter(again).unwrap_or(rest).trim_start();
        let mut rest = behind(rest, &GREETED).unwrap_or(rest).trim_start();
        while let Some(sign) = rest.split_whitespace().next() {
            if sign.chars().any(|c| c.is_alphanumeric() || c.is_ascii() && !",.!?:;()-~".contains(c)) || sign == "..." {
                break;
            }
            rest = rest[sign.len()..].trim_start();
        }
        line = rest;
    }
    line
}

/// The first sentence of `line` that says more than one word. A dot ends it only before a capital letter: in a name, a number,
/// a short form or an ellipsis it is none.
fn first_sentence(line: &str) -> &str {
    let starts_sentence =
        |rest: &str| rest.chars().find(|c| c.is_alphanumeric()).is_none_or(|c| c.is_alphabetic() && !c.is_lowercase());
    let mut word_at = 0;
    for (at, c) in line.char_indices() {
        if c.is_whitespace() {
            word_at = at + c.len_utf8();
            continue;
        }
        let rest = &line[at + c.len_utf8()..];
        if !matches!(c, '.' | '!' | '?') || !(rest.is_empty() || rest.starts_with(char::is_whitespace)) {
            continue;
        }
        let word = line[word_at..at].trim_matches(|c: char| !c.is_alphanumeric());
        let keeps_dot = line[..at].ends_with('.') || SHORT_FORMS.contains(&word.to_lowercase().as_str());
        let is_short_form = word.chars().count() < 3 || word.contains('.') || word.chars().all(char::is_numeric);
        let ends = match c {
            '.' if keeps_dot => false,
            _ if rest.is_empty() => true,
            _ if line[..word_at].trim().is_empty() => false,
            '.' => !is_short_form && starts_sentence(rest),
            _ => true,
        };
        if ends {
            return if c == '.' { &line[..at] } else { &line[..at + 1] };
        }
    }
    line
}

/// `title` with a capital letter at its start, unless its first word may be code.
fn capitalized(title: String) -> String {
    let word = title.split_whitespace().next().unwrap_or_default().trim_end_matches([',', '.', '!', '?', ':', ';']);
    let is_plain = word.starts_with(char::is_lowercase) && word.chars().all(|c| c.is_lowercase() || "-'’".contains(c));
    let mut chars = title.chars();
    match chars.next().filter(|_| is_plain) {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => title,
    }
}

/// `text` with single spaces, cut at a word to `TITLE_CHARS` characters ("..." included).
pub fn short_title(text: &str) -> String {
    let title = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if title.chars().count() <= TITLE_CHARS {
        return title;
    }
    let room: String = title.chars().take(TITLE_CHARS - 2).collect();
    // One more than fits: a word may end right at the edge.
    let start = match room.rfind(' ') {
        // A word this long says more cut than left out.
        Some(at) if room[..at].chars().count() >= TITLE_CHARS / 3 => &room[..at],
        _ => &room[..room.char_indices().next_back().map_or(0, |(at, _)| at)],
    };
    format!("{}...", start.trim_end_matches(|c: char| c.is_whitespace() || ",;:-.".contains(c)))
}

/// The id of a task or a message. Somebody may begin a text of their own with the words of a notice, but not with one.
const ID: &str = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const SEVERAL: &str = "unimux: several new tasks and messages: read_inbox";
const RESTARTED: &str = "unimux: this agent was restarted and the conversation resumed.";

fn pattern(parts: &[&str]) -> Regex {
    Regex::new(&parts.join("|").replace("ID", ID).replace("CUT", r"(?:\.{3}|…)")).expect("a valid pattern")
}

/// What a notice of unimux itself is about: the title of its task or the name of its wait, empty when it names none. `None`
/// for a message somebody wrote. The window reads the same notices in `src/shared/machineText.ts`.
fn notice_about(text: &str) -> Option<&str> {
    static NEWS: LazyLock<Regex> = LazyLock::new(|| {
        pattern(&[r#"^unimux: new (?:task ID(?: "(?<title>.*?)")?|message ID) from .+?(?<end>: read_inbox)?$"#])
    });
    static WAIT: LazyLock<Regex> =
        LazyLock::new(|| pattern(&[r#"^unimux: wait "(?<title>.*)" (?:\([^()]*\) woke up|timed out after -?[0-9]+ min)\.$"#]));
    let (line, body) = text.split_once('\n').unwrap_or((text, ""));
    if line == SEVERAL || line == "unimux: read_inbox" || line.starts_with(RESTARTED) {
        return Some("");
    }
    let news = NEWS.captures(line).filter(|found| found.name("end").is_some() || !body.trim().is_empty());
    let found = news.or_else(|| WAIT.captures(line))?;
    Some(found.name("title").map_or("", |title| title.as_str()))
}

/// The title of a thread as people read it: earlier versions kept the start of a notice as one, which then is what the notice
/// was about, empty when nothing of that is left. The window does the same (`machineTitle` of `src/shared/machineText.ts`).
pub fn shown_title(thread: &ChatThread) -> &str {
    static TOLD: LazyLock<Regex> = LazyLock::new(|| {
        pattern(&[
            // The id may be cut, or cut off.
            r"^unimux: new (?:task|message)(?: [0-9a-f]{4}[0-9a-f-]*)?CUT$",
            r#"^unimux: new (?:task|message) ID(?: ["f].*)?$"#,
            r#"^unimux: wait "(?:[^"]*CUT|.*"(?:CUT| \([^()]*(?:CUT|\) woke.*)| timed out.*))$"#,
        ])
    });
    static NAMED: LazyLock<Regex> = LazyLock::new(|| pattern(&[r#""(.*?)(?:" (?:from|\(|timed)|"$|"?CUT$|$)"#]));
    let title = thread.title.trim();
    let start = title.trim_end_matches(['.', '…']);
    let is_sentence = |all: &&str| title.starts_with(*all) || start.len() >= 24 && start != title && all.starts_with(start);
    if thread.title_source == TitleSource::User || !TOLD.is_match(title) && ![SEVERAL, RESTARTED].iter().any(is_sentence) {
        return title;
    }
    NAMED.captures(title).and_then(|found| found.get(1)).map_or("", |named| named.as_str().trim())
}

/// The title a message gives its thread: the first sentence of the line that names it ([`naming_line`]), without the greeting
/// it starts with. Empty when the message has no text, or only a greeting: then the next one names the thread.
pub fn title_from_message(text: &str) -> String {
    if let Some(words) = crate::talk::words_of(text) {
        return title_from_message(words);
    }
    if let Some(about) = notice_about(text) {
        return short_title(about.trim());
    }
    let (quotes, words) = split_quotes(text);
    let mut lines = words.lines().chain(quotes.lines().map(innermost)).map(|line| (without_greeting(line), line.trim()));
    if let Some((rest, line)) = lines.find(|(rest, _)| rest.contains(char::is_alphanumeric)) {
        let title = short_title(first_sentence(rest));
        // Behind a greeting people go on with a small letter.
        return if rest.len() < line.len() { capitalized(title) } else { title };
    }
    // Only signs: a smile behind a greeting names nothing.
    let line = naming_line(text).trim();
    if without_greeting(line) == line { short_title(line) } else { String::new() }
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
            said_at_ms: 0,
            busy: false,
            waits: false,
            has_worktree: false,
            in_group: false,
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
        // Of both limits the one that no archive opens.
        let users: Vec<String> = (0..42).map(|i| format!("t{i}")).collect();
        let full: Vec<_> = users.iter().map(|i| facts(i, false)).chain(open).collect();
        assert_eq!(check_open_limit(&full, "builtin:claude", true), Err(ChatErrorCode::Refused));
        assert_eq!(check_open_limit(&full, "builtin:claude", false), Err(ChatErrorCode::CapReached));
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
        let waits = ThreadFacts { waits: true, ..facts("waits", false) };
        let all = [old, busy, archived, fresh, waits, facts("written", false)];
        assert_eq!(archive_due(&all, 14 * day + 1, 14, |id| id == "written"), vec!["old"]);
        assert!(archive_due(&all, 400 * day, 0, |_| false).is_empty());
    }

    #[test]
    fn the_oldest_finished_thread_makes_room() {
        let at = |id, said_at_ms| ThreadFacts { said_at_ms, ..facts(id, false) };
        let all = [
            ThreadFacts { busy: true, ..at("busy", 1) },
            ThreadFacts { waits: true, ..at("waits", 2) },
            ThreadFacts { has_worktree: true, ..at("worktree", 3) },
            ThreadFacts { in_group: true, ..at("member", 4) },
            ThreadFacts { archived: true, ..at("archived", 5) },
            ThreadFacts { scheduled: true, ..at("routine", 6) },
            ThreadFacts { agent_ref: "builtin:codex", ..at("other agent", 7) },
            at("written", 8),
            at("newer", 20),
            // Renamed since: that is no use.
            ThreadFacts { updated_at_ms: 99, ..at("older", 10) },
        ];
        let is_kept = |id: &str| id == "written";
        assert_eq!(makes_room(&all, "builtin:claude", is_kept), Some("older"));
        assert_eq!(makes_room(&all[..8], "builtin:claude", is_kept), None);
    }

    #[test]
    fn what_waits_for_the_user_keeps_a_thread() {
        use crate::thread::{MissedAsk, ThreadSpawn};
        let plain = crate::store::test_support::thread("t");
        let waits = |change: &dyn Fn(&mut ChatThread)| {
            let mut t = plain.clone();
            change(&mut t);
            ThreadFacts::from(&t).waits
        };
        let helper = |t: &mut ChatThread| {
            (t.unread, t.spawn) = (1, Some(ThreadSpawn { by_thread_id: None, by_cell_id: None, depth: 1, at: 0 }));
        };
        assert!(!waits(&|_| {}));
        assert!(!waits(&|t| t.standstill = Some(Standstill::Limit)), "a limit passes by itself");
        assert!(waits(&|t| t.unread = 1));
        assert!(!waits(&helper), "its answer was for the agent that asked");
        assert!(waits(&|t| {
            helper(t);
            t.user_wrote = true;
        }));
        assert!(waits(&|t| t.unseen_failure = Some(crate::event::FailKind::Provider)));
        assert!(waits(&|t| t.standstill = Some(Standstill::Queue)));
        assert!(waits(&|t| t.standstill = Some(Standstill::CutOff)));
        assert!(waits(&|t| t.missed = Some(MissedAsk { text: "ls".into(), at: 1 })));
        assert!(waits(&|t| t.resume_at = Some(1)));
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
        let told = "unimux: new task 9f988b78-cee9-4a21-8b79-e5b26388a4e6 \"Check the \"cart\"\" from the user: read_inbox";
        assert_eq!(title_from_message(told), "Check the \"cart\"", "a notice of unimux names what it is about");
        let id = "9f988b78-cee9-4a21-8b79-e5b26388a4e6";
        let two = format!("unimux: new task {id} \"A\" from Lead; new task {id} \"B\" from Lead: read_inbox");
        assert_eq!(title_from_message(&two), "A");
        assert_eq!(
            title_from_message(&format!("unimux: new message {id} from Lead: read_inbox")),
            "",
            "and nothing without a title"
        );
        let asked = crate::talk::message_text(id, "thread:a", "Ann", true, "Hi! Check the cart: `x`");
        assert_eq!(
            title_from_message(&asked),
            "Check the cart: `x`",
            "what another agent says names a chat like words of the user"
        );
        assert_eq!(title_from_message(&format!("{RESTARTED} Your open tasks: {id} Fix login (in_progress).")), "");
        assert_eq!(title_from_message("unimux: wait \"CI\" (exit 0) woke up.\nok"), "CI");
        for own in [
            "unimux: new task list needs a date",
            "unimux: new message badge is wrong",
            "unimux: wait \"CI\" is too long",
            "unimux: new task \"A\" from the user",
        ] {
            assert_eq!(title_from_message(own), own, "words of the user");
        }
        assert_eq!(title_from_message("unimux: how do I add a grid?"), "unimux: how do I add a grid?");
        assert_eq!(title_from_message(&"x".repeat(40)), "x".repeat(40));
        assert_eq!(title_from_message(&"ż".repeat(80)).chars().count(), 40);
        assert!(title_from_message(&"ż".repeat(80)).ends_with("..."));
        assert_eq!(title_from_message(" \n\t"), "");
        // The words of the user name the thread, not what they quote.
        assert_eq!(
            title_from_message("> Hi! How can I help?\n>\n> Tell me\n\n> two\r\n\r\nFix the login\nmore"),
            "Fix the login"
        );
        assert_eq!(title_from_message("> Which one?\nsqlite"), "sqlite");
        assert_eq!(title_from_message("\n>\n> > See  there\n> more\n\n"), "See there");
        // No quotes.
        assert_eq!(title_from_message(">= 5 is wrong\nx"), ">= 5 is wrong");
        assert_eq!(title_from_message(">\n  text"), "text");
        assert!(next_title(TitleSource::Auto, TitleSource::Agent));
        assert!(next_title(TitleSource::Agent, TitleSource::Agent));
        assert!(!next_title(TitleSource::Agent, TitleSource::Auto));
        assert!(!next_title(TitleSource::User, TitleSource::Agent));
        assert!(next_title(TitleSource::User, TitleSource::User));
    }

    #[test]
    fn a_title_is_the_first_sentence_without_its_greeting() {
        for (text, title) in [
            ("Hej, napraw logowanie. Potem koszyk.", "Napraw logowanie"),
            ("Cześć!\n\nCzy koszyk działa? Bo nie wiem", "Czy koszyk działa?"),
            ("DZIEŃ DOBRY :) Dodaj testy", "Dodaj testy"),
            ("hej hej \u{1f44b} - zrób raport", "Zrób raport"),
            ("Hi there, fix config.toml, e.g. the port", "Fix config.toml, e.g. the port"),
            ("Hallo Claude, räum auf!", "Räum auf!"),
            ("Bonjour à tous. Ajoute un test", "Ajoute un test"),
            ("Hej Claude Code, napraw logowanie", "Napraw logowanie"),
            ("Hello GitHub Copilot! Gemini CLI fails", "Gemini CLI fails"),
            ("Witam serdecznie, proszę o sprawdzenie koszyka", "Proszę o sprawdzenie koszyka"),
            ("Hej ponownie, popraw testy", "Popraw testy"),
            ("Hi again Claude, fix it", "Fix it"),
            ("Hej ponownie uruchom serwer", "Ponownie uruchom serwer"),
            // What looks like code stays as it is.
            ("Hej, config.toml jest pusty", "config.toml jest pusty"),
            ("Hej, useState nie działa", "useState nie działa"),
            ("Hi, /etc/hosts is empty", "/etc/hosts is empty"),
            // No greetings.
            ("hi-res images are broken", "hi-res images are broken"),
            ("hi.txt is empty", "hi.txt is empty"),
            ("Hello world does not compile", "Hello world does not compile"),
            ("Historia zmian", "Historia zmian"),
            // Only a greeting: the next message names the thread.
            ("hej", ""),
            ("Cześć!", ""),
            ("Hej Claude Code", ""),
            ("Witam serdecznie", ""),
            ("Hej ponownie!", ""),
            ("Dzień dobry\n:)", ""),
            ("\u{1f44d}", "\u{1f44d}"),
        ] {
            assert_eq!(title_from_message(text), title, "{text:?}");
        }
    }

    #[test]
    fn a_title_does_not_end_in_the_middle_of_a_sentence() {
        for (text, title) in [
            ("Popraw str. 5 raportu", "Popraw str. 5 raportu"),
            ("Usuń pkt. 3 z listy", "Usuń pkt. 3 z listy"),
            ("Zmień kolor, tzn. tło nagłówka", "Zmień kolor, tzn. tło nagłówka"),
            ("Dodaj przyciski, ikony itp. do menu", "Dodaj przyciski, ikony itp. do menu"),
            ("Ändere Abs. 3 der Seite", "Ändere Abs. 3 der Seite"),
            ("Fix approx. 20 tests", "Fix approx. 20 tests"),
            ("Popraw tzw. czarny ekran po starcie", "Popraw tzw. czarny ekran po starcie"),
            ("Prüfe bzw. repariere den Login", "Prüfe bzw. repariere den Login"),
            ("Prüfe bzw. Lösche den Login", "Prüfe bzw. Lösche den Login"),
            ("Dodaj testy itd. do modułu koszyka", "Dodaj testy itd. do modułu koszyka"),
            ("Dodaj testy itd.", "Dodaj testy itd."),
            ("Hmm... koszyk nie działa po zalogowaniu", "Hmm... koszyk nie działa po zalogowaniu"),
            ("Słuchaj... Napraw koszyk", "Słuchaj... Napraw koszyk"),
            // One word says nothing yet.
            ("Super! Teraz popraw koszyk. Potem testy.", "Super! Teraz popraw koszyk"),
            // These do end.
            ("Popraw koszyk. Potem testy", "Popraw koszyk"),
            ("Czy koszyk działa? bo nie wiem", "Czy koszyk działa?"),
            ("Popraw koszyk. :)", "Popraw koszyk"),
            ("Popraw koszyk.", "Popraw koszyk"),
        ] {
            assert_eq!(title_from_message(text), title, "{text:?}");
        }
    }

    #[test]
    fn a_long_title_ends_at_a_word() {
        let long = "Przenieś ceny do groszy w całym sklepie i dopisz testy";
        assert_eq!(title_from_message(long), "Przenieś ceny do groszy w całym...");
        // Exactly as much as fits.
        assert_eq!(
            title_from_message("aaaaaaaaa bbbbbbbbb ccccccccc ddddddd eeeeee"),
            "aaaaaaaaa bbbbbbbbb ccccccccc ddddddd..."
        );
        let one = format!("Fix {}", "x".repeat(60));
        assert_eq!(title_from_message(&one).chars().count(), 40);
        assert_eq!(short_title("hej"), "hej", "a title somebody chose is no greeting");
    }

    #[test]
    fn a_title_of_an_earlier_version_is_shown_as_what_its_notice_was_about() {
        let shown = |title: &str, title_source| {
            let thread = ChatThread { title: title.into(), title_source, ..crate::store::test_support::thread("t") };
            shown_title(&thread).to_string()
        };
        let id = "9f988b78-cee9-4a21-8b79-e5b26388a4e6";
        for (title, about) in [
            ("unimux: new task...".to_string(), ""),
            ("unimux: several new tasks and...".into(), ""),
            ("unimux: this agent was restarted and...".into(), ""),
            (format!("unimux: new task {id} \"Fix the \"cart\"\" from the user"), "Fix the \"cart\""),
            (format!("unimux: new task {id} \"Fix the..."), "Fix the"),
            ("unimux: wait \"CI\"...".into(), "CI"),
            ("unimux: new task list needs a date".into(), "unimux: new task list needs a date"),
            ("unimux: wait for CI, then tag".into(), "unimux: wait for CI, then tag"),
            (" Fix the login ".into(), "Fix the login"),
        ] {
            assert_eq!(shown(&title, TitleSource::Auto), about, "{title}");
        }
        assert_eq!(shown("unimux: new task...", TitleSource::User), "unimux: new task...", "the user called it so");
    }
}
