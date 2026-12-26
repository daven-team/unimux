use std::time::Duration;

use serde_json::json;
use unimux_agents::sessions::claude_project_dir_name;
use unimux_chat::testing::{FakeDeps, ScriptedFactory, input};
use unimux_chat::{AdapterCaps, ChatDeps, SendMode, StartThreadRequest};
use unimux_core::dev_overrides::DevOverrides;
use unimux_core::usage::{ObservationSource, TokenCounts};
use unimux_providers::ProviderId;
use unimux_usage::{CostQuery, SessionCost};

use super::*;
use crate::chat_wiring::AppChatDeps;
use crate::chat_wiring::tests::test_context_with;
use crate::ledger_wiring::{cli_homes, ensure_ledger};

fn claude_line_at(message_id: &str, request_id: &str, timestamp: &str) -> String {
    json!({ "type": "assistant", "sessionId": "s1", "requestId": request_id, "timestamp": timestamp,
        "message": { "id": message_id, "model": "claude-sonnet-4-5", "usage": { "input_tokens": 10,
            "cache_read_input_tokens": 90, "cache_creation_input_tokens": 0, "output_tokens": 5 } } })
    .to_string()
}

fn claude_line(message_id: &str, request_id: &str) -> String {
    claude_line_at(message_id, request_id, "2026-12-21T10:00:00.000Z")
}

fn write(path: &Path, lines: &[String]) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, lines.join("\n") + "\n").unwrap();
}

fn who() -> ThreadAttribution {
    let own = str::to_string;
    ThreadAttribution { thread_id: own("t1"), agent_ref: own("builtin:claude"), project_id: own("p"), cwd: own("C:\\p") }
}

/// `<home>/projects/<folder of cwd>/<session>.jsonl`.
fn claude_transcript(home: &Path, cwd: &str, session_id: &str) -> PathBuf {
    home.join("projects").join(claude_project_dir_name(cwd)).join(format!("{session_id}.jsonl"))
}

fn thread_cost(ledger: &Ledger, id: &str) -> Option<SessionCost> {
    let query = CostQuery { thread_ids: Some(vec![id.to_string()]), ..Default::default() };
    ledger.costs(&query).unwrap().remove(id)
}

fn output(ledger: &Ledger, id: &str) -> Option<u64> {
    thread_cost(ledger, id)?.tokens.output
}

#[test]
fn claude_transcript_of_a_thread_is_scanned_with_its_attribution() {
    let dir = tempfile::tempdir().unwrap();
    let ledger = Ledger::open(&dir.path().join("ledger.sqlite")).unwrap();
    let path = claude_transcript(dir.path(), "C:\\p", "s1");
    assert_eq!(path, dir.path().join("projects").join("C--p").join("s1.jsonl"));
    assert_eq!(scan_thread_transcript(&ledger, "claude", &path, &who(), 0), Ok(0), "no transcript yet");
    write(&path, &[claude_line("m1", "r1"), claude_line("m2", "r2")]);
    assert_eq!(scan_thread_transcript(&ledger, "claude", &path, &who(), 0).unwrap(), 2);
    assert_eq!(scan_thread_transcript(&ledger, "claude", &path, &who(), 0).unwrap(), 0, "a rescan does not count twice");
    assert_eq!(output(&ledger, "t1"), Some(10));
    let size = std::fs::metadata(&path).unwrap().len();
    let checkpoint = ledger.checkpoint(&path).unwrap();
    assert_eq!((checkpoint.size, checkpoint.offset), (size, size), "the ledger's pass has nothing left to read");
}

