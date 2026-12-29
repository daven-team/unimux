//! The mapper against the frames of a Claude process: the plan's cases, the shapes a session can surprise with, and the
//! recorded streams under `test/fixtures/claude-stream-json`. The `fake-<version>` folder there holds the stdout of
//! fake-claude; a recording of a signed-in CLI goes into a folder of its own next to it.
use serde_json::{Value, json};
use unimux_core::usage::TokenCounts;

use super::*;
use crate::adapter::{Attachment, AttachmentKind, ChatErrorCode, UserInput};
use crate::content::tests::{encoded, png, seen};
use crate::event::{FailKind, FileChangeKind, LimitWindow, SubagentStatus, TurnOrigin, TurnStatus};
use crate::testing::fixtures;

fn mapper() -> ClaudeMapper {
    ClaudeMapper::new("/p".into())
}

fn feed(m: &mut ClaudeMapper, frame: Value) -> Vec<ThreadEvent> {
    m.on_line(&frame.to_string())
}

fn assistant(content: Value) -> Value {
    json!({ "type": "assistant", "parent_tool_use_id": null, "message": { "id": "msg_1", "role": "assistant", "content": content } })
}

fn assistant_tool_use(id: &str, name: &str, input: Value) -> String {
    assistant(json!([{ "type": "tool_use", "id": id, "name": name, "input": input }])).to_string()
}

fn tool_result(id: &str, content: Value, is_error: bool, output: Value) -> Value {
    json!({ "type": "user", "parent_tool_use_id": null, "tool_use_result": output,
        "message": { "role": "user", "content": [{ "type": "tool_result", "tool_use_id": id, "content": content, "is_error": is_error }] } })
}

fn stream(event: Value) -> Value {
    json!({ "type": "stream_event", "parent_tool_use_id": null, "event": event })
}

/// The one completed item in `events`.
fn completed(events: &[ThreadEvent]) -> &ItemBody {
    match events {
        [ThreadEvent::ItemCompleted { item }] => {
            assert!(item.ended_at.is_some());
            &item.body
        }
        other => panic!("one completed item: {other:?}"),
    }
}

fn status_of(events: &[ThreadEvent]) -> &TurnStatus {
    match events.last() {
        Some(ThreadEvent::TurnEnded { status, .. }) => status,
        other => panic!("a turn end: {other:?}"),
    }
}

