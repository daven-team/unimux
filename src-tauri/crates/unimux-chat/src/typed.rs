//! What an agent types into a program of this computer or into a web page (the tools `computer` and `browser` of unimux) is not kept as it was typed: a chat shows
//! and keeps the step, whose text is masked and cut. So the arguments of the call lose their text before anybody sees them, the
//! window that came back is masked, and only the open question about the text has all of it: nobody allows what they cannot read.

use std::borrow::Cow;
use std::ops::Range;
use std::sync::LazyLock;

use regex::{Captures, Regex};
use serde_json::{Value, json};

use crate::event::{ApprovalRequest, ItemBody, ThreadEvent};
use crate::redact::{MASK, mask};
use crate::thread::{AppAsk, PersistedEvent};

/// The characters of a typed text that are shown and kept.
const SHOWN: usize = 200;
/// The tools whose calls lose their text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Tool {
    Computer,
    Browser,
    /// The call is cut before its name: one of them.
    Either,
}

const TOOLS: [(&str, Tool); 2] = [("computer", Tool::Computer), ("browser", Tool::Browser)];
const MORE: &str = "unimux_more";
const OURS: &str = "mcp__unimux__";

/// A typed text as it is shown and kept: first masked, then cut, so that no half of a key is left.
pub fn shown(text: &str) -> String {
    let text = mask(text);
    match text.char_indices().nth(SHOWN) {
        Some((at, _)) => format!("{}...", &text[..at]),
        None => text,
    }
}

/// Stands before the value of a field of a window that may be a code ([`private_out`]): nobody can tell what the field takes. The
/// agent reads the value, and no chat keeps it.
pub const MAY_BE_CODE: &str = "(may be a code)";
/// The bar before each line of such a text.
pub const CODE_BAR: &str = "|*";
/// A shorter value is only hidden where it stands.
const SHORTEST: usize = 3;

/// What a chat keeps of a page as text. Of the window of another program it keeps nothing at all ([`hide`]).
pub fn kept_screen(screen: &str) -> String {
    mask(&private_out(screen))
}

/// A window as text without the values that may be codes. The mark comes before the value, so a cut leaves none.
fn private_out(screen: &str) -> String {
    let mark = format!("{MAY_BE_CODE} = \"");
    let mut values: Vec<&str> = Vec::new();
    let mut lines = Vec::new();
    for line in screen.split('\n') {
        if let Some(at) = line.find(&mark).map(|at| at + mark.len()) {
            values.push(line[at..].rsplit_once('"').map_or(&line[at..], |(value, _)| value));
            lines.push(format!("{}{MASK}\"", &line[..at]));
        } else if let Some((before, value)) = line.split_once(CODE_BAR).filter(|(before, _)| is_start(before)) {
            values.push(value);
            lines.push(format!("{before}{CODE_BAR} {MASK}"));
        } else {
            lines.push(line.to_string());
        }
    }
    let mut values: Vec<&str> = values.into_iter().map(str::trim).filter(|value| value.chars().count() >= SHORTEST).collect();
    values.sort_unstable_by_key(|value| std::cmp::Reverse(value.len()));
    // The window may say the same text once more.
    let screen = values.iter().fold(lines.join("\n"), |screen, value| screen.replace(value, MASK));
    // And where the window is cut, the beginning of it.
    let end = screen.trim_end_matches("...").trim_end_matches('\u{2026}');
    let starts = |value: &str| value.char_indices().map(|(at, _)| at).filter(|at| end.ends_with(&value[..*at])).max();
    match values.iter().filter_map(|value| starts(value)).max().filter(|length| *length >= SHORTEST) {
        Some(length) => format!("{}{MASK}", &end[..end.len() - length]),
        None => screen,
    }
}

/// What may stand before the bar of a line: the word of a change (`now: `).
fn is_start(before: &str) -> bool {
    matches!(before.trim(), "" | "now:" | "new:" | "gone:")
}

/// The arguments of a call as a chat shows them, before they are cut: which tool of unimux it is has to stand before what was
/// given to it, or nobody can tell what a cut call was.
pub(crate) fn name_first<'a>(name: &str, input: &'a str) -> Cow<'a, str> {
    if name.strip_prefix("mcp__unimux__").unwrap_or(name) != MORE {
        return Cow::Borrowed(input);
    }
    let Ok(Value::Object(mut fields)) = serde_json::from_str(input) else { return Cow::Borrowed(input) };
    let Some(tool) = fields.shift_remove("name") else { return Cow::Borrowed(input) };
    let first = [("name".to_string(), tool)].into_iter().chain(fields).collect();
    Cow::Owned(Value::Object(first).to_string())
}

