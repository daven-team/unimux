//! The Claude adapter behind the real chat service, against fake-claude: turns, approvals through the MCP server, resume after
//! a crash and a stop, forks, interrupts and usage per turn.

mod support;

use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use support::{Harness, session_files};
use unimux_chat::testing::{FakeDeps, input, pid};
use unimux_chat::{
    Activity, AdapterContext, AdapterFactory, ChatErrorCode, ChatService, DefaultAdapters, EventSink, FailKind, HostPools,
    McpGrant, ModelChoice, ModelList, ModelSource, PermissionLevel, SendMode, SessionEndReason, SessionSpec, ThreadEvent,
    ThreadId, ThreadStatus, TurnStatus, notices,
};
use unimux_providers::AgentTransport;

/// The value after `flag`.
fn value<'a>(argv: &'a [String], flag: &str) -> Option<&'a str> {
    argv.windows(2).find(|w| w[0] == flag).map(|w| w[1].as_str())
}

/// Why the turn that ends `events` failed.
fn failure(events: &[ThreadEvent]) -> Option<FailKind> {
    match events.last() {
        Some(ThreadEvent::TurnEnded { status: TurnStatus::Failed { kind, .. }, .. }) => Some(*kind),
        _ => None,
    }
}

fn output_tokens(events: &[ThreadEvent]) -> u64 {
    let tokens = |e: &ThreadEvent| match e {
        ThreadEvent::Usage { tokens, .. } => tokens.output,
        _ => None,
    };
    events.iter().filter_map(tokens).sum()
}

#[tokio::test]
async fn stream_text_turn_completes() {
    let h = Harness::claude("stream-text").await;
    let t = h.thread().await;
    h.say(&t, "hi").await;
    let ev = h.until_turn_end(&t).await;
    assert!(ev.iter().any(|e| matches!(e, ThreadEvent::TextDelta { .. })), "partial messages are on");
    assert!(ev.iter().any(|e| matches!(e, ThreadEvent::ItemCompleted { item } if item.body.kind_name() == "agentMessage")));
    assert!(matches!(ev.last(), Some(ThreadEvent::TurnEnded { status: TurnStatus::Completed, .. })));
    let argv = h.argv(0);
    assert!(argv.contains(&"--session-id".to_string()));
    // So that every command runs in the folder its card names.
    assert!(h.fake_log().iter().any(|line| line["keepsFolder"] == true));
    let config = std::fs::read_to_string(value(&argv, "--mcp-config").unwrap()).unwrap();
    assert!(h.data_file(&format!("chat/mcp/{t}.json")).is_file());
    let token = config.split("Bearer ").nth(1).and_then(|rest| rest.split('"').next()).unwrap();
    assert!(token.len() > 20 && !argv.iter().any(|a| a.contains(token)));
    assert!(!h.svc.diagnostics(&t).unwrap().contains(token));
}

#[tokio::test]
async fn approval_allow_and_deny_round_trip_through_the_mcp_tool() {
    for (option, expect_error) in [("allowOnce", false), ("deny", true)] {
        let h = Harness::claude("approval").await;
        let t = h.thread().await;
        h.say(&t, "delete build").await;
        let req = h.until_approval(&t).await;
        h.answer(&req.request_id, option).await;
        let ev = h.until_turn_end(&t).await;
        assert!(ev.iter().any(|e| matches!(e, ThreadEvent::ApprovalDone { .. })));
        assert_eq!(h.tool_result_was_error(&ev), expect_error, "{option}");
    }
}

#[tokio::test]
async fn at_auto_claude_decides_itself_and_still_asks_before_a_push() {
    let h = Harness::claude("stream-text").await;
    let t = h.thread().await;
    h.svc.set_permission(&t, PermissionLevel::Auto).await.unwrap();
    h.say(&t, "one").await;
    h.until_turn_end(&t).await;
    let argv = h.argv(0);
    assert_eq!(value(&argv, "--permission-mode"), Some("acceptEdits"));
    let settings = std::fs::read_to_string(value(&argv, "--settings").unwrap()).unwrap();
    assert!(settings.contains("Bash(git push:*)"), "{settings}");
    h.svc.set_permission(&t, PermissionLevel::Ask).await.unwrap();
    h.say(&t, "two").await;
    h.until_turn_end(&t).await;
    let argv = h.argv(1);
    assert_eq!((value(&argv, "--permission-mode"), value(&argv, "--settings")), (Some("default"), None));
}

/// Every yes there is would let the edit through: the level Auto without the vendor's mode, and one to all edits.
#[tokio::test]
async fn while_claude_plans_an_edit_is_a_question() {
    let mode = |mode: &str| json!({ "emit": { "type": "system", "subtype": "status", "permissionMode": mode } });
    let edit = json!({ "toolUse": { "name": "Edit",
        "input": { "file_path": "$cwd${sep}a.txt", "old_string": "a", "new_string": "b" } } });
    let ask = json!({ "mcp": { "tool": "approval" }, "branch": "/behavior", "cases": {
        "allow": [{ "toolResult": { "content": "" } }], "deny": [{ "toolResult": { "content": "no", "isError": true } }] } });
    let turn = |n: Value, steps: Value| json!({ "phase": "turn", "n": n, "steps": steps });
    let lines = [
        turn(json!(1), json!([mode("default"), edit, ask, { "end": {} }])),
        turn(json!(2), json!([mode("plan"), edit, ask, { "end": {} }])),
        turn(json!("*"), json!([mode("acceptEdits"), edit, ask, { "end": {} }])),
    ];
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("plan.jsonl");
    std::fs::write(&file, lines.map(|line| line.to_string()).join("\n")).unwrap();
    let h = Harness::claude_with_scenario_file(&file).await;
    let t = h.thread().await;
    h.say(&t, "one").await;
    let req = h.until_approval(&t).await;
    h.answer(&req.request_id, "allowOnce").await;
    h.until_turn_end(&t).await;
    assert_eq!(h.svc.consents().len(), 1);
    h.say(&t, "two").await;
    let req = h.until_approval(&t).await;
    assert_eq!(req.options.len(), 2, "{:?}", req.options);
    h.answer(&req.request_id, "deny").await;
    h.until_turn_end(&t).await;
    h.say(&t, "three").await;
    assert!(!h.until_turn_end(&t).await.iter().any(|e| matches!(e, ThreadEvent::Approval { .. })));
}