#[test]
fn init_maps_to_session_ready() {
    let mut m = ClaudeMapper::new("/p".into());
    let ev = m.on_line(r#"{"type":"system","subtype":"init","session_id":"s1","model":"claude-x","cwd":"/p","tools":[]}"#);
    assert!(
        matches!(&ev[..], [ThreadEvent::SessionReady { provider_session_id, model: Some(model), .. }] if provider_session_id == "s1" && model == "claude-x")
    );
    assert_eq!(m.session_id(), Some("s1"));
}

#[test]
fn init_comes_with_every_turn_and_reports_only_changes() {
    let init = |model: &str| json!({ "type": "system", "subtype": "init", "session_id": "s1", "model": model, "cwd": "/p" });
    let mut m = mapper();
    assert_eq!(feed(&mut m, init("a")).len(), 1);
    assert!(feed(&mut m, init("a")).is_empty());
    assert!(matches!(&feed(&mut m, init("b"))[..], [ThreadEvent::SessionReady { model: Some(model), .. }] if model == "b"));
}

#[test]
fn a_turn_after_a_result_is_announced_with_its_origin() {
    let init = json!({ "type": "system", "subtype": "init", "session_id": "s1", "model": "a" });
    let mut m = mapper();
    feed(&mut m, init.clone());
    // The CLI also counts what it queued itself, so only a message of ours that is still unread makes it the turn of one.
    for (message, queued, expected) in
        [(Some("one"), 1, TurnOrigin::Queue), (None, 1, TurnOrigin::Agent), (Some("two"), 0, TurnOrigin::Agent)]
    {
        message.iter().for_each(|text| m.steered(text.to_string(), crate::testing::input(text)));
        feed(&mut m, json!({ "type": "result", "subtype": "success", "is_error": false, "queued_turn_count": queued }));
        let ev = feed(&mut m, init.clone());
        assert!(matches!(&ev[..], [ThreadEvent::TurnStarted { origin, .. }] if *origin == expected), "{ev:?}");
    }
}

#[test]
fn a_message_into_a_turn_is_read_between_a_tool_and_the_next_request_or_starts_the_next_turn() {
    let steered = |texts: &[&str]| {
        let mut m = mapper();
        texts.iter().for_each(|text| m.steered(text.to_string(), crate::testing::input(text)));
        m
    };
    let left = |m: &mut ClaudeMapper| m.take_unread(true).into_iter().map(|input| input.text).collect::<Vec<_>>();
    let begins = |id: &str| json!({ "type": "stream_event", "event": { "type": "message_start", "message": { "id": id } } });
    let returned = |id: &str| json!({ "type": "user", "message": { "role": "user", "content": [{ "type": "tool_result", "tool_use_id": id, "content": "ok" }] } });
    let result = |queued: u64| json!({ "type": "result", "subtype": "success", "is_error": false, "queued_turn_count": queued });

    let mut m = steered(&[]);
    m.on_line(&assistant_tool_use("t", "Bash", json!({ "command": "ls" })));
    m.steered("one".into(), crate::testing::input("one"));
    feed(&mut m, begins("m2"));
    assert_eq!(m.unread(), 1, "the request was on its way before the tool returned");
    feed(&mut m, returned("t"));
    m.steered("two".into(), crate::testing::input("two"));
    assert_eq!(m.unread(), 2);
    feed(&mut m, begins("m3"));
    assert_eq!(left(&mut m), ["two"]);

    // Read already, and the one that waits is of the CLI.
    let mut m = steered(&[]);
    m.on_line(&assistant_tool_use("t", "Bash", json!({ "command": "ls" })));
    m.steered("one".into(), crate::testing::input("one"));
    feed(&mut m, returned("t"));
    feed(&mut m, begins("m2"));
    feed(&mut m, result(1));
    let ev = feed(&mut m, json!({ "type": "system", "subtype": "init", "session_id": "s1", "model": "a" }));
    assert!(ev.iter().any(|e| matches!(e, ThreadEvent::TurnStarted { origin: TurnOrigin::Agent, .. })), "{ev:?}");

    let mut m = steered(&["one", "two"]);
    feed(&mut m, result(1));
    assert_eq!(m.unread(), 1, "the CLI says how many it still has");
    feed(&mut m, json!({ "type": "system", "subtype": "init", "session_id": "s1", "model": "a" }));
    assert_eq!(m.unread(), 0, "the turn is about it");
    let mut m = steered(&["one"]);
    feed(&mut m, result(0));
    assert_eq!(m.unread(), 0);
}

#[test]
fn a_stop_gives_back_what_the_cli_has_not_read_and_nothing_else() {
    let result = |queued: u64| json!({ "type": "result", "subtype": "error_during_execution", "is_error": true, "queued_turn_count": queued });
    let receipt = |answer: Value| json!({ "type": "control_response", "response": { "subtype": "success", "request_id": "r", "response": answer } });
    let texts = |inputs: Vec<UserInput>| inputs.into_iter().map(|input| input.text).collect::<Vec<_>>();
    let steered = || {
        let mut m = mapper();
        assert!(!m.stopping(), "nothing to give back");
        ["one", "two", "three"].iter().for_each(|text| m.steered(text.to_string(), crate::testing::input(text)));
        assert!(m.stopping());
        m
    };

    // The CLI had read the first one, whatever its output said until then.
    let mut m = steered();
    feed(&mut m, receipt(json!({ "still_queued": [], "cancelled": ["two", "three", "its own"] })));
    assert_eq!(m.unread(), 2);
    feed(&mut m, result(0));
    assert_eq!((texts(m.take_unread(false)), m.unread(), m.goes_on()), (vec!["two".to_string(), "three".into()], 0, false));

    // A request that began as the stop was on its way says nothing: the CLI does.
    let mut m = mapper();
    m.on_line(&assistant_tool_use("t", "Bash", json!({ "command": "ls" })));
    m.steered("one".into(), crate::testing::input("one"));
    feed(
        &mut m,
        json!({ "type": "user", "message": { "role": "user", "content": [{ "type": "tool_result", "tool_use_id": "t", "content": "ok" }] } }),
    );
    assert!(m.stopping());
    feed(&mut m, json!({ "type": "stream_event", "event": { "type": "message_start", "message": { "id": "m2" } } }));
    feed(&mut m, receipt(json!({ "still_queued": [], "cancelled": ["one"] })));
    assert_eq!(texts(m.take_unread(false)), ["one"]);

    // One that knows no way to give them back would go on with them.
    let mut m = steered();
    feed(&mut m, receipt(json!({ "still_queued": ["two", "three"] })));
    feed(&mut m, result(2));
    assert_eq!((texts(m.take_unread(false)), m.goes_on()), (vec!["two".to_string(), "three".into()], true));

    // After a turn that nobody stopped it goes on with them.
    let mut m = mapper();
    m.steered("one".into(), crate::testing::input("one"));
    feed(&mut m, result(1));
    assert_eq!((m.take_unread(false).len(), m.unread(), m.goes_on()), (0, 1, false));
}

#[test]
fn tool_uses_map_to_item_kinds() {
    let cases = [
        ("Bash", json!({ "command": "ls" }), "command"),
        ("PowerShell", json!({ "command": "npm test" }), "command"),
        ("Edit", json!({ "file_path": "/p/a.txt", "old_string": "a", "new_string": "b" }), "fileChange"),
        ("MultiEdit", json!({ "file_path": "/p/a.txt", "edits": [{ "old_string": "a", "new_string": "b" }] }), "fileChange"),
        ("Write", json!({ "file_path": "/p/new.txt", "content": "x" }), "fileChange"),
        ("Task", json!({ "description": "d", "subagent_type": "reviewer" }), "subagent"),
        ("Agent", json!({ "description": "d", "subagent_type": "reviewer" }), "subagent"),
        ("TodoWrite", json!({ "todos": [{ "content": "x", "status": "in_progress" }] }), "plan"),
        ("WebSearch", json!({ "query": "q" }), "webSearch"),
        ("WebFetch", json!({ "url": "https://x" }), "webSearch"),
        ("mcp__unimux__projects", json!({}), "toolCall"),
        ("Read", json!({ "file_path": "/p/a.txt" }), "toolCall"),
        // inputs that miss what their card needs still show as a call
        ("Edit", json!({}), "toolCall"),
        ("TodoWrite", Value::Null, "toolCall"),
    ];
    for (name, input, kind) in cases {
        let mut m = ClaudeMapper::new("/p".into());
        let ev = m.on_line(&assistant_tool_use("toolu_1", name, input));
        let ThreadEvent::ItemStarted { item } = &ev[0] else { panic!("{name}: {ev:?}") };
        assert_eq!((item.body.kind_name(), item.id.0.as_str()), (kind, "toolu_1"), "{name}");
    }
}

#[test]
fn mcp_calls_name_their_server_and_plans_their_steps() {
    let ev = mapper().on_line(&assistant_tool_use("t", "mcp__unimux__projects", json!({ "action": "list" })));
    let ThreadEvent::ItemStarted { item } = &ev[0] else { panic!("{ev:?}") };
    let call = ItemBody::ToolCall {
        server: Some("unimux".into()),
        name: "projects".into(),
        input_summary: r#"{"action":"list"}"#.into(),
        result_summary: None,
        is_error: false,
        action: None,
        media: Vec::new(),
    };
    assert_eq!(item.body, call);
    let todos = json!([{ "content": "a", "status": "completed" }, { "content": "b", "status": "in_progress" }, { "content": "c", "status": "pending" }]);
    let ev = mapper().on_line(&assistant_tool_use("t", "TodoWrite", json!({ "todos": todos })));
    let ThreadEvent::ItemStarted { item } = &ev[0] else { panic!("{ev:?}") };
    let ItemBody::Plan { steps } = &item.body else { panic!("{item:?}") };
    let steps: Vec<_> = steps.iter().map(|s| (s.text.as_str(), s.status)).collect();
    assert_eq!(steps, [("a", PlanStepStatus::Done), ("b", PlanStepStatus::InProgress), ("c", PlanStepStatus::Pending)]);
}

#[test]
fn streamed_blocks_keep_one_id_from_the_first_delta_to_the_end() {
    let mut m = mapper();
    feed(&mut m, stream(json!({ "type": "message_start", "message": { "id": "msg_1" } })));
    let mut ev = Vec::new();
    for (index, kind) in [(0, "thinking"), (1, "text")] {
        ev.extend(feed(
            &mut m,
            stream(json!({ "type": "content_block_start", "index": index, "content_block": { "type": kind } })),
        ));
        let delta = json!({ "type": format!("{kind}_delta"), kind: "ab" });
        ev.extend(feed(&mut m, stream(json!({ "type": "content_block_delta", "index": index, "delta": delta }))));
        ev.extend(feed(&mut m, assistant(json!([{ "type": kind, kind: "abc" }]))));
        ev.extend(feed(&mut m, stream(json!({ "type": "content_block_stop", "index": index }))));
    }
    let seen: Vec<(&str, String)> = ev
        .iter()
        .map(|e| {
            let id = match e {
                ThreadEvent::ItemStarted { item } | ThreadEvent::ItemCompleted { item } => &item.id,
                ThreadEvent::TextDelta { item_id, .. } | ThreadEvent::ReasoningDelta { item_id, .. } => item_id,
                other => panic!("{other:?}"),
            };
            (e.type_name(), id.0.clone())
        })
        .collect();
    let (thinking, text) = ("local:msg_1:0".to_string(), "local:msg_1:1".to_string());
    assert_eq!(
        seen,
        [
            ("itemStarted", thinking.clone()),
            ("reasoningDelta", thinking.clone()),
            ("itemCompleted", thinking),
            ("itemStarted", text.clone()),
            ("textDelta", text.clone()),
            ("itemCompleted", text),
        ]
    );
}

#[test]
fn a_message_without_partial_frames_numbers_its_blocks() {
    let mut m = mapper();
    let mut ids = Vec::new();
    // two frames of one message, one with two blocks; thinking without text shows nothing
    for content in [
        json!([{ "type": "text", "text": "a" }, { "type": "thinking", "thinking": "" }]),
        json!([{ "type": "text", "text": "b" }]),
    ] {
        for e in feed(&mut m, assistant(content)) {
            let ThreadEvent::ItemCompleted { item } = e else { panic!("{e:?}") };
            ids.push(item.id.0);
        }
    }
    assert_eq!(ids, ["local:msg_1:0", "local:msg_1:2"]);
}

#[test]
fn commands_end_with_their_exit_code_and_output_tail() {
    let run = |content: Value, is_error: bool, output: Value| {
        let mut m = mapper();
        m.on_line(&assistant_tool_use("t", "Bash", json!({ "command": "x" })));
        let ev = feed(&mut m, tool_result("t", content, is_error, output));
        let ItemBody::Command { cwd, exit_code, output_tail, duration_ms, is_error: failed, .. } = completed(&ev) else {
            panic!("{ev:?}")
        };
        assert!(cwd == "/p" && duration_ms.is_some() && *failed == is_error);
        (*exit_code, output_tail.clone())
    };
    let ok = json!({ "stdout": "out", "stderr": "warn", "interrupted": false });
    assert_eq!(run(json!("out"), false, ok), (Some(0), "out\nwarn".into()));
    assert_eq!(run(json!([{ "type": "text", "text": "out" }]), false, Value::Null), (Some(0), "out".into()));
    assert_eq!(run(json!("Exit code 101\nboom"), true, json!("Error: Exit code 101\nboom")), (Some(101), "boom".into()));
    assert_eq!(run(json!("The user denied this."), true, Value::Null), (None, "The user denied this.".into()));
    let background = json!({ "stdout": "", "stderr": "", "interrupted": false, "backgroundTaskId": "b1" });
    assert_eq!(run(json!("Running in the background"), false, background), (None, "Running in the background".into()));
    let (_, tail) = run(json!("ż".repeat(20_000)), false, Value::Null);
    assert!(tail.len() <= 16 * 1024 && tail.len() > 16 * 1024 - 4 && tail.chars().all(|c| c == 'ż'));
}

#[test]
fn file_changes_are_diffed_against_the_file_on_disk() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("a.txt"), "1\r\n2\r\n3\r\n4\r\n5\r\nfive\r\n").unwrap();
    let start = |name: &str, input: Value| {
        let ev = ClaudeMapper::new(dir.path().into()).on_line(&assistant_tool_use("t", name, input));
        let ThreadEvent::ItemStarted { item } = &ev[0] else { panic!("{ev:?}") };
        let ItemBody::FileChange { changes } = &item.body else { panic!("{item:?}") };
        changes[0].clone()
    };
    let e = start("Edit", json!({ "file_path": "a.txt", "old_string": "five", "new_string": "six" }));
    assert_eq!((e.kind, e.stats.added, e.stats.removed), (FileChangeKind::Edit, 1, 1));
    assert!(e.unified_diff.contains("@@ -3,4 +3,4 @@\n 3\n 4\n 5\n-five\n+six\n"), "{}", e.unified_diff);
    let e = start("Write", json!({ "file_path": "a.txt", "content": "1\n" }));
    assert_eq!((e.kind, e.stats.added, e.stats.removed), (FileChangeKind::Edit, 0, 5));
    let e = start("Write", json!({ "file_path": "new.txt", "content": "x\ny\n" }));
    assert_eq!((e.kind, e.stats.added, e.stats.removed), (FileChangeKind::Add, 2, 0));
    // the text is not in the file: the change alone is shown
    let e = start("Edit", json!({ "file_path": "a.txt", "old_string": "gone\n", "new_string": "" }));
    assert_eq!((e.kind, e.stats.added, e.stats.removed), (FileChangeKind::Edit, 0, 1));
}

