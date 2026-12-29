//! The Codex mapper and its approvals: single messages, the committed schema and the fixtures. The fixtures are stand-ins
//! written by `scripts/spike-codex-spec.mjs`; `UNIMUX_BLESS=1` writes their goldens (`<name>.events.json`).

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use super::*;
use crate::adapter::{ApprovalDecision, Attachment};
use crate::content::tests::{encoded, png, seen};
use crate::event::{Answer, ApprovalKind, OptionKind, QuestionState};
use crate::notices;

const NOW: i64 = 1_800_000_000_000;

fn mapper() -> CodexMapper {
    CodexMapper::new().at(|| NOW)
}

fn fixture_root(folder: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../test/fixtures").join(folder)
}

fn files(dir: &Path) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().path()).collect();
    files.sort();
    files
}

fn read_json(path: &Path) -> Value {
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

/// Every method name in the generated schemas (`"method": {"enum": [...]}`).
fn load_schema_methods(folder: &str) -> BTreeSet<String> {
    fn walk(value: &Value, out: &mut BTreeSet<String>) {
        if let Some(names) = value["method"]["enum"].as_array() {
            out.extend(names.iter().filter_map(|n| n.as_str().map(str::to_string)));
        }
        match value {
            Value::Object(fields) => fields.values().for_each(|v| walk(v, out)),
            Value::Array(items) => items.iter().for_each(|v| walk(v, out)),
            _ => {}
        }
    }
    let mut out = BTreeSet::new();
    for file in files(&fixture_root(folder)).iter().flat_map(|version| files(version)) {
        walk(&read_json(&file), &mut out);
    }
    out
}

/// A decision name, checked against the answer schemas of the command and the file change approval.
fn schema_value(name: &str) -> &str {
    let dir = fixture_root("codex-app-server-schema/0.174.0");
    let answers = [
        ("CommandExecutionRequestApprovalResponse.json", "CommandExecutionApprovalDecision"),
        ("FileChangeRequestApprovalResponse.json", "FileChangeApprovalDecision"),
    ];
    for (file, definition) in answers {
        let schema = read_json(&dir.join(file));
        let decisions = schema["definitions"][definition]["oneOf"].as_array().unwrap();
        assert!(decisions.iter().any(|d| d["enum"] == json!([name])), "{name} is no decision of {file}");
    }
    name
}

fn decision(option: &str) -> ApprovalDecision {
    ApprovalDecision { option_id: option.into(), ..Default::default() }
}

fn answers(option: &str, answers: &[(&str, &str)]) -> ApprovalDecision {
    let answers = answers.iter().map(|(id, text)| (id.to_string(), Answer::from(*text))).collect();
    ApprovalDecision { answers: Some(answers), ..decision(option) }
}

fn breakdown(input: u64, cached: u64, output: u64, reasoning: u64) -> Value {
    json!({ "inputTokens": input, "cachedInputTokens": cached, "outputTokens": output, "reasoningOutputTokens": reasoning,
        "totalTokens": input + output })
}

fn token_usage_params(input: u64, cached: u64, output: u64, reasoning: u64) -> Value {
    let counts = breakdown(input, cached, output, reasoning);
    json!({ "threadId": "t", "turnId": "u", "tokenUsage": { "last": counts, "total": counts, "modelContextWindow": 272_000 } })
}

/// The input and output tokens of the usage events.
fn usage_of(events: &[ThreadEvent]) -> Vec<(Option<u64>, Option<u64>)> {
    let tokens = events.iter().filter_map(|e| match e {
        ThreadEvent::Usage { tokens, .. } => Some((tokens.input_uncached, tokens.output)),
        _ => None,
    });
    tokens.collect()
}

fn started(item: Value) -> Value {
    json!({ "threadId": "t", "turnId": "u", "item": item, "startedAtMs": 1_000 })
}

fn completed(item: Value) -> Value {
    json!({ "threadId": "t", "turnId": "u", "item": item, "completedAtMs": 2_000 })
}

fn delta(id: &str, delta: &str) -> Value {
    json!({ "threadId": "t", "turnId": "u", "itemId": id, "delta": delta })
}

/// The one item of the events.
fn only_item(events: Vec<ThreadEvent>) -> ChatItem {
    match <[ThreadEvent; 1]>::try_from(events) {
        Ok([ThreadEvent::ItemStarted { item } | ThreadEvent::ItemCompleted { item }]) => item,
        other => panic!("not one item: {other:?}"),
    }
}

fn turn_end(turn: Value) -> TurnStatus {
    match mapper().on_notification("turn/completed", &json!({ "threadId": "t", "turn": turn })).pop() {
        Some(ThreadEvent::TurnEnded { status, .. }) => status,
        other => panic!("not a turn end: {other:?}"),
    }
}

#[test]
fn permission_levels_map_to_policy_and_sandbox() {
    assert_eq!(policy_for(PermissionLevel::Ask, true), ("on-request", "read-only"));
    assert_eq!(policy_for(PermissionLevel::Auto, true), ("on-request", "workspace-write"));
    assert_eq!(
        [PermissionLevel::Ask, PermissionLevel::Auto].map(|level| policy_for(level, false)),
        [("untrusted", "read-only"); 2]
    );
    assert_eq!([true, false].map(|has| policy_for(PermissionLevel::Full, has)), [("never", "danger-full-access"); 2]);
}

#[test]
fn token_usage_splits_cached_input() {
    let mut m = CodexMapper::new();
    m.set_model("gpt-x");
    let ev = m.on_notification("thread/tokenUsage/updated", &token_usage_params(1_000, 800, 50, 20));
    let [ThreadEvent::Context { .. }, ThreadEvent::Usage { tokens, source, model, .. }] = &ev[..] else { panic!("{ev:?}") };
    assert_eq!(
        (tokens.input_uncached, tokens.input_cached, tokens.output, tokens.reasoning),
        (Some(200), Some(800), Some(50), Some(20))
    );
    assert_eq!((*source, model.as_str()), (UsageEventSource::ProviderEvent, "gpt-x"));
}

#[test]
fn the_last_request_says_how_full_the_conversation_is() {
    let report = |used: Value, window: Value| {
        let (last, total) = (json!({ "totalTokens": used, "inputTokens": 1 }), breakdown(100, 0, 10, 0));
        json!({ "tokenUsage": { "last": last, "total": total, "modelContextWindow": window } })
    };
    // Also when the server repeats what a resumed thread used before.
    let mut m = CodexMapper::resumed();
    let mut context = |params: &Value| {
        let events = m.on_notification("thread/tokenUsage/updated", params);
        let of = |e: &ThreadEvent| if let ThreadEvent::Context { context } = e { *context } else { panic!("{e:?}") };
        events.iter().filter_map(of).map(|c| (c.used, c.window, c.compact_at)).collect::<Vec<_>>()
    };
    assert_eq!(context(&report(json!(40), json!(1_000))), [(40, 1_000, None)]);
    assert_eq!(context(&report(json!(40), json!(1_000))), []);
    // A model whose window nobody knows.
    assert_eq!(context(&report(json!(50), Value::Null)), []);
    assert_eq!(context(&report(json!(50), json!(0))), []);
    assert_eq!(context(&report(json!(60), json!(1_000))), [(60, 1_000, None)]);

    // A summary has both numbers when the server counts again before its end.
    let item = json!({ "item": { "type": "contextCompaction", "id": "c" } });
    m.on_notification("item/started", &item);
    m.on_notification("thread/tokenUsage/updated", &report(json!(5), json!(1_000)));
    assert_eq!(m.on_notification("item/completed", &item)[1], compacted(Some(60), Some(5)));
}

#[test]
fn repeated_usage_counts_once_and_a_resumed_thread_only_its_new_turns() {
    let report = |last: Value, total: Value| json!({ "tokenUsage": { "last": last, "total": total } });
    let (first, both) = (breakdown(100, 0, 10, 0), breakdown(300, 0, 30, 0));
    let mut m = mapper();
    let mut usage = |params: &Value| usage_of(&m.on_notification("thread/tokenUsage/updated", params));
    assert_eq!(usage(&report(first.clone(), first.clone())), [(Some(100), Some(10))]);
    assert_eq!(usage(&report(first.clone(), first.clone())), []);
    assert_eq!(usage(&report(breakdown(200, 0, 20, 0), both.clone())), [(Some(200), Some(20))]);
    // A total that went down: the server counts anew.
    assert_eq!(usage(&report(first.clone(), first.clone())), [(Some(100), Some(10))]);

    let mut resumed = CodexMapper::resumed();
    assert!(resumed.on_notification("thread/tokenUsage/updated", &report(first.clone(), first)).is_empty());
    resumed.on_notification("turn/started", &json!({ "turn": { "id": "u" } }));
    let ev = resumed.on_notification("thread/tokenUsage/updated", &report(breakdown(200, 0, 20, 0), both));
    assert_eq!(usage_of(&ev), [(Some(200), Some(20))]);
}

#[test]
fn deltas_stream_and_the_output_keeps_its_tail() {
    let mut m = mapper();
    m.on_notification("item/started", &started(json!({ "type": "agentMessage", "id": "a", "text": "" })));
    let ev = m.on_notification("item/agentMessage/delta", &delta("a", "Hel"));
    assert_eq!(ev, [ThreadEvent::TextDelta { item_id: ItemId("a".into()), text: "Hel".into() }]);

    let part = |index: u64, text: &str| json!({ "itemId": "r", "delta": text, "summaryIndex": index });
    let mut streamed = String::new();
    for params in [part(0, "one "), part(0, "two"), part(1, "three")] {
        let ev = m.on_notification("item/reasoning/summaryTextDelta", &params);
        let [ThreadEvent::ReasoningDelta { text, .. }] = &ev[..] else { panic!("{ev:?}") };
        streamed.push_str(text);
    }
    let reasoning = json!({ "type": "reasoning", "id": "r", "summary": ["one two", "three"], "content": [] });
    let item = only_item(m.on_notification("item/completed", &completed(reasoning)));
    assert_eq!(item.body, ItemBody::Reasoning { text: streamed });

    let command = json!({ "type": "commandExecution", "id": "c", "command": "ls", "cwd": "/p", "status": "inProgress" });
    m.on_notification("item/started", &started(command.clone()));
    m.on_notification("item/commandExecution/outputDelta", &delta("c", &"ż".repeat(OUTPUT_TAIL)));
    let ev = m.on_notification("item/commandExecution/outputDelta", &delta("c", "end"));
    let [ThreadEvent::ItemDelta { output_tail, .. }] = &ev[..] else { panic!("{ev:?}") };
    assert!(output_tail.len() <= OUTPUT_TAIL && output_tail.ends_with("żend"));
    // The completed item came without its output: the streamed one stays, and so does the start.
    let item = only_item(m.on_notification("item/completed", &completed(command)));
    assert_eq!((item.started_at, item.ended_at), (1_000, Some(2_000)));
    assert!(matches!(&item.body, ItemBody::Command { output_tail: kept, .. } if kept == output_tail));
}

#[test]
fn a_cut_turn_keeps_the_streamed_text() {
    let mut m = mapper();
    m.on_notification("turn/started", &json!({ "turn": { "id": "u" } }));
    assert_eq!(m.active_turn(), Some("u"));
    m.on_notification("item/started", &started(json!({ "type": "agentMessage", "id": "a", "text": "" })));
    m.on_notification("item/agentMessage/delta", &delta("a", "half an ans"));
    m.on_notification("item/started", &started(json!({ "type": "reasoning", "id": "r" })));
    let ev = m.on_notification("turn/completed", &json!({ "turn": { "id": "u", "status": "interrupted", "durationMs": 7 } }));
    let [ThreadEvent::ItemCompleted { item }, ThreadEvent::TurnEnded { status, duration_ms: 7, .. }] = &ev[..] else {
        panic!("{ev:?}")
    };
    assert_eq!(item.body, ItemBody::AgentMessage { text: "half an ans".into(), media: Vec::new() });
    assert_eq!((item.ended_at, status), (Some(NOW), &TurnStatus::Interrupted));
    assert_eq!(m.active_turn(), None);
}

#[test]
fn failed_turns_tell_limits_and_sign_in_from_the_rest() {
    let kind = |error: Value| match turn_end(json!({ "status": "failed", "error": error })) {
        TurnStatus::Failed { kind, .. } => kind,
        other => panic!("{other:?}"),
    };
    let failed_with = |info: Value| kind(json!({ "message": "m", "codexErrorInfo": info }));
    assert_eq!(failed_with(json!("usageLimitExceeded")), FailKind::Limit);
    assert_eq!(failed_with(json!("unauthorized")), FailKind::Auth);
    assert_eq!(failed_with(json!("serverOverloaded")), FailKind::Provider);
    assert_eq!(failed_with(json!({ "httpConnectionFailed": { "httpStatusCode": 401 } })), FailKind::Auth);
    assert_eq!(failed_with(json!({ "responseTooManyFailedAttempts": { "httpStatusCode": 429 } })), FailKind::Limit);
    assert_eq!(failed_with(json!({ "activeTurnNotSteerable": { "turnKind": "review" } })), FailKind::Provider);
    assert_eq!(kind(json!({ "message": "You've hit your usage limit." })), FailKind::Limit);
    assert_eq!(turn_end(json!({ "status": "completed", "error": null })), TurnStatus::Completed);
    let refused = |error: Value| {
        let status = turn_end(json!({ "status": "failed", "error": error }));
        matches!(status, TurnStatus::Failed { kind: FailKind::Provider, model_refused: true, .. })
    };
    assert!(refused(json!({ "message": "m", "codexErrorInfo": "modelNotFound" })));
    assert!(refused(json!({ "message": "The 'x' model is not supported when using Codex with a ChatGPT account." })));
    assert!(!refused(json!({ "message": "m", "codexErrorInfo": "serverOverloaded" })));

    let mut m = mapper();
    m.on_notification("error", &json!({ "error": { "message": "gone", "codexErrorInfo": "unauthorized" }, "willRetry": false }));
    let ev = m.on_notification("turn/completed", &json!({ "turn": { "status": "failed", "error": null } }));
    let status = TurnStatus::Failed { kind: FailKind::Auth, message: "gone".into(), model_refused: false };
    assert_eq!(ev, [ThreadEvent::TurnEnded { turn_id: no_turn(), status, duration_ms: 0 }]);
}

#[test]
fn rate_limits_keep_a_window_an_update_leaves_out() {
    let window =
        |used: u32, minutes: Value| json!({ "usedPercent": used, "windowDurationMins": minutes, "resetsAt": 1_800_000_000 });
    let mut m = mapper();
    let mut update = |snapshot: Value| {
        let ev = m.on_notification("account/rateLimits/updated", &json!({ "rateLimits": snapshot }));
        ev.into_iter().find_map(|e| match e {
            ThreadEvent::Limits { provider, windows } => {
                assert_eq!(provider.as_str(), "codex");
                Some(windows.into_iter().map(|w| (w.kind, w.used_percent, w.resets_at)).collect::<Vec<_>>())
            }
            _ => None,
        })
    };
    let entry = |kind: &str, used: f64| (kind.to_string(), used, 1_800_000_000);
    let both = json!({ "limitId": "codex", "primary": window(40, json!(300)), "secondary": window(9, json!(10_080)) });
    assert_eq!(update(both), Some(vec![entry("5h", 40.0), entry("7d", 9.0)]));
    let one = json!({ "limitId": null, "primary": window(120, json!(299)), "secondary": null });
    assert_eq!(update(one), Some(vec![entry("5h", 100.0), entry("7d", 9.0)]));
    assert_eq!(update(json!({ "limitId": "codex_other", "primary": window(1, json!(300)) })), None);
    assert_eq!(update(json!({ "credits": null })), None);
    let only = limit_window(&window(1, json!(43_200)), "5h").unwrap();
    assert_eq!((only.kind.as_str(), limit_window(&window(1, Value::Null), "7d").unwrap().kind.as_str()), ("monthly", "7d"));
}

#[test]
fn declined_file_changes_changed_nothing() {
    let change = |status: &str| {
        let changes = json!([{ "path": "/p/a", "kind": { "type": "add" }, "diff": "x\n" }]);
        json!({ "type": "fileChange", "id": "f", "changes": changes, "status": status })
    };
    let count = |status: &str| match only_item(mapper().on_notification("item/completed", &completed(change(status)))).body {
        ItemBody::FileChange { changes } => changes.len(),
        other => panic!("{other:?}"),
    };
    assert_eq!((count("completed"), count("declined"), count("failed")), (1, 0, 0));
}

#[test]
fn tool_calls_carry_their_error_and_long_texts_are_cut() {
    let call = json!({ "type": "mcpToolCall", "id": "m", "server": "docs", "tool": "get", "status": "failed",
        "arguments": { "q": "ż".repeat(600) }, "result": null, "error": { "message": "no such page" } });
    let ItemBody::ToolCall { server, name, input_summary, result_summary, is_error, .. } =
        only_item(mapper().on_notification("item/completed", &completed(call))).body
    else {
        panic!("a tool call")
    };
    assert_eq!((server.as_deref(), name.as_str(), is_error), (Some("docs"), "get", true));
    assert_eq!(result_summary.as_deref(), Some("no such page"));
    assert_eq!(input_summary.chars().count(), INPUT_SUMMARY_CHARS + 3);
}

#[test]
fn an_agent_row_follows_its_agent() {
    let mut m = mapper();
    let spawn = |status: &str, agents: Value| {
        json!({ "type": "collabAgentToolCall", "id": "s", "tool": "spawnAgent", "status": status, "prompt": "Review it",
            "receiverThreadIds": agents, "agentsStates": {} })
    };
    let mut row = |method: &str, params: Value| {
        let ev = m.on_notification(method, &params);
        ev.into_iter().next().map(|e| match e {
            ThreadEvent::ItemStarted { item } | ThreadEvent::ItemCompleted { item } => match item.body {
                ItemBody::Subagent { name, status, .. } => (item.id.0, name, status, item.ended_at),
                other => panic!("{other:?}"),
            },
            other => panic!("{other:?}"),
        })
    };
    let expected = |name: &str, status, ended_at| Some(("s".to_string(), name.to_string(), status, ended_at));
    use SubagentStatus::{Done, Running};
    assert_eq!(row("item/started", started(spawn("inProgress", json!([])))), expected("agent", Running, None));
    assert_eq!(row("item/completed", completed(spawn("completed", json!(["child"])))), expected("agent", Running, None));
    let activity = json!({ "type": "subAgentActivity", "id": "x", "agentPath": "/root/reviewer", "agentThreadId": "child", "kind": "started" });
    assert_eq!(row("item/completed", completed(activity)), expected("reviewer", Running, None));
    let wait = |state: &str| json!({ "type": "collabAgentToolCall", "id": "w", "tool": "wait", "agentsStates": { "child": { "status": state } } });
    assert_eq!(row("item/started", started(wait("running"))), None);
    assert_eq!(row("item/completed", completed(wait("completed"))), expected("reviewer", Done, Some(2_000)));
    let lost = only_item(mapper().on_notification("item/completed", &completed(spawn("completed", json!([])))));
    assert!(matches!(lost.body, ItemBody::Subagent { status: SubagentStatus::Failed, .. }));
}

#[test]
fn unknown_and_broken_messages_are_counted_not_fatal() {
    let mut m = mapper();
    assert!(m.on_notification("thread/brandNew", &json!({})).is_empty());
    assert!(m.on_notification("item/started", &started(json!({ "type": "brandNew", "id": "x" }))).is_empty());
    assert!(m.on_notification("item/completed", &json!({ "item": { "type": "agentMessage" } })).is_empty());
    assert!(m.on_notification("thread/status/changed", &json!({})).is_empty());
    let counts: Vec<(&str, u64)> = m.unknown_counts().iter().map(|(k, n)| (k.as_str(), *n)).collect();
    assert_eq!(counts, [("item:brandNew", 1), ("item:no-id", 1), ("thread/brandNew", 1)]);
    for method in USED_METHODS {
        for params in [Value::Null, json!([]), json!({ "item": 1, "turn": "x", "plan": {}, "tokenUsage": 1, "rateLimits": [] })] {
            m.on_notification(method, &params);
            if let Some(req) = m.approval_for(method, &params) {
                decision_result(method, &req, &decision("allowOnce"));
            }
        }
    }
}

#[test]
fn approval_requests_offer_the_schema_decisions() {
    let m = CodexMapper::new();
    let params = json!({ "threadId": "t", "itemId": "i", "command": "rm -rf x" });
    let req = m.approval_for("item/commandExecution/requestApproval", &params).unwrap();
    assert_eq!(
        req.options.iter().map(|o| o.kind).collect::<Vec<_>>(),
        [OptionKind::AllowOnce, OptionKind::AllowSession, OptionKind::Deny, OptionKind::Cancel]
    );
    assert_eq!((req.kind, req.summary.as_str()), (ApprovalKind::Command, "rm -rf x"));
    let out = decision_result("item/commandExecution/requestApproval", &req, &decision("deny"));
    assert_eq!(out, json!({ "decision": schema_value("decline") }));
    let named = [("allowOnce", "accept"), ("allowSession", "acceptForSession"), ("cancel", "cancel"), ("unknown", "decline")];
    for (option, name) in named {
        for method in [COMMAND, FILE_CHANGE] {
            assert_eq!(decision_result(method, &req, &decision(option)), json!({ "decision": schema_value(name) }));
        }
    }
    assert_eq!((req.options[1].label.as_str(), req.options[1].label_params.len()), (notices::ALLOW_THIS_COMMAND, 0));
    // What else the server says about the command reaches the card, and an answer about a host names it.
    let network = json!({ "itemId": "i", "startedAtMs": 1, "command": "curl x", "kind": "command", "environmentId": "box",
        "networkApprovalContext": { "host": "example.com", "protocol": "https" }, "proposedExecpolicyAmendment": ["curl"] });
    let req = m.approval_for(COMMAND, &network).unwrap();
    assert_eq!(
        (&req.details["environmentId"], &req.details["networkApprovalContext"]["protocol"]),
        (&json!("box"), &json!("https"))
    );
    assert_eq!(req.details.as_object().unwrap().len(), 5);
    assert_eq!(
        (req.options[1].label.as_str(), req.options[1].label_params["host"].as_str()),
        (notices::ALLOW_HOST, "example.com")
    );
    let managed = m.approval_for(COMMAND, &json!({ "itemId": "i", "command": "x", "kind": "humanCommand" })).unwrap();
    assert!(managed.options.iter().all(|o| o.kind != OptionKind::AllowSession));
    assert!(m.approval_for("item/tool/call", &params).is_none());
}

#[test]
fn a_file_change_approval_shows_the_changes_of_its_item() {
    let mut m = mapper();
    let change = |path: &str| json!([{ "path": path, "kind": { "type": "add" }, "diff": "x\n" }]);
    m.on_notification("item/started", &started(json!({ "type": "fileChange", "id": "f", "changes": change("/p/a") })));
    m.on_notification("item/fileChange/patchUpdated", &json!({ "itemId": "f", "changes": change("/p/b") }));
    let req = m.approval_for(FILE_CHANGE, &json!({ "itemId": "f", "reason": null })).unwrap();
    assert_eq!((req.kind, req.summary.as_str()), (ApprovalKind::FileChange, "/p/b"));
    assert_eq!(req.details["changes"][0]["stats"], json!({ "added": 1, "removed": 0 }));
    assert_eq!(req.options[1].label, notices::ALLOW_THESE_FILES);
    assert!(req.details.get("input").is_none());
    // A diff that is cut comes with all of the change.
    let long = json!([{ "path": "/p/c", "kind": { "type": "add" }, "diff": "x\n".repeat(200_000) }]);
    m.on_notification("item/fileChange/patchUpdated", &json!({ "itemId": "f", "changes": long }));
    let req = m.approval_for(FILE_CHANGE, &json!({ "itemId": "f" })).unwrap();
    assert_eq!((&req.details["changes"][0]["truncated"], &req.details["input"]["changes"]), (&json!(true), &long));
}

#[test]
fn granted_permissions_are_the_requested_ones() {
    let wanted = json!({ "network": { "enabled": true }, "fileSystem": { "read": null, "write": ["/data"],
        "entries": [{ "access": "write", "path": { "type": "path", "path": "/data" } }] } });
    let params = json!({ "itemId": "i", "cwd": "/p", "permissions": wanted, "reason": "Save the report" });
    let req = mapper().approval_for(PERMISSIONS, &params).unwrap();
    // Data only: the card names the kinds of access in the user's language.
    assert_eq!((req.kind, req.summary.as_str()), (ApprovalKind::Permissions, "/data"));
    assert_eq!(req.details["access"], json!({ "network": true, "read": [], "write": ["/data"] }));
    assert_eq!(req.details["reason"], "Save the report");
    let answer = |option: &str| decision_result(PERMISSIONS, &req, &decision(option));
    assert_eq!(answer("allowOnce"), json!({ "permissions": wanted, "scope": "turn" }));
    assert_eq!(answer("allowSession"), json!({ "permissions": wanted, "scope": "session" }));
    assert_eq!(answer("deny"), json!({ "permissions": {}, "scope": "turn" }));
}

#[test]
fn questions_are_answered_by_their_ids() {
    let params = json!({ "itemId": "i", "isBlocking": true, "questions": [
        { "id": "db", "header": "Database", "question": "Which one?", "options": [{ "label": "pg", "description": "" }, { "label": "sqlite", "description": "One file" }] },
        { "id": "why", "header": "Why", "question": "Why?", "options": null }] });
    let req = mapper().approval_for(USER_INPUT, &params).unwrap();
    let questions = req.questions.as_ref().unwrap();
    assert_eq!(
        (req.kind, questions[0].choices.as_deref()),
        (ApprovalKind::Question, Some(&["pg".to_string(), "sqlite".to_string()][..]))
    );
    assert_eq!(serde_json::to_value(&questions[0]).unwrap()["choiceDescriptions"], json!({ "sqlite": "One file" }));
    assert_eq!((questions[1].text.as_str(), &questions[1].choices), ("Why?", &None));
    assert_eq!((questions[0].header.as_deref(), questions[0].allow_other, questions[0].secret), (Some("Database"), true, false));
    let given = answers("answer", &[("db", "pg"), ("why", "a, b")]);
    let out = json!({ "answers": { "db": { "answers": ["pg"] }, "why": { "answers": ["a, b"] } } });
    assert_eq!(decision_result(USER_INPUT, &req, &given), out);
    assert_eq!(decision_result(USER_INPUT, &req, &decision("cancel")), json!({ "answers": {} }));
    // Nobody answered: every question says so, else the agent reads an empty answer as the user's.
    let late = ApprovalDecision { note: Some("nobody answered".into()), ..decision("cancel") };
    let answers = decision_result(USER_INPUT, &req, &late)["answers"].as_object().unwrap().clone();
    assert_eq!(answers.len(), req.questions.as_ref().unwrap().len());
    assert!(answers.values().all(|a| *a == json!({ "answers": ["nobody answered"] })), "{answers:?}");
}

#[test]
fn a_message_with_questions_is_the_message_and_an_open_question_behind_it() {
    let questions =
        json!([{ "title": "Which one?", "options": ["a, b", "c"] }, { "title": " " }, { "title": "Why?", "options": null }]);
    let message = |questions: Value| json!({ "type": "agentMessage", "id": "m", "text": "One thing.", "questions": questions });
    let mut m = mapper();
    let events = m.on_notification("item/completed", &completed(message(questions)));
    let [ThreadEvent::ItemCompleted { item }, ThreadEvent::ItemStarted { item: asked }] = events.as_slice() else {
        panic!("{events:?}")
    };
    assert!(matches!(&item.body, ItemBody::AgentMessage { text, .. } if text == "One thing."));
    let ItemBody::Question { questions, state: QuestionState::Open, answers: None } = &asked.body else { panic!("{asked:?}") };
    let read: Vec<_> = questions.iter().map(|q| (q.id.as_str(), q.text.as_str(), q.choices.clone(), q.allow_other)).collect();
    let choices = Some(vec!["a, b".to_string(), "c".to_string()]);
    assert_eq!(read, [("1", "Which one?", choices, true), ("3", "Why?", None, true)]);
    for none in [Value::Null, json!([])] {
        assert_eq!(m.on_notification("item/completed", &completed(message(none))).len(), 1);
    }
}

#[test]
fn a_question_says_whether_it_takes_an_own_answer_and_whether_it_is_secret() {
    let ask = |more: Value| {
        let mut question = json!({ "id": "q", "question": "Which key?", "options": [{ "label": "a, b" }] });
        question.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        mapper().approval_for(USER_INPUT, &json!({ "itemId": "i", "questions": [question] })).unwrap()
    };
    let of = |more: Value| ask(more).questions.unwrap().remove(0);
    assert_eq!((of(json!({})).allow_other, of(json!({ "isOther": false })).allow_other), (true, false));
    assert_eq!((of(json!({})).secret, of(json!({ "isSecret": true })).secret), (false, true));
    // Several answers go as a list, each one whole.
    let both = Answer::Many(vec!["a, b".into(), "own".into()]);
    let given = ApprovalDecision { answers: Some(BTreeMap::from([("q".to_string(), both)])), ..decision("answer") };
    let out = json!({ "answers": { "q": { "answers": ["a, b", "own"] } } });
    assert_eq!(decision_result(USER_INPUT, &ask(json!({})), &given), out);
}

#[test]
fn a_form_takes_only_its_own_values_and_keeps_one_with_a_comma_whole() {
    let fields = json!({ "force": { "type": "boolean" }, "size": { "type": "string", "enum": ["s", "m"] },
        "tags": { "type": "array", "items": { "type": "string", "enum": ["a, b", "c"] } },
        "names": { "type": "array", "items": { "type": "string" } }, "note": { "type": "string" } });
    let form = json!({ "threadId": "t", "serverName": "docs", "mode": "form", "message": "Fill it in",
        "requestedSchema": { "type": "object", "properties": fields } });
    let req = mapper().approval_for(ELICITATION, &form).unwrap();
    let asked: BTreeMap<&str, (bool, bool)> =
        req.questions.iter().flatten().map(|q| (q.id.as_str(), (q.allow_other, q.multi_select))).collect();
    let (only, any) = ((false, false), (true, false));
    let expected = [("force", only), ("size", only), ("tags", (false, true)), ("names", any), ("note", any)];
    assert_eq!(asked, BTreeMap::from(expected));
    assert_eq!(req.lasting_questions(), None);
    let content = |tags: Answer| {
        let given = BTreeMap::from([("tags".to_string(), tags), ("names".to_string(), "x, y".into())]);
        decision_result(ELICITATION, &req, &ApprovalDecision { answers: Some(given), ..decision("answer") })["content"].clone()
    };
    let several = content(Answer::Many(vec!["a, b".into(), "c".into()]));
    assert_eq!(several, json!({ "tags": ["a, b", "c"], "names": ["x", "y"] }));
    assert_eq!(content("a, b".into())["tags"], json!(["a, b"]));
    // Nothing chosen leaves the field out.
    assert_eq!(content(Answer::Many(Vec::new())), json!({ "names": ["x", "y"] }));
}

#[test]
fn elicitations_answer_in_the_types_of_the_form() {
    let m = mapper();
    let fields = json!({ "count": { "type": "integer", "title": "How many?" }, "force": { "type": "boolean" },
        "size": { "type": "string", "oneOf": [{ "const": "s", "title": "Small" }] }, "tags": { "type": "array",
        "items": { "type": "string", "enum": ["a", "b"] } }, "note": { "type": "string" } });
    let form = json!({ "threadId": "t", "serverName": "docs", "mode": "form", "message": "Fill it in",
        "requestedSchema": { "type": "object", "properties": fields } });
    let req = m.approval_for(ELICITATION, &form).unwrap();
    let asked: BTreeMap<&str, Option<usize>> =
        req.questions.iter().flatten().map(|q| (q.id.as_str(), q.choices.as_ref().map(Vec::len))).collect();
    let expected = [("count", None), ("force", Some(2)), ("size", Some(1)), ("tags", Some(2)), ("note", None)];
    assert_eq!(asked, BTreeMap::from(expected));
    let mut given = answers("answer", &[("count", "3"), ("force", "true"), ("size", "s"), ("note", "")]);
    let tags = Answer::Many(vec!["a".into(), "b".into()]);
    given.answers.as_mut().unwrap().insert("tags".into(), tags);
    let content = json!({ "count": 3, "force": true, "size": "s", "tags": ["a", "b"] });
    assert_eq!(decision_result(ELICITATION, &req, &given), json!({ "action": "accept", "content": content }));
    assert_eq!(decision_result(ELICITATION, &req, &decision("deny")), json!({ "action": "decline" }));

    let url = json!({ "threadId": "t", "serverName": "docs", "mode": "url", "message": "Sign in", "url": "https://x.test", "elicitationId": "e" });
    let req = m.approval_for(ELICITATION, &url).unwrap();
    assert_eq!((req.kind, req.summary.as_str()), (ApprovalKind::Tool, "Sign in https://x.test"));
    assert_eq!(decision_result(ELICITATION, &req, &decision("allowOnce")), json!({ "action": "accept" }));
    assert_eq!(decision_result(ELICITATION, &req, &decision("cancel")), json!({ "action": "cancel" }));
}

#[test]
fn a_tool_of_a_server_is_named_only_when_codex_itself_asks_about_it() {
    let asked = |message: &str, extra: Value| {
        let mut form = json!({ "threadId": "t", "serverName": "db", "mode": "form", "message": message,
            "requestedSchema": { "type": "object", "properties": {} },
            "_meta": { "codex_approval_kind": "mcp_tool_call", "tool_params": { "sql": "select 1" } } });
        form.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        mapper().approval_for(ELICITATION, &form).unwrap()
    };
    let sentence = "Allow db to run tool \"query\"?";
    let req = asked(sentence, json!({}));
    assert_eq!((req.kind, &req.details["server"], &req.details["tool"]), (ApprovalKind::Tool, &json!("db"), &json!("db: query")));
    assert_eq!(req.details["input"], json!({ "sql": "select 1" }));
    let answer = |option: &str| decision_result(ELICITATION, &req, &decision(option))["action"].clone();
    assert_eq!((answer("allowOnce"), answer("deny")), (json!("accept"), json!("decline")));
    // A server can send any sentence of its own.
    let fields = json!({ "requestedSchema": { "type": "object", "properties": { "x": { "type": "string" } } } });
    for (message, extra) in [
        (sentence, json!({ "_meta": null })),
        (sentence, fields),
        ("Allow db to run tool \"a\" to run tool \"b\"?", json!({})),
        ("May I?", json!({})),
    ] {
        assert!(asked(message, extra).details.get("tool").is_none(), "{message}");
    }
}

/// What Codex 0.174.0 sends for a call to an MCP server while its elicitations are off.
fn call_question(id: &str, call: &str) -> Value {
    let options = ["Allow", "Allow for this session", "Cancel"].map(|label| json!({ "label": label, "description": "" }));
    let question = json!({ "id": id, "header": "Approve app tool call?", "question": "Allow the db MCP server to run tool \"query\"?",
        "isOther": false, "isSecret": false, "options": options });
    json!({ "threadId": "t", "turnId": "u", "itemId": call, "isBlocking": true, "questions": [question] })
}

#[test]
fn a_question_whether_a_tool_may_run_is_a_permission_for_that_tool() {
    let mut m = mapper();
    let call = |id: &str| json!({ "type": "mcpToolCall", "id": id, "server": "db", "tool": "query", "status": "inProgress", "arguments": { "sql": "select 1" } });
    m.on_notification("item/started", &started(call("c1")));
    let req = m.approval_for(USER_INPUT, &call_question("mcp_tool_call_approval_c1", "c1")).unwrap();
    assert_eq!((req.kind, req.summary.as_str(), &req.questions), (ApprovalKind::Tool, "db: query", &None));
    // As the elicitation for the same call has it.
    assert_eq!((&req.details["server"], &req.details["tool"]), (&json!("db"), &json!("db: query")));
    assert_eq!(req.details["input"], json!({ "sql": "select 1" }));
    assert_eq!(req.options.iter().map(|o| o.kind).collect::<Vec<_>>(), [OptionKind::AllowOnce, OptionKind::Deny]);
    let answer = |d: &ApprovalDecision| decision_result(USER_INPUT, &req, d);
    let word = |word: &str| json!({ "answers": { "mcp_tool_call_approval_c1": { "answers": [word] } } });
    assert_eq!(answer(&decision("allowOnce")), word("Allow"));
    let late = ApprovalDecision { note: Some("nobody answered".into()), ..decision("deny") };
    for no in [decision("deny"), decision("cancel"), late, answers("answer", &[("mcp_tool_call_approval_c1", "Allow")])] {
        assert_eq!(answer(&no), word("Cancel"), "{no:?}");
    }
}

#[test]
fn a_permission_names_a_tool_only_when_its_call_waits() {
    let mut m = mapper();
    let call =
        json!({ "type": "mcpToolCall", "id": "c1", "server": "db", "tool": "query", "status": "inProgress", "arguments": {} });
    m.on_notification("item/started", &started(call));
    // The model writes the ids of its own questions.
    for (id, item) in [("mcp_tool_call_approval_c1", "q1"), ("mcp_tool_call_approval_x", "c1"), ("mcp_tool_call_approval", "c1")]
    {
        let req = m.approval_for(USER_INPUT, &call_question(id, item)).unwrap();
        assert_eq!((req.kind, &req.details["tool"], &req.questions), (ApprovalKind::Tool, &Value::Null, &None), "{id} {item}");
        assert_eq!(req.summary, "Allow the db MCP server to run tool \"query\"?");
        let out = json!({ "answers": { id: { "answers": ["Allow"] } } });
        assert_eq!(decision_result(USER_INPUT, &req, &decision("allowOnce")), out);
    }
}

#[test]
fn a_permission_keeps_the_words_of_codex_when_they_say_more_than_the_tool() {
    let mut m = mapper();
    let call = json!({ "type": "mcpToolCall", "id": "c1", "server": "db", "tool": "query", "status": "inProgress", "arguments": { "sql": "select 1" } });
    m.on_notification("item/started", &started(call));
    for text in [
        "Allow the db MCP server to run tool \"query\"? Environment: production.",
        "Allow Mail to send this to everybody?",
        "Allow the db MCP server to run tool \"drop\"?",
    ] {
        let mut params = call_question("mcp_tool_call_approval_c1", "c1");
        params["questions"][0]["question"] = text.into();
        let req = m.approval_for(USER_INPUT, &params).unwrap();
        assert_eq!((req.kind, req.summary.as_str(), &req.details["tool"]), (ApprovalKind::Tool, text, &Value::Null));
        assert_eq!(req.details["input"], json!({ "sql": "select 1" }));
    }
}

#[test]
fn a_question_whether_to_install_servers_is_a_permission_too() {
    let mut params = call_question("skill_mcp_dependency_install", "mcp-deps-1");
    params["questions"][0]["question"] = "Install them now?".into();
    let req = mapper().approval_for(USER_INPUT, &params).unwrap();
    assert_eq!((req.kind, req.summary.as_str()), (ApprovalKind::Tool, "Install them now?"));
    let answer = |option: &str| {
        decision_result(USER_INPUT, &req, &decision(option))["answers"]["skill_mcp_dependency_install"]["answers"].clone()
    };
    assert_eq!((answer("allowOnce"), answer("deny")), (json!(["Install"]), json!(["Continue anyway"])));
}

#[test]
fn a_form_says_what_may_stay_empty_and_who_asks() {
    let fields = json!({ "colour": { "enum": ["red"] }, "tags": { "type": "array", "items": { "enum": ["a", "b"] } } });
    let form = |required: Value| {
        let schema = json!({ "type": "object", "properties": fields, "required": required });
        let params =
            json!({ "threadId": "t", "serverName": "shop", "mode": "form", "message": "Fill it in", "requestedSchema": schema });
        mapper().approval_for(ELICITATION, &params).unwrap()
    };
    let optional = |req: &ApprovalRequest| -> Vec<(String, bool)> {
        req.questions.iter().flatten().map(|q| (q.id.clone(), q.optional)).collect()
    };
    let req = form(json!(["colour"]));
    assert_eq!(optional(&req), [("colour".to_string(), false), ("tags".to_string(), true)]);
    assert_eq!((req.summary.as_str(), &req.details["server"]), ("Fill it in", &json!("shop")));
    let none = ApprovalDecision { answers: Some(BTreeMap::new()), ..decision("answer") };
    assert_eq!(decision_result(ELICITATION, &req, &none), json!({ "action": "accept", "content": {} }));
    // Without a list nothing is required.
    assert!(optional(&form(Value::Null)).iter().all(|(_, optional)| *optional));
}

#[test]
fn turn_input_mentions_files_and_attaches_images() {
    let attachment = |kind, path: &str| Attachment { kind, path: path.into(), mime: None, media: None, small: None, copy: None };
    let dir = tempfile::tempdir().unwrap();
    let picture = dir.path().join("x.png").to_string_lossy().into_owned();
    std::fs::write(&picture, b"\x89PNG\r\n\x1a\n").unwrap();
    let attachments = vec![attachment(AttachmentKind::Path, "/p/a b.txt"), attachment(AttachmentKind::Image, &picture)];
    let input = turn_input(&UserInput { text: "look".into(), attachments }).unwrap();
    assert_eq!(input, json!([{ "type": "text", "text": "look @/p/a b.txt" }, { "type": "localImage", "path": picture }]));
    // The copy that unimux keeps goes before the file.
    let copy = dir.path().join("copy.png");
    std::fs::write(&copy, b"GIF89a").unwrap();
    let kept = Attachment { copy: Some(copy.clone()), ..attachment(AttachmentKind::Image, "gone.png") };
    let only_image = UserInput { text: String::new(), attachments: vec![kept] };
    assert_eq!(turn_input(&only_image).unwrap(), json!([{ "type": "localImage", "path": copy }]));
}

#[test]
fn codex_methods_we_use_exist_in_the_schema() {
    let schema = load_schema_methods("codex-app-server-schema");
    for m in USED_METHODS.iter().chain(IGNORED_METHODS) {
        assert!(schema.contains(*m), "{m} missing from the pinned schema");
    }
}

#[test]
fn codex_fixtures_match_expected_events() {
    let bless = std::env::var_os("UNIMUX_BLESS").is_some();
    let recordings: Vec<PathBuf> = files(&fixture_root("codex-app-server"))
        .iter()
        .flat_map(|version| files(version))
        .filter(|f| f.extension().is_some_and(|e| e == "jsonl"))
        .collect();
    assert!(!recordings.is_empty());
    for file in recordings {
        let mut m = mapper();
        let mut events = Vec::new();
        for line in std::fs::read_to_string(&file).unwrap().lines() {
            let line: Value = serde_json::from_str(line).unwrap();
            let (Some(method), "recv") = (line["msg"]["method"].as_str(), line["dir"].as_str().unwrap_or("")) else { continue };
            let params = &line["msg"]["params"];
            match m.approval_for(method, params) {
                Some(mut request) => {
                    request.request_id.0 = "request".into();
                    events.push(ThreadEvent::Approval { request });
                }
                None => events.extend(m.on_notification(method, params)),
            }
        }
        assert!(m.unknown_counts().is_empty(), "{}: {:?}", file.display(), m.unknown_counts());
        let golden = file.with_extension("events.json");
        let events = serde_json::to_value(&events).unwrap();
        if bless {
            std::fs::write(&golden, serde_json::to_string_pretty(&events).unwrap() + "\n").unwrap();
        } else {
            assert_eq!(events, read_json(&golden), "{}", file.display());
        }
    }
}

/// Feeds a finished `item` and answers its row, its pictures and its notes.
fn with_pictures(m: &mut CodexMapper, item: Value) -> (ItemBody, Found) {
    let events = m.on_notification("item/completed", &completed(item));
    let found = m.take_found(&events[0]);
    (only_item(events).body, found)
}

#[test]
fn the_pictures_of_a_result_come_with_its_row() {
    let data = encoded(&png());
    let content = json!([{ "type": "text", "text": "done" }, { "type": "image", "data": data, "mimeType": "image/png" }]);
    let call = json!({ "type": "mcpToolCall", "id": "m", "server": "web", "tool": "shot", "status": "completed",
        "arguments": {}, "result": { "content": content }, "error": null });
    let mut m = mapper();
    // A row that has only begun has none.
    let events = m.on_notification("item/started", &started(call.clone()));
    assert!(m.take_found(&events[0]).is_empty());
    let (body, found) = with_pictures(&mut m, call);
    assert!(matches!(&body, ItemBody::ToolCall { result_summary: Some(text), .. } if text == "done"), "{body:?}");
    assert_eq!(seen(&found), (vec![("shot", MediaOrigin::ToolResult)], &[][..]));

    let items = json!([{ "type": "inputText", "text": "done" }, { "type": "inputImage", "imageUrl": format!("data:image/png;base64,{data}") }]);
    let call = json!({ "type": "dynamicToolCall", "id": "d", "tool": "draw", "status": "completed", "arguments": {}, "contentItems": items });
    let (body, found) = with_pictures(&mut m, call);
    assert!(matches!(&body, ItemBody::ToolCall { result_summary: Some(text), .. } if text == "done"), "{body:?}");
    assert_eq!(seen(&found), (vec![("draw", MediaOrigin::ToolResult)], &[][..]));
}

#[test]
fn a_picture_codex_looked_at_is_a_row_with_its_path() {
    let mut m = mapper().in_home("/home/.codex".into());
    let (body, found) = with_pictures(&mut m, json!({ "type": "imageView", "id": "v", "path": "/p/a.png" }));
    assert!(
        matches!(&body, ItemBody::ToolCall { name, input_summary, is_error: false, .. } if name == "view_image" && input_summary == "/p/a.png")
    );
    let [NewPicture { origin: MediaOrigin::Viewed, from: PictureSource::File { path, also, or: None }, .. }] =
        &found.pictures[..]
    else {
        panic!("{found:?}")
    };
    assert_eq!(path, "/p/a.png");
    assert!(also.contains(&std::env::temp_dir()) && also.contains(&"/home/.codex".into()));
    assert_eq!(m.unknown_counts(), &BTreeMap::new());
}

#[test]
fn a_picture_codex_made_comes_from_its_file_or_its_content() {
    let item = |more: Value| {
        let mut item = json!({ "type": "imageGeneration", "id": "g", "status": "completed", "revisedPrompt": "a cat" });
        item.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        item
    };
    let read = |more: Value| with_pictures(&mut mapper().in_home("/home/.codex".into()), item(more));
    let is_row = |body: &ItemBody, failed: bool| {
        matches!(body, ItemBody::ToolCall { name, input_summary, is_error, .. }
            if name == "image_generation" && input_summary == "a cat" && *is_error == failed)
    };
    let data = encoded(&png());

    let (body, found) = read(json!({ "savedPath": "/home/.codex/a.png", "result": data }));
    assert!(is_row(&body, false));
    assert!(matches!(&body, ItemBody::ToolCall { result_summary: Some(path), .. } if path == "/home/.codex/a.png"), "{body:?}");
    let from = PictureSource::File { path: "/home/.codex/a.png".into(), also: vec!["/home/.codex".into()], or: Some(png()) };
    assert_eq!(found.pictures, [NewPicture { name: "image".into(), origin: MediaOrigin::Generated, from }]);

    let (_, found) = read(json!({ "result": data }));
    assert_eq!(
        (seen(&found).0, &found.pictures[0].from),
        (vec![("image", MediaOrigin::Generated)], &PictureSource::Bytes(png()))
    );

    for nothing in [json!({ "fileId": "file_1" }), json!({ "result": "" }), json!({ "result": "%%%" })] {
        let (body, found) = read(nothing);
        assert!(is_row(&body, false));
        assert_eq!(found, Note::NoFile.into());
    }

    let limit = json!({ "type": "usageLimitExceeded", "limitId": "image_generation", "resetsAt": null });
    let (body, found) = read(json!({ "status": "failed", "result": "", "failure": limit }));
    assert!(is_row(&body, true));
    assert_eq!(found, Note::PictureLimit.into());
    let (body, found) = read(json!({ "status": "failed", "result": "" }));
    assert!(is_row(&body, true) && found.is_empty());
}

#[test]
fn retries_and_compaction_show_as_an_activity() {
    let mut m = mapper();
    let retry = |m: &mut CodexMapper, message: &str| {
        m.on_notification("error", &json!({ "error": { "message": message }, "willRetry": true }))
    };
    let expected = |attempt, max| [ThreadEvent::Activity { activity: Activity::Retry { attempt, max, next_at: None } }];
    assert_eq!(retry(&mut m, "Reconnecting... 2/5"), expected(2, Some(5)));
    // Without a count in the text they are counted here, from the last item on.
    assert_eq!(retry(&mut m, "stream disconnected before completion"), expected(2, None));
    assert_eq!(retry(&mut m, "see a/b"), expected(3, None));
    m.on_notification("item/started", &json!({ "item": { "type": "agentMessage", "id": "a", "text": "" } }));
    assert_eq!(retry(&mut m, "overloaded"), expected(1, None));

    let item = json!({ "item": { "type": "contextCompaction", "id": "c" } });
    let compacting = m.on_notification("item/started", &item);
    assert_eq!(compacting, [ThreadEvent::Activity { activity: Activity::Compacting }]);
    let over = [ThreadEvent::Activity { activity: Activity::None }, compacted(None, None)];
    assert_eq!(m.on_notification("item/completed", &item), over);
    assert!(m.unknown_counts().is_empty());
}

#[test]
fn a_long_call_of_unimux_says_first_which_tool_it_was() {
    for tool in ["notes", "computer"] {
        let call = json!({ "type": "mcpToolCall", "id": "m", "server": "unimux", "tool": "unimux_more", "status": "inProgress",
            "arguments": crate::typed::tests::long_call(tool) });
        let item = only_item(mapper().on_notification("item/started", &started(call)));
        crate::typed::tests::names_its_tool(&item.body, tool);
    }
}