/// A text in a JSON object that may be cut anywhere, with its key.
fn text_of(key: &str) -> Regex {
    Regex::new(&format!(r#"("{key}"\s*:\s*")((?:[^"\\]|\\.)*\\?)"#)).expect("a valid pattern")
}
static SCREEN: LazyLock<Regex> = LazyLock::new(|| text_of("screen"));
static URL: LazyLock<Regex> = LazyLock::new(|| text_of("url"));
/// The first line over the page, whose address a chat keeps without its query.
static ADDRESS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(\\nAddress: [^\\"?# ]*)[^\\"]*"#).expect("a valid pattern"));
/// The other words of a page in an answer of the browser.
static OF_PAGE: LazyLock<Regex> = LazyLock::new(|| text_of("(?:title|text|notes|element)"));
/// Where the words of a window begin in an answer of the control. A text inside of one has its quotes behind a backslash.
static WINDOW: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#",\s*"screen"\s*:"#).expect("a valid pattern"));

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

/// Which program or page a call with this input uses: a tool of unimux and of no other `server`, which its own name says where the
/// provider does not. The name at the top of the input counts, and no other. Of an input without one, or with one that is cut
/// where it still may become the one, nobody can tell, so it counts.
fn control_of(server: Option<&str>, name: &str, input: &str) -> Option<Tool> {
    let name = match server {
        Some("unimux") => name.strip_prefix(OURS).unwrap_or(name),
        Some(_) => return None,
        // Some providers give no name of a tool and only a title with it, like `unimux_more (unimux)`.
        None => match name.split_once(OURS) {
            Some((_, name)) => first_word(name),
            None if name.starts_with(MORE) => MORE,
            None => return called_in(input),
        },
    };
    if name != MORE {
        return tool_of(name);
    }
    let Some(leaves) = leaves(input) else { return Some(Tool::Either) };
    let mut names = leaves.iter().filter(|leaf| leaf.keys == ["name"]).peekable();
    if names.peek().is_none() {
        return Some(Tool::Either);
    }
    names.find_map(|leaf| {
        let said = &input[leaf.at.clone()];
        if leaf.is_whole {
            return tool_of(&unescaped(said));
        }
        may_become(said)
    })
}

fn first_word(name: &str) -> &str {
    name.split(|c: char| !c.is_ascii_alphanumeric() && c != '_').next().unwrap_or_default()
}

/// The arguments of a call as `unimux_more` takes them, whatever the title over them says.
fn called_in(input: &str) -> Option<Tool> {
    let leaves = leaves(input)?;
    let has = |key: &str| leaves.iter().any(|leaf| leaf.keys.first().is_some_and(|first| first == key));
    let Some(name) = leaves.iter().find(|leaf| leaf.keys == ["name"] && leaf.is_text) else {
        // The arguments came first, and with the rest the name was cut off: nobody can tell.
        return (has("arguments") && !is_json(input)).then_some(Tool::Either);
    };
    if !name.is_whole {
        return may_become(&input[name.at.clone()]).filter(|_| has("arguments"));
    }
    tool_of(&unescaped(&input[name.at.clone()])).filter(|_| has("action") || has("arguments"))
}

fn is_json(input: &str) -> bool {
    serde_json::from_str::<serde::de::IgnoredAny>(input).is_ok()
}

/// A name that is cut, where it still may become one of the two.
fn may_become(said: &str) -> Option<Tool> {
    let start = said.trim_end_matches("...").trim_end_matches('\u{2026}').trim_start();
    TOOLS.iter().any(|(name, _)| name.starts_with(start)).then_some(Tool::Either)
}

/// Another spelling of the name is refused (`unimux-mcp/src/computer.rs`), and what the agent wrote with it is no less secret.
fn tool_of(name: &str) -> Option<Tool> {
    TOOLS.iter().find(|(tool, _)| name.trim().eq_ignore_ascii_case(tool)).map(|(_, tool)| *tool)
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

/// What a call says of itself in one word, and with a number or a yes. Every other value may be a text of the user: what is typed,
/// looked for or waited for, and what a later version or a mistake of the agent calls by another name.
const WORDS: [&str; 4] = ["action", "name", "program", "direction"];
const COUNTS: [&str; 11] = ["window", "element", "page", "pages", "x", "y", "width", "height", "seconds", "double", "replace"];
/// The same of the browser. What its key, direction, move and reason may be is known, and anything else there is a mistake that
/// may be a text (`unimux-browser/src/action.rs`).
const BROWSER_WORDS: [&str; 2] = ["action", "name"];
const BROWSER_CHOICES: [(&str, &[&str]); 4] = [
    (
        "key",
        &[
            "Enter",
            "Tab",
            "Escape",
            "Backspace",
            "Delete",
            "Space",
            "ArrowUp",
            "ArrowDown",
            "ArrowLeft",
            "ArrowRight",
            "PageUp",
            "PageDown",
            "Home",
            "End",
        ],
    ),
    ("direction", &["up", "down", "left", "right"]),
    ("to", &["back", "forward", "reload"]),
    ("reason", &["signIn", "code", "payment", "captcha", "other"]),
];
const BROWSER_COUNTS: [&str; 10] = ["tab", "element", "page", "pages", "seconds", "double", "replace", "newTab", "whole", "gone"];
/// Longer is no word of a call, and no number of a window.
const LONGEST_WORD: usize = 80;

/// Whether what stands under these keys is kept. Some agents give the arguments as one text, with all that is in it.
fn is_plain(tool: Tool, keys: &[String], is_text: bool, said: &str) -> bool {
    let key = match keys {
        [key] => key,
        [outer, key] if outer == "arguments" && key != "name" => key,
        _ => return false,
    };
    let (words, counts): (&[&str], &[&str]) = match tool {
        Tool::Computer => (&WORDS, &COUNTS),
        Tool::Browser => (&BROWSER_WORDS, &BROWSER_COUNTS),
        Tool::Either => (&BROWSER_WORDS, &["element", "page", "pages", "seconds", "double", "replace"]),
    };
    let is_choice = || BROWSER_CHOICES.iter().any(|(name, values)| name == key && values.contains(&said));
    match is_text {
        true if tool == Tool::Browser && is_choice() => true,
        true => words.contains(&key.as_str()) && said.chars().count() <= LONGEST_WORD,
        false => counts.contains(&key.as_str()) && (matches!(said, "true" | "false" | "null") || said.len() <= 5),
    }
}

/// Only the dots of a cut: nothing was there.
fn is_dots(leaf: &Leaf, input: &str) -> bool {
    !leaf.is_whole && cut(input, leaf.at.start)
}

fn without_text(tool: Tool, input: &str) -> String {
    // Nobody can tell what is in one that is no JSON.
    let Some(leaves) = leaves(input) else { return MASK.into() };
    let mut out = String::with_capacity(input.len());
    let mut last = 0;
    let is_kept = |leaf: &Leaf| is_plain(tool, &leaf.keys, leaf.is_text, &input[leaf.at.clone()]) || is_dots(leaf, input);
    for leaf in leaves.iter().filter(|leaf| !leaf.at.is_empty() && !is_kept(leaf)) {
        out.push_str(&input[last..leaf.at.start]);
        out.push_str(&if leaf.is_text { MASK.to_string() } else { json!(MASK).to_string() });
        last = leaf.at.end;
    }
    out.push_str(&input[last..]);
    out
}

/// The same for arguments that are not a text yet.
fn hide_text(tool: Tool, value: &mut Value, keys: &mut Vec<String>) {
    match value {
        Value::Object(fields) => {
            for (key, value) in fields {
                keys.push(key.clone());
                hide_text(tool, value, keys);
                keys.pop();
            }
        }
        Value::Array(all) => {
            keys.push(String::new());
            all.iter_mut().for_each(|value| hide_text(tool, value, keys));
            keys.pop();
        }
        value => {
            let said = value.as_str().map_or_else(|| value.to_string(), str::to_string);
            if !is_plain(tool, keys, value.is_string(), &said) {
                *value = Value::from(MASK);
            }
        }
    }
}

/// Takes what was typed and what the window says out of the item of a use of a program: what stays is the step, which comes first
/// and is masked already. The agent has read the window, and the chat says that it did.
pub(crate) fn hide(event: &mut ThreadEvent) {
    let (ThreadEvent::ItemStarted { item } | ThreadEvent::ItemCompleted { item }) = event else { return };
    let ItemBody::ToolCall { server, name, input_summary, result_summary, .. } = &mut item.body else { return };
    let Some(tool) = control_of(server.as_deref(), name, input_summary) else { return };
    *input_summary = without_text(tool, input_summary);
    let Some(result) = result_summary else { return };
    // Nothing of a window is kept, and nothing of what may be one.
    if tool != Tool::Browser
        && let Some(screen) = WINDOW.find(result)
    {
        result.truncate(screen.start());
        result.push('}');
    }
    if tool != Tool::Computer {
        // The page shows what was typed. The step comes first and is masked already.
        let is_secret = result.split(r#","screen":""#).next().is_some_and(|step| step.contains(r#""mayBeSecret":true"#));
        let seen = |found: &Captures| {
            let screen = if is_secret { MASK.into() } else { kept_screen(&unescaped(&found[2])) };
            format!("{}{}", &found[1], escaped(&screen))
        };
        *result = page_out(&SCREEN.replacen(result, 1, seen));
    }
}

/// An answer of the browser without what an address carries for its site alone, and with the other words of the page masked.
fn page_out(result: &str) -> String {
    // The page itself is behind them and done already.
    let (about, screen) = result.split_at(SCREEN.find(result).map_or(result.len(), |found| found.start()));
    let url = |found: &Captures| {
        let url = unescaped(&found[2]);
        format!("{}{}", &found[1], escaped(&mask(url.split(['?', '#']).next().unwrap_or_default())))
    };
    let about = URL.replace_all(about, url);
    let about = OF_PAGE.replace_all(&about, |found: &Captures| format!("{}{}", &found[1], escaped(&mask(&unescaped(&found[2])))));
    let screen = ADDRESS.replace(screen, |found: &Captures| escaped(&mask(&unescaped(&found[1]))));
    format!("{about}{screen}")
}

/// The event as the log keeps it: a question about a text that would be typed has no more of it than the step will, and none
/// has its picture.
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
    if let Some(app) =
        kept.app.as_mut().filter(|app| app.is_typed || app.may_be_secret || app.is_from_screen || app.picture.is_some())
    {
        app.picture = None;
        if app.may_be_secret || app.is_from_screen {
            // The finished sentences have the same words. Without their masked form there are none.
            (kept.summary, kept.details) = app.masked.take().map_or((String::new(), Value::Null), |masked| *masked);
            **app = masked(app);
        } else if app.is_typed
            && let Some(text) = app.input.as_mut().and_then(|input| input.get_mut("text"))
        {
            *text = Value::from(text.as_str().map_or(MASK.into(), shown));
        }
        return Some(kept);
    }
    // The question of a provider about the call.
    let input = kept.details.get("input")?;
    let tool = control_of(None, kept.details["tool"].as_str()?, &input.to_string())?;
    hide_text(tool, kept.details.get_mut("input")?, &mut Vec::new());
    Some(kept)
}

/// A question of unimux without the words of the other program or page and of the agent, but for which one it is: a code is among them, and nobody can tell where.
pub fn masked(app: &AppAsk) -> AppAsk {
    let mut app = app.clone();
    let words = app.notes.iter_mut().chain(&mut app.lines).map(|line| &mut line.params).chain([&mut app.params]);
    for (_, text) in words.flatten().filter(|(key, _)| !matches!(key.as_str(), "name" | "program" | "site")) {
        *text = MASK.into();
    }
    if let Some(text) = app.input.as_mut().and_then(|input| input.get_mut("text")) {
        *text = Value::from(MASK);
    }
    app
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
pub(crate) mod tests {
    use super::*;
    use crate::event::ChatItem;
    use crate::ids::{ItemId, TurnId};

    const SECRET: &str = "DB_PASS=Zima2026!";

    /// A call whose arguments come first and are longer than any provider map keeps.
    pub(crate) fn long_call(tool: &str) -> Value {
        json!({ "action": "call", "arguments": { "text": "buy milk ".repeat(800) }, "name": tool })
    }

    /// What a provider map made of [`long_call`] still says which tool it was.
    pub(crate) fn names_its_tool(body: &ItemBody, tool: &str) {
        let ItemBody::ToolCall { input_summary, .. } = body else { panic!("{body:?}") };
        assert!(input_summary.len() < 3000 && input_summary.starts_with(&format!(r#"{{"name":"{tool}""#)), "{input_summary}");
    }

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

    /// What the agent looks for or waits for is a code as well, and so may be what a later version calls by another name.
    #[test]
    fn a_call_keeps_only_what_can_be_no_text_of_the_user() {
        use crate::event::ApprovalKind;
        let calls = [
            json!({ "action": "look", "program": "Bank", "find": "493817" }),
            json!({ "action": "wait", "window": 1, "text": "493817", "seconds": 5 }),
            json!({ "action": "look", "window": 1, "page": 2, "later": "493817" }),
            json!({ "action": "look", "window": 493_817, "find": { "a": ["493817"] } }),
            json!({ "action": ["493817"], "direction": { "program": "493817" }, "name": "493817" }),
        ];
        for args in calls {
            let call = json!({ "action": "call", "name": "computer", "arguments": args });
            let whole = call.to_string();
            for end in (0..=whole.len()).filter(|end| whole.is_char_boundary(*end)) {
                let (input, _) = hidden("unimux_more", &format!("{}...", &whole[..end]), None);
                assert!(!input.contains("4938"), "{input}");
            }
            let input = hidden("unimux_more", &whole, None).0;
            assert!(input.starts_with(r#"{"action":"call","name":"computer","arguments":{"action":"#), "{input}");
            for key in ["program", "window", "page", "seconds"] {
                if args["window"] != 493_817 && args.get(key).is_some() {
                    assert!(input.contains(&format!("\"{key}\":{}", args[key])), "{key}: {input}");
                }
            }
            // Alone, as a provider that lists the tool calls it, and in the question of a provider.
            assert!(!hidden("computer", &args.to_string(), None).0.contains(r#""later":"4938"#));
            let request = ApprovalRequest {
                request_id: crate::ids::RequestId("r".into()),
                kind: ApprovalKind::Tool,
                summary: "unimux_more".into(),
                details: json!({ "tool": "mcp__unimux__unimux_more", "input": call }),
                options: Vec::new(),
                questions: None,
                app: None,
            };
            let log = serde_json::to_string(&for_log(&ThreadEvent::Approval { request })).unwrap();
            assert!(!log.contains("4938") && log.contains("computer"), "{log}");
        }
    }

    /// Whatever unimux runs, and whatever it refuses for its spelling, keeps no text (`test/fixtures/control-calls.json`).
    #[test]
    fn no_spelling_of_the_name_keeps_the_text() {
        let list = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../test/fixtures/control-calls.json");
        let list: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(list).unwrap()).unwrap();
        for one in list {
            let mut input = one["input"].clone();
            input["arguments"]["text"] = json!(SECRET);
            for tool in ["computer", "browser"] {
                let input = input.to_string().replace("computer", tool);
                let (kept, _) = hidden("unimux_more", &input, None);
                assert!(!kept.contains("Zima") && kept.contains("***"), "{}: {kept}", one["about"]);
            }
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

    /// The question as unimux makes it: its finished sentences have the words once more.
    #[test]
    fn a_question_with_a_code_is_kept_without_its_words() {
        use crate::approvals::app_request;
        use crate::thread::{AppAsk, AppAskLine};
        let line =
            |key: &str, text: &str| AppAskLine { key: key.into(), params: [("text".to_string(), text.to_string())].into() };
        let params = |all: &[(&str, &str)]| all.iter().map(|(key, value)| (key.to_string(), value.to_string())).collect();
        let app = AppAsk {
            title_key: "{name} presses {button} in {program}, {entry}".into(),
            params: params(&[("name", "Claude"), ("button", "Copy 493817"), ("program", "Bank"), ("entry", "493817")]),
            lines: vec![line("Row {text}", "493 817")],
            notes: vec![line("Beside {text}", "Kod: 493817")],
            input: Some(json!({ "text": "493817" })),
            is_typed: true,
            may_be_secret: true,
            ..AppAsk::default()
        };
        let request = |app: &AppAsk| {
            app_request(app.clone(), |key, params| {
                params.iter().fold(key.to_string(), |text, (name, value)| text.replace(&format!("{{{name}}}"), value))
            })
        };
        let log = |request: ApprovalRequest| serde_json::to_string(&for_log(&ThreadEvent::Approval { request })).unwrap();
        // Any other window has words that are nobody's business as well: a subject of a mail, the line of a list.
        let of_window = AppAsk { may_be_secret: false, is_typed: false, is_from_screen: true, ..app.clone() };
        let log_of_window = log(request(&of_window));
        assert!(!log_of_window.contains("817") && log_of_window.contains("Claude") && log_of_window.contains("Bank"));
        assert!(log_of_window.contains("{name} presses {button}"), "{log_of_window}");
        // The list of the chats is a file too, and a question nobody answered stays in it.
        let asked = crate::said::of_request(&request(&of_window), &[], str::to_string).unwrap();
        assert!(!asked.text.contains("817") && asked.text.contains("Claude presses *** in Bank"), "{}", asked.text);
        for app in [app.clone(), AppAsk { is_typed: false, input: None, ..app.clone() }] {
            let whole = request(&app);
            assert_eq!(whole.summary, "Claude presses Copy 493817 in Bank, 493817; Row 493 817");
            assert_eq!(whole.details["input"][0], "Beside Kod: 493817");
            // The lists of chats and the notifications have the same sentence.
            let asked = crate::said::of_request(&whole, &[], str::to_string).unwrap();
            assert!(!asked.text.contains("817") && asked.text.contains("Claude presses *** in Bank"), "{}", asked.text);
            let kept = log(whole);
            assert!(!kept.contains("817") && kept.contains("Claude presses *** in Bank"), "{kept}");
        }
        // One whose masked form is not there has no sentence at all.
        let mut bare = request(&app);
        bare.app.as_mut().unwrap().masked = None;
        assert!(!log(bare).contains("817"));
        assert!(log(request(&AppAsk { may_be_secret: false, ..app })).contains("Kod: 493817"));
    }

    #[test]
    fn a_picture_of_a_question_is_in_no_log() {
        use crate::approvals::app_request;
        use crate::thread::AppAsk;
        let picture = unimux_mcp::apptools::AskedPicture {
            data: "SGVsbG8=".into(),
            mime_type: "image/jpeg".into(),
            width: 640,
            height: 400,
        };
        let ask = AppAsk { title_key: "Press it".into(), picture: Some(picture), ..AppAsk::default() };
        for ask in [
            ask.clone(),
            AppAsk { is_typed: true, input: Some(json!({ "text": "Hi" })), ..ask.clone() },
            AppAsk { may_be_secret: true, ..ask },
        ] {
            let whole = app_request(ask, |key, _| key.to_string());
            assert!(!whole.details.to_string().contains("SGVsbG8=") && !format!("{whole:?}").contains("SGVsbG8="));
            let event = ThreadEvent::Approval { request: whole.clone() };
            let kept = serde_json::to_string(&for_log(&event)).unwrap();
            assert!(!kept.contains("SGVsbG8=") && !kept.contains("picture"), "{kept}");
            // While it is open the card gets it back.
            let mut page = [PersistedEvent { seq: 1, at: 0, event: serde_json::from_str(&kept).unwrap() }];
            restore(&mut page, &[whole]);
            assert!(serde_json::to_string(&page[0].event).unwrap().contains("SGVsbG8="));
        }
    }

    /// The name of the tool may stand behind arguments that are cut: the texts of a note stay, and a typed one never does.
    #[test]
    fn which_tool_it_was_is_told_before_the_cut() {
        let text = "buy milk ".repeat(100);
        for name in ["unimux_more", "mcp__unimux__unimux_more"] {
            for tool in ["notes", "grids", "computer", "browser"] {
                let whole = json!({ "action": "call", "arguments": { "text": text }, "name": tool }).to_string();
                let cut: String = name_first(name, &whole).chars().take(500).collect();
                let input = hidden(name, &format!("{cut}..."), None).0;
                assert!(input.starts_with(&format!(r#"{{"name":"{tool}","action":"call""#)), "{input}");
                assert_eq!(input.contains("buy milk"), !matches!(tool, "computer" | "browser"), "{input}");
            }
        }
        for other in [r#"{"text":"a","name":"b"}"#, "no json"] {
            assert_eq!(name_first("notes", other), other);
            assert_eq!(name_first("unimux_more", "no json"), "no json");
        }
    }

    /// Nobody can tell what a field without a name takes. The mark stands before its value.
    #[test]
    fn a_value_that_may_be_a_code_is_in_no_chat() {
        let screen = [
            "The window:",
            r#"[4] field (may be a code) = "493817""#,
            r#"now: [5] field "x" (may be a code) = "a "b" 77411" (cut, 90 characters)"#,
            "[6] document (may be a code)",
            " |* 5521",
            "now: |* 6632",
            " | plain",
            "\"Sent to 493817\"",
            r#"[7] field "Miasto" = "Gdynia""#,
        ];
        let whole = screen.join("\n");
        for end in (0..=whole.len()).filter(|end| whole.is_char_boundary(*end)) {
            let kept = kept_screen(&format!("{}...", &whole[..end]));
            for code in ["4938", "7741", "552", "663"] {
                assert!(!kept.contains(code), "{kept}");
            }
            assert!(end < whole.len() || kept.contains("plain") && kept.contains("Gdynia") && kept.contains("Sent to ***"));
        }
    }

    #[test]
    fn a_use_of_the_browser_keeps_what_was_done_and_no_text() {
        let args = json!({ "action": "press", "key": "Enter", "element": 4, "tab": 2, "text": SECRET, "url": SECRET, "find": SECRET,
            "option": SECRET, "paths": [SECRET], "program": SECRET });
        let call = json!({ "action": "call", "name": "browser", "arguments": args }).to_string();
        let whole: Value = serde_json::from_str(&hidden("unimux_more", &call, None).0).unwrap();
        let kept = json!({ "action": "press", "key": "Enter", "element": 4, "tab": 2, "text": "***", "url": "***", "find": "***",
            "option": "***", "paths": ["***"], "program": "***" });
        assert_eq!(whole["arguments"], kept);
        let direct: Value = serde_json::from_str(&hidden("browser", &args.to_string(), None).0).unwrap();
        assert_eq!(direct, kept);
        // No key of the list: a text that landed in the wrong place.
        assert!(!hidden("browser", r#"{"action":"press","key":"hunter2","to":"4938"}"#, None).0.contains(['2', '4']));
        let other = format!(r#"{{"arguments":{args},"action":"call","name":"browser"}}"#);
        for whole in [&call, &other] {
            for end in (0..=whole.len()).filter(|end| whole.is_char_boundary(*end)) {
                let input = hidden("unimux_more", &format!("{}...", &whole[..end]), None).0;
                assert!(!input.contains("Zi"), "{input}");
            }
        }
        // The question of a provider about such a call.
        let request = ApprovalRequest {
            request_id: crate::ids::RequestId("r".into()),
            kind: crate::event::ApprovalKind::Tool,
            summary: "unimux_more".into(),
            details: json!({ "tool": "mcp__unimux__unimux_more", "input": serde_json::from_str::<Value>(&call).unwrap() }),
            options: Vec::new(),
            questions: None,
            app: None,
        };
        let log = serde_json::to_string(&for_log(&ThreadEvent::Approval { request })).unwrap();
        assert!(!log.contains("Zima") && log.contains("browser"), "{log}");
    }

    #[test]
    fn a_page_that_came_back_is_masked_wherever_the_answer_is_cut() {
        let whole = json!({ "step": { "kind": "opened", "site": "shop.example" }, "tab": 1,
            "url": "https://shop.example/reset?token=4938177411", "title": SECRET, "loading": false,
            "dialog": { "kind": "alert", "text": SECRET }, "notes": SECRET, "screen": format!("data:\n{SECRET}") })
        .to_string();
        let call = r#"{"action":"call","name":"browser"}"#;
        for end in (0..=whole.len()).filter(|end| whole.is_char_boundary(*end)) {
            let result = hidden("unimux_more", call, Some(&whole[..end])).1.unwrap();
            assert!(!result.contains("Zi") && !result.contains("4938"), "{result}");
        }
        let result: Value = serde_json::from_str(&hidden("unimux_more", call, Some(&whole)).1.unwrap()).unwrap();
        assert_eq!(result["url"], "https://shop.example/reset");
        assert_eq!((&result["step"]["site"], &result["tab"]), (&json!("shop.example"), &json!(1)));
        assert_eq!(result["dialog"]["text"], "DB_PASS=***");
        // After a text that may be a secret nothing of the page stays.
        let typed = json!({ "step": { "kind": "typed", "mayBeSecret": true }, "screen": "data:\n123456" }).to_string();
        let result: Value = serde_json::from_str(&hidden("unimux_more", call, Some(&typed)).1.unwrap()).unwrap();
        assert_eq!(result["screen"], "***");
    }

    #[test]
    fn the_address_over_a_page_is_kept_without_its_query() {
        let screen = format!("data:\nAddress: https://shop.example/reset?token=4938177411#x\nTitle: \"{SECRET}\"\nHello");
        let whole = json!({ "step": { "kind": "opened" }, "tab": 1, "loading": false, "screen": screen }).to_string();
        let call = r#"{"action":"call","name":"browser"}"#;
        for end in (0..=whole.len()).filter(|end| whole.is_char_boundary(*end)) {
            let result = hidden("unimux_more", call, Some(&whole[..end])).1.unwrap();
            assert!(!result.contains("Zi") && !result.contains("4938"), "{result}");
        }
        let result: Value = serde_json::from_str(&hidden("unimux_more", call, Some(&whole)).1.unwrap()).unwrap();
        let kept = result["screen"].as_str().unwrap();
        assert!(kept.starts_with("data:\nAddress: https://shop.example/reset\nTitle: \"DB_PASS=***"), "{kept}");
        assert!(kept.ends_with("Hello"), "{kept}");
    }

    /// Some providers say only a title, and it is not always the name of the tool.
    #[test]
    fn a_call_is_ours_also_under_another_title() {
        let titled = |title: &str, input: &str| {
            let input = input.to_string();
            control_of(None, title, &input)
        };
        for (name, tool) in [("browser", Tool::Browser), ("computer", Tool::Computer)] {
            let input = json!({ "action": "call", "name": name, "arguments": { "action": "type", "text": SECRET } }).to_string();
            for title in [
                "unimux_more",
                "unimux_more (unimux)",
                "mcp__unimux__unimux_more: call",
                "Tool: mcp__unimux__unimux_more",
                "Do it",
            ] {
                assert_eq!(titled(title, &input), Some(tool), "{title}");
            }
            assert_eq!(titled(&format!("mcp__unimux__{name} (unimux)"), "{}"), Some(tool));
        }
        // The arguments first, and cut anywhere.
        for tool in ["browser", "computer"] {
            let whole =
                format!(r#"{{"arguments":{{"action":"type","text":"{SECRET}","element":1}},"name":"{tool}","action":"call"}}"#);
            for end in (0..=whole.len()).filter(|end| whole.is_char_boundary(*end)) {
                let (input, _) = hidden_of(None, "Do it", &format!("{}...", &whole[..end]), None);
                assert!(!input.contains("Zi"), "{input}");
            }
        }
        // Nobody can tell which of the two it is: nothing of a window stays.
        let cut = format!(r#"{{"arguments":{{"action":"type","text":"{SECRET}"#);
        let (_, result) = hidden_of(None, "unimux_more", &cut, Some(r#"{"step":{"kind":"typed"},"screen":"data:\nMail"}"#));
        assert_eq!(result.unwrap(), r#"{"step":{"kind":"typed"}}"#);
        // Of a tool of somebody else nothing is hidden, and of the others of unimux neither.
        for (title, input) in [
            ("Read a file", r#"{"name":"browser"}"#),
            ("Read a file", r#"{"name":"notes","action":"read"}"#),
            ("Run", "cargo test"),
            ("Run", r#"{"arguments":{"text":"buy milk"}}"#),
            ("Run", r#"{"arguments":{"text":"buy milk"},"name":"notes..."#),
            ("unimux_more (unimux)", r#"{"action":"call","name":"notes","arguments":{}}"#),
        ] {
            assert_eq!(titled(title, input), None, "{title} {input}");
        }
        assert_eq!(control_of(Some("other"), "unimux_more", r#"{"name":"browser","action":"call"}"#), None);
    }

    /// The step says that the agent looked at the program and how much it read. No word of the window stays.
    #[test]
    fn nothing_the_window_says_is_in_the_chat() {
        let call = r#"{"action":"call","name":"computer"}"#;
        let element = r#"a ,"screen":" b"#;
        for step in [
            json!({ "names": "data", "kind": "looked", "program": "Poczta", "size": 5120 }),
            json!({ "names": "data", "kind": "pressed", "program": "Poczta", "element": element }),
            json!({ "names": "data", "kind": "typed", "program": "Poczta", "text": "x", "mayBeSecret": true }),
        ] {
            let whole = json!({ "step": step, "screen": "data:\nMail \"Zwolnienie Kowalski\" \u{105}" }).to_string();
            let start = json!({ "step": step }).to_string();
            for end in (0..=whole.len()).filter(|end| whole.is_char_boundary(*end)) {
                for dots in ["", "..."] {
                    let kept = hidden("unimux_more", call, Some(&format!("{}{dots}", &whole[..end]))).1.unwrap();
                    assert!(!kept.contains("data:") && !kept.contains("Mail"), "{kept}");
                    assert!(end < start.len() + r#","screen":"#.len() || kept == start, "{kept}");
                }
            }
        }
        // Why nothing was done stays, and so does the answer of another tool.
        let why = "The user refused for Poczta.";
        assert_eq!(hidden("unimux_more", call, Some(why)).1.unwrap(), why);
        let page = r#"{"a":1,"screen":"1920 x 1080"}"#;
        assert_eq!(hidden("notes", "{}", Some(page)).1.unwrap(), page);
    }
}
