//! What an agent types into a program of this computer (the tool `computer` of unimux) is not kept as it was typed: a chat shows
//! and keeps the step, whose text is masked and cut. So the arguments of the call lose their text before anybody sees them, the
//! window that came back is masked, and only the open question about the text has all of it: nobody allows what they cannot read.

use std::borrow::Cow;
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
static TEXT: LazyLock<Regex> = LazyLock::new(|| text_of("text"));
static SCREEN: LazyLock<Regex> = LazyLock::new(|| text_of("screen"));
static NAME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#""name"\s*:\s*"(\w*)("?)"#).expect("a valid pattern"));

/// Whether a call with this input uses a program: a tool of unimux and of no other `server`, which its own name says where the
/// provider does not. Of a cut one that names no tool nobody can tell, so it counts as one.
fn is_control(server: Option<&str>, name: &str, input: &str) -> bool {
    let of_unimux = name.strip_prefix("mcp__unimux__");
    if server.is_some_and(|server| server != "unimux") || server.is_none() && of_unimux.is_none() && name != MORE {
        return false;
    }
    let is = |tool: &str| of_unimux.unwrap_or(name) == tool;
    // Without its end quote it is cut.
    let names_it = |found: Captures| &found[1] == TOOL || found[2].is_empty() && TOOL.starts_with(&found[1]);
    let mut names = NAME.captures_iter(input).map(names_it).peekable();
    is(TOOL) || is(MORE) && (names.peek().is_none() || names.any(|is_it| is_it))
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

fn without_text(input: &str) -> String {
    TEXT.replace_all(input, |found: &Captures| format!("{}{}", &found[1], if found[2].is_empty() { "" } else { MASK }))
        .into_owned()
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
    if let Some(input) = kept.app.as_mut().filter(|app| app.is_typed).and_then(|app| app.input.as_mut()) {
        let text = shown(input["text"].as_str()?);
        input["text"] = json!(text);
        return Some(kept);
    }
    // The question of a provider about the call.
    let input = kept.details.get("input")?;
    if !is_control(None, kept.details["tool"].as_str()?, &input.to_string()) {
        return None;
    }
    let at = if input["arguments"].is_object() { "/input/arguments/text" } else { "/input/text" };
    let text = kept.details.pointer_mut(at)?;
    *text = Value::from(MASK);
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
