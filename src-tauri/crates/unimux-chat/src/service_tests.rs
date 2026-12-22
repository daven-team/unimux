//! Thread actor and service rules (AG-1.8) against the scripted adapter of `testing`.
use std::time::Duration;

use crate::adapter::{AdapterCaps, ApprovalDecision, PermissionLevel, SendMode};
use crate::event::{ThreadEvent, TurnOrigin, TurnStatus};
use crate::testing::{
    FakeDeps, ScriptStep, agent_message_local, command_completed_local, command_request, harness, input, pid, text_delta_local,
};
use crate::thread::{StartThreadRequest, ThreadFilter, ThreadStatus};

#[tokio::test(start_paused = true)]
async fn start_creates_a_thread_without_a_process() {
    let h = harness(AdapterCaps::all());
    let t = h
        .svc
        .start(StartThreadRequest { project_id: "p1".into(), provider: Some(pid("claude")), ..Default::default() })
        .await
        .unwrap();
    assert_eq!((t.status, t.agent_ref.as_str()), (ThreadStatus::Idle, "builtin:claude"));
    assert!(h.calls().is_empty());
    assert_eq!(h.svc.list(&ThreadFilter::default()).len(), 1);
}

#[tokio::test(start_paused = true)]
async fn first_send_starts_the_session_then_the_turn() {
    let h = harness(AdapterCaps::all());
    h.factory.push_turn(vec![
        ScriptStep::Emit(text_delta_local("m", "hi ")),
        ScriptStep::Emit(agent_message_local("m", "hi there")),
        ScriptStep::EndTurn(TurnStatus::Completed),
    ]);
    let t = h.started_thread().await;
    h.svc.send(&t.id, input("hello"), SendMode::Queue).await.unwrap();
    h.settle().await;
    let types: Vec<_> = h.events(&t.id).iter().map(ThreadEvent::type_name).collect();
    assert_eq!(types, ["sessionReady", "turnStarted", "userMessage", "textDelta", "itemCompleted", "turnEnded"]);
    let ids = h.item_ids(&t.id);
    assert_eq!(ids, [format!("{}:1:0", t.id.0), format!("{}:1:1", t.id.0)]);
    assert_eq!(h.calls(), ["start", "send:queue:hello"]);
    assert_eq!(h.svc.list(&ThreadFilter::default())[0].status, ThreadStatus::Idle);
}

