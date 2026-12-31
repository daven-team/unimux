//! Session limits, gates, crashes and account swaps (AG-1.9) against the scripted adapter of `testing`, plus the pure
//! rules of `policy`.
use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use parking_lot::Mutex;
use tokio::time::Instant;

use super::*;
use crate::adapter::{AdapterCaps, ApprovalDecision, ChatErrorCode, McpGrant, PermissionLevel, SendMode};
use crate::event::{ApprovedBy, FailKind, NoticeLevel, QueuedMessage, SessionEndReason, ThreadEvent, TurnOrigin, TurnStatus};
use crate::ids::ThreadId;
use crate::notices;
use crate::orchestration::Withdrawal;
use crate::service::{Refusal, RestartWhy};
use crate::testing::{FakeDeps, Harness, ScriptStep, command_request, harness, harness_deps, harness_with, input, pid};
use crate::thread::{ModelChoice, ModelList, ModelSource, Standstill, StartThreadRequest, ThreadFilter, ThreadStatus};

fn notice_keys(events: &[ThreadEvent]) -> Vec<(String, BTreeMap<String, String>)> {
    events
        .iter()
        .filter_map(|e| match e {
            ThreadEvent::Notice { key, params, .. } => Some((key.clone(), params.clone())),
            _ => None,
        })
        .collect()
}