#[tokio::test]
async fn a_remembered_command_is_not_asked_again_in_any_chat() {
    let h = Harness::claude("approval").await;
    let t = h.thread().await;
    h.say(&t, "delete build").await;
    let req = h.until_approval(&t).await;
    h.answer(&req.request_id, "unimux:always").await;
    assert!(!h.tool_result_was_error(&h.until_turn_end(&t).await));
    let other = h.thread().await;
    h.say(&other, "delete build").await;
    let events = h.until_turn_end(&other).await;
    assert!(!events.iter().any(|e| matches!(e, ThreadEvent::Approval { .. })) && !h.tool_result_was_error(&events));
    // Taken back, it is asked again.
    let kept = h.svc.consents();
    assert_eq!(kept.len(), 1);
    h.svc.remove_consent(kept[0].id.clone()).await.unwrap();
    h.say(&other, "delete build").await;
    let req = h.until_approval(&other).await;
    h.answer(&req.request_id, "deny").await;
    assert!(h.tool_result_was_error(&h.until_turn_end(&other).await));
}

#[tokio::test]
async fn an_interrupt_ends_a_turn_that_waits_for_an_approval() {
    let h = Harness::claude("approval").await;
    let t = h.thread().await;
    h.say(&t, "delete build").await;
    h.until_approval(&t).await;
    h.svc.interrupt(&t).await.unwrap();
    assert!(matches!(h.until_turn_end(&t).await.last(), Some(ThreadEvent::TurnEnded { status: TurnStatus::Interrupted, .. })));
    h.say(&t, "/scenario stream-text\nagain").await;
    h.until_turn_end(&t).await;
    assert_eq!(h.fake_log().iter().filter(|l| l.get("argv").is_some()).count(), 1, "the process lives on");
}

#[tokio::test]
async fn crash_mid_turn_fails_the_turn_and_the_next_message_resumes() {
    let h = Harness::claude("crash-mid-turn").await;
    let t = h.thread().await;
    h.say(&t, "go").await;
    let ev = h.until_turn_end(&t).await;
    assert_eq!(failure(&ev), Some(FailKind::ProcessExited));
    let diagnostics = h.svc.diagnostics(&t).unwrap();
    assert!(diagnostics.contains("simulated crash") && diagnostics.contains("exit code: 3"), "{diagnostics}");
    h.say(&t, "/scenario stream-text\nagain").await;
    h.until_turn_end(&t).await;
    assert_eq!(value(&h.argv(1), "--resume"), value(&h.argv(0), "--session-id"));
}

#[tokio::test]
async fn usage_rate_limits_auth_and_interrupt() {
    let h = Harness::claude("usage").await;
    let t = h.thread().await;
    h.say(&t, "x").await;
    assert!(h.until_turn_end(&t).await.iter().any(|e| matches!(e, ThreadEvent::Usage { reported_cost_usd: Some(_), .. })));
    h.say(&t, "/scenario rate-limits\nx").await;
    assert!(h.until_turn_end(&t).await.iter().any(|e| matches!(e, ThreadEvent::Limits { .. })));
    h.say(&t, "/scenario slow-stream\nx").await;
    h.svc.interrupt(&t).await.unwrap();
    assert!(matches!(h.until_turn_end(&t).await.last(), Some(ThreadEvent::TurnEnded { status: TurnStatus::Interrupted, .. })));
    h.say(&t, "/scenario auth-required\nx").await;
    assert_eq!(failure(&h.until_turn_end(&t).await), Some(FailKind::Auth));
}

#[tokio::test]
async fn two_turns_in_one_process_report_per_turn_usage() {
    let h = Harness::claude("usage").await;
    let t = h.thread().await;
    let mut per_turn = Vec::new();
    for text in ["one", "two"] {
        h.say(&t, text).await;
        per_turn.push(output_tokens(&h.until_turn_end(&t).await));
    }
    // the fake's result reports running totals; usage.jsonl gives both turns the same usage
    assert!(per_turn[0] > 0);
    assert_eq!(per_turn[0], per_turn[1]);
    assert_eq!(h.fake_log().iter().filter(|l| l.get("argv").is_some()).count(), 1, "one process for both turns");
}

#[tokio::test]
async fn a_stopped_session_resumes_with_the_usage_of_its_new_turn_alone() {
    let h = Harness::claude("usage").await;
    let t = h.thread().await;
    h.say(&t, "one").await;
    let first = output_tokens(&h.until_turn_end(&t).await);
    h.svc.close(&t).await.unwrap();
    // The CLI ended by itself, so it saved the totals the next process goes on from.
    let files = session_files(&h.home());
    assert!(std::fs::read_to_string(&files[0]).unwrap().contains("cost-state"));
    h.say(&t, "two").await;
    let second = output_tokens(&h.until_turn_end(&t).await);
    assert!(value(&h.argv(1), "--resume").is_some());
    assert_eq!((first > 0, second), (true, first));
}