#[tokio::test(start_paused = true)]
async fn queue_mode_while_working_runs_after_turn_end() {
    let h = harness(AdapterCaps::all());
    h.factory.push_turn(vec![ScriptStep::Hold]);
    h.factory.push_turn(vec![ScriptStep::EndTurn(TurnStatus::Completed)]);
    let t = h.started_thread().await;
    h.svc.send(&t.id, input("one"), SendMode::Queue).await.unwrap();
    h.svc.send(&t.id, input("two"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert!(h.events(&t.id).iter().any(|e| matches!(e, ThreadEvent::QueueChanged { items } if items.len() == 1)));
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    assert_eq!(h.calls(), ["start", "send:queue:one", "send:queue:two"]);
    assert!(h.events(&t.id).iter().any(|e| matches!(e, ThreadEvent::TurnStarted { origin: TurnOrigin::Queue, .. })));
}

#[tokio::test(start_paused = true)]
async fn steer_mode_falls_back_to_queue_without_the_capability() {
    let h = harness(AdapterCaps { steer: false, ..AdapterCaps::all() });
    h.factory.push_turn(vec![ScriptStep::Hold]);
    let t = h.started_thread().await;
    h.svc.send(&t.id, input("one"), SendMode::Queue).await.unwrap();
    h.svc.send(&t.id, input("steer me"), SendMode::Steer).await.unwrap();
    h.settle().await;
    assert_eq!(h.calls(), ["start", "send:queue:one"]);
}

#[tokio::test(start_paused = true)]
async fn interrupt_without_the_capability_stops_and_ends_the_turn_interrupted() {
    let h = harness(AdapterCaps { interrupt: false, ..AdapterCaps::all() });
    h.factory.push_turn(vec![ScriptStep::Hold]);
    let t = h.started_thread().await;
    h.svc.send(&t.id, input("long"), SendMode::Queue).await.unwrap();
    h.svc.interrupt(&t.id).await.unwrap();
    h.settle().await;
    assert!(h.calls().ends_with(&["stop".to_string()]));
    assert!(h.events(&t.id).iter().any(|e| matches!(e, ThreadEvent::TurnEnded { status: TurnStatus::Interrupted, .. })));
}

#[tokio::test(start_paused = true)]
async fn set_model_restarts_with_resume_when_the_adapter_cannot_switch() {
    let h = harness(AdapterCaps::all());
    h.factory.set_model_result(false);
    let t = h.thread_after_one_turn("sess-1").await;
    h.svc.set_model(&t.id, Some("opus".into())).await.unwrap();
    h.svc.send(&t.id, input("next"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert_eq!(h.calls()[2..], ["set_model:opus", "stop", "start:resume=sess-1", "send:queue:next"]);
}

#[tokio::test(start_paused = true)]
async fn set_permission_restarts_with_resume_when_the_adapter_cannot_switch() {
    let h = harness(AdapterCaps::all());
    let t = h.thread_after_one_turn("sess-1").await;
    // A change taken back needs nothing.
    for level in [PermissionLevel::Full, PermissionLevel::Ask] {
        h.svc.set_permission(&t.id, level).await.unwrap();
    }
    h.svc.send(&t.id, input("same"), SendMode::Queue).await.unwrap();
    h.settle().await;
    h.svc.set_permission(&t.id, PermissionLevel::Auto).await.unwrap();
    h.svc.send(&t.id, input("next"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert_eq!(h.calls()[2..], ["send:queue:same", "stop", "start:resume=sess-1", "send:queue:next"]);
}

#[tokio::test(start_paused = true)]
async fn messages_sent_while_starting_keep_their_order() {
    let h = harness(AdapterCaps::all());
    h.factory.delay_start(Duration::from_millis(500));
    let t = h.started_thread().await;
    for text in ["a", "b", "c"] {
        h.svc.send(&t.id, input(text), SendMode::Queue).await.unwrap();
    }
    h.settle_for(Duration::from_secs(2)).await;
    assert_eq!(h.calls(), ["start", "send:queue:a", "send:queue:b", "send:queue:c"]);
}

#[tokio::test(start_paused = true)]
async fn respond_routes_to_the_adapter_and_read_returns_persisted_items() {
    let h = harness(AdapterCaps::all());
    h.factory.push_turn(vec![ScriptStep::Approval(command_request()), ScriptStep::EndTurn(TurnStatus::Completed)]);
    let t = h.started_thread().await;
    h.svc.send(&t.id, input("go"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert!(h.svc.list(&ThreadFilter::default())[0].needs_you);
    let request = h.pending_request(&t.id);
    h.svc
        .respond(&request, ApprovalDecision { option_id: "allow".into(), note: None, answers: None, updated_input: None })
        .await
        .unwrap();
    h.settle().await;
    assert!(h.calls().contains(&"respond:allow".to_string()));
    let page = h.svc.read(&t.id, None).await.unwrap();
    assert!(page.events.iter().all(|e| !e.event.is_delta()));
    assert!(page.events.iter().any(|e| e.event.type_name() == "approvalDone"));
}

#[tokio::test(start_paused = true)]
async fn unknown_threads_and_sessions_held_by_a_cell_are_refused() {
    use crate::adapter::ChatErrorCode;
    use crate::caps::SessionOwner;
    use crate::ids::ThreadId;
    use crate::service::SessionClaims;

    let h = harness(AdapterCaps::all());
    let err = h.svc.send(&ThreadId::new(), input("x"), SendMode::Queue).await.unwrap_err();
    assert_eq!(err.code, ChatErrorCode::UnknownThread);
    let t = h.thread_after_one_turn("sess-cell").await;
    h.svc.close(&t.id).await.unwrap();
    h.settle().await;
    h.deps.claims.claim("sess-cell", SessionOwner::Cell("c1".into())).unwrap();
    let err = h.svc.send(&t.id, input("again"), SendMode::Queue).await.unwrap_err();
    assert_eq!(err.code, ChatErrorCode::OwnedElsewhere);
    assert_eq!(h.calls(), ["start", "send:queue:first", "stop"]);
}

#[tokio::test(start_paused = true)]
async fn the_startup_sweep_archives_old_threads_and_removes_files_nobody_needs() {
    use crate::service::ChatDeps;
    use crate::store::{ChatDirs, ThreadIndex, test_support::thread};

    let dir = tempfile::tempdir().unwrap();
    let dirs = ChatDirs::in_data_dir(dir.path());
    let deps = std::sync::Arc::new(FakeDeps::default().with_settings(|s| s.archive_after_days = 14));
    let now = deps.now_ms();
    let index = ThreadIndex::load(&dirs);
    for (id, age_days) in [("fresh", 1), ("old", 20)] {
        let mut t = thread(id);
        t.updated_at = now - age_days * 86_400_000;
        index.upsert(t);
    }
    index.flush().unwrap();
    let mcp = |id: &str| dirs.mcp(&crate::ids::ThreadId(id.into()));
    std::fs::create_dir_all(mcp("x").parent().unwrap()).unwrap();
    for id in ["fresh", "old", "gone"] {
        std::fs::write(mcp(id), b"{}").unwrap();
    }

    let svc = crate::service::ChatService::with_factory(
        deps,
        dir.path().to_path_buf(),
        crate::testing::ScriptedFactory::new(AdapterCaps::all()),
    );
    svc.startup_sweep();
    assert_eq!((mcp("fresh").exists(), mcp("old").exists(), mcp("gone").exists()), (true, false, false));
    let all = svc.list(&ThreadFilter { include_archived: true, ..Default::default() });
    let seen: Vec<_> = all.iter().map(|t| (t.id.0.as_str(), t.archived, t.updated_at)).collect();
    // The archive keeps the time of the last use.
    assert_eq!(seen, [("fresh", false, now - 86_400_000), ("old", true, now - 20 * 86_400_000)]);
}

#[tokio::test(start_paused = true)]
async fn archive_closes_the_thread_removes_its_files_and_revokes_its_token() {
    use crate::event::SessionEndReason;
    use crate::store::ChatDirs;

    let h = harness(AdapterCaps::all());
    let t = h.thread_after_one_turn("sess-a").await;
    let dirs = ChatDirs::in_data_dir(h.dir.path());
    for file in [dirs.mcp(&t.id), dirs.prompt(&t.id), dirs.bridge(&t.id)] {
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, b"x").unwrap();
    }
    h.svc.archive(&t.id, true).await.unwrap();
    h.settle().await;
    assert!(h.events(&t.id).iter().any(|e| matches!(e, ThreadEvent::SessionEnded { reason: SessionEndReason::Closed })));
    assert!(!dirs.mcp(&t.id).exists() && !dirs.prompt(&t.id).exists() && !dirs.bridge(&t.id).exists());
    assert_eq!(*h.deps.revoked.lock(), std::slice::from_ref(&t.id.0));
    let archived = h.thread(&t.id);
    assert!(archived.archived);
    assert_eq!(archived.status, ThreadStatus::Stopped);
    assert!(h.svc.list(&ThreadFilter::default()).is_empty());
    assert_eq!(h.deps.claims.owner_of("sess-a"), None);
}

#[tokio::test(start_paused = true)]
async fn start_refuses_more_open_threads_than_an_agent_may_have() {
    use crate::adapter::ChatErrorCode;
    use crate::thread_rules::{MAX_OPEN_AGENT_STARTED, MAX_OPEN_PER_AGENT};

    let h = harness(AdapterCaps::all());
    let request = |origin| StartThreadRequest {
        project_id: "p1".into(),
        provider: Some(pid("claude")),
        origin: Some(origin),
        ..Default::default()
    };
    // Asked for at once: each counts the others, also while git makes their worktrees.
    let by_agent = |_| h.svc.start(StartThreadRequest { worktree: true, ..request(TurnOrigin::Agent) });
    let by_agent = futures::future::join_all((0..=MAX_OPEN_AGENT_STARTED).map(by_agent)).await;
    let refused: Vec<_> = by_agent.iter().filter_map(|r| r.as_ref().err()).map(|e| e.code).collect();
    assert_eq!(refused, [ChatErrorCode::Refused]);
    for _ in MAX_OPEN_AGENT_STARTED..MAX_OPEN_PER_AGENT {
        h.svc.start(request(TurnOrigin::User)).await.unwrap();
    }
    assert_eq!(h.svc.start(request(TurnOrigin::User)).await.unwrap_err().code, ChatErrorCode::CapReached);
    // An archived thread makes room.
    h.svc.archive(&by_agent[0].as_ref().unwrap().id, true).await.unwrap();
    h.svc.start(request(TurnOrigin::User)).await.unwrap();
}

/// A live thread in the middle of a turn.
async fn working_thread(h: &crate::testing::Harness) -> crate::ids::ThreadId {
    h.factory.push_turn(vec![ScriptStep::Hold]);
    let t = h.started_thread().await;
    h.svc.send(&t.id, input("go"), SendMode::Queue).await.unwrap();
    h.settle().await;
    t.id
}

fn bash(command: &str) -> serde_json::Value {
    serde_json::json!({ "tool_name": "Bash", "input": { "command": command }, "tool_use_id": "toolu_1" })
}

fn pick(option_id: &str) -> ApprovalDecision {
    ApprovalDecision { option_id: option_id.into(), ..Default::default() }
}

fn cards(h: &crate::testing::Harness, t: &crate::ids::ThreadId) -> usize {
    h.events(t).iter().filter(|e| matches!(e, ThreadEvent::Approval { .. })).count()
}

#[tokio::test(start_paused = true)]
async fn the_approval_tool_waits_for_the_user_and_remembers_a_tool_for_the_session() {
    let h = harness(AdapterCaps::all());
    let t = working_thread(&h).await;
    assert!(h.svc.uses_approval_tool(&t));
    let call = tokio::spawn(h.svc.approval_from_tool(&t, bash("ls")));
    h.settle().await;
    assert_eq!(h.thread(&t).status, ThreadStatus::NeedsYou);
    h.svc.respond(&h.pending_request(&t), pick("allowSession")).await.unwrap();
    let allowed = |command: &str| serde_json::json!({ "behavior": "allow", "updatedInput": { "command": command } });
    assert_eq!(call.await.unwrap(), allowed("ls"));
    h.settle().await;
    assert_eq!(h.thread(&t).status, ThreadStatus::Working);

    // The same tool runs without a card, another one asks.
    assert_eq!(h.svc.approval_from_tool(&t, bash("pwd")).await, allowed("pwd"));
    assert_eq!(cards(&h, &t), 1);
    let edit = serde_json::json!({ "tool_name": "Write", "input": { "file_path": "a.txt", "content": "x" } });
    let call = tokio::spawn(h.svc.approval_from_tool(&t, edit));
    h.settle().await;
    assert_eq!(cards(&h, &t), 2);
    h.svc.respond(&h.pending_request(&t), pick("deny")).await.unwrap();
    assert_eq!(call.await.unwrap(), serde_json::json!({ "behavior": "deny", "message": "The user denied this." }));
    // The decisions went to the calls, not to the adapter.
    assert_eq!(h.calls(), ["start", "send:queue:go"]);

    // The next session asks again.
    h.svc.close(&t).await.unwrap();
    h.factory.push_turn(vec![ScriptStep::Hold]);
    h.svc.send(&t, input("again"), SendMode::Queue).await.unwrap();
    h.settle().await;
    let _call = tokio::spawn(h.svc.approval_from_tool(&t, bash("ls")));
    h.settle().await;
    assert_eq!(cards(&h, &t), 3);
}

#[tokio::test(start_paused = true)]
async fn an_approval_call_ends_with_its_session_and_its_card_with_the_call() {
    use crate::event::ApprovedBy;

    let not_running = serde_json::json!({ "behavior": "deny", "message": "Agent mode is not running." });
    let h = harness(AdapterCaps::all());
    let idle = h.started_thread().await.id;
    assert!(!h.svc.uses_approval_tool(&idle));
    assert_eq!(h.svc.approval_from_tool(&idle, bash("ls")).await, not_running);
    assert_eq!(h.svc.approval_from_tool(&crate::ids::ThreadId("gone".into()), bash("ls")).await, not_running);

    // The CLI drops the call (an interrupt): no card stays and the thread works on.
    let t = working_thread(&h).await;
    let call = tokio::spawn(h.svc.approval_from_tool(&t, bash("ls")));
    h.settle().await;
    call.abort();
    h.settle().await;
    let closed = |e: &ThreadEvent| matches!(e, ThreadEvent::ApprovalDone { decision, .. } if decision.by == ApprovedBy::Closed);
    assert_eq!(h.events(&t).iter().filter(|e| closed(e)).count(), 1);
    assert_eq!(h.thread(&t).status, ThreadStatus::Working);

    let call = tokio::spawn(h.svc.approval_from_tool(&t, bash("ls")));
    h.settle().await;
    h.svc.close(&t).await.unwrap();
    assert_eq!(call.await.unwrap()["behavior"], "deny");
}

#[tokio::test(start_paused = true)]
async fn a_5000_event_session_stays_under_2_mb() {
    use crate::event::ItemBody;
    use crate::ids::ThreadId;

    let h = harness(AdapterCaps::all());
    h.factory.set_footprint(131_072); // a full 64 KB stderr ring plus a 64 KB line buffer
    let mut steps = Vec::new();
    for _ in 0..2_000 {
        steps.push(ScriptStep::Emit(text_delta_local("m1", &"w".repeat(100))));
    }
    steps.push(ScriptStep::Emit(agent_message_local("m1", &"w".repeat(200_000))));
    for i in 0..1_000 {
        steps.push(ScriptStep::Emit(command_completed_local(&format!("c{i}"), &"o".repeat(16 * 1024))));
    }
    for _ in 0..1_999 {
        steps.push(ScriptStep::Emit(text_delta_local("m2", &"r".repeat(100))));
    }
    assert_eq!(steps.len(), 5_000);
    steps.push(ScriptStep::Hold);
    h.factory.push_turn(steps);
    let t = h.started_thread().await;
    h.svc.send(&t.id, input("go"), SendMode::Queue).await.unwrap();
    h.settle().await;
    // All 5000 went through the actor; the wire joined the deltas of one item, so their text is counted.
    let (mut streamed, mut commands) = (0, 0);
    for event in h.events(&t.id) {
        match event {
            ThreadEvent::TextDelta { text, .. } => streamed += text.len(),
            ThreadEvent::ItemCompleted { item } if matches!(item.body, ItemBody::Command { .. }) => commands += 1,
            _ => {}
        }
    }
    assert_eq!((streamed, commands), (3_999 * 100, 1_000));
    let mid = h.svc.session_footprint(&t.id);
    assert!(mid > 131_072, "the measure includes the adapter buffers: {mid}");
    assert!(mid < 2_097_152, "mid-turn footprint {mid} bytes (16 MB of command output passed through)");
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    let after = h.svc.session_footprint(&t.id);
    assert!(after < mid, "open item text is dropped at turn end: {after} vs {mid}");
    assert_eq!(h.svc.session_footprint(&ThreadId("unknown".into())), 0);
}

#[tokio::test(start_paused = true)]
async fn the_footprint_counts_the_queue_and_open_approvals() {
    let h = harness(AdapterCaps::all());
    let t = h.thread_waiting_for_approval().await.id;
    let waiting = h.svc.session_footprint(&t);
    assert!(waiting > 0, "the open request");
    h.svc.send(&t, input(&"q".repeat(10_000)), SendMode::Queue).await.unwrap();
    h.settle().await;
    let queued = h.svc.session_footprint(&t);
    assert!(queued >= waiting + 10_000, "{queued} vs {waiting}");
    h.svc.close(&t).await.unwrap();
    h.settle().await;
    assert_eq!(h.svc.session_footprint(&t), 0, "no actor, nothing held");
}
