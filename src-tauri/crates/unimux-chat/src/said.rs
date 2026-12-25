//! What a chat says about itself in a list, in one line: its last message ([`LastMessage`]) and what it asks the user for
//! ([`ThreadAsk`]). No Markdown, no more than [`LINE_CHARS`] characters, and no secrets.
use std::io;

use crate::adapter::{Attachment, AttachmentKind};
use crate::event::{ApprovalKind, ApprovalRequest, ChatItem, ItemBody, MediaKind, MediaOrigin, ThreadEvent, TurnOrigin};
use crate::ids::ThreadId;
use crate::redact::{MASK, mask, redact};
use crate::store::{ChatDirs, read_page};
use crate::thread::{AskKind, LastMessage, LastMessageKind, PersistedEvent, Speaker, ThreadAsk};
use crate::thread_rules::{split_quotes, without_quotes};

/// The longest line, "..." included.
pub(crate) const LINE_CHARS: usize = 160;
/// So much of a text is looked at: far more than a line, and an answer may be a whole file.
const LOOKED_AT: usize = 32 * 1024;
/// A line of a text says enough in so many bytes.
const LINE_BYTES: usize = 2 * 1024;

/// The start of `text`, at most `max` bytes, that ends between two words: half a secret is not known for one.
fn start_of(text: &str, max: usize) -> &str {
    if text.len() <= max {
        return text;
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let end = text[..end].rfind(char::is_whitespace).unwrap_or(0);
    &text[..end]
}

/// `text` with single spaces, cut to [`LINE_CHARS`] characters.
fn cut(text: &str) -> String {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= LINE_CHARS {
        return line;
    }
    let start: String = line.chars().take(LINE_CHARS - 3).collect();
    format!("{}...", start.trim_end())
}

/// `text` as one line without the signs of Markdown. A block of code stands in it only when there is nothing else.
fn plain_line(text: &str) -> String {
    let read = |with_code: bool| {
        let (mut out, mut fence, mut chars) = (String::new(), None::<&str>, 0);
        for line in text.lines() {
            let line = line.trim();
            let sign = ["```", "~~~"].into_iter().find(|sign| line.starts_with(sign));
            if let Some(sign) = sign.filter(|sign| fence.is_none_or(|open| open == *sign)) {
                fence = if fence.is_some() { None } else { Some(sign) };
                continue;
            }
            let said = match fence {
                Some(_) if !with_code => continue,
                Some(_) => line.to_string(),
                None => plain(without_block_signs(line)),
            };
            if !said.trim().is_empty() {
                chars += said.chars().count() + 1;
                out.push_str(&said);
                out.push(' ');
            }
            if chars > LINE_CHARS + 1 {
                break;
            }
        }
        cut(&out)
    };
    let line = read(false);
    if line.is_empty() { read(true) } else { line }
}

/// A line without the signs that make it a heading, a quote, a list or a row of a table; empty for a rule.
fn without_block_signs(line: &str) -> &str {
    let mut line = start_of(line, LINE_BYTES).trim();
    let is_rule = |line: &str| {
        let signs = line.chars().filter(|c| !c.is_whitespace());
        signs.clone().count() >= 2 && signs.clone().all(|c| "-*_=|:+".contains(c))
    };
    if is_rule(line) {
        return "";
    }
    while let Some(rest) = ["> ", "- ", "* ", "+ ", "[ ] ", "[x] ", "[X] "].into_iter().find_map(|sign| line.strip_prefix(sign)) {
        line = rest.trim_start();
    }
    let heading = line.trim_start_matches('#');
    match line.len() - heading.len() {
        1..=6 if heading.is_empty() || heading.starts_with(' ') => heading.trim(),
        _ if line == ">" => "",
        _ => line,
    }
}

/// The text of a line of Markdown: links by their words, no signs of bold, italics and code.
fn plain(line: &str) -> String {
    let is_row = line.starts_with('|');
    let mut out = String::with_capacity(line.len());
    let mut at = 0;
    while let Some(c) = line[at..].chars().next() {
        let rest = &line[at..];
        let before = line[..at].chars().next_back();
        let found = match c {
            '\\' => rest[1..].chars().next().filter(|next| "*_`[]#~|".contains(*next)).map(|next| (next.to_string(), 2)),
            '`' => code(rest),
            '!' if rest.starts_with("![") => link(&rest[1..]).map(|(words, len)| (words, len + 1)),
            '[' => link(rest),
            '<' => tag(rest),
            '*' | '_' | '~' => marked(rest, before, c),
            '|' if is_row => Some((" ".to_string(), 1)),
            _ => None,
        };
        match found {
            Some((words, len)) => {
                out.push_str(&words);
                at += len;
            }
            None => {
                out.push(c);
                at += c.len_utf8();
            }
        }
    }
    out
}

/// `` `code` `` at the start of `text`: what is in it, and how many bytes it takes. The same goes for those below.
fn code(text: &str) -> Option<(String, usize)> {
    let signs = &text[..text.len() - text.trim_start_matches('`').len()];
    let inner = &text[signs.len()..];
    let end = inner.find(signs)?;
    Some((inner[..end].trim().to_string(), end + 2 * signs.len()))
}

/// `[words](address)`.
fn link(text: &str) -> Option<(String, usize)> {
    let end = text.find("](")?;
    let words = &text[1..end];
    let address = text[end + 2..].find(')')?;
    (!words.contains('\n')).then(|| (plain(words), end + 2 + address + 1))
}

/// `<https://...>` or a break of the line.
fn tag(text: &str) -> Option<(String, usize)> {
    let end = text.find('>')?;
    let inner = &text[1..end];
    let is_address = inner.contains("://") && !inner.contains(char::is_whitespace);
    let is_break = inner.trim_end_matches('/').trim().eq_ignore_ascii_case("br");
    (is_address || is_break).then(|| (if is_address { inner.to_string() } else { " ".into() }, end + 1))
}

/// `**words**`, `_words_` and the like. A sign inside a word, or with a space behind it, is only a sign.
fn marked(text: &str, before: Option<char>, sign: char) -> Option<(String, usize)> {
    let signs = &text[..text.len() - text.trim_start_matches(sign).len()];
    let inner = &text[signs.len()..];
    let opens = !inner.starts_with(char::is_whitespace) && !before.is_some_and(char::is_alphanumeric);
    if !opens || signs.len() > 3 || (sign == '~' && signs.len() != 2) {
        return None;
    }
    let closes = |(at, _): &(usize, &str)| {
        let after = inner[at + signs.len()..].chars().next();
        *at > 0 && !inner[..*at].ends_with(char::is_whitespace) && !after.is_some_and(|c| c.is_alphanumeric() || c == sign)
    };
    let (end, _) = inner.match_indices(signs).find(closes)?;
    Some((plain(&inner[..end]), end + 2 * signs.len()))
}

/// Stands for a masked value while the text is read: the stars of [`MASK`] are signs of Markdown too.
const MASKED: &str = "\u{e000}";

/// `text` as a line for the list. Masked before it is cut, so no half of a secret is left.
pub(crate) fn line(text: &str, secrets: &[String]) -> String {
    // Three stars of the text itself are a rule, or bold and italics at once.
    let mut text = start_of(text, LOOKED_AT).replace(MASK, "**");
    let mut values: Vec<&String> = secrets.iter().filter(|value| !value.is_empty()).collect();
    values.sort_by_key(|value| std::cmp::Reverse(value.len()));
    for value in values {
        text = text.replace(value.as_str(), MASKED);
    }
    plain_line(&redact(&text, &[]).replace(MASK, MASKED)).replace(MASKED, MASK)
}

/// What the user wrote; `None` for a message without anything.
pub(crate) fn of_user(text: &str, attachments: &[Attachment], secrets: &[String], at: i64) -> Option<LastMessage> {
    let words = split_quotes(text).1;
    let said = line(&without_quotes(words), secrets);
    let said = if said.is_empty() { line(text, secrets) } else { said };
    let kind = attachments.first().map(|a| match a.kind {
        AttachmentKind::Image => LastMessageKind::Picture,
        AttachmentKind::Path => LastMessageKind::File,
    });
    message(Speaker::User, said, kind, at)
}

/// What an item of the agent says to the user: its words, or the pictures and files it gave them.
pub(crate) fn of_agent(body: &ItemBody, secrets: &[String], at: i64) -> Option<LastMessage> {
    let (text, media) = match body {
        ItemBody::AgentMessage { text, media } => (text.as_str(), media),
        ItemBody::Media { items, caption } => (caption.as_deref().unwrap_or_default(), items),
        _ => return None,
    };
    let shown = media.iter().find(|m| m.origin != MediaOrigin::ToolResult);
    let kind = shown.map(|m| match m.kind {
        MediaKind::Image => LastMessageKind::Picture,
        MediaKind::File => LastMessageKind::File,
    });
    if matches!(body, ItemBody::Media { .. }) && kind.is_none() {
        return None;
    }
    message(Speaker::Agent, line(text, secrets), kind, at)
}

fn message(from: Speaker, text: String, kind: Option<LastMessageKind>, at: i64) -> Option<LastMessage> {
    let kind = kind.filter(|_| text.is_empty());
    (!text.is_empty() || kind.is_some()).then_some(LastMessage { from, text, at, kind })
}

/// What `request` asks the user for; `None` when the answer is a secret.
pub(crate) fn of_request(request: &ApprovalRequest, secrets: &[String]) -> Option<ThreadAsk> {
    if request.has_secret() {
        return None;
    }
    if request.kind == ApprovalKind::Question {
        let question = request.questions.iter().flatten().next().map_or(request.summary.as_str(), |q| q.text.as_str());
        return Some(ThreadAsk { kind: AskKind::Question, text: line(question, secrets) });
    }
    let command = request.details["command"].as_str().filter(|_| request.kind == ApprovalKind::Command);
    let what = start_of(command.unwrap_or(&request.summary), LOOKED_AT);
    let text = cut(&mask(&redact(what, secrets)));
    Some(ThreadAsk { kind: AskKind::Permission, text })
}

/// What an open question of the chat asks.
pub(crate) fn of_question(item: &ChatItem, secrets: &[String]) -> Option<ThreadAsk> {
    let ItemBody::Question { questions, .. } = &item.body else { return None };
    let question = questions.first().filter(|_| questions.iter().all(|q| !q.secret))?;
    Some(ThreadAsk { kind: AskKind::Question, text: line(&question.text, secrets) })
}

/// How far back the last message of an old chat is looked for, in pages of events.
const PAGES: usize = 5;
const PAGE_EVENTS: usize = 200;

/// What the end of the log of a chat says, for one of a build that did not note it.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Tail {
    pub last: Option<LastMessage>,
    /// A turn of the user is in it.
    pub user_wrote: bool,
}

