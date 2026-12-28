use serde_json::json;

use super::*;

fn say(key: &str, params: &[(&str, &str)]) -> String {
    unimux_core::i18n::translate("pl", key, params)
}
fn option(id: &str, label: &str, kind: &str) -> Value {
    json!({ "id": id, "label": label, "kind": kind })
}
/// As the adapters of Claude and Codex offer it.
fn options() -> Value {
    json!([
        option("allowOnce", notices::ALLOW_ONCE, "allowOnce"),
        option("allowSession", "Zezwól w tej sesji", "allowSession"),
        option("deny", notices::DENY, "deny"),
    ])
}
fn asks(kind: &str, summary: &str, details: Value) -> Value {
    json!({ "requestId": "r1", "kind": kind, "summary": summary, "details": details, "options": options() })
}
fn command(command: &str) -> Value {
    asks("command", command, json!({ "command": command, "cwd": "C:/atlas" }))
}
fn open(request: Value) -> OpenApproval {
    OpenApproval { thread: unimux_chat::ThreadId("t".into()), request: serde_json::from_value(request).unwrap() }
}
fn drawn(request: Value) -> Drawn {
    of_request(&open(request), &["C:/atlas"], &say)
}
fn with(mut request: Value, key: &str, value: Value) -> Value {
    request[key] = value;
    request
}
/// The only button opens unimux.
fn is_only_shown(card: &Drawn) -> bool {
    card.choices.len() == 1 && card.choices[0].press == Press::Show
}

#[test]
fn a_short_command_is_shown_whole_and_can_be_allowed_this_once() {
    let card = drawn(command("npm run build"));
    assert_eq!((card.lead.as_deref(), card.text.as_str()), (Some("Chce uruchomić polecenie"), "npm run build"));
    let labels: Vec<&str> = card.choices.iter().map(|c| c.label.as_str()).collect();
    assert_eq!(labels, ["Odmów", "Pokaż", "Zezwól"]);
    let ids: Vec<Option<&str>> =
        card.choices.iter().map(|c| if let Press::Chat(_, d) = &c.press { Some(d.option_id.as_str()) } else { None }).collect();
    assert_eq!(ids, [Some("deny"), None, Some("allowOnce")], "never for the session");
}

/// Above all: whatever is not on the short list has no answer on the desktop.
#[test]
fn nothing_outside_the_list_can_be_answered() {
    let base = || command("ls");
    let details = |extra: Value| {
        let mut all = json!({ "command": "ls", "cwd": "C:/atlas" });
        all.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        with(base(), "details", all)
    };
    let tool = |name: &str, input: Value| asks("tool", name, json!({ "tool": name, "input": input }));
    let secret = format!("curl -H 'Authorization: Bearer {}'", "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6");
    let cases = [
        ("a change of files", asks("fileChange", "a.ts", json!({ "changes": [{ "path": "a.ts" }] }))),
        ("a plan", asks("plan", "Plan", json!({ "plan": "1. ..." }))),
        ("permissions", asks("permissions", "More", Value::Null)),
        ("unimux itself", with(base(), "app", json!({ "titleKey": "Zezwól" }))),
        ("seven lines", command("a\nb\nc\nd\ne\nf\ng")),
        ("too long", command(&"x".repeat(CODE_LINE * LINES + 1))),
        ("a secret", command(&secret)),
        ("a hidden sign", command("ls \u{202E}txt.exe")),
        ("a control sign", command("ls \u{1b}[2K")),
        ("nothing", command("  ")),
        ("in another folder", details(json!({ "cwd": "C:/else" }))),
        ("without a folder", details(json!({ "cwd": null }))),
        ("in the background", details(json!({ "run_in_background": true }))),
        ("without the sandbox", details(json!({ "dangerouslyDisableSandbox": true }))),
        ("something new", details(json!({ "networkAccess": { "host": "x" } }))),
        ("a long reason", details(json!({ "description": "word ".repeat(60) }))),
        ("a list of words", with(base(), "details", json!({ "command": ["ls"], "cwd": "C:/atlas" }))),
        (
            "words of the agent",
            with(base(), "options", json!([option("allowOnce", "Yes", "allowOnce"), option("deny", "No", "deny")])),
        ),
        ("two kinds of yes", {
            let two = [
                option("allowOnce", notices::ALLOW_ONCE, "allowOnce"),
                option("b", "B", "allowOnce"),
                option("deny", notices::DENY, "deny"),
            ];
            with(base(), "options", json!(two))
        }),
        ("no way to refuse", with(base(), "options", json!([option("allowOnce", notices::ALLOW_ONCE, "allowOnce")]))),
        ("a tool of unimux", tool("mcp__unimux__close_grid", json!({ "id": "1" }))),
        ("a tool with a list", tool("Edit", json!({ "edits": [1] }))),
        ("a tool with more details", asks("tool", "Fetch", json!({ "tool": "Fetch", "input": {}, "server": "x" }))),
        ("a tool with another name", asks("tool", "Fetch", json!({ "input": {} }))),
        ("a text that looks like two", tool("Fetch", json!({ "url": "a\nmode: safe" }))),
    ];
    for (name, request) in cases {
        let card = drawn(request);
        assert!(is_only_shown(&card), "{name}: {card:?}");
    }
}

