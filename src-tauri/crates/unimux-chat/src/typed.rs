//! What an agent types into a program of this computer (the tool `computer` of unimux) is not kept as it was typed: a chat shows
//! and keeps the step, whose text is masked and cut. So the arguments of the call lose their text before anybody sees them, the
//! window that came back is masked, and only the open question about the text has all of it: nobody allows what they cannot read.

use std::borrow::Cow;
use std::ops::Range;
use std::sync::LazyLock;

use regex::{Captures, Regex};
use serde_json::{Value, json};

use crate::event::{ApprovalRequest, ItemBody, ThreadEvent};
use crate::redact::{MASK, mask};
use crate::thread::PersistedEvent;

/// The characters of a typed text that are shown and kept.
const SHOWN: usize = 200;
const TOOL: &str = "computer";
const MORE: &str = "unimux_more";

/// A typed text as it is shown and kept: first masked, then cut, so that no half of a key is left.
pub fn shown(text: &str) -> String {
    let text = mask(text);
    match text.char_indices().nth(SHOWN) {
        Some((at, _)) => format!("{}...", &text[..at]),
        None => text,
    }
}

/// A text in a JSON object that may be cut anywhere, with its key.
fn text_of(key: &str) -> Regex {
    Regex::new(&format!(r#"("{key}"\s*:\s*")((?:[^"\\]|\\.)*\\?)"#)).expect("a valid pattern")
}
static SCREEN: LazyLock<Regex> = LazyLock::new(|| text_of("screen"));

/// A value in a JSON text that is no object and no list: a text without its quotes, or a number or a word as it stands there.
struct Leaf {
    /// The keys to it, from the outside. A list has none.
    keys: Vec<String>,
    at: Range<usize>,
    is_text: bool,
    /// It has its end, and is not cut off with the input.
    is_whole: bool,
}

/// The values of a JSON text that may be cut anywhere; `None` for what is none.
fn leaves(input: &str) -> Option<Vec<Leaf>> {
    let start = input.trim_start();
    if !start.starts_with('{') && !start.is_empty() && !cut(start, 0) {
        return None;
    }
    let bytes = input.as_bytes();
    let mut out = Vec::new();
    // What is open: an object with its last key, or a list.
    let mut open: Vec<Option<String>> = Vec::new();
    let mut is_key = false;
    let mut at = 0;
    while let Some(byte) = bytes.get(at) {
        let start = at;
        at += 1;
        match byte {
            b' ' | b'\t' | b'\r' | b'\n' => {}
            b'{' => {
                open.push(Some(String::new()));
                is_key = true;
            }
            b'[' => {
                open.push(None);
                is_key = false;
            }
            b'}' | b']' => {
                open.pop()?;
                is_key = false;
            }
            b',' => is_key = open.last()?.is_some(),
            b':' => is_key = false,
            _ if is_key && *byte != b'"' => return cut(input, start).then_some(out),
            _ => {
                let is_text = *byte == b'"';
                let mut is_whole = false;
                while let Some(next) = bytes.get(at) {
                    match next {
                        b'"' if is_text => {
                            is_whole = true;
                            break;
                        }
                        b'\\' if is_text => at += 1,
                        b',' | b'}' | b']' | b' ' | b'\t' | b'\r' | b'\n' if !is_text => {
                            is_whole = true;
                            break;
                        }
                        _ => {}
                    }
                    at += 1;
                }
                let place = start + usize::from(is_text)..at.min(bytes.len());
                at += usize::from(is_text);
                if is_key {
                    // The value of a key without an end is gone.
                    *open.last_mut()? = Some(unescaped(&input[place]));
                } else {
                    let keys = open.iter().map(|key| key.clone().unwrap_or_default()).collect();
                    out.push(Leaf { keys, at: place, is_text, is_whole });
                }
            }
        }
    }
    Some(out)
}

/// Whether only the dots of a cut stand from here on.
fn cut(input: &str, at: usize) -> bool {
    matches!(&input[at..], "..." | "\u{2026}")
}

/// Whether a call with this input uses a program: a tool of unimux and of no other `server`, which its own name says where the
/// provider does not. The name at the top of the input counts, and no other. Of an input without one, or with one that is cut
/// where it still may become the one, nobody can tell, so it counts.
fn is_control(server: Option<&str>, name: &str, input: &str) -> bool {
    let of_unimux = name.strip_prefix("mcp__unimux__");
    if server.is_some_and(|server| server != "unimux") || server.is_none() && of_unimux.is_none() && name != MORE {
        return false;
    }
    let name = of_unimux.unwrap_or(name);
    if name != MORE {
        return name == TOOL;
    }
    let Some(leaves) = leaves(input) else { return true };
    let mut names = leaves.iter().filter(|leaf| leaf.keys == ["name"]).peekable();
    names.peek().is_none()
        || names.any(|leaf| {
            let said = &input[leaf.at.clone()];
            match leaf.is_whole {
                true => unescaped(said) == TOOL,
                false => TOOL.starts_with(said.trim_end_matches("...").trim_end_matches('\u{2026}')),
            }
        })
}

/// The inside of a JSON text, which may end anywhere, as a text.
fn unescaped(inside: &str) -> String {
    let mut end = inside.len();
    // A sign cut in two is at the end: at most both halves of one.
    for _ in 0..3 {
        if let Ok(text) = serde_json::from_str(&format!("\"{}\"", &inside[..end])) {
            return text;
        }
        let Some(at) = inside[..end].rfind('\\') else { break };
        end = at;
    }
    MASK.into()
}

fn escaped(text: &str) -> String {
    let quoted = json!(text).to_string();
    quoted[1..quoted.len() - 1].to_string()
}

/// Whether what stands under these keys may be a typed text. Some agents give the arguments as one text, with all that is in it.
fn is_typed(keys: &[String], is_text: bool) -> bool {
    keys.iter().any(|key| key == "text") || is_text && keys.last().is_some_and(|key| key == "arguments")
}

fn without_text(input: &str) -> String {
    let Some(leaves) = leaves(input) else {
        // Nobody can tell what is in it. What stands before the arguments says what was called.
        let end = [r#""arguments""#, r#""text""#].into_iter().filter_map(|key| input.find(key)).min().unwrap_or(0);
        return format!("{}{MASK}", &input[..end]);
    };
    let mut out = String::with_capacity(input.len());
    let mut last = 0;
    for leaf in leaves.iter().filter(|leaf| is_typed(&leaf.keys, leaf.is_text) && !leaf.at.is_empty()) {
        out.push_str(&input[last..leaf.at.start]);
        out.push_str(&if leaf.is_text { MASK.to_string() } else { json!(MASK).to_string() });
        last = leaf.at.end;
    }
    out.push_str(&input[last..]);
    out
}

/// The same for arguments that are not a text yet.
fn hide_text(value: &mut Value, keys: &mut Vec<String>) {
    match value {
        Value::Object(fields) => {
            for (key, value) in fields {
                keys.push(key.clone());
                hide_text(value, keys);
                keys.pop();
            }
        }
        Value::Array(all) => all.iter_mut().for_each(|value| hide_text(value, keys)),
        value if is_typed(keys, value.is_string()) => *value = Value::from(MASK),
        _ => {}
    }
}

/// Takes what was typed out of the item of a use of a program.
pub(crate) fn hide(event: &mut ThreadEvent) {
    let (ThreadEvent::ItemStarted { item } | ThreadEvent::ItemCompleted { item }) = event else { return };
    let ItemBody::ToolCall { server, name, input_summary, result_summary, .. } = &mut item.body else { return };
    if !is_control(server.as_deref(), name, input_summary) {
        return;
    }
    *input_summary = without_text(input_summary);
    let Some(result) = result_summary else { return };
    // The window shows what was typed. The step comes first and is masked already.
    let is_secret = result.split(r#","screen":""#).next().is_some_and(|step| step.contains(r#""mayBeSecret":true"#));
    let seen = |found: &Captures| {
        let screen = if is_secret { MASK.into() } else { mask(&unescaped(&found[2])) };
        format!("{}{}", &found[1], escaped(&screen))
    };
    *result = SCREEN.replacen(result, 1, seen).into_owned();
}

/// The event as the log keeps it: a question about a text that would be typed has no more of it than the step will.
pub(crate) fn for_log(event: &ThreadEvent) -> Cow<'_, ThreadEvent> {
    match event {
        ThreadEvent::Approval { request } => match kept(request) {
            Some(request) => Cow::Owned(ThreadEvent::Approval { request }),
            None => Cow::Borrowed(event),
        },
        _ => Cow::Borrowed(event),
    }
}

fn kept(request: &ApprovalRequest) -> Option<ApprovalRequest> {
    let mut kept = request.clone();
    if let Some(app) = kept.app.as_mut().filter(|app| app.is_typed || app.may_be_secret) {
        let is_secret = app.may_be_secret;
        if let Some(text) = app.input.as_mut().and_then(|input| input.get_mut("text")) {
            *text = Value::from(if is_secret { MASK.into() } else { text.as_str().map(shown).unwrap_or(MASK.into()) });
        }
        // The words of the other program are around the code, and nobody can tell where it stands in them.
        let words = app.notes.iter_mut().chain(&mut app.lines).map(|line| &mut line.params).chain([&mut app.params]);
        for (_, text) in words.flatten().filter(|(key, _)| is_secret && matches!(key.as_str(), "text" | "button")) {
            *text = MASK.into();
        }
        return Some(kept);
    }
    // The question of a provider about the call.
    let input = kept.details.get("input")?;
    if !is_control(None, kept.details["tool"].as_str()?, &input.to_string()) {
        return None;
    }
    hide_text(kept.details.get_mut("input")?, &mut Vec::new());
    Some(kept)
}

/// Gives the requests of a page that are still `open` everything back that the log does not have.
pub(crate) fn restore(events: &mut [PersistedEvent], open: &[ApprovalRequest]) {
    for event in events {
        if let ThreadEvent::Approval { request } = &mut event.event
            && let Some(whole) = open.iter().find(|one| one.request_id == request.request_id)
        {
            *request = whole.clone();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::event::ChatItem;
    use crate::ids::{ItemId, TurnId};

    const SECRET: &str = "DB_PASS=Zima2026!";

    /// What `hide` makes of the arguments and the answer of a call.
    fn hidden_of(server: Option<&str>, name: &str, input: &str, result: Option<&str>) -> (String, Option<String>) {
        let body = ItemBody::ToolCall {
            server: server.map(String::from),
            name: name.into(),
            input_summary: input.into(),
            result_summary: result.map(String::from),
            is_error: false,
            action: None,
            media: Vec::new(),
        };
        let item = ChatItem { id: ItemId("i".into()), turn_id: TurnId("t".into()), started_at: 1, ended_at: None, body };
        let mut event = ThreadEvent::ItemCompleted { item };
        hide(&mut event);
        let ThreadEvent::ItemCompleted { item } = event else { unreachable!() };
        let ItemBody::ToolCall { input_summary, result_summary, .. } = item.body else { unreachable!() };
        (input_summary, result_summary)
    }

    fn hidden(name: &str, input: &str, result: Option<&str>) -> (String, Option<String>) {
        hidden_of(Some("unimux"), name, input, result)
    }

    #[test]
    fn the_arguments_of_a_use_of_a_program_have_no_typed_text() {
        let args = json!({ "action": "type", "window": 1, "element": 2, "text": format!("a \"{SECRET}\" \\ \n ą") });
        let call = json!({ "action": "call", "name": "computer", "arguments": args }).to_string();
        for name in ["unimux_more", "mcp__unimux__unimux_more"] {
            let (input, _) = hidden(name, &call, None);
            let input: Value = serde_json::from_str(&input).unwrap();
            assert_eq!((&input["arguments"]["text"], &input["arguments"]["window"]), (&json!("***"), &json!(1)));
        }
        assert!(!hidden("computer", &args.to_string(), None).0.contains("Zima"));
        // Cut anywhere, in any order of the keys.
        let other = format!(r#"{{"arguments":{},"action":"call","name":"computer"}}"#, args);
        for whole in [&call, &other] {
            for end in (0..=whole.len()).filter(|end| whole.is_char_boundary(*end)) {
                let (input, _) = hidden("unimux_more", &format!("{}...", &whole[..end]), None);
                assert!(!input.contains("Zi"), "{input}");
            }
        }
        // Also when the arguments are one text themselves, and whatever is wrong with them.
        let packed = json!({ "action": "call", "name": "computer", "arguments": args.to_string() }).to_string();
        let turned = format!(r#"{{"arguments":{},"name":"computer"}}"#, json!(args.to_string()));
        for whole in [&packed, &turned] {
            for end in (0..=whole.len()).filter(|end| whole.is_char_boundary(*end)) {
                let (input, _) = hidden("unimux_more", &format!("{}...", &whole[..end]), None);
                assert!(!input.contains("Zi"), "{input}");
            }
        }
        for odd in [
            format!(r#"{{"action":"call","name":"computer","arguments":{{text:"{SECRET}"}}}}"#),
            format!(r#"{{"name":"computer","arguments":{{"text":["{SECRET}"]}}}}"#),
            format!(r#"{{"name":"computer","arguments":{{"text":{{"a":"{SECRET}"}}}}}}"#),
            r#"{"name":"computer","arguments":{"text":493817}}"#.into(),
            format!("text={SECRET}"),
        ] {
            let (input, _) = hidden("unimux_more", &odd, None);
            assert!(!input.contains("Zima") && !input.contains("493817"), "{input}");
        }
        // Another tool behind the same name keeps what it was called with.
        let note = json!({ "action": "call", "name": "notes", "arguments": { "text": "buy milk" } }).to_string();
        assert_eq!(hidden("unimux_more", &note, None).0, note);
        assert_eq!(hidden("notes", &note, None).0, note);
        // Of a provider that names no server, and a tool of somebody else with the same name.
        for name in ["unimux_more", "mcp__unimux__unimux_more"] {
            assert!(!hidden_of(None, name, &call, None).0.contains("Zima"), "{name}");
        }
        let theirs = args.to_string();
        for (server, name) in [(Some("desk"), "computer"), (None, "computer"), (None, "mcp__desk__computer")] {
            assert_eq!(hidden_of(server, name, &theirs, None).0, theirs, "{server:?} {name}");
        }
    }

    /// The name of the tool stands at the top. The one of a note is only the name of a note.
    #[test]
    fn a_name_in_the_arguments_is_no_tool() {
        for title in ["[CI] nightly", "\u{1f4ca} Raport", "co rano sprawdzamy", "computer setup", "computer", "", "com"] {
            let args = json!({ "name": title, "text": "buy milk" });
            let whole = json!({ "action": "call", "name": "notes", "arguments": args }).to_string();
            assert_eq!(hidden("unimux_more", &whole, None).0, whole);
            // Also cut anywhere behind the name of the tool.
            let start = whole.find(r#""notes""#).unwrap() + 7;
            for end in (start..whole.len()).filter(|end| whole.is_char_boundary(*end)) {
                let cut = format!("{}...", &whole[..end]);
                assert_eq!(hidden("unimux_more", &cut, None).0, cut);
            }
            let other = format!(r#"{{"action":"call","arguments":{args},"name":"notes"}}"#);
            assert_eq!(hidden("unimux_more", &other, None).0, other);
        }
    }

    #[test]
    fn a_question_with_a_code_is_kept_without_its_words() {
        use crate::event::ApprovalKind;
        use crate::ids::RequestId;
        use crate::thread::{AppAsk, AppAskLine};
        let line = |text: &str| AppAskLine { key: "k".into(), params: [("text".to_string(), text.to_string())].into() };
        let app = AppAsk {
            params: [("button", "493817"), ("program", "Bank")].map(|(key, value)| (key.into(), value.into())).into(),
            notes: vec![line("Kod: 493817")],
            input: Some(json!({ "text": "493817" })),
            is_typed: true,
            may_be_secret: true,
            ..AppAsk::default()
        };
        let request = |app: AppAsk| ApprovalRequest {
            request_id: RequestId("r".into()),
            kind: ApprovalKind::Tool,
            summary: String::new(),
            details: Value::Null,
            options: vec![],
            questions: None,
            app: Some(app),
        };
        let log =
            |app: &AppAsk| serde_json::to_string(&for_log(&ThreadEvent::Approval { request: request(app.clone()) })).unwrap();
        let kept = log(&app);
        assert!(!kept.contains("493817") && kept.contains("Bank"), "{kept}");
        // The press beside it, without a text of the agent.
        assert!(!log(&AppAsk { is_typed: false, input: None, ..app.clone() }).contains("493817"));
        assert!(log(&AppAsk { may_be_secret: false, ..app }).contains("Kod: 493817"));
    }

    #[test]
    fn the_window_that_came_back_is_masked() {
        let answer = |step: Value| json!({ "step": step, "screen": format!("data:\nField \"{SECRET}\" ą") }).to_string();
        let call = r#"{"action":"call","name":"computer"}"#;
        let whole = answer(json!({ "kind": "typed", "text": "x" }));
        let (_, result) = hidden("unimux_more", call, Some(&whole));
        let result: Value = serde_json::from_str(&result.unwrap()).unwrap();
        assert_eq!(result["step"]["kind"], "typed");
        let screen = result["screen"].as_str().unwrap();
        assert!(screen.starts_with("data:\nField \"DB_PASS=***") && !screen.contains("Zima"), "{screen}");
        for end in (0..=whole.len()).filter(|end| whole.is_char_boundary(*end)) {
            let (_, result) = hidden("unimux_more", call, Some(&whole[..end]));
            assert!(!result.unwrap().contains("Zi"), "{end}");
        }
        // What went into a field that may take a code stands in the window without a name.
        let secret = answer(json!({ "kind": "typed", "mayBeSecret": true })).replace(SECRET, "123456");
        let (_, result) = hidden("unimux_more", call, Some(&secret));
        assert!(!result.unwrap().contains("123456"));
    }
}