/// Reads the end of the log of `thread`. Without the secrets of its session, which are not known any more: keys known by their
/// form are masked all the same. `is_theirs`: the messages in it are of the user, and not of a program or another agent.
pub(crate) fn tail_of(dirs: &ChatDirs, thread: &ThreadId, is_theirs: bool) -> io::Result<Tail> {
    let (mut tail, mut cursor) = (Tail::default(), None);
    for _ in 0..PAGES {
        let page = read_page(dirs, thread, cursor.as_deref(), PAGE_EVENTS)?;
        let is_user =
            |e: &PersistedEvent| matches!(e.event, ThreadEvent::TurnStarted { origin: TurnOrigin::User | TurnOrigin::Queue, .. });
        tail.user_wrote |= page.events.iter().any(is_user);
        tail.last = last_of(&page.events, is_theirs);
        cursor = page.cursor.filter(|_| page.has_older);
        if tail.last.is_some() || cursor.is_none() {
            break;
        }
    }
    Ok(tail)
}

/// The last message among `events`. The words of the agent say more than the picture behind them.
pub(crate) fn last_of(events: &[PersistedEvent], is_theirs: bool) -> Option<LastMessage> {
    let mut picture = None;
    for event in events.iter().rev() {
        match &event.event {
            ThreadEvent::ItemCompleted { item } => match of_agent(&item.body, &[], item.ended_at.unwrap_or(event.at)) {
                Some(said) if said.kind.is_some() => picture = picture.or(Some(said)),
                Some(said) => return Some(said),
                None => {}
            },
            ThreadEvent::UserMessage { text, attachments, .. } if is_theirs => {
                return picture.or_else(|| of_user(text, attachments, &[], event.at));
            }
            _ => {}
        }
    }
    picture
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;
    use crate::event::ApprovalQuestion;
    use crate::ids::{ItemId, RequestId, TurnId};
    use crate::store::EventLog;
    use crate::store::test_support::{scratch, text_done};

    #[test]
    fn a_line_has_no_markdown() {
        for (text, is) in [
            ("# Done\n\nThe **cart** works, see [the diff](https://x.y/z).", "Done The cart works, see the diff."),
            ("- [x] `cargo test`\n- _two_ files\n\n---\n1. next", "cargo test two files 1. next"),
            ("Changed:\n```rust\nfn main() {}\n```\nAll good", "Changed: All good"),
            ("```\nls -la\n```", "ls -la"),
            ("| a | b |\n|---|---|\n| 1 | 2 |", "a b 1 2"),
            ("run *.rs and *.ts, 2 * 3, snake_case_name", "run *.rs and *.ts, 2 * 3, snake_case_name"),
            ("***all*** ~~old~~ ~5 \\*not\\*", "all old ~5 *not*"),
            ("![the cart](a.png) <https://x.y> a<b<br>c", "the cart https://x.y a<b c"),
            ("> said\nmine", "said mine"),
            (" \n", ""),
        ] {
            assert_eq!(line(text, &[]), is, "{text:?}");
        }
    }

    #[test]
    fn a_line_is_short_and_keeps_no_secret() {
        let long = line(&"żółw ".repeat(100_000), &[]);
        assert!(long.chars().count() <= LINE_CHARS && long.starts_with("żółw żółw") && long.ends_with("..."), "{long}");
        let secrets = ["s3cr3t".to_string()];
        assert_eq!(line("the key is **s3cr3t**", &secrets), "the key is ***");
        // At the edge of what is looked at.
        let text = format!("```\n{} s3cr3t", "x".repeat(LOOKED_AT - 8));
        assert!(!line(&text, &secrets).contains("s3c"));
    }

    #[test]
    fn the_user_is_quoted_by_their_own_words() {
        let said = |text: &str| of_user(text, &[], &[], 1).map(|m| m.text);
        assert_eq!(said("> long quote\n\nfix **it**").as_deref(), Some("fix it"));
        assert_eq!(said("> Which?\nsqlite\n\n> Why?\nsmall").as_deref(), Some("sqlite small"));
        assert_eq!(said("> only this").as_deref(), Some("only this"));
        assert_eq!(said(""), None);
        let attachment = |kind| Attachment { kind, path: "a".into(), mime: None, media: None, small: None, copy: None };
        for (kind, is) in [(AttachmentKind::Image, LastMessageKind::Picture), (AttachmentKind::Path, LastMessageKind::File)] {
            let alone = of_user("", &[attachment(kind)], &[], 7).unwrap();
            assert_eq!((alone.kind, alone.text.as_str(), alone.at), (Some(is), "", 7));
            assert_eq!(of_user("look", &[attachment(kind)], &[], 7).unwrap().kind, None);
        }
    }

    fn request(kind: ApprovalKind, summary: &str, details: Value) -> ApprovalRequest {
        let request_id = RequestId::new();
        ApprovalRequest { request_id, kind, summary: summary.into(), details, options: Vec::new(), questions: None, app: None }
    }

    #[test]
    fn a_request_says_what_it_is_about_unless_the_answer_is_a_secret() {
        let command = request(ApprovalKind::Command, "npm...", json!({ "command": "npm publish\n --otp=1 --token abc" }));
        let ask = of_request(&command, &[]).unwrap();
        assert_eq!((ask.kind, ask.text.as_str()), (AskKind::Permission, "npm publish --otp=1 --token ***"));
        let mut asked = request(ApprovalKind::Question, "x", Value::Null);
        asked.questions = Some(vec![ApprovalQuestion::new("q", "Which **one**?")]);
        let ask = of_request(&asked, &[]).unwrap();
        assert_eq!((ask.kind, ask.text.as_str()), (AskKind::Question, "Which one?"));
        let secret = ApprovalQuestion { secret: true, ..ApprovalQuestion::new("k", "The key?") };
        asked.questions.as_mut().unwrap().push(secret);
        assert_eq!(of_request(&asked, &[]), None);
    }

    #[test]
    fn the_last_message_of_an_old_chat_is_in_the_tail_of_its_log() {
        let (dirs, thread) = scratch();
        let last = |is_theirs| tail_of(&dirs, &thread, is_theirs).unwrap();
        assert_eq!(last(true), Tail::default());
        let mut log = EventLog::open(&dirs, &thread);
        let asked = ThreadEvent::UserMessage { item_id: ItemId("i".into()), text: "hi".into(), attachments: Vec::new() };
        let turn = |origin| ThreadEvent::TurnStarted { turn_id: TurnId::of(&thread, 1), origin };
        log.append(4, &turn(TurnOrigin::Routine));
        log.append(5, &asked);
        log.flush().unwrap();
        let first = last(true).last.unwrap();
        assert_eq!((first.from, first.text.as_str(), first.at), (Speaker::User, "hi", 5));
        assert_eq!(last(false), Tail::default(), "a routine wrote it");
        log.append(6, &text_done(&thread, 1, "**Hello**"));
        // Much that says nothing.
        for _ in 0..PAGE_EVENTS + 5 {
            log.append(7, &turn(TurnOrigin::User));
        }
        log.flush().unwrap();
        let tail = last(false);
        assert!(tail.user_wrote);
        let said = tail.last.unwrap();
        assert_eq!((said.from, said.text.as_str(), said.at), (Speaker::Agent, "Hello", 2));
    }
}