#[test]
fn what_cannot_be_answered_is_short_and_shows_what_is_hidden() {
    let long = drawn(command(&"abc ".repeat(200)));
    assert!(long.cut && long.text.ends_with("...") && lines_of(&long.text, CODE_LINE) <= SHORT);
    assert_eq!(drawn(command("ls \u{202E}a")).text, "ls <U+202E>a");
    let files = drawn(asks("fileChange", "2", json!({ "changes": [{ "path": "a.ts" }, { "path": "b.ts" }] })));
    assert_eq!((files.lead.as_deref(), files.text.as_str()), (Some("Chce zmienić pliki"), "a.ts\nb.ts"));
    let plan = drawn(asks("plan", "## The way there", json!({})));
    assert_eq!((plan.lead.as_deref(), plan.text.as_str()), (Some("Chce zatwierdzenia planu"), "The way there"));
    let access = drawn(asks("permissions", "Sieć", Value::Null));
    assert_eq!((access.lead.as_deref(), access.text.as_str()), (Some("Chce więcej uprawnień"), "Sieć"));
}

/// The card in the chat says that the code goes nowhere else.
#[test]
fn a_question_with_a_code_shows_none_of_it() {
    let app = json!({
        "titleKey": "{name} chce nacisnąć „{button}” w programie „{program}”",
        "params": { "name": "Claude", "button": "Copy 493817", "program": "Bank" },
        "lines": [{ "key": "Wiersz: „{text}”", "params": { "text": "493 817" } }],
    });
    let mut ask = open(with(asks("tool", "Claude presses Copy 493817 in Bank", Value::Null), "app", app));
    let mut said = |may_be_secret| {
        // Never on its way to a window or a file.
        ask.request.app.as_mut().unwrap().may_be_secret = may_be_secret;
        let card = of_request(&ask, &[], &say);
        assert!(is_only_shown(&card));
        format!("{}\n{}", card.lead.unwrap(), card.text)
    };
    let whole = said(false);
    assert!(whole.contains("Copy 493817") && whole.contains("493 817"), "{whole}");
    let hidden = said(true);
    assert!(!hidden.contains("817") && hidden.contains("Claude") && hidden.contains("Bank"), "{hidden}");
}

#[test]
fn what_the_agent_says_about_a_command_stands_below_it() {
    let request =
        json!({ "command": "ls", "cwd": "C:/atlas/", "description": "Lists the files", "timeout": 5000, "reason": null });
    let card = drawn(with(command("ls"), "details", request));
    assert_eq!(card.note.as_deref(), Some("Lists the files\nNajdłużej 5 s"));
    assert!(card.can(ButtonKind::Allow));
    let limit = |ms: Value| drawn(with(command("ls"), "details", json!({ "command": "ls", "cwd": "C:/atlas", "timeout": ms })));
    for (ms, said) in [(600_000, "10 min"), (5_400_000, "1 h 30 min"), (1_500, "1 s 500 ms"), (0, "0 s")] {
        assert_eq!(limit(json!(ms)).note, Some(format!("Najdłużej {said}")));
    }
    for odd in [json!(-1), json!(1.5), json!("60s")] {
        assert!(is_only_shown(&limit(odd)));
    }
}

