//! The Pi mapper against single events and the recordings of `test/fixtures/pi-rpc`; `UNIMUX_BLESS=1` writes their goldens
//! (`<name>.events.json`).

use std::path::{Path, PathBuf};

use super::*;
use crate::content::tests::{encoded, png, seen};
use crate::event::FileStats;

const NOW: i64 = 1_800_000_000_000;

/// A recording and its golden next to it.
struct Fixture {
    path: PathBuf,
    text: String,
}

/// Every recording of `folder`, in the order of their paths.
fn fixtures(folder: &str) -> Vec<Fixture> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../test/fixtures").join(folder);
    let list = |dir: PathBuf| std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().path());
    let mut paths: Vec<PathBuf> = list(root).flat_map(list).filter(|p| p.extension().is_some_and(|e| e == "jsonl")).collect();
    paths.sort();
    paths.into_iter().map(|path| Fixture { text: std::fs::read_to_string(&path).unwrap(), path }).collect()
}

impl Fixture {
    /// What Pi wrote, one line per message.
    fn lines(&self) -> impl Iterator<Item = String> {
        let lines = self.text.lines().map(|l| serde_json::from_str::<Value>(l).unwrap());
        lines.filter(|l| l["dir"] == "recv").map(|l| l["msg"].to_string())
    }

    fn assert_or_bless(&self, events: &[ThreadEvent]) {
        let golden = self.path.with_extension("events.json");
        let actual = serde_json::to_value(events).unwrap();
        if std::env::var("UNIMUX_BLESS").is_ok_and(|v| v == "1") {
            std::fs::write(&golden, format!("{}\n", serde_json::to_string_pretty(&actual).unwrap())).unwrap();
            return;
        }
        let text = std::fs::read_to_string(&golden).unwrap_or_else(|e| panic!("{}: {e} (UNIMUX_BLESS=1)", golden.display()));
        let expected: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(actual, expected, "{}", self.path.display());
    }
}

fn mapper(cwd: &Path) -> PiMapper {
    PiMapper::new(cwd.to_path_buf()).at(|| NOW)
}

fn feed(m: &mut PiMapper, events: &[Value]) -> Vec<ThreadEvent> {
    events.iter().flat_map(|e| m.on_line(&e.to_string())).collect()
}

/// The bodies of the completed items.
fn bodies(events: Vec<ThreadEvent>) -> Vec<ItemBody> {
    let done = events.into_iter().filter_map(|e| match e {
        ThreadEvent::ItemCompleted { item } => Some(item.body),
        _ => None,
    });
    done.collect()
}

fn tool(id: &str, name: &str, args: Value) -> Value {
    json!({ "type": "tool_execution_start", "toolCallId": id, "toolName": name, "args": args })
}

fn tool_end(id: &str, text: &str, is_error: bool) -> Value {
    let result = json!({ "content": [{ "type": "text", "text": text }] });
    json!({ "type": "tool_execution_end", "toolCallId": id, "result": result, "isError": is_error, "durationMs": 7 })
}

fn update(event: Value) -> Value {
    json!({ "type": "message_update", "assistantMessageEvent": event })
}

fn message_end(message: Value) -> Value {
    let mut full = json!({ "role": "assistant", "provider": "p", "model": "m", "content": [], "stopReason": "stop" });
    for (key, value) in message.as_object().unwrap() {
        full[key] = value.clone();
    }
    json!({ "type": "message_end", "message": full })
}

/// How a run ends whose last message is `message`.
fn status_after(message: Value, settled: Value) -> TurnStatus {
    let events = feed(&mut mapper(Path::new("/p")), &[json!({ "type": "agent_start" }), message_end(message), settled]);
    match events.last() {
        Some(ThreadEvent::TurnEnded { status, .. }) => status.clone(),
        other => panic!("not a turn end: {other:?}"),
    }
}

#[test]
fn pi_fixtures_match_expected_events() {
    let fixtures = fixtures("pi-rpc");
    assert!(!fixtures.is_empty());
    for fixture in fixtures {
        let mut m = mapper(Path::new("/p"));
        let events: Vec<ThreadEvent> = fixture.lines().flat_map(|l| m.on_line(&l)).collect();
        fixture.assert_or_bless(&events);
        assert!(m.unknown_counts().is_empty(), "{}: {:?}", fixture.path.display(), m.unknown_counts());
        assert!(!m.running(), "{}", fixture.path.display());
    }
}