#[tokio::test(start_paused = true)]
async fn lru_idle_session_stops_at_the_cap() {
    let h = harness_with(|s| s.max_live_sessions = 2, AdapterCaps::all());
    let (a, b, c) = (h.thread_after_one_turn("sa").await, h.thread_after_one_turn("sb").await, h.started_thread().await);
    h.svc.send(&a.id, input("touch a"), SendMode::Queue).await.unwrap();
    h.svc.send(&c.id, input("third"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert!(h.events(&b.id).iter().any(|e| matches!(e, ThreadEvent::SessionEnded { reason: SessionEndReason::Cap })));
    assert!(!h.events(&a.id).iter().any(|e| matches!(e, ThreadEvent::SessionEnded { .. })));
    assert!(notice_keys(&h.events(&b.id)).iter().any(|(k, _)| k == notices::CAP_STOPPED));
    assert_eq!((h.thread(&b.id).status, h.thread(&b.id).updated_at), (ThreadStatus::Stopped, b.updated_at));
}

#[tokio::test(start_paused = true)]
async fn cap_reached_when_no_session_is_idle() {
    let h = harness_with(|s| s.max_live_sessions = 1, AdapterCaps::all());
    h.factory.push_turn(vec![ScriptStep::Hold]);
    let (a, b) = (h.started_thread().await, h.started_thread().await);
    h.svc.send(&a.id, input("busy"), SendMode::Queue).await.unwrap();
    let err = h.svc.send(&b.id, input("no room"), SendMode::Queue).await.unwrap_err();
    assert_eq!(err.code, ChatErrorCode::CapReached);
    h.settle().await;
    let reached = notice_keys(&h.events(&b.id));
    assert_eq!(reached, [(notices::CAP_REACHED.to_string(), BTreeMap::from([("count".to_string(), "1".to_string())]))]);
    assert_eq!(h.calls(), ["start", "send:queue:busy"]);

    // What an automation tries again says nothing more, until there is room.
    let again = |text: &str| h.svc.send_again_as(&b.id, input(text), SendMode::Queue, TurnOrigin::Wait);
    assert_eq!(again("later").await.unwrap_err().code, ChatErrorCode::CapReached);
    h.settle().await;
    assert_eq!(notice_keys(&h.events(&b.id)).len(), 1);
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    again("later").await.unwrap();
    h.settle().await;
    assert!(h.calls().iter().any(|call| call.contains("later")), "{:?}", h.calls());
}

#[tokio::test(start_paused = true)]
async fn idle_sessions_stop_and_resume_but_not_with_a_pending_approval() {
    let h = harness(AdapterCaps::all());
    let t = h.thread_after_one_turn("s1").await;
    tokio::time::advance(Duration::from_secs(11 * 60)).await;
    h.settle().await;
    assert!(h.events(&t.id).iter().any(|e| matches!(e, ThreadEvent::SessionEnded { reason: SessionEndReason::IdleStop })));
    let idle = notice_keys(&h.events(&t.id));
    assert!(idle.iter().any(|(k, p)| k == notices::IDLE_STOPPED && p.get("minutes").map(String::as_str) == Some("10")));
    assert_eq!((h.thread(&t.id).status, h.thread(&t.id).updated_at), (ThreadStatus::Stopped, t.updated_at));
    h.svc.send(&t.id, input("again"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert!(h.calls().contains(&"start:resume=s1".to_string()));
    assert!(h.thread(&t.id).updated_at > t.updated_at, "a message is a use");
    let waiting = h.thread_waiting_for_approval().await;
    tokio::time::advance(Duration::from_secs(11 * 60)).await;
    h.settle().await;
    assert!(!h.events(&waiting.id).iter().any(|e| matches!(e, ThreadEvent::SessionEnded { .. })));
}

#[tokio::test(start_paused = true)]
async fn the_chat_in_front_of_the_user_keeps_its_session_and_is_idle_from_when_they_leave_it() {
    for leaves in ["for another program", "for another page", "by closing the window"] {
        let h = harness(AdapterCaps::all());
        let minutes = |n: u64| h.settle_for(Duration::from_secs(n * 60));
        let stopped = |t: &ThreadId| h.thread(t).status == ThreadStatus::Stopped;
        h.svc.set_focus("main", true);
        let other = h.thread_after_one_turn("s1").await.id;
        let shown = h.thread_after_one_turn("s2").await.id;
        minutes(40).await;
        assert_eq!((stopped(&shown), stopped(&other)), (false, true), "{leaves}");
        match leaves {
            // The window is still on the screen, or covered: nobody can tell.
            "for another program" => h.svc.set_focus("main", false),
            "for another page" => h.svc.set_visible("main", None),
            _ => h.svc.detach_window("main"),
        }
        minutes(8).await;
        assert!(!stopped(&shown), "{leaves}");
        minutes(4).await;
        assert!(stopped(&shown), "{leaves}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_chat_left_open_on_an_unattended_computer_stops_too() {
    let h = harness(AdapterCaps::all());
    h.svc.set_focus("main", true);
    let t = h.thread_after_one_turn("s1").await.id;
    // A message is a use: the hour begins again.
    h.settle_for(Duration::from_secs(50 * 60)).await;
    h.svc.send(&t, input("again"), SendMode::Queue).await.unwrap();
    h.settle_for(Duration::from_secs(50 * 60)).await;
    assert_eq!(h.thread(&t).status, ThreadStatus::Idle);
    h.settle_for(Duration::from_secs(22 * 60)).await;
    assert_eq!(h.thread(&t).status, ThreadStatus::Stopped);
}

#[tokio::test(start_paused = true)]
async fn the_idle_sweep_runs_only_while_a_session_lives() {
    let h = harness(AdapterCaps::all());
    assert!(!h.svc.sweeping());
    let t = h.thread_after_one_turn("s1").await;
    assert!(h.svc.sweeping());
    h.svc.close(&t.id).await.unwrap();
    tokio::time::advance(IDLE_SWEEP_EVERY).await;
    h.settle().await;
    assert!(!h.svc.sweeping());
}

#[tokio::test(start_paused = true)]
async fn three_crashes_in_a_minute_mark_the_thread_errored() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await;
    for _ in 0..3 {
        h.factory.push_turn(vec![ScriptStep::Crash]);
        let _ = h.svc.send(&t.id, input("x"), SendMode::Queue).await;
        h.settle_for(Duration::from_secs(5)).await;
    }
    let failed = h
        .events(&t.id)
        .iter()
        .filter(|e| matches!(e, ThreadEvent::TurnEnded { status: TurnStatus::Failed { kind: FailKind::ProcessExited, .. }, .. }))
        .count();
    assert_eq!(failed, 3);
    assert_eq!(h.svc.list(&ThreadFilter::default())[0].status, ThreadStatus::Error);
    let keys: Vec<_> = notice_keys(&h.events(&t.id)).into_iter().map(|(k, _)| k).collect();
    assert_eq!(keys, [notices::CRASHED, notices::CRASHED, notices::CRASH_LOOP]);
    // The next message from the user clears the counter and tries again.
    h.factory.push_turn(vec![ScriptStep::Crash]);
    h.svc.send(&t.id, input("retry"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert_eq!(h.thread(&t.id).status, ThreadStatus::Stopped);
}

#[tokio::test(start_paused = true)]
async fn a_process_that_dies_on_a_queued_message_leaves_the_rest_of_the_queue() {
    let h = harness(AdapterCaps::all());
    h.factory.set_session_id("s1");
    h.factory.push_turn(vec![ScriptStep::Hold]);
    h.factory.push_turn(vec![ScriptStep::DieOnSend]);
    let t = h.started_thread().await;
    for text in ["one", "two", "three", "four"] {
        h.svc.send(&t.id, input(text), SendMode::Queue).await.unwrap();
    }
    h.settle().await;
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    // Only the message the process died on is a failed turn.
    assert_eq!(h.calls(), ["start", "send:queue:one", "send:queue:two"]);
    assert_eq!(h.thread(&t.id).status, ThreadStatus::Stopped);
    h.svc.send(&t.id, input("five"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert_eq!(h.calls()[3..], ["start:resume=s1", "send:queue:three", "send:queue:four", "send:queue:five"]);
}

#[tokio::test(start_paused = true)]
async fn a_message_sent_before_the_death_is_reported_goes_to_a_new_process() {
    let h = harness(AdapterCaps::all());
    h.factory.set_session_id("s1");
    h.factory.push_turn(vec![ScriptStep::Hold]);
    h.factory.push_turn(vec![ScriptStep::DieOnSend]);
    let t = h.started_thread().await;
    for text in ["one", "two", "three"] {
        h.svc.send(&t.id, input(text), SendMode::Queue).await.unwrap();
    }
    h.settle().await;
    h.factory.release_hold(TurnStatus::Completed);
    // The fake reports its end 50 ms after the failed send.
    h.settle_for(Duration::from_millis(10)).await;
    assert_eq!(h.calls().last().unwrap(), "send:queue:two");
    h.svc.send(&t.id, input("four"), SendMode::Queue).await.unwrap();
    h.settle_for(Duration::from_secs(1)).await;
    assert_eq!(h.calls()[3..], ["stop", "start:resume=s1", "send:queue:three", "send:queue:four"]);
    let events = h.events(&t.id);
    let failed = |e: &&ThreadEvent| matches!(e, ThreadEvent::TurnEnded { status: TurnStatus::Failed { .. }, .. });
    assert_eq!(events.iter().filter(failed).count(), 1);
    assert_eq!(notice_keys(&events).into_iter().map(|(k, _)| k).collect::<Vec<_>>(), [notices::CRASHED]);
    assert_eq!(h.thread(&t.id).status, ThreadStatus::Idle);
}

#[tokio::test(start_paused = true)]
async fn an_approval_outlives_a_completed_turn_but_not_a_failed_one() {
    let h = harness(AdapterCaps::all());
    let failed = TurnStatus::Failed { kind: FailKind::Provider, message: "x".into(), model_refused: false };
    for (status, waits) in [(TurnStatus::Completed, true), (failed, false)] {
        // A subagent asks and goes on working after the turn of the thread.
        let mut request = command_request();
        // Another command each time: a yes to one is remembered.
        request.details["command"] = format!("ls {waits}").into();
        h.factory.push_turn(vec![ScriptStep::Emit(ThreadEvent::Approval { request }), ScriptStep::EndTurn(status)]);
        let t = h.started_thread().await;
        h.svc.send(&t.id, input("x"), SendMode::Queue).await.unwrap();
        h.settle().await;
        let done = h.events(&t.id).iter().any(|e| matches!(e, ThreadEvent::ApprovalDone { .. }));
        assert_eq!((done, h.thread(&t.id).needs_you), (!waits, waits));
        let answer = ApprovalDecision { option_id: "allow".into(), ..Default::default() };
        assert_eq!(h.svc.respond(&h.pending_request(&t.id), answer).await.is_ok(), waits);
        h.settle().await;
        assert!(!h.thread(&t.id).needs_you);
    }
    assert_eq!(h.calls().iter().filter(|c| *c == "respond:allow").count(), 1);
}

#[tokio::test(start_paused = true)]
async fn version_gates_refuse_before_spawning() {
    for (deps, code, key) in [
        (FakeDeps::default().without_binary(), ChatErrorCode::NotInstalled, notices::NOT_INSTALLED),
        (
            FakeDeps::default().with_version("2.0.1").blocking("claude", "<2.0.5"),
            ChatErrorCode::VersionBlocked,
            notices::VERSION_BLOCKED,
        ),
        (
            FakeDeps::default().with_version("0.1.0").with_min_version("claude", "1.0.0"),
            ChatErrorCode::VersionTooOld,
            notices::VERSION_TOO_OLD,
        ),
    ] {
        let h = harness_deps(deps, AdapterCaps::all());
        let t = h.started_thread().await;
        assert_eq!(h.svc.send(&t.id, input("x"), SendMode::Queue).await.unwrap_err().code, code);
        assert!(h.calls().is_empty());
        h.settle().await;
        let found = notice_keys(&h.events(&t.id));
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].0, key);
        assert_eq!(found[0].1.get("provider").map(String::as_str), Some("Claude Code"));
    }
}

/// Right after the start of the app the program is still being looked for: a message waits for it.
#[tokio::test(start_paused = true)]
async fn a_start_waits_for_the_search_for_the_program() {
    let h = harness_deps(FakeDeps::default().without_binary().with_program_var("PATH", "/login/bin"), AdapterCaps::all());
    let t = h.started_thread().await;
    h.deps.set_searching(true);
    let (sent, ()) = tokio::join!(h.svc.send(&t.id, input("x"), SendMode::Queue), async {
        tokio::time::sleep(Duration::from_secs(3)).await;
        assert!(h.calls().is_empty());
        h.deps.set_binary(Some("found"));
        h.deps.set_searching(false);
    });
    sent.unwrap();
    h.settle().await;
    let spec = h.factory.specs().remove(0);
    assert_eq!((spec.binary.to_str(), spec.base_env), (Some("found"), vec![("PATH".to_string(), "/login/bin".to_string())]));

    // A search without an end says nothing about the program, and the next try may find it.
    let h = harness_deps(FakeDeps::default().without_binary(), AdapterCaps::all());
    let t = h.started_thread().await;
    h.deps.set_searching(true);
    let refused = h.svc.send(&t.id, input("x"), SendMode::Queue).await.unwrap_err();
    assert_eq!((refused.code, refused.key.as_deref()), (ChatErrorCode::Failed, Some(notices::PROGRAM_UNKNOWN)));
    h.settle().await;
    let found = notice_keys(&h.events(&t.id));
    assert_eq!(found, [(notices::PROGRAM_UNKNOWN.to_string(), BTreeMap::new())]);
    h.deps.set_binary(Some("found"));
    h.deps.set_searching(false);
    h.svc.send(&t.id, input("x"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert_eq!(h.calls(), ["start", "send:queue:x"]);
}

/// 1.3.1: the account of the group comes before the session, which would read the sign-in of another one.
#[tokio::test(start_paused = true)]
async fn a_session_starts_only_with_an_account_of_its_group() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await;
    h.svc.set_account_group(&t.id, Some("work".into())).await.unwrap();
    assert_eq!(h.svc.thread(&t.id).unwrap().account_group.as_deref(), Some("work"));
    let params = vec![("group", "Work".to_string())];
    *h.deps.no_account.lock() = Some(Refusal { message: "no".into(), key: notices::GOES_ON_ALREADY, params });
    let refused = h.svc.send(&t.id, input("x"), SendMode::Queue).await.unwrap_err();
    assert_eq!((refused.code, refused.key.as_deref()), (ChatErrorCode::Refused, Some(notices::GOES_ON_ALREADY)));
    h.settle().await;
    assert!(h.calls().is_empty());
    let found = notice_keys(&h.events(&t.id));
    assert_eq!((found.len(), found[0].1.get("group").map(String::as_str)), (1, Some("Work")));
    *h.deps.no_account.lock() = None;
    h.svc.send(&t.id, input("x"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert_eq!(h.calls(), ["start", "send:queue:x"]);

    // Another group of a live session: the next message starts it anew, and asks for that one.
    h.svc.set_account_group(&t.id, None).await.unwrap();
    h.settle().await;
    h.svc.send(&t.id, input("y"), SendMode::Queue).await.unwrap();
    h.settle().await;
    let asked = h.deps.groups.lock().clone();
    assert_eq!((asked.first().cloned(), asked.last().cloned()), (Some(Some("work".to_string())), Some(None)));
    assert_eq!(h.calls().iter().filter(|call| call.starts_with("start")).count(), 2);
}

/// The messages of an endpoint would go to another model when the release of its program is guessed wrong.
#[tokio::test(start_paused = true)]
async fn a_start_does_not_guess_a_version_that_is_only_late() {
    let h = harness_deps(FakeDeps::default(), AdapterCaps::all());
    let t = h.started_thread().await;
    h.deps.set_version_late(true);
    let refused = h.svc.send(&t.id, input("x"), SendMode::Queue).await.unwrap_err();
    assert_eq!((refused.code, refused.key.as_deref()), (ChatErrorCode::Failed, Some(notices::VERSION_LATE)));
    h.settle().await;
    assert!(h.calls().is_empty());
    assert_eq!(notice_keys(&h.events(&t.id)), [(notices::VERSION_LATE.to_string(), BTreeMap::new())]);
    h.deps.set_version_late(false);
    h.svc.send(&t.id, input("x"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert_eq!(h.calls(), ["start", "send:queue:x"]);
}

#[tokio::test(start_paused = true)]
async fn a_command_only_a_terminal_can_start_is_no_search_to_repeat() {
    let h = harness_deps(FakeDeps::default().with_alias(), AdapterCaps::all());
    let t = h.started_thread().await;
    let refused = h.svc.send(&t.id, input("x"), SendMode::Queue).await.unwrap_err();
    assert_eq!((refused.code, refused.key.as_deref()), (ChatErrorCode::Refused, Some(notices::PROGRAM_ONLY_IN_A_CELL)));
    h.settle().await;
    let found = notice_keys(&h.events(&t.id));
    assert_eq!(found, [(notices::PROGRAM_ONLY_IN_A_CELL.to_string(), BTreeMap::new())]);
}

#[tokio::test(start_paused = true)]
async fn a_thread_answers_during_the_search_for_its_program() {
    let h = harness(AdapterCaps { steer: false, ..AdapterCaps::all() });
    let t = h.started_thread().await.id;
    h.deps.set_searching(true);
    let send = |text: &'static str| h.svc.send(&t, input(text), SendMode::Queue);
    let (one, two, three, ()) = tokio::join!(
        send("one"),
        send("two"),
        async {
            // The session starts by now.
            tokio::time::sleep(Duration::from_secs(2)).await;
            send("three").await
        },
        async {
            tokio::time::sleep(Duration::from_secs(1)).await;
            let asked = Instant::now();
            h.svc.read(&t, None).await.unwrap();
            h.svc.rename(&t, "Name".into()).await.unwrap();
            h.svc.set_model(&t, ModelChoice::model(Some("opus".into()))).await.unwrap();
            assert_eq!(asked.elapsed(), Duration::ZERO);
            assert!(h.calls().is_empty());
            h.deps.set_searching(false);
        }
    );
    assert!(one.is_ok() && two.is_ok() && three.is_ok());
    h.settle().await;
    assert_eq!(h.calls(), ["start", "send:queue:one", "send:queue:two", "send:queue:three"]);
    assert_eq!(h.factory.specs()[0].model.as_deref(), Some("opus"));
}

#[tokio::test(start_paused = true)]
async fn a_stop_during_the_search_for_the_program_ends_the_start() {
    for close in [true, false] {
        let h = harness(AdapterCaps::all());
        let t = h.started_thread().await.id;
        h.deps.set_searching(true);
        let asked = Instant::now();
        let (sent, ()) = tokio::join!(h.svc.send(&t, input("x"), SendMode::Queue), async {
            tokio::time::sleep(Duration::from_secs(1)).await;
            assert_eq!(h.thread(&t).status, ThreadStatus::Starting);
            if close { h.svc.close(&t).await.unwrap() } else { h.svc.interrupt(&t).await.unwrap() }
        });
        if close {
            let stopped = sent.unwrap_err();
            assert_eq!((stopped.code, stopped.key.as_deref()), (ChatErrorCode::Refused, Some(notices::STOPPED)));
        } else {
            sent.unwrap();
        }
        assert_eq!(asked.elapsed(), Duration::from_secs(1));
        h.deps.set_searching(false);
        h.settle().await;
        assert!(h.calls().is_empty() && notice_keys(&h.events(&t)).is_empty());
        assert_eq!(h.thread(&t).status, ThreadStatus::Stopped);
        // The next message starts it, after the one the interrupt left in the queue.
        h.svc.send(&t, input("y"), SendMode::Queue).await.unwrap();
        h.settle().await;
        let sent: &[&str] = if close { &["start", "send:queue:y"] } else { &["start", "send:queue:x", "send:queue:y"] };
        assert_eq!(h.calls(), sent);
    }
}

fn queue_file(h: &Harness, thread: &ThreadId) -> std::path::PathBuf {
    crate::store::ChatDirs::in_data_dir(h.dir.path()).queue(thread)
}

/// The queue as the window shows it.
fn queue_of(events: &[ThreadEvent]) -> Vec<String> {
    let last = events.iter().rev().find_map(|e| if let ThreadEvent::QueueChanged { items } = e { Some(items) } else { None });
    last.into_iter().flatten().map(|m| m.text.clone()).collect()
}

/// The search for the program and the start of the session are one start: what a stop does with the messages is the same.
#[tokio::test(start_paused = true)]
async fn a_stop_gives_one_answer_in_the_search_and_in_the_start_of_the_session() {
    let kept = ["one".to_string(), "two".to_string()];
    for searching in [true, false] {
        for stop in ["all", "close", "archive", "interrupt", "terminal", "quit"] {
            let case = format!("{stop}, searching: {searching}");
            let h = harness(AdapterCaps::all());
            let agent = StartThreadRequest {
                project_id: "p1".into(),
                provider: Some(pid("claude")),
                origin: Some(TurnOrigin::Agent),
                ..Default::default()
            };
            let t = h.svc.start(agent).await.unwrap().id;
            h.deps.set_searching(searching);
            h.factory.delay_start(Duration::from_secs(5));
            let send = |text: &'static str| h.svc.send(&t, input(text), SendMode::Queue);
            let (one, two, ()) = tokio::join!(send("one"), send("two"), async {
                tokio::time::sleep(Duration::from_secs(1)).await;
                assert_eq!(h.thread(&t).status, ThreadStatus::Starting, "{case}");
                let saved = std::fs::read_to_string(queue_file(&h, &t)).unwrap();
                assert!(saved.find("one").unwrap() < saved.find("two").unwrap(), "{case}: a crash loses nothing");
                let asked = Instant::now();
                match stop {
                    "all" => assert_eq!(h.svc.stop_agent_started().await, 1, "{case}"),
                    "close" => h.svc.close(&t).await.unwrap(),
                    "archive" => h.svc.archive(&t, true).await.unwrap(),
                    "interrupt" => h.svc.interrupt(&t).await.unwrap(),
                    "terminal" => assert_eq!(h.svc.release_for_terminal(&t).await.unwrap_err().code, ChatErrorCode::Busy),
                    _ => h.svc.shutdown(Duration::ZERO).await,
                }
                assert_eq!(asked.elapsed(), Duration::ZERO, "{case}");
                if stop != "quit" {
                    h.settle().await;
                }
                h.deps.set_searching(false);
            });
            // Only a message that is dropped before the gates goes back to who sent it.
            let dropped = matches!(stop, "all" | "close" | "archive");
            assert_eq!((one.is_err(), two.is_err()), (searching && dropped, false), "{case}");
            h.settle_for(Duration::from_secs(60)).await;
            let events = h.events(&t);
            let sent = h.calls().iter().filter(|c| c.starts_with("send")).count();
            let saved = queue_file(&h, &t).exists();
            let left = match stop {
                "terminal" => (2, vec![], false, ThreadStatus::Idle),
                "interrupt" | "quit" => (0, kept.to_vec(), true, ThreadStatus::Stopped),
                _ => (0, vec![], false, ThreadStatus::Stopped),
            };
            assert_eq!((sent, queue_of(&events), saved, h.thread(&t).status), left, "{case}");
            assert_eq!(notice_keys(&events), [], "{case}: nothing went wrong");
        }
    }
}

/// The interrupt leaves the step in the queue, where the next message of the user would start it.
#[tokio::test(start_paused = true)]
async fn a_step_from_the_queue_is_taken_back_when_its_run_ends_during_the_search() {
    let h = harness(AdapterCaps::all());
    h.factory.push_turn(vec![ScriptStep::Hold]);
    let t = h.started_thread().await.id;
    h.svc.send(&t, input("mine"), SendMode::Queue).await.unwrap();
    h.svc.send_as(&t, input("step"), SendMode::Queue, TurnOrigin::Workflow).await.unwrap();
    h.settle().await;
    h.deps.set_searching(true);
    let restarted = h.svc.restart_sessions(&pid("claude"), RestartWhy::Program);
    h.factory.release_hold(TurnStatus::Completed);
    restarted.await;
    h.settle().await;
    assert_eq!(h.thread(&t).status, ThreadStatus::Resuming);
    assert_eq!(h.svc.withdraw(&t, "step".into()).await.unwrap(), Withdrawal::Busy);
    // As the end of a run does it.
    assert!(!h.svc.unqueue(&t, "step".into()).await.unwrap());
    h.svc.interrupt(&t).await.unwrap();
    assert!(h.svc.unqueue(&t, "step".into()).await.unwrap());
    h.deps.set_searching(false);
    h.svc.send(&t, input("next"), SendMode::Queue).await.unwrap();
    h.settle().await;
    let sent: Vec<_> = h.calls().into_iter().filter(|c| c.starts_with("send")).collect();
    assert_eq!(sent, ["send:queue:mine", "send:queue:next"]);
}

/// What runs or starts before it is not the run's and goes on.
#[tokio::test(start_paused = true)]
async fn a_step_behind_another_message_is_taken_back_and_that_message_goes_on() {
    for searching in [true, false] {
        let h = harness(AdapterCaps::all());
        h.factory.push_turn(vec![ScriptStep::Hold]);
        let t = h.started_thread().await.id;
        h.deps.set_searching(searching);
        let (mine, ()) = tokio::join!(h.svc.send(&t, input("mine"), SendMode::Queue), async {
            h.settle().await;
            h.svc.send_as(&t, input("step"), SendMode::Queue, TurnOrigin::Workflow).await.unwrap();
            assert_eq!(h.svc.withdraw(&t, "step".into()).await.unwrap(), Withdrawal::Busy);
            assert!(h.svc.unqueue(&t, "step".into()).await.unwrap());
            h.deps.set_searching(false);
        });
        mine.unwrap();
        h.settle().await;
        assert_eq!(h.thread(&t).status, ThreadStatus::Working);
        h.factory.release_hold(TurnStatus::Completed);
        h.settle().await;
        assert_eq!(h.calls(), ["start", "send:queue:mine"], "searching: {searching}");
        assert!(queue_of(&h.events(&t)).is_empty() && !queue_file(&h, &t).exists());
    }
}

/// A wait stays undelivered until the thread has its message: after a crash it is told again, so the file must not have it too.
#[tokio::test(start_paused = true)]
async fn a_message_of_an_automation_is_on_disk_only_once_it_is_answered() {
    for waits in [false, true] {
        let h = harness(AdapterCaps::all());
        let t = h.started_thread().await.id;
        if waits {
            let old = QueuedMessage {
                id: "old".into(),
                text: "old".into(),
                attachments: vec![],
                created_at: 1,
                unseen: vec![],
                parked: false,
            };
            // Its start is refused, so it waits.
            h.deps.set_binary(None);
            h.svc.set_queue(&t, vec![old]).await.unwrap();
            h.settle().await;
            h.deps.set_binary(Some("found"));
        }
        h.deps.set_searching(true);
        h.factory.delay_start(Duration::from_secs(5));
        let saved = || std::fs::read_to_string(queue_file(&h, &t)).is_ok_and(|text| text.contains("woke up"));
        let (sent, ()) = tokio::join!(h.svc.send_as(&t, input("woke up"), SendMode::Queue, TurnOrigin::Wait), async {
            tokio::time::sleep(Duration::from_secs(1)).await;
            assert!(!saved(), "queued: {waits}");
            h.deps.set_searching(false);
        });
        sent.unwrap();
        assert!(saved(), "queued: {waits}");
        h.settle_for(Duration::from_secs(10)).await;
        assert_eq!(h.calls().last().unwrap(), "send:queue:woke up");
        assert!(!saved());
    }
}

/// Nobody knows yet whether the program is there: whoever sent the message keeps it, and what came later is tried on its own.
#[tokio::test(start_paused = true)]
async fn a_message_refused_after_the_search_stays_with_its_sender_only() {
    let h = harness_deps(FakeDeps::default().without_binary(), AdapterCaps::all());
    let t = h.started_thread().await.id;
    let waiting = ["old"].map(|text| QueuedMessage {
        id: text.into(),
        text: text.into(),
        attachments: vec![],
        created_at: 1,
        unseen: vec![],
        parked: false,
    });
    for old in [&waiting[..0], &waiting[..]] {
        h.svc.set_queue(&t, old.to_vec()).await.unwrap();
        h.settle().await;
        h.deps.set_searching(true);
        let (sent, ()) = tokio::join!(h.svc.send(&t, input("new"), SendMode::Queue), async {
            tokio::time::sleep(Duration::from_secs(1)).await;
            h.deps.set_searching(false);
        });
        assert_eq!(sent.unwrap_err().code, ChatErrorCode::NotInstalled);
        h.settle().await;
        let left: Vec<_> = old.iter().map(|m| m.text.clone()).collect();
        assert_eq!((queue_of(&h.events(&t)), queue_file(&h, &t).exists()), (left, !old.is_empty()));
        assert_ne!(h.thread(&t).status, ThreadStatus::Starting);
    }

    // What an automation sent meanwhile is in the queue, and it hears why nothing goes on.
    h.svc.set_queue(&t, vec![]).await.unwrap();
    h.deps.set_searching(true);
    let (first, second, ()) = tokio::join!(
        h.svc.send(&t, input("new"), SendMode::Queue),
        h.svc.send_as(&t, input("step"), SendMode::Queue, TurnOrigin::Workflow),
        async {
            tokio::time::sleep(Duration::from_secs(1)).await;
            h.deps.set_searching(false);
        }
    );
    assert_eq!((first.unwrap_err().code, second.is_ok()), (ChatErrorCode::NotInstalled, true));
    h.settle().await;
    assert_eq!((queue_of(&h.events(&t)), h.thread(&t).status), (vec!["step".to_string()], ThreadStatus::Error));
    let gone = h.svc.withdraw(&t, "step".into()).await.unwrap();
    assert!(matches!(&gone, Withdrawal::Gone { reason: Some(_) }), "{gone:?}");
}

#[tokio::test(start_paused = true)]
async fn an_agent_stopped_during_the_search_for_its_program_does_not_start() {
    let h = harness(AdapterCaps::all());
    h.deps.set_searching(true);
    let request = StartThreadRequest {
        project_id: "p1".into(),
        provider: Some(pid("claude")),
        origin: Some(TurnOrigin::Agent),
        initial_message: Some(input("work")),
        ..Default::default()
    };
    let (started, stopped) = tokio::join!(h.svc.start(request), async {
        tokio::time::sleep(Duration::from_secs(1)).await;
        let stopped = h.svc.stop_agent_started().await;
        h.deps.set_searching(false);
        stopped
    });
    assert_eq!((started.unwrap_err().code, stopped), (ChatErrorCode::Refused, 1));
    h.settle().await;
    assert!(h.calls().is_empty() && h.svc.list(&ThreadFilter::default()).is_empty());
}

/// Another agent writes to a thread whose session has ended, while the program is looked for again.
#[tokio::test(start_paused = true)]
async fn a_resting_agent_stopped_during_the_search_for_its_program_does_not_start() {
    let h = harness(AdapterCaps::all());
    let request = StartThreadRequest {
        project_id: "p1".into(),
        provider: Some(pid("claude")),
        origin: Some(TurnOrigin::Agent),
        initial_message: Some(input("work")),
        ..Default::default()
    };
    let t = h.svc.start(request).await.unwrap().id;
    h.settle().await;
    h.svc.restart_sessions(&pid("claude"), RestartWhy::Program).await;
    assert!(h.svc.agent_started().is_empty());
    let calls = h.calls();
    h.deps.set_searching(true);
    let (sent, stopped) = tokio::join!(h.svc.send_as(&t, input("more"), SendMode::Queue, TurnOrigin::Agent), async {
        h.settle().await;
        assert_eq!(h.svc.agent_started().len(), 1);
        h.svc.stop_agent_started().await
    });
    h.deps.set_searching(false);
    h.settle().await;
    assert_eq!((sent.unwrap_err().code, stopped), (ChatErrorCode::Refused, 1));
    assert_eq!((h.calls(), h.thread(&t).status), (calls, ThreadStatus::Stopped));
}

#[tokio::test(start_paused = true)]
async fn a_signed_out_turn_marks_the_thread_errored_with_a_sign_in_notice() {
    let h = harness(AdapterCaps::all());
    h.factory.push_turn(vec![ScriptStep::EndTurn(TurnStatus::Failed {
        kind: FailKind::Auth,
        message: "401".into(),
        model_refused: false,
    })]);
    let t = h.started_thread().await;
    h.svc.send(&t.id, input("x"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert_eq!(h.thread(&t.id).status, ThreadStatus::Error);
    let found = notice_keys(&h.events(&t.id));
    assert!(found.iter().any(|(k, p)| k == notices::SIGN_IN && p.get("provider").map(String::as_str) == Some("Claude Code")));
    assert!(h.calls().ends_with(&["stop".to_string()]));
}

#[tokio::test(start_paused = true)]
async fn account_change_restarts_and_continues_after_a_limit() {
    let h = harness(AdapterCaps::all());
    let idle = h.thread_after_one_turn("s-idle").await;
    h.factory.push_turn(vec![ScriptStep::Hold]);
    let busy = h.started_thread().await;
    h.svc.send(&busy.id, input("work"), SendMode::Queue).await.unwrap();
    h.settle().await;
    h.svc.account_changed(&pid("claude"));
    h.settle().await;
    assert!(h.events(&idle.id).iter().any(|e| matches!(e, ThreadEvent::SessionEnded { .. })));
    h.factory.push_turn(vec![ScriptStep::EndTurn(TurnStatus::Completed)]);
    h.factory.release_hold(TurnStatus::Failed { kind: FailKind::Limit, message: "limit".into(), model_refused: false });
    h.settle_for(Duration::from_secs(5)).await;
    let calls = h.calls();
    assert!(calls.iter().any(|c| c.starts_with("start:resume=")));
    assert_eq!(calls.last().unwrap(), "send:queue:continue");
    let keys: Vec<_> = notice_keys(&h.events(&busy.id)).into_iter().map(|(k, _)| k).collect();
    assert_eq!(keys, [notices::ACCOUNT_CHANGED, notices::AUTO_CONTINUED]);
    assert_eq!(notice_keys(&h.events(&idle.id)).len(), 1);
}

/// An update of the program and a new key end the old process too, but nothing goes on by itself.
#[tokio::test(start_paused = true)]
async fn an_update_or_a_new_key_restarts_the_sessions_without_a_continue() {
    for (why, notice) in [(RestartWhy::Program, None), (RestartWhy::SignIn, Some(notices::SIGN_IN_CHANGED))] {
        let h = harness(AdapterCaps::all());
        let idle = h.thread_after_one_turn("s-idle").await;
        h.factory.push_turn(vec![ScriptStep::Hold]);
        let busy = h.started_thread().await;
        h.svc.send(&busy.id, input("work"), SendMode::Queue).await.unwrap();
        h.settle().await;
        assert_eq!(h.svc.busy_sessions(), BTreeMap::from([("claude".to_string(), 1)]), "an idle one holds nobody up");
        h.svc.restart_sessions(&pid("codex"), why).await;
        assert_eq!(h.thread(&idle.id).status, ThreadStatus::Idle);

        // The answer comes once the idle session is gone; the working one ends its turn first.
        h.svc.restart_sessions(&pid("claude"), why).await;
        assert_eq!((h.thread(&idle.id).status, h.thread(&busy.id).status), (ThreadStatus::Stopped, ThreadStatus::Working));
        h.factory.release_hold(TurnStatus::Failed { kind: FailKind::Limit, message: "limit".into(), model_refused: false });
        h.settle_for(Duration::from_secs(5)).await;
        assert_eq!(h.thread(&busy.id).status, ThreadStatus::Stopped);
        assert_eq!(h.calls().last().unwrap(), "stop", "nothing goes on by itself");
        for id in [&idle.id, &busy.id] {
            let keys: Vec<_> = notice_keys(&h.events(id)).into_iter().map(|(k, _)| k).collect();
            assert_eq!(keys, notice.into_iter().collect::<Vec<_>>());
        }
        h.svc.send(&idle.id, input("again"), SendMode::Queue).await.unwrap();
        h.settle().await;
        assert!(h.calls().iter().any(|c| c.starts_with("start:resume=")));
    }
}

#[tokio::test(start_paused = true)]
async fn a_turn_that_failed_leaves_the_queue_waiting() {
    for kind in [FailKind::Limit, FailKind::Provider] {
        let h = harness(AdapterCaps::all());
        h.factory.push_turn(vec![ScriptStep::Hold]);
        let t = h.started_thread().await.id;
        h.svc.send(&t, input("one"), SendMode::Queue).await.unwrap();
        h.svc.send(&t, input("two"), SendMode::Queue).await.unwrap();
        h.svc.send_as(&t, input("step"), SendMode::Queue, TurnOrigin::Workflow).await.unwrap();
        h.settle().await;
        h.factory.release_hold(TurnStatus::Failed { kind, message: "no more".into(), model_refused: false });
        h.settle_for(Duration::from_secs(5)).await;
        assert_eq!(h.calls(), ["start", "send:queue:one"]);
        // Whoever queued the step hears why it does not go on.
        let gone = Withdrawal::Gone { reason: Some("no more".into()) };
        assert_eq!(h.svc.withdraw(&t, "step".into()).await.unwrap(), gone);
        h.svc.send(&t, input("three"), SendMode::Queue).await.unwrap();
        h.settle().await;
        assert_eq!(h.calls()[2..], ["send:queue:two", "send:queue:three"]);
    }
}

#[tokio::test(start_paused = true)]
async fn the_queue_a_limit_held_follows_the_continue_on_the_new_account() {
    let h = harness(AdapterCaps::all());
    h.factory.push_turn(vec![ScriptStep::Hold]);
    let t = h.started_thread().await.id;
    h.svc.send(&t, input("one"), SendMode::Queue).await.unwrap();
    h.svc.send(&t, input("two"), SendMode::Queue).await.unwrap();
    h.settle().await;
    h.factory.release_hold(TurnStatus::Failed { kind: FailKind::Limit, message: "limit".into(), model_refused: false });
    h.settle().await;
    h.svc.account_changed(&pid("claude"));
    h.settle().await;
    assert!(h.calls().ends_with(&["send:queue:continue".to_string(), "send:queue:two".to_string()]), "{:?}", h.calls());
}

#[tokio::test(start_paused = true)]
async fn auto_continue_happens_at_most_once_per_two_minutes_and_follows_the_setting() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await;
    for round in 0..2 {
        h.factory.push_turn(vec![ScriptStep::Hold]);
        h.svc.send(&t.id, input(&format!("work {round}")), SendMode::Queue).await.unwrap();
        h.settle().await;
        h.svc.account_changed(&pid("claude"));
        h.settle().await;
        h.factory.release_hold(TurnStatus::Failed { kind: FailKind::Limit, message: "limit".into(), model_refused: false });
        h.settle().await;
    }
    assert_eq!(h.calls().iter().filter(|c| *c == "send:queue:continue").count(), 1);

    let h = harness_deps(FakeDeps::default().with_auto_continue(false), AdapterCaps::all());
    let t = h.started_thread().await;
    h.factory.push_turn(vec![ScriptStep::Hold]);
    h.svc.send(&t.id, input("work"), SendMode::Queue).await.unwrap();
    h.settle().await;
    h.svc.account_changed(&pid("claude"));
    h.factory.release_hold(TurnStatus::Failed { kind: FailKind::Limit, message: "limit".into(), model_refused: false });
    h.settle().await;
    assert!(h.calls().ends_with(&["stop".to_string()]));
}

#[tokio::test(start_paused = true)]
async fn stop_agent_started_stops_only_spawned_live_threads() {
    let h = harness(AdapterCaps::all());
    let user = h.thread_after_one_turn("s-user").await;
    let req = StartThreadRequest {
        project_id: "p1".into(),
        provider: Some(pid("claude")),
        origin: Some(crate::event::TurnOrigin::Agent),
        initial_message: Some(input("child")),
        ..Default::default()
    };
    let child = h.svc.start(req).await.unwrap();
    h.settle().await;
    assert_eq!(h.svc.live_counts("p1"), crate::caps::LiveCounts { live_in_project: 2, spawns_last_minute: 1, spawns_today: 1 });
    assert_eq!(h.svc.stop_agent_started().await, 1);
    h.settle().await;
    assert!(h.events(&child.id).iter().any(|e| matches!(e, ThreadEvent::SessionEnded { .. })));
    assert!(!h.events(&user.id).iter().any(|e| matches!(e, ThreadEvent::SessionEnded { .. })));
    assert_eq!(h.svc.live_counts("p1").live_in_project, 1);
    tokio::time::advance(Duration::from_secs(61)).await;
    assert_eq!(h.svc.live_counts("p1").spawns_last_minute, 0);
}

#[tokio::test(start_paused = true)]
async fn a_thread_that_is_only_being_started_does_not_start_after_the_stop() {
    let h = harness(AdapterCaps::all());
    let request = |origin| StartThreadRequest {
        project_id: "p1".into(),
        provider: Some(pid("claude")),
        origin,
        worktree: true,
        initial_message: Some(input("work")),
        ..Default::default()
    };
    h.deps.delay_creation(Duration::from_secs(5));
    // Stopped while Git makes the worktree of the child.
    let (child, mine, stopped) = tokio::join!(h.svc.start(request(Some(TurnOrigin::Agent))), h.svc.start(request(None)), async {
        h.settle_for(Duration::from_secs(1)).await;
        assert_eq!(h.svc.agent_started().len(), 1);
        assert!(h.svc.list(&ThreadFilter::default()).iter().all(|t| t.status == ThreadStatus::Starting));
        assert_eq!(h.svc.starting().iter().map(|t| t.title.as_str()).collect::<Vec<_>>(), ["work", "work"]);
        let stopped = h.svc.stop_agent_started().await;
        assert_eq!(h.svc.starting().len(), 1, "a stopped one does not start");
        stopped
    });
    h.settle().await;
    assert!(h.svc.starting().is_empty());
    assert_eq!((child.unwrap_err().code, stopped), (ChatErrorCode::Refused, 1));
    let mine = mine.unwrap().id;
    assert_eq!(h.svc.list(&ThreadFilter::default()).into_iter().map(|t| t.id).collect::<Vec<_>>(), [mine]);
    assert_eq!(h.calls().iter().filter(|c| c.starts_with("send")).count(), 1);
    assert_eq!(h.deps.removals.lock().len(), 1);
    assert!(h.svc.agent_starting().is_empty());
    // The next one starts again.
    h.svc.start(request(Some(TurnOrigin::Agent))).await.unwrap();
}

#[tokio::test(start_paused = true)]
async fn nothing_starts_in_a_project_that_is_gone() {
    use crate::notices::PROJECT_REMOVED;

    let h = harness(AdapterCaps::all());
    let t = h.thread_after_one_turn("s-1").await.id;
    h.svc.archive(&t, true).await.unwrap();
    let request = StartThreadRequest {
        project_id: "p1".into(),
        provider: Some(pid("claude")),
        worktree: true,
        initial_message: Some(input("work")),
        ..Default::default()
    };
    let calls = h.calls();
    h.deps.delay_creation(Duration::from_secs(5));
    // Removed while Git makes the worktree.
    let (started, ()) = tokio::join!(h.svc.start(request), async {
        h.settle_for(Duration::from_secs(1)).await;
        h.deps.remove_project("p1");
    });
    let refused = started.unwrap_err();
    assert_eq!((refused.code, refused.key.as_deref()), (ChatErrorCode::Refused, Some(PROJECT_REMOVED)));
    assert_eq!(h.deps.removals.lock().len(), 1, "nobody worked in the worktree");
    assert!(h.svc.list(&ThreadFilter::default()).is_empty());

    // The tab of its thread may still be open, and a wait may still have something to tell it.
    for origin in [TurnOrigin::User, TurnOrigin::Wait] {
        let refused = h.svc.send_as(&t, input("go"), SendMode::Queue, origin).await.unwrap_err();
        assert_eq!((refused.code, refused.key.as_deref()), (ChatErrorCode::Refused, Some(PROJECT_REMOVED)));
    }
    h.settle().await;
    assert_eq!(h.calls(), calls);
}

#[tokio::test(start_paused = true)]
async fn a_stop_ends_a_session_that_is_still_starting_and_its_prompt_never_goes_out() {
    let h = harness(AdapterCaps::all());
    let child = || StartThreadRequest {
        project_id: "p1".into(),
        provider: Some(pid("claude")),
        origin: Some(TurnOrigin::Agent),
        worktree: true,
        initial_message: Some(input("work")),
        ..Default::default()
    };
    h.factory.delay_start(Duration::from_secs(120));
    for stop in ["all", "close", "archive"] {
        let t = h.svc.start(child()).await.unwrap().id;
        h.svc.send(&t, input("and this"), SendMode::Queue).await.unwrap();
        h.settle().await;
        assert_eq!(h.thread(&t).status, ThreadStatus::Starting);
        let asked = Instant::now();
        match stop {
            "all" => assert_eq!(h.svc.stop_agent_started().await, 1),
            "close" => h.svc.close(&t).await.unwrap(),
            _ => h.svc.archive(&t, true).await.unwrap(),
        }
        assert!(asked.elapsed() < Duration::from_secs(1), "{stop}");
        assert_eq!((h.thread(&t).status, h.svc.live_counts("p1").live_in_project), (ThreadStatus::Stopped, 0), "{stop}");
        h.settle_for(Duration::from_secs(300)).await;
        assert!(!h.calls().iter().any(|c| c.starts_with("send")), "{stop}: {:?}", h.calls());
        // Nothing waits, and nothing went wrong.
        let events = h.svc.read(&t, None).await.unwrap().events;
        assert!(!events.iter().any(|e| matches!(e.event, ThreadEvent::Notice { level: NoticeLevel::Error, .. })), "{stop}");
        let queue = events.iter().rev().find_map(|e| match &e.event {
            ThreadEvent::QueueChanged { items } => Some(items.len()),
            _ => None,
        });
        assert_eq!(queue, Some(0), "{stop}");
    }
    assert_eq!(h.svc.stop_agent_started().await, 0);
}

#[tokio::test(start_paused = true)]
async fn an_interrupted_start_leaves_its_message_in_the_queue_and_a_terminal_does_not_get_the_thread() {
    let h = harness(AdapterCaps::all());
    let t = h.thread_after_one_turn("s-a").await.id;
    h.svc.close(&t).await.unwrap();
    h.svc.set_visible("main", Some(t.clone()));
    h.factory.delay_start(Duration::from_secs(120));
    h.svc.send(&t, input("work"), SendMode::Queue).await.unwrap();
    h.settle().await;
    let asked = Instant::now();
    assert_eq!(h.svc.release_for_terminal(&t).await.unwrap_err().code, ChatErrorCode::Busy);
    h.svc.interrupt(&t).await.unwrap();
    h.settle().await;
    assert!(asked.elapsed() < Duration::from_secs(1));
    assert_eq!(h.deps.claims.owner_of("s-a"), None);
    let queued = h.events(&t).into_iter().rev().find_map(|e| match e {
        ThreadEvent::QueueChanged { items } => Some(items),
        _ => None,
    });
    let queued = queued.unwrap();
    assert_eq!(queued.iter().map(|m| m.text.as_str()).collect::<Vec<_>>(), ["work"]);
    h.factory.delay_start(Duration::ZERO);
    h.svc.send_queued(&t, queued[0].id.clone()).await.unwrap();
    h.settle().await;
    assert_eq!(h.calls().last().unwrap(), "send:queue:work");
}

#[tokio::test(start_paused = true)]
async fn stop_agent_started_denies_what_the_agents_wait_for() {
    let h = harness(AdapterCaps::all());
    let mine = h.thread_waiting_for_approval().await;
    let mut children = Vec::new();
    for _ in 0..2 {
        h.factory.push_turn(vec![ScriptStep::Approval(command_request()), ScriptStep::EndTurn(TurnStatus::Completed)]);
        let req = StartThreadRequest {
            project_id: "p1".into(),
            provider: Some(pid("claude")),
            origin: Some(TurnOrigin::Agent),
            initial_message: Some(input("child")),
            ..Default::default()
        };
        children.push(h.svc.start(req).await.unwrap().id);
        h.settle().await;
    }
    assert_eq!(h.svc.agent_started().len(), 2);
    assert_eq!(h.svc.stop_agent_started().await, 2);
    h.settle().await;
    for id in &children {
        let by = h.events(id).iter().find_map(|e| match e {
            ThreadEvent::ApprovalDone { decision, .. } => Some(decision.by),
            _ => None,
        });
        assert_eq!(by, Some(ApprovedBy::Closed));
        let thread = h.thread(id);
        assert_eq!((thread.status, thread.needs_you, thread.archived), (ThreadStatus::Stopped, false, false));
    }
    assert!(h.thread(&mine.id).needs_you);
    assert!(h.svc.agent_started().is_empty());
    assert_eq!(h.svc.stop_agent_started().await, 0);
}

#[tokio::test(start_paused = true)]
async fn shutdown_lets_a_turn_finish_within_the_grace_then_stops_everything() {
    let h = harness(AdapterCaps::all());
    let idle = h.thread_after_one_turn("s-a").await;
    h.factory.push_turn(vec![ScriptStep::Hold]);
    let busy = h.started_thread().await;
    h.svc.send(&busy.id, input("work"), SendMode::Queue).await.unwrap();
    h.settle().await;
    let factory = h.factory.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(500)).await;
        factory.release_hold(TurnStatus::Completed);
    });
    let started = Instant::now();
    h.svc.shutdown(Duration::from_secs(2)).await;
    assert!(started.elapsed() < Duration::from_secs(2));
    h.settle().await;
    assert!(h.events(&busy.id).iter().any(|e| matches!(e, ThreadEvent::TurnEnded { status: TurnStatus::Completed, .. })));
    assert_eq!(h.calls().iter().filter(|c| *c == "stop").count(), 2);
    assert_eq!(h.thread(&idle.id).status, ThreadStatus::Stopped);
    assert!(h.svc.live_counts("p1").live_in_project == 0);
    assert_eq!(h.svc.send(&idle.id, input("late"), SendMode::Queue).await.unwrap_err().code, ChatErrorCode::Refused);
}

/// The lists and the chat in front after the next start go by the time of the last use.
#[tokio::test(start_paused = true)]
async fn a_quit_is_no_use_of_a_thread() {
    let h = harness(AdapterCaps::all());
    let mut before = Vec::new();
    for session in ["s-a", "s-b", "s-c"] {
        before.insert(0, h.thread_after_one_turn(session).await);
        tokio::time::sleep(Duration::from_secs(60)).await;
    }
    before.insert(0, h.thread_waiting_for_approval().await);
    tokio::time::sleep(Duration::from_secs(60)).await;
    h.factory.push_turn(vec![ScriptStep::Hold]);
    let busy = h.started_thread().await;
    h.svc.send(&busy.id, input("work"), SendMode::Queue).await.unwrap();
    h.settle().await;
    let sent = h.thread(&busy.id).updated_at;
    // Shorter than the time after which the approval of the other thread expires.
    let work = Duration::from_secs(20 * 60);
    tokio::time::sleep(work).await;
    h.svc.shutdown(Duration::from_secs(1)).await;
    h.settle().await;
    let after = h.svc.list(&ThreadFilter::default());
    assert!(after.iter().all(|t| t.status == ThreadStatus::Stopped));
    // The agent worked until the quit, so that is its last use.
    assert_eq!((&after[0].id, after[0].standstill), (&busy.id, Some(Standstill::CutOff)));
    let moved = after[0].updated_at - sent;
    assert!(u128::try_from(moved).unwrap() >= work.as_millis(), "{moved}");
    let times = |threads: &[crate::thread::ChatThread]| threads.iter().map(|t| (t.id.clone(), t.updated_at)).collect::<Vec<_>>();
    assert_eq!(times(&after[1..]), times(&before));
}

#[tokio::test(start_paused = true)]
async fn shutdown_interrupts_a_turn_that_outlasts_the_grace() {
    let h = harness(AdapterCaps::all());
    h.factory.push_turn(vec![ScriptStep::Hold]);
    let t = h.started_thread().await;
    h.svc.send(&t.id, input("long"), SendMode::Queue).await.unwrap();
    h.settle().await;
    let started = Instant::now();
    h.svc.shutdown(Duration::from_secs(2)).await;
    assert!(started.elapsed() >= Duration::from_secs(2));
    h.settle().await;
    assert!(h.events(&t.id).iter().any(|e| matches!(e, ThreadEvent::TurnEnded { status: TurnStatus::Interrupted, .. })));
    let page = h.svc.read(&t.id, None).await.unwrap();
    assert!(page.events.iter().any(|e| e.event.type_name() == "turnEnded"));
}

#[tokio::test(start_paused = true)]
async fn diagnostics_are_redacted_and_keep_the_last_notices() {
    let deps = FakeDeps::default().with_env("API_KEY", "key-secret-123").with_env("FLAG", "1");
    let h = harness_deps(deps, AdapterCaps::all());
    assert!(h.svc.diagnostics(&crate::ids::ThreadId::new()).is_none());
    let t = h.started_thread().await;
    for _ in 0..2 {
        h.factory.push_turn(vec![ScriptStep::Crash]);
        h.svc.send(&t.id, input("x"), SendMode::Queue).await.unwrap();
        h.settle().await;
    }
    h.factory.set_diagnostics("argv claude --x key-secret-123 Bearer token-abc\nstderr: boom");
    h.svc.send(&t.id, input("y"), SendMode::Queue).await.unwrap();
    h.settle().await;
    let text = h.svc.diagnostics(&t.id).unwrap();
    assert!(text.contains("provider: claude"), "{text}");
    assert!(text.contains("version: 2.0.0"), "{text}");
    assert!(text.contains("transport: claude-stream-json"), "{text}");
    assert!(text.contains("stderr: boom"), "{text}");
    assert_eq!(text.matches(notices::CRASHED).count(), 2, "{text}");
    assert!(!text.contains("key-secret-123") && !text.contains("token-abc") && !text.contains(&format!("token-{}", t.id)));
}

#[tokio::test(start_paused = true)]
async fn models_and_limits() {
    let h = harness(AdapterCaps::all());
    let ModelList { source, models, .. } = h.svc.models(&pid("claude"), true).await;
    assert_eq!(source, ModelSource::Known);
    assert_eq!(h.svc.models(&pid("gemini"), false).await, ModelList::default());
    let ids: Vec<_> = models.iter().map(|m| m.id.as_str()).collect();
    assert_eq!(ids, ["default", "fable", "opus", "sonnet", "haiku"]);
    assert!(models[0].default);
    assert!(h.svc.limits().is_empty());
    let windows = vec![crate::event::LimitWindow { kind: "5h".into(), used_percent: 50.0, resets_at: 1, label: None }];
    h.factory.push_turn(vec![
        ScriptStep::Emit(ThreadEvent::Limits { provider: pid("claude"), windows: windows.clone() }),
        ScriptStep::EndTurn(TurnStatus::Completed),
    ]);
    let t = h.started_thread().await;
    h.svc.send(&t.id, input("x"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert_eq!(h.svc.limits().get("claude"), Some(&windows));
    let told = Arc::new(Mutex::new(Vec::new()));
    let heard = told.clone();
    h.svc.on_limits(Arc::new(move |provider, windows| heard.lock().push((provider.clone(), windows.len()))));
    h.svc.account_changed(&pid("codex"));
    assert!(!h.svc.limits().is_empty() && told.lock().is_empty());
    h.svc.account_changed(&pid("claude"));
    assert!(h.svc.limits().is_empty(), "they were the ones of the other account");
    assert_eq!(*told.lock(), [(pid("claude"), 0)], "the windows of the app forget them too");
}

#[tokio::test(start_paused = true)]
async fn an_expired_approval_leaves_a_notice() {
    let h = harness_with(|s| s.approval_timeout_minutes = 1, AdapterCaps::all());
    let t = h.thread_waiting_for_approval().await;
    tokio::time::advance(Duration::from_secs(61)).await;
    h.settle().await;
    assert!(notice_keys(&h.events(&t.id)).iter().any(|(k, _)| k == notices::APPROVAL_EXPIRED));
}

#[test]
fn the_cap_picks_the_least_recently_used_idle_session() {
    let (a, b, c) = (ThreadId("a".into()), ThreadId("b".into()), ThreadId("c".into()));
    let mut live = LiveSessions::default();
    let now = Instant::now();
    live.insert(&a, pid("claude"), "p".into());
    live.insert(&b, pid("claude"), "p".into());
    assert_eq!(live.pick(&c, 3), CapPick::Room);
    assert_eq!(live.pick(&c, 2), CapPick::Full);
    live.set_state(&b, Some(LiveState::Idle { since: now }));
    live.set_state(&a, Some(LiveState::Idle { since: now }));
    assert_eq!(live.pick(&c, 2), CapPick::Stop(b.clone()));
    // b is stopping and no longer counted.
    assert_eq!(live.pick(&c, 2), CapPick::Room);
    live.touch(&a);
    assert_eq!(live.pick(&c, 1), CapPick::Stop(a.clone()));
    live.set_state(&a, Some(LiveState::Busy));
    assert_eq!(live.pick(&c, 1), CapPick::Full);
    live.set_state(&a, None);
    assert!(!live.entries.contains_key(&a));
}

#[test]
fn crashes_count_within_a_minute() {
    let t = ThreadId("t".into());
    let mut p = PolicyState::default();
    let now = Instant::now();
    assert_eq!(p.crash(&t, now), 1);
    assert_eq!(p.crash(&t, now + Duration::from_secs(30)), 2);
    assert_eq!(p.crash(&t, now + Duration::from_secs(61)), 2);
    p.clear_crashes(&t);
    assert_eq!(p.crash(&t, now + Duration::from_secs(62)), 1);
    assert!(p.may_continue(&t, now));
    assert!(!p.may_continue(&t, now + Duration::from_secs(119)));
    assert!(p.may_continue(&t, now + Duration::from_secs(120)));
}

#[test]
fn version_gate_checks_the_blocklist_then_the_minimum() {
    let mut d = unimux_providers::registry().get("claude").cloned().unwrap();
    d.agent.as_mut().unwrap().min_version = Some("1.0.0".into());
    let entries = vec![unimux_providers::blocklist::BlockEntry {
        provider: "claude".into(),
        versions: "<2.0.5".into(),
        reason: "r".into(),
        since: "2026-12-21".into(),
    }];
    assert!(matches!(version_gate(Some(&d), Some("0.5.0"), &entries), Err(VersionGate::Blocked(_))));
    assert_eq!(version_gate(Some(&d), Some("0.5.0"), &[]), Err(VersionGate::TooOld { min: "1.0.0".into() }));
    assert_eq!(version_gate(Some(&d), Some("2.1.0"), &entries), Ok(()));
    assert_eq!(version_gate(Some(&d), None, &entries), Ok(()));
}

#[test]
fn local_midnight_is_within_a_day_before_now() {
    let now = 1_766_300_000_000;
    let midnight = local_midnight_ms(now);
    assert!(midnight <= now && now - midnight < 86_400_000 + 3_600_000, "{midnight} {now}");
}

#[tokio::test(start_paused = true)]
async fn a_provider_that_asks_nobody_runs_with_full_access_and_says_so() {
    let h = harness(AdapterCaps::all());
    let request = |provider: &str| StartThreadRequest {
        project_id: "p1".into(),
        provider: Some(pid(provider)),
        permission: Some(PermissionLevel::Ask),
        ..Default::default()
    };
    let pi = h.svc.start(StartThreadRequest { initial_message: Some(input("go")), ..request("pi") }).await.unwrap();
    h.settle().await;
    assert_eq!(pi.permission, PermissionLevel::Full);
    assert_eq!(h.factory.specs()[0].permission, PermissionLevel::Full);
    let page = h.svc.read(&pi.id, None).await.unwrap();
    let events: Vec<ThreadEvent> = page.events.into_iter().map(|e| e.event).collect();
    let params = BTreeMap::from([("provider".to_string(), "Pi".to_string())]);
    assert_eq!(notice_keys(&events), [(notices::NO_APPROVALS.to_string(), params)]);
    assert_eq!(events[0].type_name(), "notice");
    h.svc.set_permission(&pi.id, PermissionLevel::Auto).await.unwrap();
    assert_eq!(h.thread(&pi.id).permission, PermissionLevel::Full);

    let claude = h.svc.start(request("claude")).await.unwrap();
    assert_eq!(claude.permission, PermissionLevel::Ask);
    assert!(h.svc.read(&claude.id, None).await.unwrap().events.is_empty());

    let agent = StartThreadRequest { origin: Some(TurnOrigin::Agent), ..request("pi") };
    assert_eq!(h.svc.start(agent).await.unwrap_err().code, ChatErrorCode::Refused);
    assert_eq!(h.svc.list(&ThreadFilter::default()).len(), 2);
}

#[tokio::test(start_paused = true)]
async fn claude_says_that_it_cannot_ask_while_the_mcp_server_is_down() {
    let grant = |url: &'static str| move |_: &ThreadId| McpGrant { url: url.into(), token: "tok".into(), servers: Vec::new() };
    let cases = [
        ("claude", PermissionLevel::Ask, "", true),
        ("claude", PermissionLevel::Auto, "", true),
        ("claude", PermissionLevel::Full, "", false),
        ("claude", PermissionLevel::Ask, "http://127.0.0.1:1/mcp", false),
        // Codex asks on its own connection.
        ("codex", PermissionLevel::Ask, "", false),
    ];
    for (provider, level, url, warned) in cases {
        let h = harness_deps(FakeDeps::default().with_mcp(grant(url)), AdapterCaps::all());
        let request = StartThreadRequest {
            project_id: "p1".into(),
            provider: Some(pid(provider)),
            permission: Some(level),
            initial_message: Some(input("go")),
            ..Default::default()
        };
        let t = h.svc.start(request).await.unwrap();
        h.settle().await;
        let keys: Vec<String> = notice_keys(&h.events(&t.id)).into_iter().map(|(key, _)| key).collect();
        let expected: &[&str] = if warned { &[notices::CANNOT_ASK] } else { &[] };
        assert_eq!(keys, expected, "{provider} {level:?} {url}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_failure_nobody_saw_is_kept_until_a_window_shows_the_thread_or_the_next_turn_starts() {
    let h = harness(AdapterCaps::all());
    let fails = async |t: &ThreadId| {
        h.factory.push_turn(vec![ScriptStep::Crash]);
        h.svc.send(t, input("x"), SendMode::Queue).await.unwrap();
        h.settle().await;
        h.thread(t).unseen_failure
    };
    // The harness shows a thread that it starts.
    h.svc.set_focus("main", true);
    let t = h.started_thread().await.id;
    assert_eq!(fails(&t).await, None, "the user sees it");
    h.svc.set_visible("main", None);
    assert_eq!(fails(&t).await, Some(FailKind::ProcessExited));
    h.svc.set_visible("main", Some(t.clone()));
    assert_eq!(h.thread(&t).unseen_failure, None);
    let t = h.started_thread().await.id;
    h.svc.set_visible("main", None);
    assert_eq!(fails(&t).await, Some(FailKind::ProcessExited));
    h.svc.send(&t, input("again"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert_eq!(h.thread(&t).unseen_failure, None);
}
