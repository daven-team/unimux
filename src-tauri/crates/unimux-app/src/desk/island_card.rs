//! What a request looks like on the island, and what may be said to it there. Pure.
//!
//! An answer on the desktop is a consent, so everything is refused that is not on the short list: a command or a tool of an
//! agent whose words we write ourselves, whole and short, and one question with up to four choices. The rest is only shown,
//! with one button that opens unimux.

use std::collections::BTreeMap;

use serde_json::{Map, Value};
use unimux_chat::redact::mask;
use unimux_chat::{Answer, ApprovalDecision, ApprovalKind, ApprovalRequest, OpenApproval, OptionKind, notices};

use super::view::ButtonKind;

/// The most lines of a request that may be answered.
const LINES: usize = 6;
/// The lines of one that is only shown.
const SHORT: usize = 4;
/// The signs of a finished answer: three lines.
const ANSWER: usize = 150;
/// The most choices of a question.
const CHOICES: usize = 4;
/// Signs in a line: of a command, whose signs are all as wide, and of a text, counted with its widest letters in mind.
/// `island.css` breaks both in lines of 344 and 368 px.
const CODE_LINE: usize = 46;
const TEXT_LINE: usize = 46;
/// What the question and its choices may take of the highest card, in px.
const ROOM: usize = 240;
const LINE_PX: usize = 18;
/// A choice with one line, and the gap to the next.
const CHOICE_PX: usize = 34;

/// The words of the app: a Polish key and its values.
pub type Say<'a> = &'a dyn Fn(&str, &[(&str, &str)]) -> String;

/// What a button does. It never leaves Rust: the page knows its number alone.
#[derive(Debug, Clone, PartialEq)]
pub enum Press {
    /// The answer to a request of a chat, as it was drawn.
    Chat(Box<OpenApproval>, ApprovalDecision),
    /// Keys for the question of a CLI in a cell, by the same way as the buttons of a notification.
    Cell {
        cell: String,
        token: String,
        allow: bool,
        /// The command the card showed: the window types nothing unless its terminal shows the same.
        command: String,
    },
    Show,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Choice {
    pub kind: ButtonKind,
    pub label: String,
    pub hint: Option<String>,
    pub press: Press,
}

/// A request as the card draws it.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Drawn {
    pub lead: Option<String>,
    pub text: String,
    pub mono: bool,
    pub cut: bool,
    /// What the agent says about it.
    pub note: Option<String>,
    pub choices: Vec<Choice>,
}

impl Drawn {
    /// Without an answer.
    pub fn shown(say: Say, lead: Option<String>, text: &str, mono: bool) -> Self {
        let masked = mask(text.trim());
        let (text, cut) = shortened(&visible(&masked), if mono { CODE_LINE } else { TEXT_LINE }, SHORT);
        Drawn { lead, text, mono, cut, note: None, choices: vec![show(say)] }
    }

    /// The last words of a finished answer, with the way to answer them.
    pub fn answer(say: Say, text: &str) -> Self {
        let reply = Choice { label: say("Odpowiedz", &[]), ..show(say) };
        Drawn { text: one_line(text, ANSWER), choices: vec![reply], ..Drawn::default() }
    }

    #[cfg(test)]
    pub fn can(&self, kind: ButtonKind) -> bool {
        self.choices.iter().any(|choice| choice.kind == kind)
    }
}

fn show(say: Say) -> Choice {
    Choice { kind: ButtonKind::Show, label: say("Pokaż", &[]), hint: None, press: Press::Show }
}

/// Signs that show nothing or turn the text around, as their code: nothing may look different from what runs.
pub fn visible(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut before = ' ';
    for c in text.replace("\r\n", "\n").chars() {
        // What draws an emoji.
        let is_drawn = matches!(c, '\u{FE0F}' | '\u{200D}') && before >= '\u{2190}';
        if c == '\n' || c == '\t' || is_drawn || !is_hidden(c) {
            out.push(c);
        } else {
            out.push_str(&format!("<U+{:04X}>", c as u32));
        }
        before = c;
    }
    out
}