#[test]
fn commands_are_single_json_lines() {
    let read = |c: PiCommand| {
        let line = command(c);
        assert!(!line.contains('\n'));
        serde_json::from_str::<Value>(&line).unwrap()
    };
    assert_eq!(read(PiCommand::Prompt("hi".into())), json!({ "type": "prompt", "message": "hi" }));
    assert_eq!(read(PiCommand::Steer("a\nb\u{2028}".into())), json!({ "type": "steer", "message": "a\nb\u{2028}" }));
    assert_eq!(read(PiCommand::Abort), json!({ "type": "abort" }));
    assert_eq!(read(PiCommand::ClearQueue), json!({ "type": "clear_queue" }));
    assert_eq!(read(PiCommand::GetState), json!({ "type": "get_state" }));
    assert_eq!(read(PiCommand::GetModels), json!({ "type": "get_available_models" }));
    // The id of a model may hold slashes itself.
    let model = json!({ "type": "set_model", "provider": "openrouter", "modelId": "org/model" });
    assert_eq!(read(PiCommand::SetModel("openrouter/org/model".into())), model);
}

#[test]
fn unknown_lines_are_counted_and_never_fatal() {
    let mut m = mapper(Path::new("/p"));
    for line in ["", "not json", "[]", r#"{"type":"new_thing"}"#, r#"{"type":"new_thing"}"#, r#"{"type":"message_end"}"#] {
        assert_eq!(m.on_line(line), Vec::new(), "{line}");
    }
    assert_eq!(feed(&mut m, &[update(json!({ "type": "video_delta" })), tool_end("gone", "", false)]), Vec::new());
    let counts: Vec<(&str, u64)> = m.unknown_counts().iter().map(|(k, v)| (k.as_str(), *v)).collect();
    assert_eq!(counts, [("invalid line", 2), ("message_update:video_delta", 1), ("new_thing", 2)]);
}

#[test]
fn a_message_that_was_not_streamed_is_shown_whole() {
    let content =
        json!([{ "type": "thinking", "thinking": "hm" }, { "type": "text", "text": "yes" }, { "type": "text", "text": "" }]);
    let events = feed(&mut mapper(Path::new("/p")), &[message_end(json!({ "content": content }))]);
    assert_eq!(
        bodies(events),
        [ItemBody::Reasoning { text: "hm".into() }, ItemBody::AgentMessage { text: "yes".into(), media: Vec::new() },]
    );
}

/// Without its start the window, and whoever opens the thread in the middle of the answer, drops the text.
#[test]
fn a_text_starts_before_its_first_part() {
    let mut m = mapper(Path::new("/p"));
    let delta = |kind: &str, index: u64, text: &str| update(json!({ "type": kind, "contentIndex": index, "delta": text }));
    let parts = [delta("thinking_delta", 0, "hm"), delta("text_delta", 1, "one"), delta("text_delta", 1, " two")];
    let events = feed(&mut m, &parts);
    let shown = |e: &ThreadEvent| match e {
        ThreadEvent::ItemStarted { item } => format!("start {} {}", item.id.0, item.body.kind_name()),
        ThreadEvent::TextDelta { item_id, text } => format!("text {} {text}", item_id.0),
        ThreadEvent::ReasoningDelta { item_id, text } => format!("reasoning {} {text}", item_id.0),
        other => other.type_name().to_string(),
    };
    let expected = [
        "start local:1:0 reasoning",
        "reasoning local:1:0 hm",
        "start local:1:1 agentMessage",
        "text local:1:1 one",
        "text local:1:1  two",
    ];
    assert_eq!(events.iter().map(shown).collect::<Vec<_>>(), expected);
}