#[test]
fn a_codex_scan_goes_on_with_the_session_and_model_of_the_earlier_lines() {
    let dir = tempfile::tempdir().unwrap();
    let ledger = Ledger::open(&dir.path().join("ledger.sqlite")).unwrap();
    let path = dir.path().join("rollout-2026-12-21T10-00-00-s1.jsonl");
    let line = |kind: &str, payload: serde_json::Value| {
        json!({ "timestamp": "2026-12-21T10:00:00.000Z", "type": kind, "payload": payload }).to_string()
    };
    let call = |total: u64| {
        let usage = |n: u64| json!({ "input_tokens": 0, "output_tokens": n, "total_tokens": n });
        line(
            "event_msg",
            json!({ "type": "token_count", "info": { "last_token_usage": usage(5), "total_token_usage": usage(total) } }),
        )
    };
    let mut lines =
        vec![line("session_meta", json!({ "id": "s1" })), line("turn_context", json!({ "model": "gpt-5-codex" })), call(5)];
    write(&path, &lines);
    assert_eq!(scan_thread_transcript(&ledger, "codex", &path, &who(), 0), Ok(1));
    lines.push(call(10));
    write(&path, &lines);
    assert_eq!(scan_thread_transcript(&ledger, "codex", &path, &who(), 0), Ok(1));
    assert_eq!(output(&ledger, "t1"), Some(10));
}

#[test]
fn calls_from_before_the_thread_are_counted_without_it() {
    let dir = tempfile::tempdir().unwrap();
    let ledger = Ledger::open(&dir.path().join("ledger.sqlite")).unwrap();
    let path = claude_transcript(dir.path(), "C:\\p", "s1");
    write(&path, &[claude_line_at("m0", "r0", "2026-12-20T10:00:00.000Z"), claude_line("m1", "r1")]);
    // 2026-12-21T00:00:00Z.
    let since = unimux_usage::days::parse_day("2026-12-21").unwrap() * 86_400_000;
    assert_eq!(scan_thread_transcript(&ledger, "claude", &path, &who(), since), Ok(2));
    assert_eq!(output(&ledger, "t1"), Some(5));
    let session = CostQuery { session_ids: Some(vec!["s1".into()]), ..Default::default() };
    assert_eq!(ledger.costs(&session).unwrap()["s1"].tokens.output, Some(10));
}

#[test]
fn claude_transcript_in_a_shortened_project_folder_is_found() {
    let dir = tempfile::tempdir().unwrap();
    let cwd = format!("C:\\work\\{}", "deep\\".repeat(60));
    assert_eq!(find_transcript("claude", dir.path(), &cwd, "s1"), None);
    let path = dir.path().join("projects").join("C--work-deep-1a2b3c").join("s1.jsonl");
    write(&path, &[claude_line("m1", "r1")]);
    assert_eq!(find_transcript("claude", dir.path(), &cwd, "s1"), Some(path));
    let direct = claude_transcript(dir.path(), "C:\\p", "s1");
    write(&direct, &[claude_line("m1", "r1")]);
    assert_eq!(find_transcript("claude", dir.path(), "C:\\p", "s1"), Some(direct), "the folder of the path comes first");
}

#[test]
fn codex_rollout_of_a_resumed_session_is_found_in_an_old_day_folder() {
    let dir = tempfile::tempdir().unwrap();
    let day = |name: &str| {
        let day = dir.path().join("sessions").join(name);
        std::fs::create_dir_all(&day).unwrap();
        day
    };
    let find = |home: &Path, id: &str| find_transcript("codex", home, "C:\\p", id);
    let file = day("2026/12/21").join("rollout-2026-12-21T10-00-00-abc-123.jsonl");
    std::fs::write(&file, "").unwrap();
    assert_eq!(find(dir.path(), "abc-123"), Some(file.clone()));
    assert_eq!(find(dir.path(), "zzz"), None);
    assert_eq!(find(&dir.path().join("none"), "abc-123"), None);

    for newer in ["2026/12/22", "2027/01/02", "2027/01/10", "2027/02/01"] {
        day(newer);
    }
    assert_eq!(find(dir.path(), "abc-123"), Some(file));
}