/// Control and format characters, line and paragraph separators, blanks with a width and what a font may leave out.
fn is_hidden(c: char) -> bool {
    c.is_control()
        || matches!(c as u32,
            0xAD | 0x34F | 0x600..=0x605 | 0x61C | 0x6DD | 0x70F | 0x890..=0x891 | 0x8E2 | 0x115F..=0x1160 | 0x17B4..=0x17B5
            | 0x180B..=0x180F | 0x2000..=0x200F | 0x2028..=0x202F | 0x205F..=0x206F | 0x2800 | 0x3000 | 0x3164
            | 0xFE00..=0xFE0F | 0xFEFF | 0xFFA0 | 0xFFF0..=0xFFFB | 0x110BD | 0x110CD | 0x13430..=0x1343F
            | 0x1BCA0..=0x1BCA3 | 0x1D173..=0x1D17A | 0xE0000..=0xE0FFF)
}

/// How many places of a line a sign takes.
fn width(c: char) -> usize {
    match c {
        '\t' => 8,
        _ if (c as u32) < 0x1100 => 1,
        _ => 2,
    }
}

/// The lines `text` takes when each has room for `room` signs and a line ends anywhere.
fn lines_of(text: &str, room: usize) -> usize {
    text.split('\n').map(|line| line.chars().map(width).sum::<usize>().div_ceil(room).max(1)).sum()
}

/// The lines a text takes when they end between words.
fn wrapped(text: &str, room: usize) -> usize {
    let line = |line: &str| {
        let (mut lines, mut at) = (1, 0);
        for word in line.split(' ') {
            let long: usize = word.chars().map(width).sum();
            if at > 0 && at + 1 + long > room {
                lines += 1;
                at = 0;
            }
            if long > room {
                lines += long / room;
                at = long % room;
            } else {
                at += long + usize::from(at > 0);
            }
        }
        lines
    };
    text.split('\n').map(line).sum()
}

/// At most `most` lines, with three dots where something is missing.
fn shortened(text: &str, room: usize, most: usize) -> (String, bool) {
    if lines_of(text, room) <= most {
        return (text.to_string(), false);
    }
    let mut out = String::new();
    for c in text.chars() {
        out.push(c);
        if lines_of(&format!("{out}..."), room) > most {
            out.pop();
            break;
        }
    }
    (format!("{}...", out.trim_end()), true)
}

/// Whole on one line of the card.
pub fn one_line(text: &str, most: usize) -> String {
    let text = visible(&text.split_whitespace().collect::<Vec<_>>().join(" "));
    if text.chars().count() <= most {
        return text;
    }
    format!("{}...", text.chars().take(most - 3).collect::<String>().trim_end())
}

/// The folders a chat works in: a command in another one says so in unimux.
pub fn same_folder(a: &str, b: &str) -> bool {
    let plain = |path: &str| {
        let path = path.replace('\\', "/");
        let path = path.strip_prefix("//?/").unwrap_or(&path).trim_end_matches('/').to_string();
        if cfg!(windows) { path.to_lowercase() } else { path }
    };
    plain(a) == plain(b)
}

/// The two options of a plain "yes, this once" and "no", when the request has exactly those of our adapters: an agent that
/// brings its own names could call anything a single yes.
fn yes_and_no(request: &ApprovalRequest) -> Option<(String, String)> {
    let mut once = request.options.iter().filter(|o| o.kind == OptionKind::AllowOnce);
    let (yes, more) = (once.next()?, once.next());
    let is_ours = yes.id == "allowOnce" && yes.label == notices::ALLOW_ONCE && yes.label_params.is_empty();
    let no = request.options.iter().find(|o| o.kind == OptionKind::Deny && o.id == "deny" && o.label == notices::DENY)?;
    (more.is_none() && is_ours).then(|| (yes.id.clone(), no.id.clone()))
}

/// "No" stands apart from "yes", with the way to unimux between them.
pub fn consent(say: Say, yes: Press, no: Press) -> Vec<Choice> {
    let choice = |kind, label: &str, press| Choice { kind, label: say(label, &[]), hint: None, press };
    vec![choice(ButtonKind::Deny, "Odmów", no), show(say), choice(ButtonKind::Allow, "Zezwól", yes)]
}