#[tokio::test]
async fn a_session_the_cli_no_longer_has_starts_over_with_a_notice() {
    let h = Harness::claude("stream-text").await;
    let t = h.thread().await;
    h.say(&t, "one").await;
    h.until_turn_end(&t).await;
    h.svc.close(&t).await.unwrap();
    for file in session_files(&h.home()) {
        std::fs::remove_file(file).unwrap();
    }
    h.say(&t, "two").await;
    let ev = h.until_turn_end(&t).await;
    assert!(ev.iter().any(|e| matches!(e, ThreadEvent::Notice { key, .. } if key == notices::SESSION_EXPIRED)));
    assert!(matches!(ev.last(), Some(ThreadEvent::TurnEnded { status: TurnStatus::Completed, .. })));
    let argv = h.argv(1);
    assert!(value(&argv, "--resume").is_none());
    assert_ne!(value(&argv, "--session-id"), value(&h.argv(0), "--session-id"));
}

#[tokio::test]
async fn without_a_listening_mcp_server_the_session_starts_without_its_config() {
    let h = Harness::claude_without_mcp("stream-text").await;
    let t = h.thread().await;
    h.say(&t, "hi").await;
    let ev = h.until_turn_end(&t).await;
    assert!(matches!(ev.last(), Some(ThreadEvent::TurnEnded { status: TurnStatus::Completed, .. })));
    let argv = h.argv(0);
    assert!(value(&argv, "--mcp-config").is_none() && value(&argv, "--permission-prompt-tool").is_none());
    assert!(!h.data_file(&format!("chat/mcp/{t}.json")).exists());
}

#[derive(Default)]
struct Events(Mutex<Vec<ThreadEvent>>);

impl EventSink for Events {
    fn emit(&self, _thread: &ThreadId, event: ThreadEvent) {
        self.0.lock().unwrap().push(event);
    }
}

#[tokio::test]
async fn a_fork_leaves_the_session_it_came_from_alone() {
    let h = Harness::claude("usage").await;
    let t = h.thread().await;
    h.say(&t, "one").await;
    let first = output_tokens(&h.until_turn_end(&t).await);
    h.svc.close(&t).await.unwrap();
    let old = value(&h.argv(0), "--session-id").unwrap().to_string();
    let log = h.dir.path().join("fork.log");
    let env = [("CLAUDE_CONFIG_DIR", h.home()), ("UNIMUX_FAKE_SCENARIO", "usage".into()), ("UNIMUX_FAKE_LOG", log.clone())];
    let ctx = AdapterContext {
        data_dir: h.dir.path().join("data"),
        deps: Arc::new(FakeDeps::default()),
        pools: Arc::new(HostPools::new()),
    };
    let mut fork = DefaultAdapters.create(AgentTransport::ClaudeStreamJson, &ctx).unwrap();
    let spec = SessionSpec {
        thread: ThreadId("fork".into()),
        provider: pid("claude"),
        binary: env!("CARGO_BIN_EXE_fake-claude").into(),
        cwd: h.project(),
        project_root: h.project(),
        extra_roots: Vec::new(),
        skill_files: Vec::new(),
        model: None,
        effort: None,
        effort_due: false,
        permission: PermissionLevel::Ask,
        is_level_new: false,
        resume: Some(old.clone()),
        fork: true,
        instructions: None,
        mcp: McpGrant::default(),
        base_env: Vec::new(),
        env: env.iter().map(|(k, v)| (k.to_string(), v.to_string_lossy().into_owned())).collect(),
        agents_json: None,
        strict_mcp: false,
    };
    let events = Arc::new(Events::default());
    let started = fork.start(spec, events.clone()).await.unwrap();
    assert_ne!(started.provider_session_id, old);
    fork.send(input("two"), SendMode::Queue).await.unwrap();
    for _ in 0..500 {
        if events.0.lock().unwrap().iter().any(|e| matches!(e, ThreadEvent::TurnEnded { .. })) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    fork.stop().await;
    let events = events.0.lock().unwrap();
    let ready = events.iter().find_map(|e| match e {
        ThreadEvent::SessionReady { provider_session_id, .. } => Some(provider_session_id.clone()),
        _ => None,
    });
    assert_eq!(ready.as_deref(), Some(started.provider_session_id.as_str()), "the id is known before the first turn");
    assert_eq!(output_tokens(&events), first, "the fork goes on from the totals of its source");
    assert!(!events.iter().any(|e| matches!(e, ThreadEvent::SessionEnded { .. })), "a stop is no end of its own");
    assert!(std::fs::read_to_string(log).unwrap().contains("--fork-session"));
}

#[tokio::test]
async fn a_5000_event_claude_session_stays_under_2_mb() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("many.jsonl");
    let text = vec!["word"; 5_000].join(" ");
    let steps = serde_json::json!([{ "stderr": "e".repeat(70_000) }, { "text": text, "chunks": 5_000 }, { "end": {} }]);
    std::fs::write(&file, serde_json::json!({ "phase": "turn", "n": "*", "steps": steps }).to_string()).unwrap();
    let h = Harness::claude_with_scenario_file(&file).await;
    let t = h.thread().await;
    h.say(&t, "go").await;
    let ev = h.until_turn_end(&t).await;
    // One delta per word; the wire joins those of one tick, so the words are counted, not the events.
    let streamed: String =
        ev.iter().filter_map(|e| if let ThreadEvent::TextDelta { text, .. } = e { Some(&**text) } else { None }).collect();
    assert_eq!(streamed, text);
    let bytes = h.svc.session_footprint(&t).await;
    assert!(bytes >= 65_536, "the full stderr ring is counted: {bytes}");
    assert!(bytes < 2_097_152, "{bytes}");
}