#[test]
fn a_run_that_ends_early_keeps_what_was_streamed() {
    let mut m = mapper(Path::new("/p"));
    let events = feed(
        &mut m,
        &[
            json!({ "type": "agent_start" }),
            update(json!({ "type": "text_delta", "contentIndex": 0, "delta": "half" })),
            tool("c", "bash", json!({ "command": "ls" })),
            json!({ "type": "agent_settled", "aborted": true }),
        ],
    );
    assert!(matches!(events.last(), Some(ThreadEvent::TurnEnded { status: TurnStatus::Interrupted, .. })));
    let bodies = bodies(events);
    assert_eq!(bodies[0], ItemBody::AgentMessage { text: "half".into(), media: Vec::new() });
    assert!(matches!(&bodies[1], ItemBody::Command { command, exit_code: None, .. } if command == "ls"));
}

#[test]
fn a_written_file_is_compared_with_the_one_on_disk() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("old.txt"), "a\nb\n").unwrap();
    std::fs::write(dir.path().join("image"), [0xff, 0xfe, 0]).unwrap();
    let mut m = mapper(dir.path());
    let mut changed = |path: &str| {
        let args = json!({ "path": path, "content": "a\nc\n" });
        let events = feed(&mut m, &[tool("w", "write", args), tool_end("w", "ok", false)]);
        let Some(ItemBody::FileChange { changes }) = bodies(events).pop() else { panic!() };
        changes.into_iter().next().unwrap()
    };
    let edited = changed("old.txt");
    assert_eq!((edited.kind, edited.stats), (FileChangeKind::Edit, FileStats { added: 1, removed: 1 }));
    assert_eq!(edited.unified_diff, "--- a/old.txt\n+++ b/old.txt\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n");
    let added = changed("new.txt");
    assert_eq!((added.kind, added.stats), (FileChangeKind::Add, FileStats { added: 2, removed: 0 }));
    let binary = changed("image");
    assert_eq!((binary.kind, binary.unified_diff.as_str(), binary.truncated), (FileChangeKind::Edit, "", true));
}

#[test]
fn a_write_is_compared_before_the_tool_runs() {
    let dir = tempfile::tempdir().unwrap();
    let mut m = mapper(dir.path());
    let args = json!({ "path": "new.txt", "content": "x\n" });
    let call = json!({ "type": "toolCall", "id": "w", "name": "write", "arguments": args });
    feed(&mut m, &[update(json!({ "type": "toolcall_end", "contentIndex": 0, "toolCall": call }))]);
    // The tool was faster than us.
    std::fs::write(dir.path().join("new.txt"), "x\n").unwrap();
    let events = feed(&mut m, &[tool("w", "write", args), tool_end("w", "ok", false)]);
    assert!(matches!(&bodies(events)[..], [ItemBody::FileChange { changes }] if changes[0].kind == FileChangeKind::Add));
}

#[test]
fn a_failed_change_is_a_failed_call() {
    let events = feed(
        &mut mapper(Path::new("/p")),
        &[tool("e", "edit", json!({ "path": "x", "edits": [] })), tool_end("e", "no such file", true)],
    );
    let failed = ItemBody::ToolCall {
        server: None,
        name: "edit".into(),
        input_summary: "x".into(),
        result_summary: Some("no such file".into()),
        is_error: true,
        action: None,
        media: Vec::new(),
    };
    assert_eq!(bodies(events), [failed]);
}

#[test]
fn call_ids_a_model_repeats_are_different_items() {
    let mut m = mapper(Path::new("/p"));
    let turn = [
        json!({ "type": "message_start", "message": { "role": "assistant" } }),
        tool("0", "ls", json!({})),
        tool_end("0", "", false),
    ];
    let ids: Vec<ItemId> = [feed(&mut m, &turn), feed(&mut m, &turn)]
        .concat()
        .into_iter()
        .filter_map(|e| match e {
            ThreadEvent::ItemCompleted { item } => Some(item.id),
            _ => None,
        })
        .collect();
    assert!(ids.len() == 2 && ids[0] != ids[1] && ids[0].is_local(), "{ids:?}");
}