/// Whether nothing of `text` is hidden, masked or missing on the card.
fn is_whole(text: &str, room: usize) -> bool {
    !text.trim().is_empty() && mask(text) == text && visible(text) == *text && lines_of(text, room) <= LINES
}

/// "1 h 30 min"; the units are the same in every language.
fn duration(ms: u64) -> String {
    let parts = [(3_600_000, "h"), (60_000, "min"), (1_000, "s"), (1, "ms")];
    let mut left = ms;
    let mut said = Vec::new();
    for (unit, name) in parts {
        if left >= unit {
            said.push(format!("{} {name}", left / unit));
            left %= unit;
        }
    }
    if said.is_empty() { "0 s".into() } else { said.join(" ") }
}

/// What an agent says about its command, and how long it may run: one line each. `None`: there is more to it.
fn said_with(details: &Map<String, Value>, say: Say) -> Option<Option<String>> {
    let mut said = Vec::new();
    for (name, value) in details {
        match (name.as_str(), value) {
            ("command" | "cwd", _) | (_, Value::Null) => {}
            ("description" | "reason", Value::String(text)) => {
                let text = text.trim();
                if visible(text) != text || text.contains(['\n', '\t']) || mask(text) != text || wrapped(text, TEXT_LINE) > 2 {
                    return None;
                }
                if !text.is_empty() {
                    said.push(text.to_string());
                }
            }
            ("timeout", ms) => said.push(say("Najdłużej {time}", &[("time", &duration(ms.as_u64()?))])),
            _ => return None,
        }
    }
    let note = said.join("\n");
    Some((!note.is_empty()).then_some(note))
}

/// The command alone when that is all there is to a call: with what the agent says about it.
pub fn plain_command(input: &Value, say: Say) -> Option<(String, Option<String>)> {
    let details = input.as_object()?;
    let command = details.get("command")?.as_str()?;
    is_whole(command, CODE_LINE).then_some(())?;
    Some((command.to_string(), said_with(details, say)?))
}

/// The arguments of a tool, a line each; `None` for any that need more than that.
fn arguments(input: &Value) -> Option<String> {
    let line = |(name, value): (&String, &Value)| {
        let is_name =
            !name.is_empty() && name.len() <= 40 && name.chars().all(|c| c.is_ascii_alphanumeric() || "_.$-".contains(c));
        let value = match value {
            Value::Object(_) | Value::Array(_) => return None,
            // Two spaces could push its end to where it reads as another argument.
            Value::String(text) if text.contains(['\n', '\t']) || text.contains("  ") => return None,
            Value::String(text) => {
                let looks_else = text != text.trim() || text.is_empty() || matches!(text.as_str(), "true" | "false" | "null");
                let starts_else = text.starts_with(|c: char| c.is_ascii_digit() || "\"'[{+-".contains(c));
                if looks_else || starts_else { value.to_string() } else { text.clone() }
            }
            _ => value.to_string(),
        };
        is_name.then(|| format!("{name}: {value}"))
    };
    let lines: Option<Vec<String>> = input.as_object()?.iter().map(line).collect();
    lines.map(|lines| lines.join("\n"))
}

/// Tools of unimux itself run others or change unimux.
fn is_own_tool(name: &str) -> bool {
    let name = name.to_lowercase();
    name.starts_with("mcp__unimux") || name.starts_with("unimux")
}

/// What an agent wants with a tool that every CLI brings, and what the tool is called when it only stands for what was asked.
/// Beside `TOOL_WORDS` of `src/shared/stateMarks.ts`.
fn tool_words(name: &str) -> Option<(&'static str, &'static str)> {
    Some(match name {
        "Bash" | "PowerShell" | "shell" | "local_shell" | "exec_command" => ("Chce uruchomić polecenie", "polecenie"),
        "Edit" | "Write" | "MultiEdit" | "NotebookEdit" | "apply_patch" => ("Chce zmienić pliki", "zmiana pliku"),
        "WebFetch" | "WebSearch" => ("Chce skorzystać z internetu", "internet"),
        "Read" | "NotebookRead" | "Glob" | "Grep" | "LS" => ("Chce odczytać pliki", "odczyt pliku"),
        "Skill" => ("Chce użyć umiejętności", "umiejętność"),
        "Task" | "Agent" => ("Chce uruchomić innego agenta", "inny agent"),
        "ExitPlanMode" => ("Chce zatwierdzenia planu", "plan działania"),
        _ => return None,
    })
}

