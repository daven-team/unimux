use unimux_browser::{Dialog, DialogKind, Step, StepKind};
use unimux_mcp::apptools::registry::BROWSER_GROUP;
use unimux_mcp::apptools::{APP_ACTIONS, FieldKind};

use super::*;

#[test]
fn an_action_is_read_as_it_was_called() {
    let read = |action: &str, args| action_of(action, &args).unwrap_or_else(|why| panic!("{action}: {why}"));
    let open = Action::Open { address: "https://a.b".into(), new_tab: true };
    assert_eq!(read("open", json!({ "url": "https://a.b", "newTab": true })), open);
    assert_eq!(read("tabs", json!({})), Action::Tabs);
    let look = Action::Look { tab: Some(2), find: Some("x".into()), page: Some(3) };
    assert_eq!(read("look", json!({ "tab": 2.0, "find": "x", "page": 3 })), look);
    assert_eq!(read("picture", json!({ "whole": true })), Action::Picture { tab: None, element: None, whole: true });
    assert_eq!(read("click", json!({ "element": 4, "tab": null })), Action::Click { tab: None, element: 4, double: false });
    let typed = Action::Type { tab: None, element: 4, text: " a\n".into(), replace: true };
    assert_eq!(read("type", json!({ "element": 4, "text": " a\n", "replace": true })), typed);
    assert_eq!(read("press", json!({ "key": "PageDown" })), Action::Press { tab: None, element: None, key: Key::PageDown });
    let select = Action::Select { tab: None, element: 4, option: "Large".into() };
    assert_eq!(read("select", json!({ "element": 4, "option": "Large" })), select);
    let scroll = Action::Scroll { tab: None, element: None, direction: Direction::Left, pages: 1 };
    assert_eq!(read("scroll", json!({ "direction": "left" })), scroll);
    let wait = Action::Wait { tab: None, text: Some("Done".into()), gone: true, seconds: 5 };
    assert_eq!(read("wait", json!({ "seconds": 5, "text": "Done", "gone": true })), wait);
    assert_eq!(read("go", json!({ "to": "reload" })), Action::Go { tab: None, to: Move::Reload });
    let upload = Action::Upload { tab: None, element: 4, paths: vec!["a.txt".into(), "b/c.txt".into()] };
    assert_eq!(read("upload", json!({ "element": 4, "paths": ["a.txt", "b/c.txt"] })), upload);
    assert_eq!(read("handOver", json!({ "reason": "code" })), Action::HandOver { tab: None, reason: Reason::Code });
    assert_eq!(read("close", json!({ "tab": 1 })), Action::Close { tab: Some(1) });
}

#[test]
fn what_is_missing_is_said_and_never_guessed() {
    for (action, args) in [
        ("open", json!({})),
        ("look", json!({ "tab": -1 })),
        ("click", json!({})),
        ("click", json!({ "element": 1.5 })),
        ("click", json!({ "element": 5_000_000_000_u64 })),
        ("type", json!({ "element": 1 })),
        ("type", json!({ "text": "x" })),
        ("press", json!({})),
        ("press", json!({ "key": "Control" })),
        ("select", json!({ "element": 1 })),
        ("scroll", json!({ "direction": "away" })),
        ("wait", json!({ "text": "x" })),
        ("go", json!({ "to": "home" })),
        ("upload", json!({ "element": 1 })),
        ("upload", json!({ "element": 1, "paths": [1] })),
        ("handOver", json!({})),
        ("evaluate", json!({ "script": "1" })),
    ] {
        assert!(action_of(action, &args).is_err(), "{action} {args}");
    }
}

/// The registry is what an agent reads, unimux-browser what is done: one list in both.
#[test]
fn each_choice_of_the_tool_is_one_of_the_browser() {
    let names = |action: &str, field: &str| {
        let def = APP_ACTIONS.iter().find(|def| def.group == BROWSER_GROUP && def.action == action).unwrap();
        let (_, kind, _) = def.fields.iter().find(|(name, _, _)| *name == field).unwrap();
        let FieldKind::Choice(names) = kind else { panic!("{action}.{field}") };
        names.to_vec()
    };
    assert_eq!(names("press", "key"), Key::ALL.iter().map(|one| one.as_str()).collect::<Vec<_>>());
    assert_eq!(names("scroll", "direction"), Direction::ALL.iter().map(|one| one.as_str()).collect::<Vec<_>>());
    assert_eq!(names("go", "to"), Move::ALL.iter().map(|one| one.as_str()).collect::<Vec<_>>());
    assert_eq!(names("handOver", "reason"), Reason::ALL.iter().map(|one| one.as_str()).collect::<Vec<_>>());
    // Every action has its place here.
    for def in APP_ACTIONS.iter().filter(|def| def.group == BROWSER_GROUP) {
        assert_ne!(action_of(def.action, &json!({})), Err(NOT_IMPLEMENTED.to_string()), "{}", def.action);
    }
}

#[test]
fn an_answer_has_the_step_first_and_the_words_of_the_page_last() {
    let mut outcome = Outcome {
        step: Step { site: Some("a.b".into()), element: Some("Buy".into()), ..Step::new(StepKind::Pressed) },
        tab: 1,
        url: "https://a.b/".into(),
        title: "A".into(),
        is_loading: false,
        dialog: Some(Dialog { kind: DialogKind::BeforeUnload, text: String::new() }),
        screen: "[1] button \"Buy\"".into(),
        jpeg: None,
    };
    let told = answer(outcome.clone()).to_string();
    assert!(told.starts_with(r#"{"step":{"kind":"pressed","site":"a.b","element":"Buy"},"tab":1,"#), "{told}");
    assert!(told.contains(r#""loading":false,"dialog":{"kind":"beforeunload","text":""},"screen":"#), "{told}");
    assert!(told.ends_with(&format!(r#""screen":"{FROM_PAGE}\n[1] button \"Buy\""}}"#)), "{told}");
    outcome.jpeg = Some(vec![1, 2, 3]);
    assert!(answer(outcome).to_string().contains("AQID"));
}