#[test]
fn usage_carries_the_tokens_and_the_cost_of_each_message() {
    let usage = json!({ "input": 10, "output": 20, "cacheRead": 30, "cacheWrite": 50, "cacheWrite1h": 40, "reasoning": 5,
        "cost": { "total": 0.25 } });
    let events = feed(&mut mapper(Path::new("/p")), &[message_end(json!({ "usage": usage }))]);
    let tokens = TokenCounts {
        input_uncached: Some(10),
        input_cached: Some(30),
        cache_write_5m: Some(10),
        cache_write_1h: Some(40),
        output: Some(20),
        reasoning: Some(5),
    };
    let expected = ThreadEvent::Usage {
        turn_id: no_turn(),
        model: "p/m".into(),
        tokens,
        reported_cost_usd: Some(0.25),
        source: UsageEventSource::ProviderEvent,
        cost_usd: None,
        cost_source: None,
    };
    assert_eq!(events, [expected]);
    // A model without a known price costs 0 in Pi's own table.
    let free = json!({ "input": 10, "output": 1, "cost": { "total": 0 } });
    let events = feed(&mut mapper(Path::new("/p")), &[message_end(json!({ "usage": free }))]);
    assert!(matches!(&events[..], [ThreadEvent::Usage { reported_cost_usd: None, .. }]));
    let none = json!({ "input": 0, "output": 0, "cost": { "total": 0 } });
    assert_eq!(feed(&mut mapper(Path::new("/p")), &[message_end(json!({ "usage": none }))]), Vec::new());
}

#[test]
fn a_run_ends_with_the_status_of_its_last_message() {
    let settled = || json!({ "type": "agent_settled", "aborted": false });
    let kind = |message: &str| match status_after(json!({ "stopReason": "error", "errorMessage": message }), settled()) {
        TurnStatus::Failed { kind, message: shown, .. } => {
            assert_eq!(shown, message);
            kind
        }
        other => panic!("{other:?}"),
    };
    assert_eq!(kind("401: {\"message\":\"Incorrect API key\"}"), FailKind::Auth);
    assert_eq!(kind("401 {\"type\":\"error\",\"error\":{\"type\":\"authentication_error\"}}"), FailKind::Auth);
    assert_eq!(kind("OpenAI API error (401): 401 Incorrect API key provided"), FailKind::Auth);
    assert_eq!(kind("No API key for provider: anthropic"), FailKind::Auth);
    assert_eq!(kind("Authentication failed for \"x\". Run '/login x' to re-authenticate."), FailKind::Auth);
    assert_eq!(kind("429: too many requests"), FailKind::Limit);
    assert_eq!(kind("429 {\"type\":\"error\",\"error\":{\"type\":\"rate_limit_error\"}}"), FailKind::Limit);
    assert_eq!(kind("OpenAI API error (429): 429 Rate limit reached"), FailKind::Limit);
    assert_eq!(kind("You have hit your usage limit."), FailKind::Limit);
    assert_eq!(kind("503: overloaded"), FailKind::Provider);
    assert!(matches!(failure("Model not found: local/nothing"), TurnStatus::Failed { model_refused: true, .. }));
    assert!(matches!(failure("503: overloaded"), TurnStatus::Failed { model_refused: false, .. }));
    // A number inside the text is no status.
    assert_eq!(kind("the file has 401 lines"), FailKind::Provider);
    assert_eq!(kind("OpenAI API error (500): upstream error (401): no"), FailKind::Provider);
    assert_eq!(kind("Bad answer: upstream error (401): no"), FailKind::Provider);
    assert_eq!(status_after(json!({ "stopReason": "length" }), settled()), TurnStatus::Completed);
    let aborted = json!({ "stopReason": "aborted", "errorMessage": "Request was aborted" });
    // Before 1.1.0 the last event does not say it.
    assert_eq!(status_after(aborted, json!({ "type": "agent_settled" })), TurnStatus::Interrupted);
}

fn image() -> Value {
    json!({ "type": "image", "data": encoded(&png()), "mimeType": "image/png" })
}

/// The kinds of the completed items with their pictures.
fn finds(m: &mut PiMapper, events: &[Value]) -> Vec<(&'static str, Found)> {
    let mut out = Vec::new();
    for event in events {
        for event in m.on_line(&event.to_string()) {
            let found = m.take_found(&event);
            if let ThreadEvent::ItemCompleted { item } = event {
                out.push((item.body.kind_name(), found));
            }
        }
    }
    out
}