#[test]
fn a_finished_edit_shows_what_the_tool_wrote_and_a_refused_one_no_change() {
    let edit = assistant_tool_use("t", "Edit", json!({ "file_path": "/p/a.txt", "old_string": "a", "new_string": "b" }));
    let mut m = mapper();
    m.on_line(&edit);
    let output = json!({ "filePath": "/p/a.txt", "originalFile": "a\n",
        "structuredPatch": [{ "oldStart": 7, "oldLines": 2, "newStart": 7, "newLines": 2, "lines": [" x", "-a", "+b by the user"] }] });
    let ev = feed(&mut m, tool_result("t", json!("updated"), false, output));
    let ItemBody::FileChange { changes } = completed(&ev) else { panic!("{ev:?}") };
    assert_eq!(changes[0].unified_diff, "--- a//p/a.txt\n+++ b//p/a.txt\n@@ -7,2 +7,2 @@\n x\n-a\n+b by the user\n");
    let mut m = mapper();
    m.on_line(&edit);
    let ev = feed(&mut m, tool_result("t", json!("The user denied this."), true, Value::Null));
    let refused = ItemBody::ToolCall {
        server: None,
        name: "Edit".into(),
        input_summary: "/p/a.txt".into(),
        result_summary: Some("The user denied this.".into()),
        is_error: true,
        action: None,
        media: Vec::new(),
    };
    assert_eq!(completed(&ev), &refused);
}

#[test]
fn web_results_list_their_links() {
    let mut m = mapper();
    m.on_line(&assistant_tool_use("t", "WebSearch", json!({ "query": "q" })));
    let output =
        json!({ "query": "q", "results": ["text", { "tool_use_id": "s", "content": [{ "title": "T", "url": "https://t" }] }] });
    let ev = feed(&mut m, tool_result("t", json!("text"), false, output));
    let links = Some(vec![WebSearchResult { title: "T".into(), url: "https://t".into() }]);
    assert_eq!(completed(&ev), &ItemBody::WebSearch { query: "q".into(), results: links });
}