/// A million tokens of `provider` as its program reports them.
fn observation(provider: &str, model: &str) -> UsageObservation {
    UsageObservation {
        occurred_at_ms: 1_797_847_200_000,
        provider: provider.into(),
        model: model.into(),
        project_id: None,
        cwd: None,
        session_id: None,
        thread_id: None,
        cell_id: None,
        agent_id: None,
        account_key: None,
        source: ObservationSource::AgentEvent,
        dedupe_key: "k".into(),
        tokens: TokenCounts { output: Some(1_000_000), ..Default::default() },
        reported_cost_usd: None,
        long_context: false,
        request_input_tokens: None,
    }
}

#[test]
fn a_usage_without_a_known_price_has_no_estimate() {
    let priced = PriceTable::embedded().entries().iter().find(|e| e.provider == "claude").unwrap();
    assert!(estimate_cost(&observation("claude", &priced.model)).unwrap() > 0.0);
    assert_eq!(estimate_cost(&observation("claude", "no-such-model")), None);
}

/// Waits until `done` holds (the ledger and the scans have threads of their own).
async fn wait(what: &str, done: impl Fn() -> bool) {
    for _ in 0..500 {
        if done() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("{what}");
}

#[tokio::test]
async fn the_end_of_a_turn_attributes_calls_that_the_ledger_already_read() {
    let features = DevOverrides { features: Some("agentMode=on,usageLedger=on".into()), ..DevOverrides::default() };
    let ctx = test_context_with(features, json!({ "version": 1, "projects": [] }));
    let deps = AppChatDeps::new(&ctx);
    // A turn that ends before the ledger runs: its usage waits, in its order.
    let early = deps.usage_sink().unwrap();
    let seen =
        |key: &str| UsageObservation { thread_id: Some("early".into()), dedupe_key: key.into(), ..observation("opencode", "m") };
    early.observe(vec![seen("a")]);
    early.observe(vec![seen("b")]);
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(ctx.ledger.get().is_none(), "the chat does not start the ledger");
    let service = ensure_ledger(&ctx).unwrap();
    let ledger = service.ledger();
    wait("the ledger gets what came before it", || output(ledger, "early") == Some(2_000_000)).await;

    let chat =
        ChatService::with_factory(Arc::new(FakeDeps::default()), ctx.data_dir.clone(), ScriptedFactory::new(AdapterCaps::all()));
    assert!(ctx.chat.set(chat.clone()).is_ok());
    let request = StartThreadRequest {
        project_id: "p1".into(),
        provider: ProviderId::new("claude"),
        cwd: Some("C:/work/p1".into()),
        ..Default::default()
    };
    let id = chat.start(request).await.unwrap().id;
    chat.send(&id, input("hi"), SendMode::Queue).await.unwrap();
    let session = || chat.list(&ThreadFilter::default())[0].provider_session_id.clone();
    wait("the session starts", || session().is_some()).await;

    let path = claude_transcript(&cli_homes(&ctx).0, "C:/work/p1", &session().unwrap());
    write(&path, &[claude_line("m1", "r1"), claude_line("m2", "r2")]);
    let subagents = path.with_extension("").join("subagents");
    let direct = subagents.join("agent-1.jsonl");
    let of_workflow = subagents.join("workflows").join("wf_1").join("agent-2.jsonl");
    write(&direct, &[claude_line("m3", "r3")]);
    write(&of_workflow, &[claude_line("m4", "r4")]);
    service.catch_up();
    let read = || [&path, &direct, &of_workflow].iter().all(|p| ledger.checkpoint(p).is_some());
    wait("the pass reads the transcripts", read).await;
    assert!(thread_cost(ledger, &id.0).is_none());

    let provider = "claude".to_string();
    let turn = TurnActivity { turn_id: "1".into(), thread_id: id.0.clone(), provider, at_ms: 1, has_usage: true };
    deps.usage_sink().unwrap().activity(turn);
    wait("the scan finds the thread and its subagents", || output(ledger, &id.0) == Some(20)).await;
    service.stop();
}