#[test]
fn the_pictures_of_a_result_come_with_its_call() {
    let end = |id: &str| {
        let result = json!({ "content": [{ "type": "text", "text": "done" }, image(), image()] });
        json!({ "type": "tool_execution_end", "toolCallId": id, "result": result, "isError": false })
    };
    let mut m = mapper(Path::new("/p"));
    let events = [tool("a", "shot", json!({})), end("a"), tool("b", "read", json!({ "path": "/p/chart.png" })), end("b")];
    let got = finds(&mut m, &events);
    let result = MediaOrigin::ToolResult;
    assert_eq!(seen(&got[0].1), (vec![("shot", result), ("shot-2", result)], &[][..]));
    let viewed = MediaOrigin::Viewed;
    assert_eq!(seen(&got[1].1), (vec![("chart", viewed), ("chart-2", viewed)], &[][..]));
}

#[test]
fn a_picture_in_a_message_is_an_item_between_the_texts() {
    let text = |text: &str| json!({ "type": "text", "text": text });
    let mut m = mapper(Path::new("/p"));
    let got = finds(
        &mut m,
        &[json!({ "type": "agent_start" }), message_end(json!({ "content": [text("one"), image(), text("two")] }))],
    );
    let kinds: Vec<&str> = got.iter().map(|(kind, _)| *kind).collect();
    assert_eq!(kinds, ["agentMessage", "media", "agentMessage"]);
    assert_eq!(seen(&got[1].1), (vec![("image", MediaOrigin::Generated)], &[][..]));
}

#[test]
fn a_call_without_a_result_tells_that_a_line_was_dropped() {
    let mut m = mapper(Path::new("/p"));
    let mut turn = |dropped: u64| {
        m.count_dropped(dropped);
        let events = [
            json!({ "type": "agent_start" }),
            tool("a", "read", json!({ "path": "/p/a.png" })),
            json!({ "type": "agent_settled" }),
        ];
        finds(&mut m, &events).remove(0).1
    };
    assert_eq!(turn(0), Found::default());
    assert_eq!(turn(1), Note::NotReceived.into());
    assert_eq!(turn(1), Found::default());
}

#[test]
fn retries_and_compaction_show_as_an_activity() {
    let mut m = mapper(Path::new("/p"));
    let activity = |activity| ThreadEvent::Activity { activity };
    let retry = |attempt, max, delay: i64| activity(Activity::Retry { attempt, max: Some(max), next_at: Some(NOW + delay) });
    let events = [
        json!({ "type": "auto_retry_start", "attempt": 1, "maxAttempts": 3, "delayMs": 2000, "errorMessage": "503" }),
        json!({ "type": "auto_retry_end", "success": true, "attempt": 1 }),
        json!({ "type": "compaction_start", "reason": "threshold" }),
        json!({ "type": "summarization_retry_scheduled", "attempt": 2, "maxAttempts": 4, "delayMs": 500 }),
        json!({ "type": "summarization_retry_attempt_start" }),
        json!({ "type": "summarization_retry_finished" }),
        json!({ "type": "compaction_end", "reason": "threshold" }),
    ];
    let expected = [
        retry(1, 3, 2000),
        activity(Activity::None),
        activity(Activity::Compacting),
        retry(2, 4, 500),
        activity(Activity::Compacting),
        activity(Activity::Compacting),
        activity(Activity::None),
    ];
    assert_eq!(feed(&mut m, &events), expected);
    assert!(m.unknown_counts().is_empty());
}

#[test]
fn a_long_call_of_unimux_says_first_which_tool_it_was() {
    for tool in ["notes", "computer"] {
        let args = crate::typed::tests::long_call(tool);
        let call = json!({ "type": "tool_execution_start", "toolCallId": "t", "toolName": "unimux_more", "args": args });
        let events = feed(&mut mapper(Path::new("/p")), &[call]);
        let item = events.iter().find_map(|event| match event {
            ThreadEvent::ItemStarted { item } => Some(item),
            _ => None,
        });
        crate::typed::tests::names_its_tool(&item.unwrap().body, tool);
    }
}