#[test]
fn subagents_show_their_calls_but_not_their_words() {
    let nested = |mut frame: Value| {
        frame["parent_tool_use_id"] = json!("agent");
        frame
    };
    let mut m = mapper();
    m.on_line(&assistant_tool_use("agent", "Agent", json!({ "description": "d", "subagent_type": "reviewer" })));
    assert!(feed(&mut m, nested(assistant(json!([{ "type": "text", "text": "inner" }])))).is_empty());
    let call = nested(assistant(json!([{ "type": "tool_use", "id": "inner", "name": "Grep", "input": {} }])));
    assert_eq!(feed(&mut m, call)[0].type_name(), "itemStarted");
    assert_eq!(completed(&feed(&mut m, nested(tool_result("inner", json!("x"), false, Value::Null)))).kind_name(), "toolCall");
    let ev = feed(&mut m, tool_result("agent", json!("report"), false, json!({ "status": "completed" })));
    let done = ItemBody::Subagent { name: "reviewer".into(), description: "d".into(), status: SubagentStatus::Done };
    assert_eq!(completed(&ev), &done);
}

#[test]
fn a_background_subagent_runs_until_its_notification() {
    let mut m = mapper();
    m.on_line(&assistant_tool_use("agent", "Task", json!({ "description": "d", "subagent_type": "reviewer" })));
    assert!(feed(&mut m, tool_result("agent", json!("launched"), false, json!({ "status": "async_launched" }))).is_empty());
    let ev = feed(&mut m, json!({ "type": "result", "subtype": "success", "is_error": false }));
    assert_eq!(ev.len(), 1, "the turn ends without the subagent: {ev:?}");
    let ev =
        feed(&mut m, json!({ "type": "system", "subtype": "task_notification", "tool_use_id": "agent", "status": "failed" }));
    assert!(matches!(completed(&ev), ItemBody::Subagent { status: SubagentStatus::Failed, .. }));
}

/// A tool call made inside the subagent of `parent`.
fn nested_tool_use(parent: &str, id: &str) -> Value {
    let mut call: Value = serde_json::from_str(&assistant_tool_use(id, "Read", json!({ "file_path": "/p/a" }))).unwrap();
    call["parent_tool_use_id"] = parent.into();
    call
}

#[test]
fn a_background_subagent_keeps_its_open_calls_past_the_turn_end() {
    let end = json!({ "type": "result", "subtype": "success", "is_error": false });
    let ids = |events: &[ThreadEvent]| -> Vec<String> {
        let id = |e: &ThreadEvent| if let ThreadEvent::ItemCompleted { item } = e { Some(item.id.0.clone()) } else { None };
        events.iter().filter_map(id).collect()
    };
    let mut m = mapper();
    for (id, output) in [("bg", json!({ "status": "async_launched" })), ("fg", Value::Null)] {
        m.on_line(&assistant_tool_use(id, "Agent", json!({ "description": "d" })));
        feed(&mut m, nested_tool_use(id, &format!("in-{id}")));
        if !output.is_null() {
            feed(&mut m, tool_result(id, json!("started"), false, output));
        }
    }
    feed(&mut m, nested_tool_use("bg", "late"));
    // Only what the turn itself waited for is cut.
    assert_eq!(ids(&feed(&mut m, end)), ["fg", "in-fg"]);
    let ev = feed(&mut m, tool_result("in-bg", json!("text"), false, Value::Null));
    assert!(matches!(completed(&ev), ItemBody::ToolCall { is_error: false, .. }), "{ev:?}");
    // What the subagent never finished ends with it.
    let done = json!({ "type": "system", "subtype": "task_notification", "tool_use_id": "bg", "status": "completed" });
    assert_eq!(ids(&feed(&mut m, done)), ["late", "bg"]);
}

#[test]
fn task_tools_update_one_plan() {
    let mut m = mapper();
    let mut call = |n: u32, name: &str, input: Value, output: Value| {
        let id = format!("t{n}");
        let started = m.on_line(&assistant_tool_use(&id, name, input));
        let content = json!(format!("Task #{n} created successfully"));
        (started, feed(&mut m, tool_result(&id, content, false, output)))
    };
    let steps = |events: &[ThreadEvent]| -> Vec<(String, PlanStepStatus)> {
        let ItemBody::Plan { steps } = completed(events) else { panic!("{events:?}") };
        steps.iter().map(|s| (s.text.clone(), s.status)).collect()
    };
    let (started, ev) = call(1, "TaskCreate", json!({ "subject": "a", "description": "d" }), json!({ "task": { "id": "1" } }));
    assert!(started.is_empty(), "{started:?}");
    assert_eq!(steps(&ev), [("a".to_string(), PlanStepStatus::Pending)]);
    // The id only in the text.
    let (_, ev) = call(2, "TaskCreate", json!({ "subject": "b" }), Value::Null);
    assert_eq!(steps(&ev).len(), 2);
    let ThreadEvent::ItemCompleted { item } = &ev[0] else { unreachable!() };
    assert_eq!(item.id.0, "local:plan");
    let (_, ev) = call(3, "TaskUpdate", json!({ "taskId": "2", "status": "in_progress" }), json!({ "success": true }));
    assert_eq!(steps(&ev)[1], ("b".to_string(), PlanStepStatus::InProgress));
    let (_, ev) = call(4, "TaskUpdate", json!({ "taskId": "1", "status": "deleted" }), json!({ "success": true }));
    assert_eq!(steps(&ev), [("b".to_string(), PlanStepStatus::InProgress)]);
    // A task from before the process started, and a change that did not happen, show as calls.
    let (started, ev) = call(5, "TaskUpdate", json!({ "taskId": "9", "status": "completed" }), json!({ "success": true }));
    assert_eq!(started.len(), 1);
    assert!(matches!(completed(&ev), ItemBody::ToolCall { .. }));
    let (_, ev) = call(6, "TaskUpdate", json!({ "taskId": "2", "status": "completed" }), json!({ "success": false }));
    assert!(matches!(completed(&ev), ItemBody::ToolCall { .. }));
}

#[test]
fn a_resumed_process_shows_a_plan_only_of_a_whole_list() {
    let create = |m: &mut ClaudeMapper, id: u32| {
        let call = format!("t{id}");
        let started = m.on_line(&assistant_tool_use(&call, "TaskCreate", json!({ "subject": "a" })));
        (started.len(), feed(m, tool_result(&call, json!("created"), false, json!({ "task": { "id": id.to_string() } }))))
    };
    // Tasks 1 to 3 are from before.
    let mut m = mapper();
    m.resumed();
    for (id, announced) in [(4, 0), (5, 1)] {
        let (started, ev) = create(&mut m, id);
        assert_eq!(started, announced);
        assert!(matches!(completed(&ev), ItemBody::ToolCall { .. }), "{ev:?}");
    }
    // There were none.
    let mut m = mapper();
    m.resumed();
    for id in [1, 2] {
        let (_, ev) = create(&mut m, id);
        assert!(matches!(completed(&ev), ItemBody::Plan { steps } if steps.len() == id as usize), "{ev:?}");
    }
}