#[test]
fn a_tool_with_short_arguments_can_be_allowed() {
    let input = json!({ "url": "https://example.com", "count": 3, "deep": false, "word": "3" });
    let card = drawn(asks("tool", "WebFetch", json!({ "tool": "WebFetch", "input": input })));
    assert_eq!(card.lead.as_deref(), Some("Chce skorzystać z internetu"));
    let mut lines: Vec<&str> = card.text.lines().collect();
    lines.sort_unstable();
    assert_eq!(lines, ["count: 3", "deep: false", "url: https://example.com", "word: \"3\""]);
    assert!(card.can(ButtonKind::Allow));
    // A tool of a server has no such words: its consent names it whole.
    let card = drawn(asks("tool", "github: get_me", json!({ "tool": "mcp__github__get_me", "input": {} })));
    assert_eq!(card.lead.as_deref(), Some("Chce użyć narzędzia: github: get_me"));
    assert!(card.can(ButtonKind::Allow));
}

fn one(text: &str, choices: &[&str]) -> Value {
    json!({ "id": "q", "text": text, "choices": choices, "choiceDescriptions": { "CSV": "Jeden plik" } })
}
fn free(questions: Value) -> Value {
    let options = json!([option("answer", "Odpowiedz", "answer"), option("cancel", "Anuluj", "cancel")]);
    json!({ "requestId": "r2", "kind": "question", "summary": "W jakim formacie?", "options": options, "questions": questions })
}

#[test]
fn a_question_with_up_to_four_choices_has_them_as_buttons() {
    let card = drawn(free(json!([one("W jakim formacie?", &["CSV", "XLSX"])])));
    assert_eq!(card.text, "W jakim formacie?");
    let labels: Vec<(&str, Option<&str>)> = card.choices.iter().map(|c| (c.label.as_str(), c.hint.as_deref())).collect();
    assert_eq!(labels, [("CSV", Some("Jeden plik")), ("XLSX", None), ("Pokaż", None)]);
    let Press::Chat(_, decision) = &card.choices[1].press else { panic!("no answer") };
    assert_eq!(decision.option_id, "answer");
    assert_eq!(decision.answers, Some(BTreeMap::from([("q".to_string(), Answer::One("XLSX".into()))])));
}

#[test]
fn every_other_question_is_answered_in_unimux() {
    let q = |key: &str, value: Value| with(one("Co?", &["A", "B"]), key, value);
    let cases = [
        ("two questions", json!([one("A?", &["a"]), one("B?", &["b"])])),
        ("five choices", json!([one("Co?", &["1", "2", "3", "4", "5"])])),
        ("free text", json!([{ "id": "q", "text": "Co?" }])),
        ("several answers", json!([q("multiSelect", json!(true))])),
        ("a password", json!([q("secret", json!(true))])),
        ("twice the same", json!([one("Co?", &["A", "A"])])),
        ("a hidden sign", json!([one("Co?", &["A", "A\u{200B}"])])),
        ("a long choice", json!([one("Co?", &["A", &"word ".repeat(20)])])),
        ("a long question", json!([one(&"word ".repeat(80), &["A"])])),
        ("none", json!([])),
    ];
    for (name, questions) in cases {
        assert!(is_only_shown(&drawn(free(questions))), "{name}");
    }
    let form = with(free(json!([one("Co?", &["A"])])), "details", json!({ "requestedSchema": {} }));
    assert!(is_only_shown(&drawn(form)), "a form of a server");
}

#[test]
fn an_answer_needs_the_same_request_and_its_option() {
    let asked = open(command("ls"));
    let decision = |id: &str| ApprovalDecision { option_id: id.into(), ..Default::default() };
    assert!(still_waits(std::slice::from_ref(&asked), &asked, &decision("allowOnce")));
    assert!(still_waits(std::slice::from_ref(&asked), &asked, &decision("deny")));
    for id in ["allowSession", "nothing", ""] {
        assert!(!still_waits(std::slice::from_ref(&asked), &asked, &decision(id)), "{id}");
    }
    assert!(!still_waits(&[], &asked, &decision("allowOnce")), "answered in the app");
    assert!(!still_waits(&[open(command("rm x"))], &asked, &decision("allowOnce")), "the same number, another command");
}