/// The user regrets what they wrote and stops the agent: Claude must not carry it out, and it is not lost.
#[tokio::test]
async fn a_stop_takes_back_what_claude_has_not_read() {
    for is_older in [false, true] {
        let older = if is_older { r#"{"keepsQueued":true},"# } else { "" };
        let tool = r#"{"toolUse":{"name":"Bash","input":{"command":"ls"}}},{"sleepMs":60000}"#;
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("scenario.jsonl");
        std::fs::write(
            &file,
            format!(
                "{{\"phase\":\"turn\",\"n\":1,\"steps\":[{older}{tool}]}}\n{}\n",
                r#"{"phase":"turn","n":"*","steps":[{"text":"Fine."},{"end":{}}]}"#
            ),
        )
        .unwrap();
        let h = Harness::claude_with_scenario_file(&file).await;
        let t = h.thread().await;
        h.say(&t, "go").await;
        h.until(&t, |e| matches!(e, ThreadEvent::ItemStarted { .. })).await;
        h.svc.send(&t, input("also drop the table"), SendMode::Steer).await.unwrap();
        h.svc.stop_turn(&t).await.unwrap();
        let ended = h.until_turn_end(&t).await;
        assert!(matches!(ended.last(), Some(ThreadEvent::TurnEnded { status: TurnStatus::Interrupted, .. })));
        h.until(&t, |e| matches!(e, ThreadEvent::Notice { key, .. } if key == notices::NOT_READ)).await;
        // Time for a turn that must not come.
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        assert!(h.svc.has_queued(&t).await, "older CLI: {is_older}");

        // The next message goes out alone, to the same conversation.
        h.say(&t, "/scenario stream-text\nsomething else").await;
        let since = h.until_turn_end(&t).await;
        assert!(matches!(since.last(), Some(ThreadEvent::TurnEnded { status: TurnStatus::Completed, .. })));
        assert_eq!(since.iter().filter(|e| matches!(e, ThreadEvent::TurnStarted { .. })).count(), 1, "older CLI: {is_older}");
        assert!(since.iter().any(|e| matches!(e, ThreadEvent::UserMessage { text, .. } if text.ends_with("something else"))));
        assert!(h.svc.has_queued(&t).await);
        let processes = h.fake_log().iter().filter(|l| l.get("argv").is_some()).count();
        assert_eq!(processes, if is_older { 2 } else { 1 }, "an older CLI is ended, a newer one lives on");
        if is_older {
            assert_eq!(value(&h.argv(1), "--resume"), value(&h.argv(0), "--session-id"));
        }
    }
}

#[tokio::test]
async fn a_message_claude_had_not_read_as_its_process_died_is_in_the_queue_and_one_it_reads_is_not() {
    let steps = |end: &str| {
        let tool = r#"{"toolUse":{"name":"Bash","input":{"command":"ls"}}},{"sleepMs":1500},{"toolResult":{"content":"ok"}}"#;
        let first = format!(r#"{{"phase":"turn","n":1,"steps":[{tool},{end}]}}"#);
        format!("{first}\n{}\n", r#"{"phase":"turn","n":"*","steps":[{"text":"Fine."},{"end":{}}]}"#)
    };
    for (end, waits) in [(r#"{"exit":3}"#, true), (r#"{"text":"Done."},{"sleepMs":300},{"exit":3}"#, false)] {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("scenario.jsonl");
        std::fs::write(&file, steps(end)).unwrap();
        let h = Harness::claude_with_scenario_file(&file).await;
        let t = h.thread().await;
        h.say(&t, "go").await;
        h.until(&t, |e| matches!(e, ThreadEvent::ItemStarted { .. })).await;
        h.svc.send(&t, input("left"), SendMode::Steer).await.unwrap();
        assert_eq!(failure(&h.until_turn_end(&t).await), Some(FailKind::ProcessExited));
        h.until(&t, |e| matches!(e, ThreadEvent::Notice { key, .. } if key == notices::CRASHED)).await;
        assert_eq!(h.svc.has_queued(&t).await, waits, "{end}");
    }
}

fn choice(model: &str, effort: Option<&str>) -> ModelChoice {
    ModelChoice { model: Some(model.into()), effort: effort.map(str::to_string) }
}

#[tokio::test]
async fn an_effort_goes_to_the_command_line_and_a_choice_restarts_the_session_once() {
    let h = Harness::claude("stream-text").await;
    let t = h.thread().await;
    h.svc.set_model(&t, choice("opus[1m]", Some("high"))).await.unwrap();
    h.say(&t, "one").await;
    h.until_turn_end(&t).await;
    let argv = h.argv(0);
    assert_eq!((value(&argv, "--model"), value(&argv, "--effort")), (Some("opus[1m]"), Some("high")));

    h.svc.set_model(&t, choice("opus[1m]", Some("low"))).await.unwrap();
    for text in ["two", "three"] {
        h.say(&t, text).await;
        h.until_turn_end(&t).await;
    }
    let processes = || h.fake_log().iter().filter(|l| l.get("argv").is_some()).count();
    assert_eq!(processes(), 2);
    let argv = h.argv(1);
    assert!(value(&argv, "--resume").is_some());
    assert_eq!((value(&argv, "--effort"), value(&argv, "--permission-mode")), (Some("low"), Some("default")));

    h.svc.set_model(&t, choice("haiku", None)).await.unwrap();
    h.say(&t, "four").await;
    h.until_turn_end(&t).await;
    assert_eq!((processes(), value(&h.argv(2), "--effort")), (3, None));
}

/// The ids of the models, with a star at those marked as the default.
fn marked(list: &ModelList) -> Vec<String> {
    list.models.iter().map(|m| format!("{}{}", m.id, if m.default { "*" } else { "" })).collect()
}

fn processes(h: &Harness) -> usize {
    h.fake_log().iter().filter(|line| line.get("argv").is_some()).count()
}

#[tokio::test]
async fn the_models_of_claude_are_read_without_a_message_once_for_a_chat_that_has_not_begun() {
    let h = Harness::claude("stream-text").await;
    let claude = pid("claude");
    let told = Arc::new(Mutex::new(0));
    let count = told.clone();
    h.svc.on_models(Arc::new(move |_| *count.lock().unwrap() += 1));
    assert_eq!((h.svc.models(&claude, false).await.source, processes(&h)), (ModelSource::Known, 0));
    // Several windows ask at once.
    let (first, second) = tokio::join!(h.svc.first_models(&claude), h.svc.first_models(&claude));
    assert_eq!((first.source, marked(&first)), (ModelSource::Live, vec!["default*".into(), "opus[1m]*".into(), "haiku".into()]));
    assert_eq!(first, second);
    assert_eq!(h.svc.models(&claude, true).await, first);
    assert_eq!((processes(&h), *told.lock().unwrap()), (1, 1));

    let argv = h.argv(0);
    for flag in ["--no-session-persistence", "--strict-mcp-config"] {
        assert!(argv.iter().any(|arg| arg == flag), "{flag}");
    }
    assert_eq!((value(&argv, "--setting-sources"), value(&argv, "--mcp-config")), (Some("user"), None));
    let settings = std::fs::read_to_string(value(&argv, "--settings").unwrap()).unwrap();
    assert_eq!(serde_json::from_str::<Value>(&settings).unwrap(), json!({ "disableAllHooks": true }));
    let log = h.fake_log();
    let folder = log.iter().find_map(|line| line["cwd"].as_str()).unwrap();
    assert_eq!(std::path::Path::new(folder).canonicalize().unwrap(), h.dir.path().join("data").canonicalize().unwrap());
    // No message went to a model.
    let sent: Vec<_> = log.iter().filter_map(|line| line.get("in")).map(|line| line["type"].clone()).collect();
    assert_eq!(sent, ["control_request", "control_request"]);

    // The list of a session does not say which one runs by itself: that stays known.
    let t = h.thread().await;
    h.say(&t, "x").await;
    h.until_turn_end(&t).await;
    assert_eq!(marked(&h.svc.models(&claude, false).await), marked(&first));
    // Another account may have others.
    h.svc.account_changed(&claude);
    assert_eq!(h.svc.models(&claude, false).await.source, ModelSource::Known);
    assert_eq!((marked(&h.svc.first_models(&claude).await), processes(&h)), (marked(&first), 3));
}

/// `fake-claude` running a scenario of `steps` after its start; the file can be written again for the next process.
async fn claude_that_first(steps: &Value) -> (Harness, impl Fn(&Value) + use<>) {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("scenario.jsonl");
    let write = move |steps: &Value| {
        let turn = json!({ "phase": "turn", "n": "*", "steps": [{ "text": "ok" }, { "end": {} }] });
        std::fs::write(dir.path().join("scenario.jsonl"), format!("{}\n{turn}\n", json!({ "phase": "init", "steps": steps })))
            .unwrap();
    };
    write(steps);
    (Harness::claude_with_scenario_file(&file).await, write)
}

const HOUR_MS: i64 = 60 * 60 * 1000;

#[tokio::test]
async fn a_claude_that_knows_no_flag_of_the_list_is_asked_once_a_day_and_nothing_failed() {
    let too_old = json!([{ "flag": "--no-session-persistence", "cases": { "present": [{ "stderr": "unknown option" }, { "exit": 1 }], "absent": [] } }]);
    let (h, _scenario) = claude_that_first(&too_old).await;
    let claude = pid("claude");
    // At the side, for a picker, and in the next run of the app.
    for is_opened in [false, true, false, true] {
        let list = if is_opened { h.svc.models(&claude, true).await } else { h.svc.first_models(&claude).await };
        assert_eq!((list.source, list.models.len(), list.problem, processes(&h)), (ModelSource::Known, 5, None, 1));
        h.deps.restart_models();
    }
    // What a session tells is there, and does not have the others asked again.
    let t = h.thread().await;
    h.say(&t, "x").await;
    h.until_turn_end(&t).await;
    let list = h.svc.models(&claude, true).await;
    assert_eq!((list.source, list.models.len(), list.problem, processes(&h)), (ModelSource::Live, 3, None, 2));
    // A new version may know it.
    h.deps.set_version("9.9.9");
    h.svc.first_models(&claude).await;
    assert_eq!(processes(&h), 3);
}

#[tokio::test]
async fn a_model_outside_the_list_is_nobodys_and_the_account_is_not_asked_again() {
    let (h, scenario) = claude_that_first(&json!([])).await;
    let claude = pid("claude");
    h.deps.set_account("one");
    assert_eq!(marked(&h.svc.first_models(&claude).await), ["default*", "opus[1m]*", "haiku"]);
    // The next day the user takes a model of a gateway: the mark of yesterday goes.
    scenario(&json!([{ "ownModel": "their-own" }]));
    h.deps.advance_clock(25 * HOUR_MS);
    assert_eq!(
        (marked(&h.svc.first_models(&claude).await), processes(&h)),
        (vec!["default*".into(), "opus[1m]".into(), "haiku".into()], 2)
    );
    // Nothing is marked, and still nobody asks again: not in the next run, not after a way to another account and back.
    h.deps.restart_models();
    h.svc.first_models(&claude).await;
    assert_eq!(processes(&h), 2);
    for (account, asked) in [("two", 3), ("one", 3), ("two", 3)] {
        h.deps.set_account(account);
        h.svc.account_changed(&claude);
        h.svc.first_models(&claude).await;
        assert_eq!(processes(&h), asked, "{account}");
    }
}

#[tokio::test]
async fn the_model_claude_takes_by_itself_is_read_again_when_the_settings_change_and_after_a_day_of_sessions() {
    let (h, scenario) = claude_that_first(&json!([])).await;
    let claude = pid("claude");
    let settings = |text: Value| {
        std::fs::create_dir_all(h.home()).unwrap();
        std::fs::write(h.home().join("settings.json"), text.to_string()).unwrap();
    };
    settings(json!({ "model": "opus" }));
    assert_eq!(marked(&h.svc.first_models(&claude).await)[1..], ["opus[1m]*", "haiku"]);
    // What has nothing to do with models changes nothing.
    settings(json!({ "model": "opus", "theme": "dark" }));
    h.svc.first_models(&claude).await;
    assert_eq!(processes(&h), 1);
    settings(json!({ "model": "haiku" }));
    scenario(&json!([{ "ownModel": "claude-haiku-5-5" }]));
    assert_eq!(
        (marked(&h.svc.first_models(&claude).await)[1..].to_vec(), processes(&h)),
        (vec!["opus[1m]".into(), "haiku*".into()], 2)
    );
    // Sessions tell the rows, but not this: it gets old all the same.
    scenario(&json!([]));
    h.deps.advance_clock(20 * HOUR_MS);
    let t = h.thread().await;
    h.say(&t, "x").await;
    h.until_turn_end(&t).await;
    h.deps.advance_clock(5 * HOUR_MS);
    assert_eq!(
        (marked(&h.svc.first_models(&claude).await)[1..].to_vec(), processes(&h)),
        (vec!["opus[1m]*".into(), "haiku".into()], 4)
    );
}

#[tokio::test]
async fn a_session_of_a_newer_claude_does_not_keep_the_old_default() {
    let h = Harness::claude("stream-text").await;
    let claude = pid("claude");
    h.svc.first_models(&claude).await;
    h.deps.set_version("9.9.9");
    let t = h.thread().await;
    h.say(&t, "x").await;
    h.until_turn_end(&t).await;
    assert_eq!(marked(&h.svc.models(&claude, false).await), ["default*", "opus[1m]", "haiku"]);
    assert_eq!((marked(&h.svc.first_models(&claude).await)[1].as_str(), processes(&h)), ("opus[1m]*", 3));
}

#[tokio::test]
async fn nothing_starts_at_the_side_that_may_ask_for_a_sign_in_or_runs_code_of_the_user() {
    let h = Harness::claude("stream-text").await;
    let claude = pid("claude");
    std::fs::create_dir_all(h.home()).unwrap();
    std::fs::write(h.home().join("settings.json"), json!({ "awsAuthRefresh": "aws sso login" }).to_string()).unwrap();
    assert_eq!((h.svc.first_models(&claude).await.source, processes(&h)), (ModelSource::Known, 0));
    // Who opens the picker asks for it.
    assert_eq!((h.svc.models(&claude, true).await.source, processes(&h)), (ModelSource::Live, 1));
    // Pi loads the extensions of the user.
    h.svc.first_models(&pid("pi")).await;
    assert_eq!(processes(&h), 1);
}

#[tokio::test]
async fn a_list_at_the_side_holds_up_no_picker_of_another_provider_and_ends_with_the_app() {
    let (h, _scenario) = claude_that_first(&json!([{ "answersNothing": true }, { "sleepMs": 60_000 }])).await;
    let start = |provider: &'static str| {
        let svc = h.svc.clone();
        tokio::spawn(async move {
            if provider == "claude" { svc.first_models(&pid(provider)).await } else { svc.models(&pid(provider), true).await }
        })
    };
    let started = std::time::Instant::now();
    let runs = async |count: usize| {
        while processes(&h) < count {
            assert!(started.elapsed().as_secs() < 8, "the picker waits for the list at the side");
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    };
    let aside = start("claude");
    runs(1).await;
    let picker = start("codex");
    runs(2).await;
    assert!(!aside.is_finished());

    let quit = std::time::Instant::now();
    h.svc.shutdown(std::time::Duration::ZERO).await;
    assert!(quit.elapsed().as_secs() < 5, "{:?}", quit.elapsed());
    assert_eq!(aside.await.unwrap().source, ModelSource::Known);
    assert!(picker.await.unwrap().models.is_empty());
    let before = processes(&h);
    h.svc.models(&pid("claude"), true).await;
    assert_eq!(processes(&h), before, "nothing starts once the app quits");
}

#[tokio::test]
async fn a_claude_that_told_its_models_may_finish_what_it_writes() {
    let (h, _scenario) = claude_that_first(&json!([{ "lingersMs": 1500 }])).await;
    let asked = std::time::Instant::now();
    assert_eq!(h.svc.first_models(&pid("claude")).await.source, ModelSource::Live);
    let has_ended = || h.fake_log().iter().any(|line| line["ended"] == true);
    assert!(!has_ended(), "nobody waits for it");
    while !has_ended() {
        assert!(asked.elapsed().as_secs() < 20, "it was killed");
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
}

#[tokio::test]
async fn a_session_of_claude_tells_its_models_for_free() {
    let h = Harness::claude("stream-text").await;
    let claude = pid("claude");
    let told = Arc::new(Mutex::new(0));
    let count = told.clone();
    h.svc.on_models(Arc::new(move |_| *count.lock().unwrap() += 1));
    let known = h.svc.models(&claude, false).await;
    assert_eq!((known.source, known.models.len()), (ModelSource::Known, 5));
    assert!(h.fake_log().is_empty());

    let t = h.thread().await;
    h.say(&t, "x").await;
    let events = h.until_turn_end(&t).await;
    assert!(matches!(events.last(), Some(ThreadEvent::TurnEnded { status: TurnStatus::Completed, .. })));
    let list = h.svc.models(&claude, false).await;
    let models: Vec<_> = list.models.iter().map(|m| (m.id.as_str(), m.label.as_str(), m.default, m.efforts.len())).collect();
    assert_eq!(
        (list.source, models),
        (
            ModelSource::Saved,
            vec![
                ("default", "Default", true, 4),
                ("opus[1m]", "Opus 5.6 (1M context)", false, 4),
                ("haiku", "Haiku 5.5", false, 0)
            ]
        )
    );
    h.say(&t, "y").await;
    h.until_turn_end(&t).await;
    assert_eq!(*told.lock().unwrap(), 1, "the same list is no news");
}

/// Against the user's own program, only by hand: it sends no message, so no model hears of it.
#[tokio::test]
#[ignore = "needs UNIMUX_REAL_CLAUDE, the path of an installed Claude Code"]
async fn the_installed_claude_tells_its_models_without_a_message() {
    let binary = std::env::var("UNIMUX_REAL_CLAUDE").expect("UNIMUX_REAL_CLAUDE is not set");
    let dir = tempfile::tempdir().unwrap();
    let svc = ChatService::new(Arc::new(FakeDeps::default().with_binary(binary)), dir.path().join("data"));
    let start = std::time::Instant::now();
    let list = svc.first_models(&pid("claude")).await;
    println!("{:?} in {:?}, problem: {:?}", list.source, start.elapsed(), list.problem);
    for model in &list.models {
        println!("{} = {}{}", model.id, model.label, if model.default { " (default)" } else { "" });
    }
    assert_eq!(list.source, ModelSource::Live);
    assert!(list.models.iter().any(|m| m.default && m.id != "default"));
}

/// The compaction notices and the contexts among `events`.
fn told_of_context(events: &[ThreadEvent]) -> Vec<String> {
    let told = |e: &ThreadEvent| match e {
        ThreadEvent::Notice { key, params, .. } => {
            Some([key.as_str()].into_iter().chain(params.values().map(String::as_str)).collect::<Vec<_>>().join(" "))
        }
        ThreadEvent::Context { context } => Some(context.map_or("unknown".into(), |c| format!("{}/{}", c.used, c.window))),
        _ => None,
    };
    events.iter().filter_map(told).collect()
}

#[tokio::test]
async fn claude_tells_how_full_the_conversation_is_and_compacts_it() {
    let turn = json!({ "phase": "turn", "n": "*", "steps": [
        { "text": "done" }, { "end": { "usage": { "input_tokens": 90_000, "output_tokens": 1_000 } } },
    ] });
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("full.jsonl");
    std::fs::write(&file, turn.to_string()).unwrap();
    let h = Harness::claude_with_scenario_file(&file).await;
    let t = h.thread().await;
    let is_context = |used: u64| move |e: &ThreadEvent| matches!(e, ThreadEvent::Context { context: Some(c) } if c.used == used);
    h.say(&t, "one").await;
    h.until(&t, is_context(91_000)).await;
    let context = h.svc.thread(&t).unwrap().context.unwrap();
    assert_eq!((context.used, context.window, context.compact_at), (91_000, 200_000, Some(167_000)));

    h.svc.compact(&t).await.unwrap();
    let events = h.until_turn_end(&t).await;
    assert_eq!(told_of_context(&events), ["chat.compacted 18000 91000"]);
    assert!(!events.iter().any(|e| matches!(e, ThreadEvent::ItemCompleted { .. })), "{events:?}");
    h.until(&t, is_context(18_000)).await;
    assert!(h.fake_log().iter().any(|l| l["in"]["message"]["content"][0]["text"] == "/compact"));

    // The next process goes on with the summary, and the log holds no turn for it.
    h.svc.close(&t).await.unwrap();
    h.say(&t, "two").await;
    h.until_turn_end(&t).await;
    let page = h.svc.read(&t, None).await.unwrap().events;
    let turns = page.iter().filter(|e| matches!(e.event, ThreadEvent::TurnStarted { .. })).count();
    assert_eq!(turns, 2);
    assert!(!page.iter().any(|e| matches!(e.event, ThreadEvent::Context { .. })));
}

#[tokio::test]
async fn a_summary_of_claude_can_be_stopped() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("slow.jsonl");
    let lines = [
        json!({ "phase": "init", "steps": [{ "compactMs": 60_000 }] }),
        json!({ "phase": "turn", "n": "*", "steps": [{ "text": "done" }] }),
    ];
    std::fs::write(&file, lines.map(|line| line.to_string()).join("\n")).unwrap();
    let h = Harness::claude_with_scenario_file(&file).await;
    let t = h.thread().await;
    h.say(&t, "one").await;
    h.until_turn_end(&t).await;
    h.svc.compact(&t).await.unwrap();
    h.until(&t, |e| matches!(e, ThreadEvent::Activity { activity: Activity::Compacting })).await;
    h.svc.interrupt(&t).await.unwrap();
    let events = h.until_turn_end(&t).await;
    assert!(!told_of_context(&events).iter().any(|told| told.starts_with("chat.")), "{events:?}");
    // The same process goes on.
    h.say(&t, "two").await;
    h.until_turn_end(&t).await;
    assert_eq!(h.fake_log().iter().filter(|l| l["argv"].is_array()).count(), 1);
}

#[tokio::test]
async fn a_side_question_to_claude_leaves_the_chat_as_it_is() {
    let h = Harness::claude("stream-text").await;
    let t = h.thread().await;
    let cannot = h.svc.ask_aside(&t, "before all".into()).await.unwrap_err();
    assert_eq!(cannot.code, ChatErrorCode::Refused);
    h.say(&t, "one").await;
    h.until_turn_end(&t).await;
    assert_eq!(h.svc.ask_aside(&t, " why? ".into()).await.unwrap(), "aside after 0: why?");
    assert_eq!(h.svc.ask_aside(&t, "and?".into()).await.unwrap(), "aside after 1: and?");
    // The CLI made this answer up: it is an error.
    let broken = h.svc.ask_aside(&t, "break".into()).await.unwrap_err();
    assert_eq!((broken.code, broken.message.as_str()), (ChatErrorCode::Failed, "(API error: 500)"));

    let waiting = tokio::spawn({
        let (svc, t) = (h.svc.clone(), t.clone());
        async move { svc.ask_aside(&t, "wait".into()).await }
    });
    let asked = |log: &[Value], what: &str| log.iter().any(|l| l["in"]["request"]["question"] == what);
    while !asked(&h.fake_log(), "wait") {
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert_eq!(h.svc.ask_aside(&t, "two at once".into()).await.unwrap_err().code, ChatErrorCode::Busy);
    h.svc.stop_aside(&t).await.unwrap();
    assert_eq!(waiting.await.unwrap().unwrap_err().code, ChatErrorCode::Refused);
    while !h.fake_log().iter().any(|l| l["in"]["type"] == "control_cancel_request") {
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    // Closed, the panel forgets what was asked.
    h.svc.close_aside(&t).await.unwrap();
    assert_eq!(h.svc.ask_aside(&t, "again".into()).await.unwrap(), "aside after 0: again");
    let log = serde_json::to_string(&h.svc.read(&t, None).await.unwrap().events).unwrap();
    assert!(!log.contains("aside after") && !log.contains("why?"));
}

/// The session is not there any more, the sign-in is gone, or it crashes: only who asked hears of it.
#[tokio::test]
async fn a_claude_that_dies_as_it_wakes_for_a_side_question_says_so_at_once() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("dies.jsonl");
    std::fs::write(&file, json!({ "phase": "turn", "n": "*", "steps": [{ "text": "done" }] }).to_string()).unwrap();
    let h = Harness::claude_with_scenario_file(&file).await;
    let t = h.thread().await;
    h.say(&t, "one").await;
    h.until_turn_end(&t).await;
    std::fs::write(&file, json!({ "phase": "init", "steps": [{ "exit": 1 }] }).to_string()).unwrap();
    // More often than a chat may crash.
    for _ in 0..4 {
        h.svc.close(&t).await.unwrap();
        let begun = std::time::Instant::now();
        let e = h.svc.ask_aside(&t, "why?".into()).await.unwrap_err();
        assert_eq!((e.code, e.message.as_str()), (ChatErrorCode::ProcessExited, "the Claude process ended"));
        assert!(begun.elapsed() < std::time::Duration::from_secs(8), "{:?}", begun.elapsed());
    }
    h.svc.close(&t).await.unwrap();
    let told = |e: &ThreadEvent| {
        matches!(e, ThreadEvent::Notice { .. } | ThreadEvent::SessionEnded { reason: SessionEndReason::Crashed })
    };
    let page = h.svc.read(&t, None).await.unwrap().events;
    assert!(!page.iter().any(|e| told(&e.event)), "{page:?}");
    assert_eq!(h.svc.thread(&t).unwrap().status, ThreadStatus::Stopped);
}

#[tokio::test]
async fn an_older_claude_says_that_it_takes_no_side_question() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("old.jsonl");
    let lines = [
        json!({ "phase": "init", "steps": [{ "noAsides": true }] }),
        json!({ "phase": "turn", "n": "*", "steps": [{ "text": "done" }] }),
    ];
    std::fs::write(&file, lines.map(|line| line.to_string()).join("\n")).unwrap();
    let h = Harness::claude_with_scenario_file(&file).await;
    let t = h.thread().await;
    h.say(&t, "one").await;
    h.until(&t, |e| matches!(e, ThreadEvent::SessionReady { capabilities, .. } if capabilities.side == Some(false))).await;
    h.until_turn_end(&t).await;
    let e = h.svc.ask_aside(&t, "why?".into()).await.unwrap_err();
    assert_eq!((e.code, e.key.as_deref()), (ChatErrorCode::Refused, Some(notices::CLAUDE_NO_ASIDES)));
    assert!(!h.fake_log().iter().any(|l| l["in"]["request"]["subtype"] == "side_question"));
}