#[test]
fn a_turn_end_closes_the_calls_an_interrupt_cut() {
    let mut m = mapper();
    m.on_line(&assistant_tool_use("t", "Bash", json!({ "command": "sleep 100" })));
    let ev = feed(
        &mut m,
        json!({ "type": "result", "subtype": "error_during_execution", "is_error": true, "terminal_reason": "aborted_tools" }),
    );
    assert_eq!(completed(&ev[..1]).kind_name(), "command");
    assert_eq!(status_of(&ev), &TurnStatus::Interrupted);
}

#[test]
fn result_maps_to_usage_per_model_and_turn_end() {
    let mut m = ClaudeMapper::new("/p".into());
    let ev = m.on_line(&json!({ "type": "result", "subtype": "success", "is_error": false, "duration_ms": 1200, "total_cost_usd": 0.03,
        "modelUsage": { "claude-a": { "inputTokens": 10, "outputTokens": 5, "cacheReadInputTokens": 100, "cacheCreationInputTokens": 7, "costUSD": 0.02 },
                        "claude-b": { "inputTokens": 1, "outputTokens": 1, "cacheReadInputTokens": 0, "cacheCreationInputTokens": 0, "costUSD": 0.01 } } }).to_string());
    let usage: Vec<_> = ev
        .iter()
        .filter_map(|e| match e {
            ThreadEvent::Usage { model, tokens, reported_cost_usd, .. } => {
                Some((model.clone(), tokens.input_cached, *reported_cost_usd))
            }
            _ => None,
        })
        .collect();
    assert_eq!(usage, [("claude-a".to_string(), Some(100), Some(0.02)), ("claude-b".to_string(), Some(0), Some(0.01))]);
    assert!(matches!(ev.last(), Some(ThreadEvent::TurnEnded { status: TurnStatus::Completed, duration_ms: 1200, .. })));
}

#[test]
fn cache_writes_are_split_by_lifetime() {
    let tokens = |usage: Value| {
        let (ev, _) = usage_events(&json!({ "modelUsage": { "m": usage } }), &mut UsageTotals::new(), UsageMode::Cumulative);
        let ThreadEvent::Usage { tokens, .. } = &ev[0] else { panic!("{ev:?}") };
        (tokens.cache_write_5m, tokens.cache_write_1h)
    };
    assert_eq!(tokens(json!({ "cacheCreationInputTokens": 7 })), (Some(7), None));
    // a write without a known lifetime is priced as a 5 minute one
    let split = json!({ "cacheCreationInputTokens": 9, "cacheCreationEphemeral5mInputTokens": 4, "cacheCreationEphemeral1hInputTokens": 3 });
    assert_eq!(tokens(split), (Some(6), Some(3)));
}

#[test]
fn a_result_without_model_totals_reports_its_own_usage() {
    let mut m = mapper();
    feed(&mut m, json!({ "type": "system", "subtype": "init", "session_id": "s", "model": "claude-x" }));
    let result = json!({ "type": "result", "subtype": "success", "is_error": false, "usage": { "input_tokens": 3, "output_tokens": 4,
        "cache_read_input_tokens": 5, "cache_creation_input_tokens": 9, "cache_creation": { "ephemeral_5m_input_tokens": 7, "ephemeral_1h_input_tokens": 2 } } });
    for _ in 0..2 {
        let ev = feed(&mut m, result.clone());
        let ThreadEvent::Usage { model, tokens, reported_cost_usd: None, .. } = &ev[0] else { panic!("{ev:?}") };
        let expected = TokenCounts {
            input_uncached: Some(3),
            input_cached: Some(5),
            cache_write_5m: Some(7),
            cache_write_1h: Some(2),
            output: Some(4),
            reasoning: None,
        };
        assert_eq!((model.as_str(), tokens), ("claude-x", &expected), "the usage of a result is the turn's own");
    }
}

fn result_line(out_a: u64, cached_a: u64, cost_a: f64, total: f64) -> String {
    json!({ "type": "result", "subtype": "success", "is_error": false, "duration_ms": 10, "total_cost_usd": total,
        "modelUsage": { "claude-a": { "inputTokens": 10, "outputTokens": out_a, "cacheReadInputTokens": cached_a, "cacheCreationInputTokens": 0, "costUSD": cost_a } } }).to_string()
}

type UsageRow = (String, Option<u64>, Option<u64>, Option<u64>, Option<f64>);

fn usage_of(ev: &[ThreadEvent]) -> Vec<UsageRow> {
    ev.iter()
        .filter_map(|e| match e {
            ThreadEvent::Usage { model, tokens, reported_cost_usd, .. } => {
                Some((model.clone(), tokens.input_uncached, tokens.input_cached, tokens.output, *reported_cost_usd))
            }
            _ => None,
        })
        .collect()
}

#[test]
fn second_result_of_a_process_reports_only_its_own_turn() {
    let mut m = ClaudeMapper::new("/p".into());
    let first = usage_of(&m.on_line(&result_line(5, 100, 0.02, 0.02)));
    assert_eq!(first, [("claude-a".to_string(), Some(10), Some(100), Some(5), Some(0.02))]);
    // running totals of the process: 10 + 12 input, 5 + 7 output, 100 + 300 cached, 0.02 + 0.05 USD
    let second = m.on_line(&json!({ "type": "result", "subtype": "success", "is_error": false, "duration_ms": 10, "total_cost_usd": 0.07,
        "modelUsage": { "claude-a": { "inputTokens": 22, "outputTokens": 12, "cacheReadInputTokens": 400, "cacheCreationInputTokens": 0, "costUSD": 0.07 },
                        "claude-b": { "inputTokens": 3, "outputTokens": 1, "cacheReadInputTokens": 0, "cacheCreationInputTokens": 0, "costUSD": 0.001 } } }).to_string());
    let second = usage_of(&second);
    assert_eq!(second.len(), 2);
    let (model, input, cached, output, cost) = &second[0];
    assert_eq!((model.as_str(), *input, *cached, *output), ("claude-a", Some(12), Some(300), Some(7)));
    assert!((cost.unwrap() - 0.05).abs() < 1e-9);
    let b = ("claude-b".to_string(), Some(3), Some(0), Some(1), Some(0.001));
    assert_eq!(second[1], b, "a model new in this process counts from zero");
    // a third result with nothing new emits no usage for the model
    let third = usage_of(&m.on_line(&json!({ "type": "result", "subtype": "success", "is_error": false, "duration_ms": 1, "total_cost_usd": 0.071,
        "modelUsage": { "claude-a": { "inputTokens": 22, "outputTokens": 12, "cacheReadInputTokens": 400, "cacheCreationInputTokens": 0, "costUSD": 0.07 },
                        "claude-b": { "inputTokens": 3, "outputTokens": 1, "cacheReadInputTokens": 0, "cacheCreationInputTokens": 0, "costUSD": 0.001 } } }).to_string()));
    assert!(third.is_empty());
}