/// What an agent wants to do with a tool: in people's words, and any tool of a server by its exact name, as a consent has to
/// name it.
pub fn tool_lead(name: &str, say: Say) -> String {
    match tool_words(name) {
        Some((lead, _)) => say(lead, &[]),
        None => say("Chce użyć narzędzia: {name}", &[("name", name)]),
    }
}

/// What a chat asked for, in one line: its command, file or plan as it is, a tool alone (`WebFetch`, `github: create_issue`) in
/// people's words. As `requestText` of `src/shared/stateMarks.ts`.
pub fn what_text(what: &str, say: Say) -> String {
    if let Some((_, word)) = tool_words(what) {
        return say(word, &[]);
    }
    let is_name = |part: &str| !part.is_empty() && part.chars().all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c));
    match what.split_once(": ").filter(|(server, tool)| is_name(server) && is_name(tool)) {
        Some(("unimux", _)) => say("działanie w unimux", &[]),
        Some((server, _)) => say("narzędzie {name}", &[("name", server)]),
        None => what.to_string(),
    }
}

/// A request of a chat. `folders`: where it works.
pub fn of_request(ask: &OpenApproval, folders: &[&str], say: Say) -> Drawn {
    let request = &ask.request;
    let details = &request.details;
    let answer = |id: &str| Press::Chat(Box::new(ask.clone()), ApprovalDecision { option_id: id.into(), ..Default::default() });
    if let Some(app) = &request.app {
        // The desktop is seen by whoever stands at it, and in every recording of the screen: a code is only in the card of the chat.
        let app = if app.may_be_secret { &unimux_chat::typed::masked(app) } else { app };
        let values =
            |params: &BTreeMap<String, String>| params.iter().map(|(k, v)| (k.clone(), one_line(v, 80))).collect::<Vec<_>>();
        let words = |key: &str, params: &BTreeMap<String, String>| {
            let values = values(params);
            say(key, &values.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect::<Vec<_>>())
        };
        let lines: Vec<String> = app.lines.iter().map(|line| words(&line.key, &line.params)).collect();
        return Drawn::shown(say, Some(words(&app.title_key, &app.params)), &lines.join("\n"), false);
    }
    match request.kind {
        ApprovalKind::Command => {
            let lead = Some(say("Chce uruchomić polecenie", &[]));
            let command = details["command"].as_str().unwrap_or(&request.summary);
            let is_here = details["cwd"].as_str().is_some_and(|cwd| folders.iter().any(|folder| same_folder(cwd, folder)));
            if let (true, Some((text, note)), Some((yes, no))) = (is_here, plain_command(details, say), yes_and_no(request)) {
                let choices = consent(say, answer(&yes), answer(&no));
                return Drawn { lead, text, mono: true, cut: false, note, choices };
            }
            Drawn::shown(say, lead, command, true)
        }
        ApprovalKind::Tool => {
            let name = one_line(&request.summary, 60);
            let lead = Some(tool_lead(&name, say));
            let is_exact = details.as_object().is_some_and(|d| d.len() == 2 && d.contains_key("tool") && d.contains_key("input"));
            let tool = details["tool"].as_str().filter(|_| is_exact);
            let text = tool.and_then(|_| arguments(&details["input"]));
            let is_named = visible(&request.summary) == name;
            if let (Some(tool), Some(text), Some((yes, no))) = (tool, &text, yes_and_no(request))
                && (text.is_empty() || is_whole(text, CODE_LINE))
                && is_named
                && !is_own_tool(tool)
                && !is_own_tool(&request.summary)
            {
                let choices = consent(say, answer(&yes), answer(&no));
                return Drawn { lead, text: text.clone(), mono: true, cut: false, note: None, choices };
            }
            Drawn::shown(say, lead, &text.unwrap_or_default(), true)
        }
        ApprovalKind::FileChange => {
            let of = |key: &str, path: fn(&Value) -> Option<&str>| {
                details[key].as_array().into_iter().flatten().filter_map(path).map(str::to_string).collect::<Vec<_>>()
            };
            let mut paths = of("changes", |change| change["path"].as_str());
            if paths.is_empty() {
                paths = of("paths", Value::as_str);
            }
            let text = if paths.is_empty() { request.summary.clone() } else { paths.join("\n") };
            Drawn::shown(say, Some(say("Chce zmienić pliki", &[])), &text, true)
        }
        ApprovalKind::Plan | ApprovalKind::Permissions => {
            let is_plan = request.kind == ApprovalKind::Plan;
            let lead = if is_plan { "Chce zatwierdzenia planu" } else { "Chce więcej uprawnień" };
            // The heading of a plan, without the sign of Markdown.
            let text = request.summary.trim_start().trim_start_matches('#');
            Drawn::shown(say, Some(say(lead, &[])), text, false)
        }
        ApprovalKind::Question => question(ask, say),
    }
}