#[test]
fn a_new_mapper_per_process_restarts_the_differences() {
    let mut first_process = ClaudeMapper::new("/p".into());
    first_process.on_line(&result_line(5, 100, 0.02, 0.02));
    let mut resumed = ClaudeMapper::new("/p".into());
    assert_eq!(
        usage_of(&resumed.on_line(&result_line(4, 50, 0.01, 0.01))),
        [("claude-a".to_string(), Some(10), Some(50), Some(4), Some(0.01))]
    );
    // a resumed process goes on from the saved totals: the adapter seeds them
    let mut seeded = ClaudeMapper::new("/p".into());
    let tokens = TokenCounts {
        input_uncached: Some(10),
        input_cached: Some(100),
        cache_write_5m: None,
        cache_write_1h: None,
        output: Some(5),
        reasoning: None,
    };
    let mut totals = UsageTotals::new();
    totals.insert("claude-a".into(), ModelTotals { tokens, cost_usd: Some(0.02) });
    seeded.seed_usage_baseline(totals);
    let u = usage_of(&seeded.on_line(&result_line(9, 150, 0.03, 0.03)));
    assert_eq!((u[0].1, u[0].2, u[0].3), (Some(0), Some(50), Some(4)));
}

#[test]
fn saved_totals_read_like_the_totals_of_a_result() {
    let line: Value = serde_json::from_str(&result_line(5, 100, 0.02, 0.02)).unwrap();
    let mut m = mapper();
    m.seed_usage_baseline(model_totals(&line["modelUsage"]));
    assert!(usage_of(&m.on_line(&line.to_string())).is_empty());
}

#[test]
fn a_lower_total_counts_as_a_reset_and_per_turn_mode_passes_values_through() {
    let mut m = ClaudeMapper::new("/p".into());
    m.on_line(&result_line(50, 100, 0.2, 0.2));
    assert_eq!(usage_of(&m.on_line(&result_line(3, 10, 0.01, 0.01)))[0].3, Some(3));
    assert_eq!(m.unknown_counts()["usage-reset"], 1);
    let mut per_turn = ClaudeMapper::with_usage_mode("/p".into(), UsageMode::PerTurn);
    per_turn.on_line(&result_line(5, 100, 0.02, 0.02));
    assert_eq!(usage_of(&per_turn.on_line(&result_line(5, 100, 0.02, 0.02)))[0].3, Some(5));
}

#[test]
fn results_are_classified() {
    let failed = |v: Value| match classify_result(&v) {
        TurnStatus::Failed { kind, message, .. } => (kind, message),
        other => panic!("{v}: {other:?}"),
    };
    let api = |text: &str| json!({ "subtype": "success", "is_error": true, "terminal_reason": "api_error", "result": text });
    let limit = "You've hit your session limit \u{b7} resets 3pm";
    assert_eq!(failed(api(limit)), (FailKind::Limit, limit.to_string()));
    assert_eq!(failed(api("Claude usage limit reached. Run /login to use another account")).0, FailKind::Limit);
    assert_eq!(failed(api("API Error: 429 rate_limit_error")).0, FailKind::Limit);
    assert_eq!(failed(api("Temporarily limiting requests (not your usage limit)")).0, FailKind::Provider);
    assert_eq!(failed(api("Not logged in \u{b7} Please run /login")).0, FailKind::Auth);
    assert_eq!(failed(api("Invalid API key")).0, FailKind::Auth);
    assert_eq!(failed(api("API Error: 500 Internal server error")).0, FailKind::Provider);
    assert_eq!(failed(json!({ "subtype": "error_max_turns", "is_error": true })), (FailKind::Provider, "error_max_turns".into()));
    assert_eq!(failed(json!({})).0, FailKind::Provider);
    let refused = |text: &str| matches!(classify_result(&api(text)), TurnStatus::Failed { model_refused: true, .. });
    assert!(refused("There's an issue with the selected model (nope). It may not exist or you may not have access to it."));
    assert!(refused(r#"API Error: 404 {"type":"error","error":{"type":"not_found_error","message":"model: nope"}}"#));
    assert!(!refused("API Error: 500 Internal server error") && !refused(limit));
    let text = json!({ "subtype": "success", "is_error": false, "result": "The usage limit and /login are documented." });
    assert_eq!(classify_result(&text), TurnStatus::Completed);
}

#[test]
fn an_interrupted_turn_is_not_a_failure() {
    let ended = |more: Value| {
        let mut v = json!({ "subtype": "error_during_execution", "is_error": true, "errors": [] });
        v.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        classify_result(&v)
    };
    for more in [
        json!({}),
        json!({ "terminal_reason": "aborted_tools", "errors": ["x"] }),
        json!({ "terminal_reason": "aborted_streaming" }),
    ] {
        assert_eq!(ended(more.clone()), TurnStatus::Interrupted, "{more}");
    }
    // the same subtype also ends a process that could not start, or a turn that broke
    let broken = TurnStatus::Failed { kind: FailKind::Provider, message: "No conversation found".into(), model_refused: false };
    assert_eq!(ended(json!({ "startup_failure_reason": "x", "errors": ["No conversation found"] })), broken);
    assert_eq!(ended(json!({ "terminal_reason": "model_error", "errors": ["No conversation found"] })), broken);
}

#[test]
fn a_failed_request_names_the_kind_and_shows_once() {
    let mut m = mapper();
    let mut frame = assistant(json!([{ "type": "text", "text": "Your account is not allowed here" }]));
    frame["error"] = json!("authentication_failed");
    assert!(feed(&mut m, frame).is_empty());
    let result =
        json!({ "type": "result", "subtype": "success", "is_error": true, "result": "Your account is not allowed here" });
    let ev = feed(&mut m, result.clone());
    let expected =
        TurnStatus::Failed { kind: FailKind::Auth, message: "Your account is not allowed here".into(), model_refused: false };
    assert_eq!(status_of(&ev), &expected);
    // the kind belongs to that turn alone
    assert!(matches!(status_of(&feed(&mut m, result)), TurnStatus::Failed { kind: FailKind::Provider, .. }));
}

#[test]
fn every_limit_event_carries_all_windows_known_so_far() {
    let event = |info: Value| json!({ "type": "rate_limit_event", "rate_limit_info": info });
    let mut m = mapper();
    let five =
        json!({ "status": "allowed_warning", "rateLimitType": "five_hour", "utilization": 0.86, "resetsAt": 1_798_000_000 });
    feed(&mut m, event(five));
    let ev = feed(&mut m, event(json!({ "status": "rejected", "rateLimitType": "seven_day_opus" })));
    let [ThreadEvent::Limits { provider, windows }] = &ev[..] else { panic!("{ev:?}") };
    let window = |kind: &str, used_percent, resets_at| LimitWindow { kind: kind.into(), used_percent, resets_at, label: None };
    assert_eq!(provider.as_str(), "claude");
    assert_eq!(windows, &[window("5h", 86.0, 1_798_000_000), window("7d-opus", 100.0, 0)]);
    // nothing known about the use, or a limit without a window of ours
    assert!(feed(&mut m, event(json!({ "status": "allowed", "rateLimitType": "seven_day" }))).is_empty());
    assert!(feed(&mut m, event(json!({ "status": "rejected", "rateLimitType": "overage" }))).is_empty());
}

#[test]
fn unknown_lines_are_counted_not_fatal() {
    let mut m = ClaudeMapper::new("/p".into());
    assert!(m.on_line(r#"{"type":"brand_new","x":1}"#).is_empty());
    assert!(m.on_line("not json").is_empty());
    assert_eq!((m.unknown_counts()["brand_new"], m.unknown_counts()["invalid-json"]), (1, 1));
}

#[test]
fn broken_frames_never_panic() {
    let mut m = mapper();
    let bad = [
        json!(null),
        json!(7),
        json!("text"),
        json!([]),
        json!({ "a": -1 }),
        json!([{ "type": "tool_use" }, { "type": "x" }, 3]),
    ];
    for kind in ["system", "assistant", "user", "stream_event", "result", "rate_limit_event"] {
        for value in &bad {
            let mut frame = json!({ "type": kind });
            for key in ["subtype", "message", "event", "rate_limit_info", "modelUsage", "usage", "errors", "result", "session_id"]
            {
                frame[key] = value.clone();
                feed(&mut m, frame.clone());
            }
            for content in &bad {
                feed(&mut m, json!({ "type": kind, "message": { "id": value, "content": content }, "event": { "type": value } }));
            }
        }
    }
    for value in &bad {
        m.on_line(&value.to_string());
    }
    m.on_line("");
    for i in 0..1000 {
        feed(&mut m, json!({ "type": format!("kind-{i}") }));
    }
    assert!(m.unknown_counts().len() <= 65, "a stream of new names does not grow the counters");
}

#[test]
fn encode_user_puts_paths_as_mentions() {
    let input = UserInput {
        text: "look".into(),
        attachments: vec![Attachment {
            kind: AttachmentKind::Path,
            path: "/p/a b.txt".into(),
            mime: None,
            media: None,
            small: None,
            copy: None,
        }],
    };
    let line = encode_user(&input, Some("u1")).unwrap();
    let v: Value = serde_json::from_str(&line).unwrap();
    assert_eq!(v["message"]["content"][0]["text"], "look @/p/a b.txt");
    assert_eq!(v["uuid"], "u1");
    assert!(!line.contains('\n'));
}

#[test]
fn encode_user_sends_images_as_blocks_and_refuses_what_the_api_would() {
    let dir = tempfile::tempdir().unwrap();
    let image = |name: &str, bytes: &[u8]| {
        let path = dir.path().join(name);
        std::fs::write(&path, bytes).unwrap();
        let path = path.to_string_lossy().into_owned();
        // the content decides the type, not the name or what the caller says
        UserInput {
            text: String::new(),
            attachments: vec![Attachment {
                kind: AttachmentKind::Image,
                path,
                mime: Some("image/webp".into()),
                media: None,
                small: None,
                copy: None,
            }],
        }
    };
    let line = encode_user(&image("a.jpg", b"\x89PNG\r\n\x1a\nrest"), None).unwrap();
    let v: Value = serde_json::from_str(&line).unwrap();
    let source = json!({ "type": "base64", "media_type": "image/png", "data": "iVBORw0KGgpyZXN0" });
    assert_eq!(v["message"]["content"], json!([{ "type": "image", "source": source }]));
    let mut big = b"\x89PNG\r\n\x1a\n".to_vec();
    big.resize(5 * 1024 * 1024 + 1, 0);
    let mut missing = image("c.png", b"x");
    missing.attachments[0].path.push_str(".gone");
    for input in [image("big.png", &big), image("b.png", b"text"), missing] {
        assert_eq!(encode_user(&input, None).unwrap_err().code, ChatErrorCode::Refused);
    }
}

#[test]
fn claude_fixtures_match_expected_events() {
    let all = fixtures("claude-stream-json");
    assert!(!all.is_empty());
    for fixture in all {
        let mut m = ClaudeMapper::new("/p".into());
        let events: Vec<ThreadEvent> = fixture.received().flat_map(|l| m.on_line(&l.to_string())).collect();
        assert_eq!(m.unknown_counts().len(), 0, "{}: {:?}", fixture.name(), m.unknown_counts());
        fixture.assert_or_bless(&events);
    }
}

/// Feeds a frame and answers the pictures of its one completed item.
fn found_in(m: &mut ClaudeMapper, frame: Value) -> (ItemBody, Found) {
    let events = feed(m, frame);
    (completed(&events).clone(), m.take_found(&events[0]))
}

fn image(data: &str) -> Value {
    json!({ "type": "image", "source": { "type": "base64", "media_type": "image/png", "data": data } })
}

#[test]
fn the_pictures_of_a_result_come_with_its_call() {
    let data = encoded(&png());
    let mut m = mapper();
    let call = |m: &mut ClaudeMapper, name: &str, input: Value| drop(m.on_line(&assistant_tool_use("t", name, input)));

    call(&mut m, "mcp__web__shot", json!({}));
    let content = json!([{ "type": "text", "text": "done" }, image(&data), image(&data)]);
    let (body, found) = found_in(&mut m, tool_result("t", content.clone(), false, content));
    assert!(matches!(&body, ItemBody::ToolCall { result_summary: Some(text), .. } if text == "done"), "{body:?}");
    let result = MediaOrigin::ToolResult;
    assert_eq!(seen(&found), (vec![("shot", result), ("shot-2", result)], &[][..]));

    // The frame has the picture a second time.
    call(&mut m, "Read", json!({ "file_path": "/p/img/chart.png" }));
    let file = json!({ "type": "image", "file": { "base64": data, "type": "image/png" } });
    let (body, found) = found_in(&mut m, tool_result("t", json!([image(&data)]), false, file));
    assert!(matches!(&body, ItemBody::ToolCall { result_summary: None, .. }), "{body:?}");
    assert_eq!(seen(&found), (vec![("chart", MediaOrigin::Viewed)], &[][..]));
}

#[test]
fn the_picture_a_command_prints_is_taken_once() {
    let data = encoded(&png());
    let output = json!({ "stdout": format!("data:image/png;base64,{data}"), "stderr": "", "isImage": true });
    for content in [json!([image(&data)]), json!("")] {
        let mut m = mapper();
        m.on_line(&assistant_tool_use("t", "Bash", json!({ "command": "cat a.png" })));
        let (body, found) = found_in(&mut m, tool_result("t", content, false, output.clone()));
        assert!(matches!(&body, ItemBody::Command { output_tail, .. } if output_tail.is_empty()), "{body:?}");
        assert_eq!(seen(&found), (vec![("Bash", MediaOrigin::ToolResult)], &[][..]));
    }
}

#[test]
fn a_cut_call_tells_that_its_result_may_have_been_dropped() {
    let result = json!({ "type": "result", "subtype": "success", "is_error": false });
    let mut m = mapper();
    let mut turn = |dropped: u64| {
        m.on_line(&assistant_tool_use("t", "Read", json!({ "file_path": "/p/a.png" })));
        m.count_dropped(dropped);
        let events = feed(&mut m, result.clone());
        assert_eq!(completed(&events[..1]).kind_name(), "toolCall");
        m.take_found(&events[0])
    };
    assert_eq!(turn(0), Found::default());
    assert_eq!(turn(1), Note::NotReceived.into());
    // Only in the turn that lost it.
    assert_eq!(turn(1), Found::default());
}

#[test]
fn retries_and_compaction_show_until_the_cli_goes_on() {
    let system = |subtype: &str, more: Value| {
        let mut frame = json!({ "type": "system", "subtype": subtype, "session_id": "s1" });
        frame.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        frame
    };
    let mut m = mapper();
    // Every request has such a line.
    assert_eq!(feed(&mut m, system("status", json!({ "status": "requesting" }))), []);
    let before = now_ms();
    let retry = feed(
        &mut m,
        system(
            "api_retry",
            json!({ "attempt": 2, "max_retries": 10, "retry_delay_ms": 5_000, "error_status": 529, "error": "overloaded" }),
        ),
    );
    let [ThreadEvent::Activity { activity: Activity::Retry { attempt: 2, max: Some(10), next_at: Some(at) } }] = retry[..] else {
        panic!("{retry:?}")
    };
    assert!((before + 5_000..=now_ms() + 5_000).contains(&at));
    let none = [ThreadEvent::Activity { activity: Activity::None }];
    assert_eq!(feed(&mut m, system("status", json!({ "status": "requesting" }))), none);

    assert_eq!(
        feed(&mut m, system("status", json!({ "status": "compacting" }))),
        [ThreadEvent::Activity { activity: Activity::Compacting }]
    );
    let [quiet] = none;
    let over = |notice| [quiet.clone(), notice];
    let boundary = |metadata: Value| system("compact_boundary", json!({ "compact_metadata": metadata }));
    assert_eq!(feed(&mut m, boundary(json!({ "trigger": "auto" }))), over(crate::aside::compacted(None, None)));
    feed(&mut m, system("status", json!({ "status": "compacting" })));
    let counted = json!({ "trigger": "manual", "pre_tokens": 900, "post_tokens": 80 });
    assert_eq!(feed(&mut m, boundary(counted)), over(crate::aside::compacted(Some(900), Some(80))));
    feed(&mut m, system("status", json!({ "status": "compacting" })));
    let failed = json!({ "status": null, "compact_result": "failed", "compact_error": "overloaded" });
    assert_eq!(feed(&mut m, system("status", failed)), over(crate::aside::compact_failed("overloaded")));
    assert_eq!(feed(&mut m, system("status", json!({ "status": null }))), []);
    // The user's own ends well without a boundary: only the words of the CLI tell how it went, and nothing is claimed.
    let mut asked = |text: &str| {
        m.compacting();
        feed(&mut m, json!({ "type": "result", "subtype": "success", "is_error": false, "result": text })).remove(0)
    };
    assert_eq!(asked("Compaction canceled."), crate::aside::compact_unsure("Compaction canceled."));
    assert_eq!(asked("Error: No messages to compact"), crate::aside::compact_failed("No messages to compact"));
    // A frame without its numbers is no error.
    let odd = feed(&mut m, system("api_retry", json!({})));
    assert_eq!(odd, [ThreadEvent::Activity { activity: Activity::Retry { attempt: 1, max: None, next_at: None } }]);
    assert!(m.unknown_counts().is_empty());
}

/// The card reads the questions from the input, however long their choices are.
#[test]
fn a_call_that_asks_the_user_has_all_its_questions_and_no_choices() {
    let questions = |text: &str| -> Vec<Value> {
        let choice = |n| json!({ "label": format!("Choice {n}"), "description": "d".repeat(200) });
        (0..4).map(|n| json!({ "question": format!("{n} {text}"), "header": "h", "options": [choice(1), choice(2), choice(3), choice(4)] })).collect()
    };
    let summary_of = |input: Value| {
        let ev = mapper().on_line(&assistant_tool_use("t", "AskUserQuestion", input));
        let ThreadEvent::ItemStarted { item } = &ev[0] else { panic!("{ev:?}") };
        let ItemBody::ToolCall { input_summary, .. } = &item.body else { panic!("{item:?}") };
        input_summary.clone()
    };
    let read = |summary: &str| -> Vec<String> {
        let input: Value = serde_json::from_str(summary).unwrap();
        input["questions"].as_array().unwrap().iter().map(|q| q["question"].as_str().unwrap().to_string()).collect()
    };
    let short = summary_of(json!({ "questions": questions("which \"one\"?") }));
    assert_eq!(read(&short), ["0", "1", "2", "3"].map(|n| format!("{n} which \"one\"?")));
    assert!(!short.contains("Choice"));
    // Questions without an end are cut each for itself.
    let long = summary_of(json!({ "questions": questions(&"q".repeat(5_000)) }));
    assert!(long.len() < 3_000 && read(&long).iter().all(|text| text.ends_with("...")));
    assert_eq!(summary_of(json!({ "questions": "none" })), r#"{"questions":"none"}"#);
}

#[test]
fn a_long_call_of_unimux_says_first_which_tool_it_was() {
    for tool in ["notes", "computer"] {
        let ev = mapper().on_line(&assistant_tool_use("t", "mcp__unimux__unimux_more", crate::typed::tests::long_call(tool)));
        let ThreadEvent::ItemStarted { item } = &ev[0] else { panic!("{ev:?}") };
        crate::typed::tests::names_its_tool(&item.body, tool);
    }
}