fn question(ask: &OpenApproval, say: Say) -> Drawn {
    let request = &ask.request;
    let questions = request.questions.as_deref().unwrap_or_default();
    let text = questions.first().map_or(request.summary.as_str(), |q| q.text.as_str());
    let lead = Some(say("Ma pytanie", &[]));
    let is_form = !request.details["requestedSchema"].is_null();
    let option = request.options.iter().find(|o| o.kind == OptionKind::Answer);
    let ([one], Some(choices), Some(option), false) =
        (questions, questions.first().and_then(|q| q.choices.as_ref()), option, is_form)
    else {
        return Drawn::shown(say, lead, text, false);
    };
    let label = |choice: &str| {
        visible(choice) == choice && !choice.trim().is_empty() && wrapped(choice, 40) == 1 && !choice.contains('\n')
    };
    let hint = |choice: &String| one.choice_descriptions.get(choice).map(|hint| hint.trim()).filter(|hint| !hint.is_empty());
    let hint_lines = |choice: &String| hint(choice).map_or(0, |hint| wrapped(hint, TEXT_LINE));
    let height = LINE_PX * wrapped(text, TEXT_LINE) + choices.iter().map(|c| CHOICE_PX + LINE_PX * hint_lines(c)).sum::<usize>();
    let is_plain = |text: &str| mask(text) == text && visible(text) == text;
    let may = !one.multi_select
        && !one.secret
        && (1..=CHOICES).contains(&choices.len())
        && choices.iter().enumerate().all(|(n, choice)| label(choice) && !choices[..n].contains(choice))
        && choices.iter().filter_map(hint).all(is_plain)
        && is_plain(text)
        && !text.trim().is_empty()
        && wrapped(text, TEXT_LINE) <= LINES
        && height <= ROOM;
    if !may {
        return Drawn::shown(say, lead, text, false);
    }
    let pick = |choice: &String| {
        let answers = BTreeMap::from([(one.id.clone(), Answer::One(choice.clone()))]);
        let decision = ApprovalDecision { option_id: option.id.clone(), answers: Some(answers), ..Default::default() };
        let press = Press::Chat(Box::new(ask.clone()), decision);
        Choice { kind: ButtonKind::Choice, label: choice.clone(), hint: hint(choice).map(str::to_string), press }
    };
    let choices = choices.iter().map(pick).chain([show(say)]).collect();
    // The question speaks for itself.
    Drawn { lead: None, text: text.trim().to_string(), mono: false, cut: false, note: None, choices }
}

/// Whether the request that was drawn still waits, just as it was, and still has the option that was pressed. The broker takes
/// an unknown option for a refusal, so it cannot be asked.
pub fn still_waits(open: &[OpenApproval], drawn: &OpenApproval, decision: &ApprovalDecision) -> bool {
    let may = |kind| match kind {
        OptionKind::AllowOnce | OptionKind::Deny => decision.answers.is_none(),
        OptionKind::Answer => decision.answers.is_some(),
        _ => false,
    };
    open.iter().any(|now| now == drawn && now.request.options.iter().any(|o| o.id == decision.option_id && may(o.kind)))
}

#[cfg(test)]
#[path = "island_card_tests.rs"]
mod tests;
