//! Thread actor and service rules (AG-1.8) against the scripted adapter of `testing`.
use std::time::Duration;

use futures::FutureExt;

use crate::adapter::{
    AdapterCaps, ApprovalDecision, Attachment, AttachmentKind, ChatError, ChatErrorCode, PermissionLevel, SendMode,
};
use crate::event::{
    ApprovalRequest, ChatItem, ChatMedia, ItemBody, MediaOrigin, QueuedMessage, ThreadEvent, TurnOrigin, TurnStatus,
};
use crate::ids::ThreadId;
use crate::service::ChatService;
use crate::store::queue::SavedQueue;
use crate::testing::{
    FakeDeps, Harness, ScriptStep, agent_message_local, command_completed_local, command_request, harness, harness_deps, input,
    pid, text_delta_local, user_server,
};
use crate::thread::{AgentLaunchSpec, ChatThread, ModelChoice, StartThreadRequest, ThreadFilter, ThreadStatus};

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
    let turn = ["starting", "sessionReady", "turnStarted", "userMessage", "starting", "textDelta", "itemCompleted", "turnEnded"];
    assert_eq!(types, turn);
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

/// The queue the window knows.
fn shown_queue(h: &Harness, t: &ThreadId) -> Vec<QueuedMessage> {
    let queue = |e| if let ThreadEvent::QueueChanged { items } = e { Some(items) } else { None };
    h.events(t).into_iter().rev().find_map(queue).unwrap_or_default()
}

/// A thread at work on the first of `texts`, with the others in its queue.
async fn queued_thread(h: &Harness, texts: &[&str]) -> ThreadId {
    h.factory.push_turn(vec![ScriptStep::Hold]);
    let t = h.started_thread().await.id;
    for text in texts {
        h.svc.send(&t, input(text), SendMode::Queue).await.unwrap();
    }
    h.settle().await;
    t
}

#[tokio::test(start_paused = true)]
async fn a_change_of_the_queue_does_not_bring_back_what_went_out_meanwhile() {
    let h = harness(AdapterCaps::all());
    let t = queued_thread(&h, &["one", "two", "three", "four"]).await;
    let mut known = shown_queue(&h, &t);
    h.factory.push_turn(vec![ScriptStep::Hold]);
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    // The user moved "three" behind "four" before the window heard that "two" went out.
    known.swap(1, 2);
    h.svc.set_queue(&t, known).await.unwrap();
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    assert_eq!(h.calls(), ["start", "send:queue:one", "send:queue:two", "send:queue:four", "send:queue:three"]);
}

#[tokio::test(start_paused = true)]
async fn a_thread_keeps_the_effort_the_user_chose_and_drops_what_cannot_be_one() {
    let h = harness(AdapterCaps::all());
    let start = |effort: &str| StartThreadRequest {
        project_id: "p1".into(),
        provider: Some(pid("claude")),
        effort: Some(effort.into()),
        ..Default::default()
    };
    let id = h.svc.start(start("high")).await.unwrap().id;
    let chosen = || h.svc.thread(&id).map(|t| (t.model, t.effort)).unwrap();
    assert_eq!(chosen(), (None, Some("high".into())));
    assert_eq!(h.svc.start(start("--dangerous")).await.unwrap().effort, None);
    let choice = |effort: &str| ModelChoice { model: Some("opus".into()), effort: Some(effort.into()) };
    h.svc.set_model(&id, choice("low")).await.unwrap();
    assert_eq!(chosen(), (Some("opus".into()), Some("low".into())));
    h.svc.set_model(&id, choice("a b")).await.unwrap();
    assert_eq!(chosen(), (Some("opus".into()), None));
}

#[tokio::test(start_paused = true)]
async fn a_change_of_the_queue_keeps_a_message_that_came_back_from_a_failed_start() {
    let h = harness(AdapterCaps::all());
    let t = queued_thread(&h, &["one", "two", "three"]).await;
    let known = shown_queue(&h, &t);
    // The next message needs a new process, and there is no program for it.
    h.factory.set_model_result(false);
    h.svc.set_model(&t, ModelChoice::model(Some("opus".into()))).await.unwrap();
    h.deps.set_binary(None);
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    assert_eq!(h.calls(), ["start", "send:queue:one", "set_model:opus", "stop"]);
    h.svc.set_queue(&t, known.clone()).await.unwrap();
    h.settle().await;
    let ids = |queue: &[QueuedMessage]| queue.iter().map(|m| m.id.clone()).collect::<Vec<_>>();
    assert_eq!(ids(&shown_queue(&h, &t)), ids(&known));
    h.deps.set_binary(Some("fake-provider"));
    h.svc.send(&t, input("four"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert_eq!(h.calls()[5..], ["send:queue:two", "send:queue:three", "send:queue:four"]);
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

/// The messages of the user that the thread shows.
fn shown_messages(h: &Harness, thread: &ThreadId) -> Vec<String> {
    let text = |e: ThreadEvent| match e {
        ThreadEvent::UserMessage { text, .. } => Some(text),
        _ => None,
    };
    h.events(thread).into_iter().filter_map(text).collect()
}

#[tokio::test(start_paused = true)]
async fn a_steered_message_a_dead_process_did_not_take_waits_and_goes_out_with_the_next() {
    // Before the thread hears that the process ended, and after.
    for wait in [Duration::ZERO, Duration::from_secs(1)] {
        let h = harness(AdapterCaps::all());
        h.factory.push_turn(vec![ScriptStep::Hold]);
        let t = h.started_thread().await.id;
        h.svc.set_visible("main", Some(t.clone()));
        h.svc.send(&t, input("one"), SendMode::Queue).await.unwrap();
        h.factory.die_on_steer();
        h.svc.send(&t, input("also this"), SendMode::Steer).await.unwrap();
        h.settle_for(wait).await;
        if !wait.is_zero() {
            let waits: Vec<String> = shown_queue(&h, &t).into_iter().map(|m| m.text).collect();
            assert_eq!((shown_messages(&h, &t), waits), (vec!["one".to_string()], vec!["also this".to_string()]));
        }
        h.svc.send(&t, input("two"), SendMode::Queue).await.unwrap();
        h.settle().await;
        assert!(h.calls().ends_with(&["send:queue:also this".to_string(), "send:queue:two".to_string()]), "{:?}", h.calls());
        assert_eq!(shown_messages(&h, &t), ["one", "also this", "two"]);
    }
}

#[tokio::test(start_paused = true)]
async fn send_now_steers_a_message_of_the_user_and_lets_one_of_an_automation_keep_its_turn() {
    let h = harness(AdapterCaps::all());
    h.factory.push_turn(vec![ScriptStep::Hold]);
    let t = h.started_thread().await.id;
    h.svc.set_visible("main", Some(t.clone()));
    h.svc.send(&t, input("one"), SendMode::Queue).await.unwrap();
    for text in ["two", "three"] {
        h.svc.send(&t, input(text), SendMode::Queue).await.unwrap();
    }
    h.svc.send_as(&t, input("notice"), SendMode::Queue, TurnOrigin::Conductor).await.unwrap();
    h.settle().await;
    let queue = shown_queue(&h, &t);
    let id = |text: &str| queue.iter().find(|m| m.text == text).unwrap().id.clone();
    h.svc.send_queued(&t, id("three")).await.unwrap();
    h.svc.send_queued(&t, id("notice")).await.unwrap();
    // Twice: it is gone already.
    h.svc.send_queued(&t, id("three")).await.unwrap();
    h.settle().await;
    let texts: Vec<String> = shown_queue(&h, &t).into_iter().map(|m| m.text).collect();
    assert_eq!(texts, ["notice", "two"]);
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    assert_eq!(h.calls()[1..], ["send:queue:one", "send:steer:three", "send:queue:notice", "send:queue:two"]);
    let origin = |e: ThreadEvent| match e {
        ThreadEvent::TurnStarted { origin, .. } => Some(origin),
        _ => None,
    };
    let origins: Vec<_> = h.events(&t).into_iter().filter_map(origin).collect();
    assert_eq!(origins, [TurnOrigin::User, TurnOrigin::Conductor, TurnOrigin::Queue]);
}

#[tokio::test(start_paused = true)]
async fn send_now_in_a_thread_at_rest_starts_with_the_message_or_leaves_it_in_the_queue() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await.id;
    h.svc.set_visible("main", Some(t.clone()));
    let message = |id: &str| QueuedMessage {
        id: id.into(),
        text: id.into(),
        attachments: vec![],
        created_at: 0,
        unseen: vec![],
        parked: false,
    };
    h.deps.set_binary(None);
    h.svc.set_queue(&t, vec![message("a"), message("b")]).await.unwrap();
    h.settle().await;
    assert_eq!(h.svc.send_queued(&t, "b".into()).await.unwrap_err().code, ChatErrorCode::NotInstalled);
    h.settle().await;
    assert_eq!(shown_queue(&h, &t).len(), 2);
    h.deps.set_binary(Some("fake-provider"));
    h.svc.send_queued(&t, "b".into()).await.unwrap();
    h.settle().await;
    assert_eq!(h.calls(), ["start", "send:queue:b", "send:queue:a"]);
}

/// The next run of unimux on the same data, after a quit or a crash.
pub(crate) async fn next_run(h: Harness, crash: bool) -> Harness {
    if crash {
        // The index of the threads is written with a short delay.
        h.settle_for(Duration::from_secs(1)).await;
    } else {
        h.svc.shutdown(Duration::from_secs(2)).await;
    }
    let svc = ChatService::with_factory(h.deps.clone(), h.dir.path().to_path_buf(), h.factory.clone());
    let rec = std::sync::Arc::new(crate::testing::Rec::default());
    svc.attach_window("main", rec.clone());
    Harness { svc, rec, ..h }
}

/// The queue on the newest page of the thread.
async fn read_queue(h: &Harness, t: &ThreadId) -> Vec<QueuedMessage> {
    let page = h.svc.read(t, None).await.unwrap();
    let queue =
        |e: crate::thread::PersistedEvent| if let ThreadEvent::QueueChanged { items } = e.event { Some(items) } else { None };
    page.events.into_iter().rev().find_map(queue).unwrap_or_default()
}

fn texts(queue: &[QueuedMessage]) -> Vec<&str> {
    queue.iter().map(|m| m.text.as_str()).collect()
}

#[tokio::test(start_paused = true)]
async fn the_queue_waits_for_the_user_in_the_next_run() {
    for crash in [false, true] {
        let h = harness(AdapterCaps::all());
        let t = queued_thread(&h, &["one", "two", "three"]).await;
        h.svc.send_as(&t, input("woke up"), SendMode::Queue, TurnOrigin::Wait).await.unwrap();
        h.svc.send_as(&t, input("step"), SendMode::Queue, TurnOrigin::Workflow).await.unwrap();
        let h = next_run(h, crash).await;
        assert!(h.svc.has_queued(&t).await, "nothing asked for the thread yet");
        let before = h.calls().len();
        let mut queue = read_queue(&h, &t).await;
        assert_eq!(texts(&queue), ["two", "three", "woke up"], "the workflow sends its step again itself");
        // Neither a change of the queue nor a message of an automation sends them.
        queue.remove(0);
        h.svc.set_queue(&t, queue.clone()).await.unwrap();
        h.settle_for(Duration::from_secs(60)).await;
        assert_eq!(h.calls().len(), before);
        h.svc.send_as(&t, input("later"), SendMode::Queue, TurnOrigin::Wait).await.unwrap();
        h.settle().await;
        assert_eq!(h.calls()[before + 1..], ["send:queue:later"]);
        assert_eq!(texts(&read_queue(&h, &t).await), ["three", "woke up"]);

        h.svc.send_queued(&t, queue[0].id.clone()).await.unwrap();
        h.settle().await;
        assert_eq!(h.calls()[before + 2..], ["send:queue:three", "send:queue:woke up"]);
        let origin = |e: ThreadEvent| if let ThreadEvent::TurnStarted { origin, .. } = e { Some(origin) } else { None };
        let origins: Vec<_> = h.events(&t).into_iter().filter_map(origin).collect();
        assert_eq!(origins, [TurnOrigin::Wait, TurnOrigin::Queue, TurnOrigin::Wait]);
        let h = next_run(h, crash).await;
        assert!(!h.svc.has_queued(&t).await);
        assert_eq!(read_queue(&h, &t).await, []);
    }
}

#[tokio::test(start_paused = true)]
async fn a_message_whose_session_still_starts_waits_in_the_next_run() {
    for crash in [false, true] {
        let h = harness(AdapterCaps::all());
        h.factory.delay_start(Duration::from_secs(60));
        let t = h.started_thread().await.id;
        for text in ["first", "second"] {
            h.svc.send(&t, input(text), SendMode::Queue).await.unwrap();
        }
        h.settle().await;
        let quit = tokio::time::Instant::now();
        let h = next_run(h, crash).await;
        assert!(quit.elapsed() < Duration::from_millis(2_500), "the quit ends the start");
        assert_eq!(texts(&read_queue(&h, &t).await), ["first", "second"]);
        let page = h.svc.read(&t, None).await.unwrap();
        assert!(!page.events.iter().any(|e| e.event.type_name() == "notice"), "nothing went wrong");
        let before = h.calls().len();
        h.factory.delay_start(Duration::ZERO);
        h.svc.send(&t, input("third"), SendMode::Queue).await.unwrap();
        h.settle().await;
        assert_eq!(h.calls()[before..], ["start", "send:queue:first", "send:queue:second", "send:queue:third"]);
    }
}

#[tokio::test(start_paused = true)]
async fn the_first_message_of_a_new_thread_outlives_a_quit_during_the_search_for_the_program() {
    let h = harness(AdapterCaps::all());
    h.deps.set_searching(true);
    let request = StartThreadRequest {
        project_id: "p1".into(),
        provider: Some(pid("claude")),
        initial_message: Some(input("first")),
        ..Default::default()
    };
    let svc = h.svc.clone();
    let (started, h) = tokio::join!(svc.start(request), async {
        tokio::time::sleep(Duration::from_secs(1)).await;
        next_run(h, false).await
    });
    let t = started.unwrap().id;
    assert_eq!(texts(&read_queue(&h, &t).await), ["first"]);
    h.deps.set_searching(false);
    h.svc.send(&t, input("second"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert_eq!(h.calls(), ["start", "send:queue:first", "send:queue:second"]);
}

/// The texts in the file of the queue.
fn saved_queue(h: &Harness, t: &ThreadId) -> Vec<String> {
    let saved = SavedQueue::load(&h.svc.shared.dirs, t).unwrap_or_default();
    saved.items.into_iter().map(|m| m.message.text).collect()
}

#[tokio::test(start_paused = true)]
async fn a_message_the_adapter_only_holds_waits_in_the_next_run() {
    for crash in [false, true] {
        let h = harness(AdapterCaps::all());
        h.factory.defer_steers();
        let t = queued_thread(&h, &["one", "two", "three"]).await;
        let id = shown_queue(&h, &t).iter().find(|m| m.text == "two").unwrap().id.clone();
        h.svc.send_queued(&t, id).await.unwrap();
        h.svc.send(&t, input("also this"), SendMode::Steer).await.unwrap();
        h.settle().await;
        assert_eq!(shown_messages(&h, &t), ["one", "two", "also this"]);
        assert_eq!(saved_queue(&h, &t), ["two", "also this", "three"]);
        let h = next_run(h, crash).await;
        assert_eq!(texts(&read_queue(&h, &t).await), ["two", "also this", "three"]);
    }
}

#[tokio::test(start_paused = true)]
async fn a_message_stays_in_the_file_of_the_queue_until_the_log_has_it() {
    let h = harness(AdapterCaps::all());
    let t = queued_thread(&h, &["one", "two", "three"]).await;
    h.factory.push_turn(vec![ScriptStep::Hold]);
    // A folder in the place of the log: every write fails.
    let (log, aside) = (h.svc.shared.dirs.log(&t), h.dir.path().join("aside.jsonl"));
    std::fs::rename(&log, &aside).unwrap();
    std::fs::create_dir(&log).unwrap();
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    let three = shown_queue(&h, &t)[0].id.clone();
    h.svc.send_queued(&t, three).await.unwrap();
    h.settle().await;
    assert_eq!(h.calls()[1..], ["send:queue:one", "send:queue:two", "send:steer:three"]);
    assert_eq!(saved_queue(&h, &t), ["two", "three"]);
    std::fs::remove_dir(&log).unwrap();
    std::fs::rename(&aside, &log).unwrap();
    h.settle_for(Duration::from_secs(6)).await;
    assert!(!h.svc.shared.dirs.queue(&t).exists(), "the log has them now");
}

#[tokio::test(start_paused = true)]
async fn an_actor_ends_only_once_the_file_of_its_empty_queue_is_gone() {
    let h = harness(AdapterCaps::all());
    let t = queued_thread(&h, &["one", "two"]).await;
    // A folder in the place of the file: it cannot be removed.
    let (file, aside) = (h.svc.shared.dirs.queue(&t), h.dir.path().join("aside.json"));
    std::fs::rename(&file, &aside).unwrap();
    std::fs::create_dir(&file).unwrap();
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    h.svc.close(&t).await.unwrap();
    h.settle().await;
    assert_eq!(h.calls()[1..], ["send:queue:one", "send:queue:two", "stop"]);
    // What another program held is free again, with the message that went out.
    std::fs::remove_dir(&file).unwrap();
    std::fs::rename(&aside, &file).unwrap();
    h.settle_for(Duration::from_secs(6)).await;
    assert!(!file.exists() && h.svc.shared.actors.lock().is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_refused_start_in_the_next_run_is_not_tried_again() {
    let h = harness(AdapterCaps::all());
    let t = queued_thread(&h, &["one", "two", "three"]).await;
    let h = next_run(h, false).await;
    let queue = read_queue(&h, &t).await;
    let before = h.calls().len();
    h.deps.set_binary(None);
    let notices = || h.events(&t).iter().filter(|e| e.type_name() == "notice").count();
    assert_eq!(h.svc.send_queued(&t, queue[0].id.clone()).await.unwrap_err().code, ChatErrorCode::NotInstalled);
    h.settle().await;
    assert_eq!(notices(), 1);
    assert_eq!(h.svc.send(&t, input("four"), SendMode::Queue).await.unwrap_err().code, ChatErrorCode::NotInstalled);
    h.settle().await;
    assert_eq!(notices(), 2);
    // The queue still waits for the user.
    h.deps.set_binary(Some("fake-provider"));
    h.svc.send_as(&t, input("later"), SendMode::Queue, TurnOrigin::Wait).await.unwrap();
    h.settle().await;
    assert_eq!(h.calls()[before + 1..], ["send:queue:later"]);
    assert_eq!(texts(&read_queue(&h, &t).await), ["two", "three"]);
}

#[tokio::test(start_paused = true)]
async fn nothing_goes_out_while_unimux_quits() {
    let h = harness(AdapterCaps::all());
    let t = queued_thread(&h, &["one", "two"]).await;
    h.factory.release_hold(TurnStatus::Completed);
    let h = next_run(h, false).await;
    assert_eq!(h.calls(), ["start", "send:queue:one", "stop"]);
    assert_eq!(texts(&read_queue(&h, &t).await), ["two"]);
}

#[tokio::test(start_paused = true)]
async fn a_message_the_service_does_not_have_leaves_the_window() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await.id;
    h.svc.send_queued(&t, "gone".into()).await.unwrap();
    h.settle().await;
    assert_eq!(h.events(&t), [ThreadEvent::QueueChanged { items: vec![] }]);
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
    h.svc.set_model(&t.id, ModelChoice::model(Some("opus".into()))).await.unwrap();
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
async fn a_model_picked_again_before_the_next_turn_needs_no_change() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await.id;
    h.svc.set_model(&t, ModelChoice::model(Some("opus".into()))).await.unwrap();
    h.svc.send(&t, input("one"), SendMode::Queue).await.unwrap();
    h.settle().await;
    for model in ["sonnet", "opus"] {
        h.svc.set_model(&t, ModelChoice::model(Some(model.into()))).await.unwrap();
    }
    h.svc.send(&t, input("two"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert_eq!(h.calls(), ["start", "send:queue:one", "send:queue:two"]);
}

#[tokio::test(start_paused = true)]
async fn the_end_of_a_session_waits_for_a_log_that_cannot_be_written() {
    let h = harness(AdapterCaps::all());
    let t = h.thread_after_one_turn("s1").await.id;
    // A folder in the place of the log: every write fails.
    let (log, aside) = (h.svc.shared.dirs.log(&t), h.dir.path().join("aside.jsonl"));
    std::fs::rename(&log, &aside).unwrap();
    std::fs::create_dir(&log).unwrap();
    h.svc.rename(&t, "kept".into()).await.unwrap();
    h.svc.close(&t).await.unwrap();
    h.settle_for(Duration::from_secs(20)).await;
    std::fs::remove_dir(&log).unwrap();
    std::fs::rename(&aside, &log).unwrap();
    h.settle_for(Duration::from_secs(6)).await;
    assert!(h.svc.shared.actors.lock().is_empty(), "written: the actor is done");
    let page = h.svc.read(&t, None).await.unwrap();
    let types: Vec<_> = page.events.iter().map(|e| e.event.type_name()).collect();
    assert_eq!(types[types.len() - 3..], ["turnEnded", "titleChanged", "sessionEnded"]);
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
    h.svc.respond(&request, ApprovalDecision { option_id: "allow".into(), ..Default::default() }).await.unwrap();
    h.settle().await;
    assert!(h.calls().contains(&"respond:allow".to_string()));
    let page = h.svc.read(&t.id, None).await.unwrap();
    assert!(page.events.iter().all(|e| !e.event.is_delta()));
    assert!(page.events.iter().any(|e| e.event.type_name() == "approvalDone"));
}

/// A thread of `provider` whose command waits for the user until the time is over, and that is idle since.
async fn expired_thread(h: &Harness, provider: &str) -> ThreadId {
    h.factory.push_turn(vec![ScriptStep::Approval(command_request()), ScriptStep::EndTurn(TurnStatus::Completed)]);
    let request = StartThreadRequest { project_id: "p1".into(), provider: Some(pid(provider)), ..Default::default() };
    let t = h.svc.start(request).await.unwrap().id;
    h.svc.send(&t, input("wait"), SendMode::Queue).await.unwrap();
    h.settle().await;
    h.settle_for(Duration::from_secs(60 * 60)).await;
    t
}

#[tokio::test(start_paused = true)]
async fn the_next_message_says_that_nobody_answered_where_the_refusal_could_not() {
    for (provider, is_told_late) in [("codex", true), ("gemini", true), ("claude", false)] {
        // The session may have stopped while the user was away, and unimux too.
        for stops in [false, true] {
            let h = harness(AdapterCaps::all());
            let t = expired_thread(&h, provider).await;
            if stops {
                h.svc.close(&t).await.unwrap();
                h.settle().await;
            }
            for text in ["go on", "and more"] {
                h.factory.push_turn(vec![ScriptStep::EndTurn(TurnStatus::Completed)]);
                h.svc.send(&t, input(text), SendMode::Queue).await.unwrap();
                h.settle().await;
            }
            let sent: Vec<String> = h.calls().into_iter().filter(|c| c.starts_with("send:queue:")).collect();
            let [_, first, second] = &sent[..] else { panic!("{sent:?}") };
            assert_eq!(first.contains("nobody answered in time"), is_told_late, "{provider} {stops}: {first}");
            assert!(first.ends_with("go on"), "{first}");
            assert_eq!(second, "send:queue:and more");
            // The user reads what the user wrote.
            assert!(h.events(&t).iter().any(|e| matches!(e, ThreadEvent::UserMessage { text, .. } if text == "go on")));
        }
    }
}

/// An agent finds its commands at the start of a prompt, so the word about the request waits for the next message.
#[tokio::test(start_paused = true)]
async fn a_command_goes_out_alone_and_the_message_after_it_says_that_nobody_answered() {
    let h = harness(AdapterCaps::all());
    let t = expired_thread(&h, "gemini").await;
    for text in ["/memory show", "go on", "and more"] {
        h.factory.push_turn(vec![ScriptStep::EndTurn(TurnStatus::Completed)]);
        h.svc.send(&t, input(text), SendMode::Queue).await.unwrap();
        h.settle().await;
    }
    let sent: Vec<String> = h.calls().into_iter().filter(|c| c.starts_with("send:queue:")).collect();
    let [_, command, next, last] = &sent[..] else { panic!("{sent:?}") };
    assert_eq!(command, "send:queue:/memory show");
    assert!(next.contains("nobody answered in time") && next.ends_with("go on"), "{next}");
    assert_eq!(last, "send:queue:and more");
}

/// The agent asked again in the same turn and the user was back: the command ran, so nobody says that it was declined.
#[tokio::test(start_paused = true)]
async fn a_request_the_user_answered_the_second_time_did_not_run_out() {
    for (answer, stops) in [("allow", false), ("allow", true), ("deny", false)] {
        let h = harness(AdapterCaps::all());
        let other = ApprovalRequest { summary: "run rm".into(), ..command_request() };
        let mut steps: Vec<_> = [command_request(), other, command_request()].map(ScriptStep::Approval).into();
        steps.push(ScriptStep::EndTurn(TurnStatus::Completed));
        h.factory.push_turn(steps);
        let request = StartThreadRequest { project_id: "p1".into(), provider: Some(pid("codex")), ..Default::default() };
        let t = h.svc.start(request).await.unwrap().id;
        h.svc.send(&t, input("wait"), SendMode::Queue).await.unwrap();
        h.settle().await;
        // The first two run out one after the other.
        let minute = Duration::from_secs(60);
        let expired = || h.events(&t).iter().filter(|e| e.type_name() == "approvalDone").count();
        for _ in 0..200 {
            if expired() == 2 {
                break;
            }
            h.settle_for(minute).await;
        }
        assert_eq!(expired(), 2);
        h.svc.respond(&h.pending_request(&t), ApprovalDecision { option_id: answer.into(), ..Default::default() }).await.unwrap();
        h.settle().await;
        if stops {
            h.svc.close(&t).await.unwrap();
            h.settle().await;
        }
        h.factory.push_turn(vec![ScriptStep::EndTurn(TurnStatus::Completed)]);
        h.svc.send(&t, input("go on"), SendMode::Queue).await.unwrap();
        h.settle().await;
        let sent = h.calls().into_iter().rfind(|c| c.starts_with("send:queue:")).unwrap();
        assert!(sent.contains(": run rm]") && !sent.contains("run ls"), "{answer} {stops}: {sent}");
    }
}

/// The user is in a turn the user began or wrote into, whoever started the thread.
#[tokio::test(start_paused = true)]
async fn the_turn_of_an_automation_is_the_users_once_the_user_writes_into_it() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await.id;
    assert!(!h.svc.is_user_turn(&t).await, "no turn runs");
    for (origin, is_user) in [
        (TurnOrigin::User, true),
        (TurnOrigin::Queue, true),
        (TurnOrigin::Routine, false),
        (TurnOrigin::Workflow, false),
        (TurnOrigin::Wait, false),
    ] {
        h.factory.push_turn(vec![ScriptStep::Hold]);
        h.svc.send_as(&t, input("go"), SendMode::Queue, origin).await.unwrap();
        h.settle().await;
        assert_eq!(h.svc.is_user_turn(&t).await, is_user, "{origin:?}");
        h.svc.send_as(&t, input("a step"), SendMode::Steer, TurnOrigin::Workflow).await.unwrap();
        h.settle().await;
        assert_eq!(h.svc.is_user_turn(&t).await, is_user, "{origin:?}");
        h.svc.send(&t, input("and show me"), SendMode::Steer).await.unwrap();
        h.settle().await;
        assert!(h.svc.is_user_turn(&t).await, "{origin:?}");
        h.factory.release_hold(TurnStatus::Completed);
        h.settle().await;
    }
}

#[tokio::test(start_paused = true)]
async fn unknown_threads_and_sessions_held_by_a_cell_are_refused() {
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
    assert!(!svc.thread(&crate::ids::ThreadId("old".into())).unwrap().archived, "no window has told its drafts");
    svc.draft_threads("main", Vec::new());
    assert_eq!((mcp("fresh").exists(), mcp("old").exists(), mcp("gone").exists()), (true, false, false));
    let all = svc.list(&ThreadFilter { include_archived: true, ..Default::default() });
    let seen: Vec<_> = all.iter().map(|t| (t.id.0.as_str(), t.archived, t.updated_at)).collect();
    // The archive keeps the time of the last use.
    assert_eq!(seen, [("fresh", false, now - 86_400_000), ("old", true, now - 20 * 86_400_000)]);
}

/// What waits in the queue of a thread and the conversation a branch starts with exist nowhere else.
#[tokio::test(start_paused = true)]
async fn a_damaged_index_costs_no_thread_its_queue_or_branch_file() {
    use crate::store::{ChatDirs, ThreadIndex, test_support::thread};

    let dir = tempfile::tempdir().unwrap();
    let dirs = ChatDirs::in_data_dir(dir.path());
    let start = || {
        let deps = std::sync::Arc::new(FakeDeps::default());
        let factory = crate::testing::ScriptedFactory::new(AdapterCaps::all());
        let svc = crate::service::ChatService::with_factory(deps, dir.path().to_path_buf(), factory);
        svc.startup_sweep();
        svc
    };
    let id = crate::ids::ThreadId("lost".into());
    let files = [dirs.queue(&id), dirs.branch(&id)];
    let write = || {
        for file in &files {
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, b"{}").unwrap();
        }
    };
    let good = serde_json::to_value(thread("left")).unwrap();
    let partial = serde_json::json!({ "version": 1, "threads": [good, { "id": "lost" }] }).to_string();
    for (damaged, left) in [("\0\0\0".to_string(), 0), (partial, 1)] {
        write();
        std::fs::write(dirs.threads_json(), &damaged).unwrap();
        let svc = start();
        assert!(!svc.index_is_sound());
        let damage = svc.index_damage().unwrap().clone();
        let all = svc.list(&ThreadFilter { include_archived: true, ..Default::default() });
        assert_eq!((all.len(), damage.partial), (left, left > 0));
        assert_eq!(std::fs::read_to_string(&damage.kept).unwrap(), damaged);
        assert!(files.iter().all(|f| f.exists()), "{damaged}");

        // The next start reads a good index, which still does not know the thread.
        ThreadIndex::load(&dirs).flush().unwrap();
        let svc = start();
        assert!(svc.index_damage().is_none() && !svc.index_is_sound());
        assert!(files.iter().all(|f| f.exists()), "{damaged}");

        // Without the copy nothing can come back.
        std::fs::remove_file(&damage.kept).unwrap();
        assert!(start().index_is_sound());
        assert!(!files.iter().any(|f| f.exists()), "{damaged}");
        std::fs::remove_file(dirs.root.join("threads.json.bak")).unwrap();
    }
}

/// The pictures of a thread that was lost with the index stay, whatever is refused under its id.
#[tokio::test(start_paused = true)]
async fn with_a_damaged_index_a_lost_thread_keeps_its_pictures() {
    use crate::media::{MediaOwner, NewMedia};
    use crate::store::ChatDirs;

    let dir = tempfile::tempdir().unwrap();
    let dirs = ChatDirs::in_data_dir(dir.path());
    let start = || {
        let deps = std::sync::Arc::new(FakeDeps::default());
        let factory = crate::testing::ScriptedFactory::new(AdapterCaps::all());
        let svc = crate::service::ChatService::with_factory(deps, dir.path().to_path_buf(), factory);
        svc.startup_sweep();
        svc
    };
    let id = crate::ids::ThreadId::new();
    std::fs::create_dir_all(dirs.log(&id).parent().unwrap()).unwrap();
    std::fs::write(dirs.log(&id), "").unwrap();
    std::fs::write(dirs.threads_json(), "\0\0").unwrap();
    let svc = start();
    let new = NewMedia::new("a.txt", crate::event::MediaOrigin::User);
    let media = svc.media().add_bytes(&MediaOwner::from(&id), b"x", new).unwrap();
    // The next start reads a good index, which still does not know the thread.
    for svc in [svc, start()] {
        assert!(!svc.index_is_sound());
        let request = StartThreadRequest {
            project_id: "p1".into(),
            provider: Some(pid("claude")),
            thread_id: Some(id.clone()),
            initial_message: Some(input("go")),
            ..Default::default()
        };
        assert_eq!(svc.start(request).await.unwrap_err().code, ChatErrorCode::Refused);
        assert!(svc.media().get(&MediaOwner::from(&id), &media.id).is_some_and(|kept| kept.path.is_some()));
        assert!(dirs.log(&id).exists());
    }
}

/// The start itself does not wait for the pictures and files; they are cleared up soon after it, and every day.
#[tokio::test(start_paused = true)]
async fn the_pictures_of_nobody_go_after_the_start_and_every_day() {
    use crate::media::{MediaOwner, NewMedia};
    use crate::store::ChatDirs;

    let dir = tempfile::tempdir().unwrap();
    let factory = crate::testing::ScriptedFactory::new(AdapterCaps::all());
    let deps = std::sync::Arc::new(FakeDeps::default());
    let svc = crate::service::ChatService::with_factory(deps, dir.path().to_path_buf(), factory);
    let folder = |id: &crate::ids::ThreadId| ChatDirs::in_data_dir(dir.path()).media_dir().join(&id.0);
    let add_old = || {
        let id = crate::ids::ThreadId::new();
        let new = NewMedia::new("a.txt", crate::event::MediaOrigin::User);
        svc.media().add_bytes(&MediaOwner::from(&id), b"x", new).unwrap();
        crate::media::set_age(&folder(&id), 8);
        id
    };
    let first = add_old();
    svc.startup_sweep();
    tokio::time::sleep(Duration::from_secs(60)).await;
    assert!(folder(&first).exists());
    tokio::time::sleep(Duration::from_secs(120)).await;
    assert!(!folder(&first).exists());
    let next = add_old();
    tokio::time::sleep(Duration::from_secs(25 * 60 * 60)).await;
    assert!(!folder(&next).exists());
}

/// A thread that was lost with the index may work in the same worktree.
#[tokio::test(start_paused = true)]
async fn with_a_damaged_index_an_old_thread_is_archived_and_its_worktree_stays() {
    use crate::store::{ChatDirs, ThreadIndex, test_support::thread};

    for is_sound in [true, false] {
        let dir = tempfile::tempdir().unwrap();
        let dirs = ChatDirs::in_data_dir(dir.path());
        let deps = std::sync::Arc::new(FakeDeps::default().with_settings(|s| s.archive_after_days = 14));
        let index = ThreadIndex::load(&dirs);
        let worktree = crate::thread::WorktreeRef { path: "/work-wt-a".into(), branch: "a".into() };
        index.upsert(crate::thread::ChatThread { cwd: worktree.path.clone(), worktree: Some(worktree), ..thread("old") });
        // One of the threads: a main chat would stay open.
        index.set_mains_settled();
        index.flush().unwrap();
        if !is_sound {
            std::fs::write(dirs.root.join("threads.json.unreadable-1"), "x").unwrap();
        }
        let factory = crate::testing::ScriptedFactory::new(AdapterCaps::all());
        let svc = crate::service::ChatService::with_factory(deps, dir.path().to_path_buf(), factory);
        svc.startup_sweep();
        svc.draft_threads("main", Vec::new());
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        let old = svc.thread(&crate::ids::ThreadId("old".into())).unwrap();
        assert_eq!((old.archived, old.worktree.is_none()), (true, is_sound));
    }
}

/// By the user or by a routine: the thread says once why its worktree stays, and it goes when the copy of the damaged index is
/// gone.
#[tokio::test(start_paused = true)]
async fn a_worktree_that_waits_for_a_sound_index_goes_at_a_later_start() {
    use crate::store::{ChatDirs, ThreadIndex, test_support::thread};

    let dir = tempfile::tempdir().unwrap();
    let dirs = ChatDirs::in_data_dir(dir.path());
    let id = crate::ids::ThreadId("t".into());
    let deps = std::sync::Arc::new(FakeDeps::default());
    let worktree = crate::thread::WorktreeRef { path: "/work-wt-a".into(), branch: "a".into() };
    let index = ThreadIndex::load(&dirs);
    index.upsert(crate::thread::ChatThread { cwd: worktree.path.clone(), worktree: Some(worktree), ..thread("t") });
    index.flush().unwrap();
    let copy = dirs.root.join("threads.json.unreadable-1");
    std::fs::write(&copy, "x").unwrap();
    let start = async || {
        let factory = crate::testing::ScriptedFactory::new(AdapterCaps::all());
        let svc = crate::service::ChatService::with_factory(deps.clone(), dir.path().to_path_buf(), factory);
        svc.startup_sweep();
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        svc
    };
    let svc = start().await;
    for _ in 0..2 {
        svc.archive(&id, true).await.unwrap();
    }
    tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    let events = svc.read(&id, None).await.unwrap().events;
    let is_told = |e: &&crate::thread::PersistedEvent| matches!(&e.event, ThreadEvent::Notice { key, .. } if key == crate::notices::WORKTREE_LATER);
    assert_eq!(events.iter().filter(is_told).count(), 1);
    svc.shutdown(Duration::from_secs(1)).await;
    let svc = start().await;
    assert!(svc.thread(&id).unwrap().worktree.is_some() && deps.removals.lock().is_empty());
    svc.shutdown(Duration::from_secs(1)).await;

    std::fs::remove_file(&copy).unwrap();
    let svc = start().await;
    let kept = svc.thread(&id).unwrap();
    assert_eq!((kept.worktree, kept.worktree_waits, deps.removals.lock().len()), (None, false, 1));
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

fn notice_keys(h: &crate::testing::Harness, id: &crate::ids::ThreadId) -> Vec<String> {
    let notices = h.events(id).into_iter().filter_map(|e| match e {
        ThreadEvent::Notice { key, .. } => Some(key),
        _ => None,
    });
    notices.collect()
}

#[tokio::test(start_paused = true)]
async fn archiving_removes_the_worktree_once_no_open_thread_works_in_it() {
    use crate::service::ChatDeps;

    let h = harness(AdapterCaps::all());
    let request = |worktree| StartThreadRequest {
        project_id: "p1".into(),
        provider: Some(pid("claude")),
        worktree,
        initial_message: Some(input("go")),
        ..Default::default()
    };
    let plain = h.svc.start(request(false)).await.unwrap();
    let t = h.svc.start(request(true)).await.unwrap();
    let worktree = t.worktree.clone().unwrap();
    assert_eq!(t.cwd, worktree.path);
    h.settle().await;
    let branch = h.svc.branch(&t.id, None).await.unwrap();
    assert_eq!(branch.worktree, t.worktree);

    h.svc.archive(&plain.id, true).await.unwrap();
    h.svc.archive(&t.id, true).await.unwrap();
    assert!(h.deps.removals.lock().is_empty(), "the branch still works there");
    h.svc.archive(&branch.id, true).await.unwrap();
    assert_eq!(*h.deps.removals.lock(), [worktree.path]);
    let root = h.deps.project_root("p1").unwrap().to_string_lossy().into_owned();
    for id in [&t.id, &branch.id] {
        assert_eq!((h.thread(id).worktree, h.thread(id).cwd), (None, root.clone()));
    }
}

/// Else a session could start in the folder git is deleting.
#[tokio::test(start_paused = true)]
async fn a_thread_is_not_brought_back_while_its_worktree_goes() {
    let h = harness(AdapterCaps::all());
    let request =
        StartThreadRequest { project_id: "p1".into(), provider: Some(pid("claude")), worktree: true, ..Default::default() };
    let t = h.svc.start(request).await.unwrap();
    h.deps.delay_removal(Duration::from_secs(5));
    let (svc, id) = (h.svc.clone(), t.id.clone());
    let archiving = tokio::spawn(async move { svc.archive(&id, true).await });
    h.settle_for(Duration::from_secs(1)).await;
    assert_eq!(h.svc.archive(&t.id, false).await.unwrap_err().code, ChatErrorCode::Busy);
    assert!(h.thread(&t.id).archived);
    archiving.await.unwrap().unwrap();
    h.svc.archive(&t.id, false).await.unwrap();
    assert_eq!((h.thread(&t.id).archived, h.thread(&t.id).worktree), (false, None));
}

#[tokio::test(start_paused = true)]
async fn a_thread_brought_back_into_a_worktree_gets_a_new_one_only_when_it_has_none() {
    let h = harness(AdapterCaps::all());
    let request =
        StartThreadRequest { project_id: "p1".into(), provider: Some(pid("claude")), worktree: true, ..Default::default() };
    let t = h.svc.start(request).await.unwrap();
    h.svc.archive(&t.id, true).await.unwrap();
    assert_eq!(h.thread(&t.id).worktree, None);
    h.svc.bring_back_in_worktree(&t.id).await.unwrap();
    let back = h.thread(&t.id);
    assert_eq!((back.archived, &back.worktree, &back.cwd), (false, &t.worktree, &t.cwd));
    let removals = h.deps.removals.lock().len();
    // An open thread stays as it is, and nothing is made for it.
    h.svc.bring_back_in_worktree(&t.id).await.unwrap();
    assert_eq!((h.thread(&t.id).worktree, h.deps.removals.lock().len()), (t.worktree, removals));
}

/// Git may take long: quitting, an update and the removal of the project ask what works.
#[tokio::test(start_paused = true)]
async fn a_thread_that_waits_for_its_new_worktree_counts_as_starting() {
    for removed in [false, true] {
        let h = harness(AdapterCaps::all());
        let request = StartThreadRequest {
            project_id: "p1".into(),
            provider: Some(pid("claude")),
            title: Some("Back".into()),
            worktree: true,
            ..Default::default()
        };
        let t = h.svc.start(request).await.unwrap();
        h.svc.archive(&t.id, true).await.unwrap();
        let before = h.deps.removals.lock().len();
        h.deps.delay_creation(Duration::from_secs(5));
        let (back, ()) = tokio::join!(h.svc.bring_back_in_worktree(&t.id), async {
            h.settle_for(Duration::from_secs(1)).await;
            let known: Vec<_> = h.svc.starting().into_iter().map(|t| (t.id, t.project_id, t.title)).collect();
            assert_eq!(known, [(t.id.clone(), "p1".to_string(), "Back".to_string())]);
            if removed {
                h.deps.remove_project("p1");
            }
        });
        assert!(h.svc.starting().is_empty());
        assert_eq!(back.is_err(), removed);
        assert_eq!((h.thread(&t.id).archived, h.thread(&t.id).worktree.is_none()), (removed, removed));
        assert_eq!(h.deps.removals.lock().len() - before, usize::from(removed), "the one made for nothing is gone");
    }
}

#[tokio::test(start_paused = true)]
async fn a_worktree_with_work_stays_with_its_thread_and_a_notice_says_so() {
    use crate::notices::{WORKTREE_CONTENTS, WORKTREE_FAILED, WORKTREE_FOLDER, WORKTREE_IN_USE, WORKTREE_KEPT};
    use crate::service::WorktreeRemoval;

    let h = harness(AdapterCaps::all());
    let request =
        StartThreadRequest { project_id: "p1".into(), provider: Some(pid("claude")), worktree: true, ..Default::default() };
    let t = h.svc.start(request).await.unwrap();
    let kept = [WorktreeRemoval::KeptUnsafe, WorktreeRemoval::KeptContents, WorktreeRemoval::KeptInUse];
    let answers = kept.map(Ok).into_iter().chain([Err("locked".to_string())]);
    for answer in answers {
        h.deps.set_removal(answer);
        h.svc.archive(&t.id, true).await.unwrap();
        h.settle().await;
        assert_eq!((h.thread(&t.id).worktree, h.thread(&t.id).archived), (t.worktree.clone(), true));
    }
    assert_eq!(notice_keys(&h, &t.id), [WORKTREE_KEPT, WORKTREE_CONTENTS, WORKTREE_IN_USE, WORKTREE_FAILED]);
    let path = t.worktree.unwrap().path;
    let named = |e: &ThreadEvent| matches!(e, ThreadEvent::Notice { params, .. } if params.get("path") == Some(&path));
    assert!(h.events(&t.id).iter().any(named));

    // The next archiving tries again. A folder a program still holds is no worktree any more.
    h.deps.set_removal(Ok(WorktreeRemoval::FolderStays));
    h.svc.archive(&t.id, true).await.unwrap();
    h.settle().await;
    assert_eq!(h.thread(&t.id).worktree, None);
    assert_eq!(notice_keys(&h, &t.id).last().map(String::as_str), Some(WORKTREE_FOLDER));
}

#[tokio::test(start_paused = true)]
async fn a_thread_is_not_brought_back_into_what_is_left_of_its_worktree() {
    use crate::service::WorktreeRemoval;
    use crate::thread::WorktreeRef;

    let lab = tempfile::tempdir().unwrap();
    let h = harness(AdapterCaps::all());
    let request =
        StartThreadRequest { project_id: "p1".into(), provider: Some(pid("claude")), worktree: true, ..Default::default() };
    let root = h.svc.start(StartThreadRequest { worktree: false, ..request.clone() }).await.unwrap().cwd;
    let t = h.svc.start(request).await.unwrap();
    h.deps.set_removal(Ok(WorktreeRemoval::KeptUnsafe));
    let folder = lab.path().join("wt");
    std::fs::create_dir_all(folder.join(".git")).unwrap();
    let old = WorktreeRef { path: folder.to_string_lossy().into_owned(), branch: "mc/old".into() };
    let archived_in_old = || {
        h.svc.shared.index.update(&t.id, |t| {
            (t.archived, t.cwd, t.worktree) = (true, old.path.clone(), Some(old.clone()));
        });
    };
    archived_in_old();
    h.svc.bring_back_in_worktree(&t.id).await.unwrap();
    assert_eq!(h.thread(&t.id).worktree.as_ref(), Some(&old), "a whole one is kept");

    std::fs::remove_dir_all(folder.join(".git")).unwrap();
    archived_in_old();
    h.svc.bring_back_in_worktree(&t.id).await.unwrap();
    assert_eq!((h.thread(&t.id).worktree, h.thread(&t.id).cwd), (t.worktree.clone(), t.cwd.clone()), "a new one");
    archived_in_old();
    h.svc.archive(&t.id, false).await.unwrap();
    assert_eq!((h.thread(&t.id).worktree, h.thread(&t.id).cwd), (None, root));
}

#[tokio::test(start_paused = true)]
async fn threads_archived_for_their_age_lose_their_worktree_too() {
    let h = harness_deps(FakeDeps::default().with_settings(|s| s.archive_after_days = 1), AdapterCaps::all());
    let request =
        StartThreadRequest { project_id: "p1".into(), provider: Some(pid("claude")), worktree: true, ..Default::default() };
    let t = h.svc.start(request).await.unwrap();
    h.deps.advance_clock(2 * 86_400_000);
    h.svc.draft_threads("main", Vec::new());
    h.settle().await;
    let archived = h.thread(&t.id);
    assert_eq!((archived.archived, archived.worktree, archived.updated_at), (true, None, t.updated_at));
}

#[tokio::test(start_paused = true)]
async fn start_refuses_more_open_threads_than_an_agent_may_have() {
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

#[tokio::test(start_paused = true)]
async fn start_keeps_who_asked_for_the_thread() {
    let h = harness(AdapterCaps::all());
    let request = serde_json::json!({ "projectId": "p1", "provider": "claude", "origin": "agent",
        "spawn": { "byCellId": "c1", "depth": 1 } });
    let thread = h.svc.start(serde_json::from_value(request).unwrap()).await.unwrap();
    let spawn = thread.spawn.unwrap();
    assert_eq!((spawn.by_cell_id.as_deref(), spawn.by_thread_id, spawn.depth), (Some("c1"), None, 1));
    assert_eq!(h.svc.live_counts("p1").spawns_last_minute, 1);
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

/// The scripts `npm run` finds in the project of the threads.
fn write_scripts(h: &crate::testing::Harness) {
    let root = crate::ChatDeps::project_root(&*h.deps, "p1").unwrap();
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("package.json"), r#"{"scripts":{"a":"a","b":"b","c":"c"}}"#).unwrap();
}

fn pick(option_id: &str) -> ApprovalDecision {
    ApprovalDecision { option_id: option_id.into(), ..Default::default() }
}

fn cards(h: &crate::testing::Harness, t: &crate::ids::ThreadId) -> usize {
    h.events(t).iter().filter(|e| matches!(e, ThreadEvent::Approval { .. })).count()
}

fn allowed(command: &str) -> serde_json::Value {
    serde_json::json!({ "behavior": "allow", "updatedInput": { "command": command } })
}

#[tokio::test(start_paused = true)]
async fn the_approval_tool_waits_for_the_user_and_a_yes_holds_in_every_chat_and_session() {
    let h = harness(AdapterCaps::all());
    let t = working_thread(&h).await;
    assert!(h.svc.uses_approval_tool(&t));
    let call = tokio::spawn(h.svc.approval_from_tool(&t, bash("node a.mjs")));
    h.settle().await;
    assert_eq!(h.thread(&t).status, ThreadStatus::NeedsYou);
    h.svc.respond(&h.pending_request(&t), pick("allowOnce")).await.unwrap();
    assert_eq!(call.await.unwrap(), allowed("node a.mjs"));
    h.settle().await;
    assert_eq!(h.thread(&t).status, ThreadStatus::Working);

    // The same command runs without a card, also in another chat; another one asks.
    let other = working_thread(&h).await;
    for thread in [&t, &other] {
        assert_eq!(h.svc.approval_from_tool(thread, bash("node a.mjs")).await, allowed("node a.mjs"));
    }
    assert_eq!((cards(&h, &t), cards(&h, &other)), (1, 0));
    let call = tokio::spawn(h.svc.approval_from_tool(&t, bash("node b.mjs")));
    h.settle().await;
    assert_eq!(cards(&h, &t), 2);
    h.svc.respond(&h.pending_request(&t), pick("deny")).await.unwrap();
    assert_eq!(call.await.unwrap(), serde_json::json!({ "behavior": "deny", "message": "The user denied this." }));

    // The next session knows it too, until the user takes it back.
    h.svc.close(&t).await.unwrap();
    h.factory.push_turn(vec![ScriptStep::Hold]);
    h.svc.send(&t, input("again"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert_eq!(h.svc.approval_from_tool(&t, bash("node a.mjs")).await, allowed("node a.mjs"));
    let kept = h.svc.consents();
    assert_eq!(kept.len(), 1);
    h.svc.remove_consent(kept[0].id.clone()).await.unwrap();
    let _call = tokio::spawn(h.svc.approval_from_tool(&t, bash("node a.mjs")));
    h.settle().await;
    assert_eq!(cards(&h, &t), 3);
}

/// Agents ask for several calls at once, and the yes for good was given while the others waited already.
#[tokio::test(start_paused = true)]
async fn a_yes_for_good_answers_what_waits_for_the_same_and_nothing_else() {
    use crate::consents::ALWAYS;
    use crate::event::ApprovedBy;

    let h = harness(AdapterCaps::all());
    write_scripts(&h);
    let (t, other) = (working_thread(&h).await, working_thread(&h).await);
    let ask = |thread, input| tokio::spawn(h.svc.approval_from_tool(thread, input));
    let first = ask(&t, bash("npm run a"));
    h.settle().await;
    let answered = h.pending_request(&t);
    let same = [ask(&t, bash("npm run b")), ask(&other, bash("npm run c"))];
    let different = [ask(&t, bash("npm run a && ls")), ask(&t, bash("npm publish"))];
    h.settle().await;
    h.svc.respond(&answered, pick(ALWAYS)).await.unwrap();
    h.settle().await;
    assert_eq!(first.await.unwrap(), allowed("npm run a"));
    for (call, command) in same.into_iter().zip(["npm run b", "npm run c"]) {
        assert!(call.is_finished(), "{command} still waits");
        assert_eq!(call.await.unwrap(), allowed(command));
    }
    assert!(different.iter().all(|call| !call.is_finished()));
    // The log has a decision of the user for each of them, and only what they chose is kept.
    let done = |e: &ThreadEvent| matches!(e, ThreadEvent::ApprovalDone { decision, .. } if decision.kind.allows() && decision.by == ApprovedBy::User);
    assert_eq!(h.events(&t).iter().filter(|e| done(e)).count(), 2);
    assert_eq!(h.svc.consents().len(), 1);
}

/// What an adapter says about a level is news once for each time the user chooses it.
#[tokio::test(start_paused = true)]
async fn a_level_is_new_for_the_first_session_that_has_it() {
    let h = harness(AdapterCaps { set_mode: false, ..AdapterCaps::all() });
    let t = h.started_thread().await.id;
    let say = async || {
        h.factory.push_turn(vec![ScriptStep::Crash]);
        h.svc.send(&t, input("go"), SendMode::Queue).await.unwrap();
        h.settle().await;
    };
    say().await;
    h.svc.set_permission(&t, crate::adapter::PermissionLevel::Auto).await.unwrap();
    say().await;
    say().await;
    let news: Vec<bool> = h.factory.specs().iter().map(|spec| spec.is_level_new).collect();
    assert_eq!(news, [false, true, false]);
}

#[tokio::test(start_paused = true)]
async fn the_auto_level_lets_ordinary_work_through_and_asks_about_the_rest() {
    use crate::adapter::PermissionLevel;

    let h = harness(AdapterCaps::all());
    let t = working_thread(&h).await;
    let level = |level| h.svc.set_permission(&t, level);
    // On the level Ask the same command asks.
    let _asked = tokio::spawn(h.svc.approval_from_tool(&t, bash("npm run build")));
    h.settle().await;
    assert_eq!(cards(&h, &t), 1);
    h.svc.close(&t).await.unwrap();
    level(PermissionLevel::Auto).await.unwrap();
    h.factory.push_turn(vec![ScriptStep::Hold]);
    h.svc.send(&t, input("again"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert_eq!(h.svc.approval_from_tool(&t, bash("npm run build")).await, allowed("npm run build"));
    assert_eq!(cards(&h, &t), 1);
    for (n, command) in ["git push", "npm install x", "npm run a; rm b"].into_iter().enumerate() {
        let _call = tokio::spawn(h.svc.approval_from_tool(&t, bash(command)));
        h.settle().await;
        assert_eq!(cards(&h, &t), n + 2, "{command}");
    }
    assert!(h.svc.consents().is_empty());
}

/// A request in the protocol of the agent: the adapter hears its own option, whatever the card offered.
#[tokio::test(start_paused = true)]
async fn an_adapter_gets_its_own_yes_for_every_answer() {
    use crate::consents::ALWAYS;

    let h = harness(AdapterCaps::all());
    write_scripts(&h);
    let request = || {
        let mut request = crate::testing::command_request();
        request.details = serde_json::json!({ "command": "npm run a", "cwd": null });
        request
    };
    h.factory.push_turn(vec![ScriptStep::Approval(request()), ScriptStep::Approval(request()), ScriptStep::Hold]);
    let t = h.started_thread().await.id;
    h.svc.send(&t, input("go"), SendMode::Queue).await.unwrap();
    h.settle().await;
    h.svc.respond(&h.pending_request(&t), pick(ALWAYS)).await.unwrap();
    h.settle().await;
    let answers: Vec<String> = h.calls().into_iter().filter(|call| call.starts_with("respond")).collect();
    assert_eq!(answers.len(), 2, "{answers:?}");
    assert!(answers.iter().all(|call| call.ends_with(":allow")), "{answers:?}");
    assert_eq!(cards(&h, &t), 1);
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
    let mid = h.svc.session_footprint(&t.id).await;
    assert!(mid > 131_072, "the measure includes the adapter buffers: {mid}");
    assert!(mid < 2_097_152, "mid-turn footprint {mid} bytes (16 MB of command output passed through)");
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    let after = h.svc.session_footprint(&t.id).await;
    assert!(after < mid, "open item text is dropped at turn end: {after} vs {mid}");
    assert_eq!(h.svc.session_footprint(&ThreadId("unknown".into())).await, 0);
}

#[tokio::test(start_paused = true)]
async fn the_footprint_counts_the_queue_and_open_approvals() {
    let h = harness(AdapterCaps::all());
    let t = h.thread_waiting_for_approval().await.id;
    let waiting = h.svc.session_footprint(&t).await;
    assert!(waiting > 0, "the open request");
    h.svc.send(&t, input(&"q".repeat(10_000)), SendMode::Queue).await.unwrap();
    h.settle().await;
    let queued = h.svc.session_footprint(&t).await;
    // The message is on disk too, so the log holds nothing back any more.
    assert!(queued > waiting && queued >= 10_000, "{queued} vs {waiting}");
    h.svc.close(&t).await.unwrap();
    h.settle().await;
    assert_eq!(h.svc.session_footprint(&t).await, 0, "no actor, nothing held");
}

/// A thread titled `Prices` with two answered turns in session `s-1`.
async fn thread_of_two_turns(h: &crate::testing::Harness) -> crate::ids::ThreadId {
    let answer = |text| vec![ScriptStep::Emit(agent_message_local("m", text)), ScriptStep::EndTurn(TurnStatus::Completed)];
    h.factory.push_turn(answer("answer one"));
    h.factory.push_turn(answer("answer two"));
    h.factory.set_session_id("s-1");
    let t = h.started_thread().await.id;
    for text in ["question one", "question two"] {
        h.svc.send(&t, input(text), SendMode::Queue).await.unwrap();
        h.settle().await;
    }
    h.svc.rename(&t, "Prices".into()).await.unwrap();
    t
}

#[tokio::test(start_paused = true)]
async fn a_branch_from_the_end_forks_the_provider_session() {
    use crate::event::TitleSource;
    use crate::ids::{ItemId, ThreadId};

    let h = harness(AdapterCaps::all());
    let parent = thread_of_two_turns(&h).await;
    let b = h.svc.branch(&parent, None).await.unwrap();
    h.svc.set_visible("main", Some(b.id.clone()));
    h.settle().await;
    assert_eq!((b.title.as_str(), b.title_source, b.status), ("Prices (gałąź)", TitleSource::Auto, ThreadStatus::Idle));
    assert_eq!((b.parent_thread_id.as_deref(), b.provider_session_id.as_deref()), (Some(parent.0.as_str()), None));
    assert_eq!(b.branch_from_item_id, Some(format!("{parent}:2:1")));
    let page = h.svc.read(&b.id, None).await.unwrap();
    assert!(
        matches!(&page.events[..], [e] if matches!(&e.event, ThreadEvent::Notice { key, .. } if key == "Gałąź nie cofa zmian w plikach."))
    );

    h.factory.set_session_id("s-2");
    h.svc.send(&b.id, input("go on"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert_eq!(h.calls()[3..], ["start:fork=s-1", "send:queue:go on"]);
    assert!(!h.dir.path().join(format!("chat/branches/{}.json", b.id)).exists());
    // The parent keeps its session, the branch goes on in its own.
    assert_eq!(h.thread(&parent).provider_session_id.as_deref(), Some("s-1"));
    assert_eq!(h.thread(&b.id).provider_session_id.as_deref(), Some("s-2"));
    assert_eq!(h.thread(&b.id).title, "Prices (gałąź)");
    h.svc.close(&b.id).await.unwrap();
    h.svc.send(&b.id, input("more"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert_eq!(h.calls().last().unwrap(), "send:queue:more");
    assert!(h.calls().contains(&"start:resume=s-2".to_string()));

    let missing = h.svc.branch(&parent, Some(ItemId("gone".into()))).await.unwrap_err();
    assert_eq!(missing.code, ChatErrorCode::Refused);
    assert_eq!(h.svc.branch(&ThreadId("nope".into()), None).await.unwrap_err().code, ChatErrorCode::UnknownThread);
}

#[tokio::test(start_paused = true)]
async fn a_branch_from_an_older_message_hands_over_what_was_said_until_then() {
    use crate::ids::ItemId;

    let h = harness(AdapterCaps::all());
    let parent = thread_of_two_turns(&h).await;
    let b = h.svc.branch(&parent, Some(ItemId(format!("{parent}:1:1")))).await.unwrap().id;
    h.svc.set_visible("main", Some(b.clone()));
    // The packet stays until the provider answers: this first message never gets there.
    h.factory.push_turn(vec![ScriptStep::DieOnSend]);
    h.svc.send(&b, input("lost"), SendMode::Queue).await.unwrap();
    h.settle().await;
    h.svc.send(&b, input("another way"), SendMode::Queue).await.unwrap();
    h.settle().await;
    h.svc.send(&b, input("next"), SendMode::Queue).await.unwrap();
    h.settle().await;
    let calls = h.calls();
    assert_eq!((calls[3].as_str(), calls[5].as_str(), calls.last().unwrap().as_str()), ("start", "start", "send:queue:next"));
    let sent = &calls[6];
    assert!(sent.contains("question one") && sent.contains("answer one") && !sent.contains("question two"), "{sent}");
    assert!(sent.ends_with("## New message from the user\nanother way"));
    // The thread shows only what the user wrote.
    let shown = |e: &ThreadEvent| matches!(e, ThreadEvent::UserMessage { text, .. } if text == "another way");
    assert!(h.events(&b).iter().any(shown));

    // A branch of the branch also knows what the branch started with.
    let page = h.svc.read(&b, None).await.unwrap();
    let id = |e: &crate::thread::PersistedEvent| match &e.event {
        ThreadEvent::UserMessage { item_id, text, .. } if text == "another way" => Some(item_id.clone()),
        _ => None,
    };
    let c = h.svc.branch(&b, page.events.iter().find_map(id)).await.unwrap().id;
    h.svc.send(&c, input("third"), SendMode::Queue).await.unwrap();
    h.settle().await;
    let sent = h.calls().pop().unwrap();
    assert!(sent.contains("question one") && sent.contains("another way") && !sent.contains("question two"), "{sent}");
}

#[tokio::test(start_paused = true)]
async fn a_branch_never_brings_what_its_parent_said_later() {
    let h = harness(AdapterCaps::all());
    let parent = thread_of_two_turns(&h).await;
    let b = h.svc.branch(&parent, None).await.unwrap().id;
    h.svc.send(&parent, input("question three"), SendMode::Queue).await.unwrap();
    h.settle().await;
    h.svc.send(&b, input("go on"), SendMode::Queue).await.unwrap();
    h.settle().await;
    let calls = h.calls();
    assert_eq!(calls[4], "start");
    assert!(calls[5].contains("answer two") && !calls[5].contains("question three"), "{}", calls[5]);
}

#[tokio::test(start_paused = true)]
async fn a_session_that_cannot_be_forked_is_handed_over() {
    let h = harness(AdapterCaps::all());
    let parent = thread_of_two_turns(&h).await;
    let b = h.svc.branch(&parent, None).await.unwrap().id;
    h.factory.fail_forks();
    h.svc.send(&b, input("go on"), SendMode::Queue).await.unwrap();
    h.settle().await;
    let calls = h.calls();
    assert_eq!(calls[3..5], ["start:fork=s-1", "start"]);
    assert!(calls[5].contains("answer two") && calls[5].ends_with("\ngo on"));
    assert_eq!(h.thread(&b).status, ThreadStatus::Idle);

    // A provider that cannot fork is not asked to.
    h.factory.set_caps(AdapterCaps { fork: false, ..AdapterCaps::all() });
    let b = h.svc.branch(&parent, None).await.unwrap().id;
    h.svc.send(&b, input("again"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert_eq!(h.calls()[6], "start");
}

#[tokio::test(start_paused = true)]
async fn a_branch_during_a_turn_hands_over_what_was_said_so_far() {
    let h = harness(AdapterCaps::all());
    let parent = thread_of_two_turns(&h).await;
    h.factory.push_turn(vec![ScriptStep::Hold]);
    h.svc.send(&parent, input("question three"), SendMode::Queue).await.unwrap();
    h.settle().await;
    // The question is not on the disk yet.
    let b = h.svc.branch(&parent, None).await.unwrap().id;
    h.svc.send(&b, input("go on"), SendMode::Queue).await.unwrap();
    h.settle().await;
    let calls = h.calls();
    assert_eq!(calls[4], "start");
    assert!(calls[5].contains("User: question three"), "{}", calls[5]);
}

#[tokio::test(start_paused = true)]
async fn a_catalog_agent_starts_with_what_its_file_says() {
    let agent = AgentLaunchSpec {
        agent_ref: "unimux:reviewer".into(),
        provider: pid("claude"),
        model: Some("sonnet".into()),
        effort: Some("low".into()),
        permission: PermissionLevel::Auto,
        is_default_permission: false,
        instructions: "You review.\n".into(),
        skills: Vec::new(),
        skills_block: None,
        skill_files: Vec::new(),
        mcp_servers: Vec::new(),
        agents_json: Some(serde_json::json!({ "helper": { "description": "d", "prompt": "p" } })),
        subagents_without_skills: Vec::new(),
        strict_mcp: true,
    };
    let h = harness_deps(FakeDeps::default().with_agent(agent.clone()), AdapterCaps::all());
    let request = |agent_ref: &str| StartThreadRequest {
        project_id: "p1".into(),
        agent_ref: Some(agent_ref.into()),
        initial_message: Some(input("go")),
        ..Default::default()
    };
    h.svc.start(request("unimux:reviewer")).await.unwrap();
    h.settle().await;
    let spec = &h.factory.specs()[0];
    assert_eq!((&spec.model, &spec.effort, spec.permission), (&agent.model, &agent.effort, agent.permission));
    assert_eq!((spec.instructions.clone(), spec.agents_json.clone()), (Some(agent.instructions), agent.agents_json));
    assert!(spec.strict_mcp);

    h.svc.start(request("builtin:claude")).await.unwrap();
    h.settle().await;
    assert!(!h.factory.specs()[1].strict_mcp);
}

#[tokio::test(start_paused = true)]
async fn the_model_is_that_of_the_request_then_of_the_file_for_its_provider_then_of_the_provider() {
    use crate::service::ChatDeps;

    let deps = FakeDeps::default();
    let spec = |agent_ref: &str, provider: &str, model: &str, effort: Option<&str>| AgentLaunchSpec {
        agent_ref: agent_ref.into(),
        provider: pid(provider),
        model: Some(model.into()),
        effort: effort.map(str::to_string),
        ..deps.agent_spec("builtin:claude", "p1").unwrap()
    };
    let agents = [
        spec("unimux:reviewer", "claude", "opus", Some("high")),
        spec("builtin:codex", "codex", "gpt-fake", Some("low")),
        spec("builtin:claude", "claude", "sonnet", None),
    ];
    let h = harness_deps(agents.into_iter().fold(FakeDeps::default(), FakeDeps::with_agent), AdapterCaps::all());
    let started = async |agent_ref: &str, provider: Option<&str>, model: Option<&str>, effort: Option<&str>| {
        let request = StartThreadRequest {
            project_id: "p1".into(),
            agent_ref: Some(agent_ref.into()),
            provider: provider.map(pid),
            model: model.map(str::to_string),
            effort: effort.map(str::to_string),
            ..Default::default()
        };
        let thread = h.svc.start(request).await.unwrap();
        (thread.model.unwrap_or_default(), thread.effort.unwrap_or_default())
    };
    let pair = |model: &str, effort: &str| (model.to_string(), effort.to_string());
    let reviewer = "unimux:reviewer";
    assert_eq!(started(reviewer, None, None, None).await, pair("opus", "high"));
    assert_eq!(started(reviewer, None, Some("haiku"), None).await, pair("haiku", ""), "the level of the file is of its model");
    assert_eq!(started(reviewer, None, Some("opus[1m]"), Some("max")).await, pair("opus[1m]", "max"));
    assert_eq!(started(reviewer, None, None, Some("low")).await, pair("opus", "low"));
    assert_eq!(started(reviewer, None, None, Some("--dangerous")).await, pair("opus", "high"));
    // Another program does not know the model of the file.
    assert_eq!(started(reviewer, Some("codex"), None, None).await, pair("gpt-fake", "low"));
    assert_eq!(started("builtin:claude", None, None, None).await, pair("sonnet", ""));
}

#[tokio::test(start_paused = true)]
async fn a_choice_made_during_a_turn_restarts_the_session_once_after_it() {
    let h = harness(AdapterCaps::all());
    h.factory.set_model_result(false);
    h.factory.set_session_id("sess-1");
    let t = h.started_thread().await.id;
    h.factory.push_turn(vec![ScriptStep::Hold]);
    h.svc.send(&t, input("one"), SendMode::Queue).await.unwrap();
    h.settle().await;
    let choice = |effort: &str| ModelChoice { model: Some("opus".into()), effort: Some(effort.into()) };
    for effort in ["low", "high"] {
        h.svc.set_model(&t, choice(effort)).await.unwrap();
    }
    h.svc.set_permission(&t, PermissionLevel::Auto).await.unwrap();
    h.settle().await;
    assert_eq!(h.calls(), ["start", "send:queue:one"], "the turn goes on");
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    for text in ["two", "three"] {
        h.svc.send(&t, input(text), SendMode::Queue).await.unwrap();
        h.settle().await;
        // The same choice again is none.
        h.svc.set_model(&t, choice("high")).await.unwrap();
    }
    let starts = h.factory.specs();
    assert_eq!(starts.len(), 2, "{:?}", h.calls());
    assert_eq!((starts[1].effort.as_deref(), starts[1].permission), (Some("high"), PermissionLevel::Auto));
    assert_eq!(starts[1].resume.as_deref(), Some("sess-1"));
}

/// What the agent is told about its skills follows its instructions in every session, so no packet of a branch repeats it.
#[tokio::test(start_paused = true)]
async fn the_skills_of_an_agent_follow_its_instructions() {
    use crate::service::ChatDeps;

    let deps = FakeDeps::default();
    let mut agent = deps.agent_spec("builtin:claude", "p1").unwrap();
    agent.agent_ref = "unimux:reviewer".into();
    agent.instructions = "You review.\n".into();
    agent.skills_block = Some("## Your skills\n- lint\n".into());
    let h = harness_deps(deps.with_agent(agent.clone()), AdapterCaps { fork: false, ..AdapterCaps::all() });
    let done = ScriptStep::Emit(agent_message_local("m", "done"));
    h.factory.push_turn(vec![done, ScriptStep::EndTurn(TurnStatus::Completed)]);
    let request = StartThreadRequest {
        project_id: "p1".into(),
        agent_ref: Some(agent.agent_ref.clone()),
        initial_message: Some(input("go")),
        ..Default::default()
    };
    let parent = h.svc.start(request).await.unwrap().id;
    h.settle().await;
    let branch = h.svc.branch(&parent, None).await.unwrap().id;
    let packet = std::fs::read_to_string(h.dir.path().join(format!("chat/branches/{branch}.json"))).unwrap();
    assert!(packet.contains("You review.") && !packet.contains("Your skills"), "{packet}");
    h.svc.send(&branch, input("go on"), SendMode::Queue).await.unwrap();
    h.settle().await;
    let told: Vec<_> = h.factory.specs().into_iter().map(|spec| spec.instructions.unwrap()).collect();
    assert_eq!(told, ["You review.\n\n## Your skills\n- lint\n"; 2]);

    agent.instructions = "\n".into();
    assert_eq!(agent.told(), "## Your skills\n- lint\n");
}

/// The words of unimux itself come first, for every agent and every session; a branch gets its own.
#[tokio::test(start_paused = true)]
async fn the_app_layer_stands_before_the_instructions() {
    use crate::service::ChatDeps;

    let home = tempfile::tempdir().unwrap();
    std::fs::write(home.path().join("config.toml"), "developer_instructions = \"House rules.\"\n").unwrap();
    let deps = FakeDeps::default().with_app_layer("You work in unimux.").with_env("CODEX_HOME", &home.path().to_string_lossy());
    let agent = |provider: &str, name: &str, block: Option<&str>| AgentLaunchSpec {
        agent_ref: format!("unimux:{name}"),
        instructions: if block.is_some() { String::new() } else { "You review.".into() },
        skills_block: block.map(Into::into),
        ..deps.agent_spec(&format!("builtin:{provider}"), "p1").unwrap()
    };
    let (reviewer, coder, skilled) =
        (agent("claude", "reviewer", None), agent("codex", "coder", None), agent("codex", "skilled", Some("## Your skills")));
    let deps = deps.with_agent(reviewer).with_agent(coder).with_agent(skilled);
    let h = harness_deps(deps, AdapterCaps { fork: false, ..AdapterCaps::all() });
    let mut parent = None;
    for (agent_ref, told) in [
        ("unimux:reviewer", "You work in unimux.\n\nYou review."),
        ("builtin:claude", "You work in unimux."),
        ("unimux:coder", "You work in unimux.\n\nYou review."),
        // Without a text of its own the agent keeps the user's config.
        ("builtin:codex", "House rules.\n\nYou work in unimux."),
        ("unimux:skilled", "House rules.\n\nYou work in unimux.\n\n## Your skills"),
    ] {
        let done = ScriptStep::Emit(agent_message_local("m", "done"));
        h.factory.push_turn(vec![done, ScriptStep::EndTurn(TurnStatus::Completed)]);
        let agent_ref = Some(agent_ref.to_string());
        let request =
            StartThreadRequest { project_id: "p1".into(), agent_ref, initial_message: Some(input("go")), ..Default::default() };
        let id = h.svc.start(request).await.unwrap().id;
        h.settle().await;
        assert_eq!(h.factory.specs().pop().unwrap().instructions.as_deref(), Some(told));
        parent.get_or_insert(id);
    }
    let branch = h.svc.branch(&parent.unwrap(), None).await.unwrap().id;
    let packet = std::fs::read_to_string(h.dir.path().join(format!("chat/branches/{branch}.json"))).unwrap();
    assert!(packet.contains("You review.") && !packet.contains("You work in unimux"), "{packet}");
}

/// Two copies of one content, as two calls of an agent make them.
fn kept(h: &Harness, thread: &ThreadId, name: &str, content: &str) -> ChatMedia {
    use crate::media::{MediaOwner, NewMedia, open_resolved};
    let path = h.dir.path().join(name);
    std::fs::write(&path, content).unwrap();
    let file = open_resolved(&std::fs::canonicalize(&path).unwrap()).unwrap();
    h.svc.media().add_file(&MediaOwner::from(thread), file, NewMedia::new(name, MediaOrigin::HandedOver)).unwrap()
}

#[tokio::test(start_paused = true)]
async fn what_an_agent_shows_is_an_entry_of_its_turn_and_comes_once() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await;
    let (a, again, b) = (kept(&h, &t.id, "a.txt", "a"), kept(&h, &t.id, "c.txt", "a"), kept(&h, &t.id, "b.txt", "b"));
    let error = h.svc.show_media(&t.id, vec![a.clone()], None).await.unwrap_err();
    assert_eq!(error.code, ChatErrorCode::Refused, "nothing was asked of the agent yet");

    h.factory.push_turn(vec![ScriptStep::Hold]);
    h.svc.send(&t.id, input("show me"), SendMode::Queue).await.unwrap();
    h.settle().await;
    let shown = h.svc.show_media(&t.id, vec![a.clone()], Some("One".into())).await.unwrap();
    assert_eq!(shown, std::slice::from_ref(&a));
    let shown = h.svc.show_media(&t.id, vec![b.clone(), again.clone()], None).await.unwrap();
    assert_eq!(shown, [b.clone(), a.clone()], "the first copy stands for the second");
    assert_eq!(h.svc.show_media(&t.id, vec![again], None).await.unwrap(), std::slice::from_ref(&a));
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;

    let events = h.events(&t.id);
    let turn = events.iter().find_map(|e| match e {
        ThreadEvent::TurnStarted { turn_id, .. } => Some(turn_id.clone()),
        _ => None,
    });
    let entries: Vec<_> = events
        .into_iter()
        .filter_map(|e| match e {
            ThreadEvent::ItemCompleted { item: ChatItem { body: ItemBody::Media { items, caption }, turn_id, .. } } => {
                assert_eq!(Some(turn_id), turn);
                Some((items, caption))
            }
            _ => None,
        })
        .collect();
    assert_eq!(entries, [(vec![a], Some("One".to_string())), (vec![b], None)]);
}

/// What unimux writes about the skills never takes the place of what the user wrote down for Codex.
#[tokio::test(start_paused = true)]
async fn the_skills_of_a_codex_agent_leave_the_users_own_instructions() {
    use crate::notices::{SKILLS_BESIDE_CODEX, SUBAGENT_SKILLS_TOO_LONG};
    use crate::service::ChatDeps;

    let home = tempfile::tempdir().unwrap();
    let config = |text: &str| std::fs::write(home.path().join("config.toml"), text).unwrap();
    let deps = FakeDeps::default().with_env("CODEX_HOME", &home.path().to_string_lossy());
    let codex = deps.agent_spec("builtin:codex", "p1").unwrap();
    let skill = home.path().join("SKILL.md");
    let agent = |name: &str, instructions: &str| AgentLaunchSpec {
        agent_ref: format!("unimux:{name}"),
        instructions: instructions.into(),
        skills_block: Some("## Your skills\n".into()),
        skill_files: vec![skill.clone()],
        subagents_without_skills: vec!["helper".into(), "tester".into()],
        ..codex.clone()
    };
    let claude = AgentLaunchSpec { provider: pid("claude"), ..agent("claude", "") };
    let h = harness_deps(
        deps.with_agent(agent("skills", "")).with_agent(agent("own", "Own.")).with_agent(claude),
        AdapterCaps::all(),
    );
    let told = async |name: &str| {
        let agent_ref = Some(format!("unimux:{name}"));
        let request = StartThreadRequest { project_id: "p1".into(), agent_ref, ..Default::default() };
        let t = h.svc.start(request).await.unwrap().id;
        h.svc.send(&t, input("go"), SendMode::Queue).await.unwrap();
        h.settle().await;
        let spec = h.factory.specs().pop().unwrap();
        assert_eq!((spec.skill_files, spec.extra_roots.len()), (vec![skill.clone()], 0));
        let notices = h.events(&t).into_iter().filter_map(|e| match e {
            ThreadEvent::Notice { key, params, .. } => Some((key, params.get("names").cloned())),
            _ => None,
        });
        (spec.instructions, notices.collect::<Vec<_>>())
    };
    config("developer_instructions = \"House rules.\"\n");
    assert_eq!(told("skills").await, (Some("House rules.\n\n## Your skills\n".into()), vec![]));
    assert_eq!(told("own").await, (Some("Own.\n\n## Your skills\n".into()), vec![]));
    config("developer_instructions = 5\n");
    assert_eq!(told("skills").await, (None, vec![(SKILLS_BESIDE_CODEX.to_string(), None)]));
    let subagents = vec![(SUBAGENT_SKILLS_TOO_LONG.to_string(), Some("helper, tester".to_string()))];
    assert_eq!(told("claude").await, (Some("## Your skills\n".into()), subagents));
}

#[tokio::test(start_paused = true)]
async fn an_archived_thread_comes_back_only_when_its_agent_has_room() {
    use crate::thread_rules::MAX_OPEN_PER_AGENT;

    let h = harness(AdapterCaps::all());
    let archived = h.started_thread().await.id;
    h.svc.archive(&archived, true).await.unwrap();
    let mut open = Vec::new();
    for _ in 0..MAX_OPEN_PER_AGENT {
        open.push(h.started_thread().await.id);
    }
    let refused = h.svc.archive(&archived, false).await.unwrap_err();
    assert_eq!((refused.code, refused.key.as_deref()), (ChatErrorCode::CapReached, Some(crate::notices::OPEN_THREADS)));
    assert!(h.thread(&archived).archived);
    // One that is open already stays so.
    h.svc.archive(&open[0], false).await.unwrap();
    h.svc.archive(&open[0], true).await.unwrap();
    h.svc.archive(&archived, false).await.unwrap();
    assert!(!h.thread(&archived).archived);
    assert_eq!(h.svc.archive(&open[0], false).await.unwrap_err().code, ChatErrorCode::CapReached);
}

/// A schedule never keeps the user from a new thread, and the user's threads never stop a schedule.
#[tokio::test(start_paused = true)]
async fn threads_of_routines_and_workflows_leave_the_room_of_their_agent_to_the_user() {
    use crate::orchestration::AutomationOrigin;
    use crate::thread_rules::MAX_OPEN_PER_AGENT;

    let h = harness(AdapterCaps::all());
    let of = |automation| StartThreadRequest {
        project_id: "p1".into(),
        provider: Some(pid("claude")),
        automation: Some(automation),
        ..Default::default()
    };
    let routine = |n: usize| of(AutomationOrigin::Routine { routine_id: "r".into(), run_id: n.to_string() });
    let workflow = |n: usize| of(AutomationOrigin::Workflow { run_id: n.to_string(), step_id: "a".into() });
    let first = h.svc.start(routine(0)).await.unwrap().id;
    for n in 1..MAX_OPEN_PER_AGENT {
        h.svc.start(if n % 2 == 0 { routine(n) } else { workflow(n) }).await.unwrap();
    }
    h.svc.archive(&first, true).await.unwrap();
    for _ in 0..MAX_OPEN_PER_AGENT {
        h.started_thread().await;
    }
    h.svc.start(routine(99)).await.unwrap();
    // The history of the routine opens it again.
    h.svc.archive(&first, false).await.unwrap();
    assert!(!h.thread(&first).archived);
}

#[tokio::test(start_paused = true)]
async fn a_text_that_was_never_finished_stays_in_the_log() {
    use crate::event::{FailKind, ItemBody};

    let broken = TurnStatus::Failed { kind: FailKind::Provider, message: "api".into(), model_refused: false };
    for end in [ScriptStep::EndTurn(broken), ScriptStep::Crash, ScriptStep::Hold] {
        let h = harness(AdapterCaps { interrupt: false, ..AdapterCaps::all() });
        h.factory.push_turn(vec![
            ScriptStep::Emit(agent_message_local("whole", "done")),
            ScriptStep::Emit(text_delta_local("m", "half ")),
            ScriptStep::Emit(text_delta_local("m", "an answer")),
            end,
        ]);
        let t = h.started_thread().await.id;
        h.svc.send(&t, input("go"), SendMode::Queue).await.unwrap();
        h.settle().await;
        h.svc.interrupt(&t).await.unwrap();
        h.settle().await;
        let page = h.svc.read(&t, None).await.unwrap();
        let events: Vec<_> = page.events.iter().map(|e| &e.event).collect();
        let text = |e: &&ThreadEvent| match e {
            ThreadEvent::ItemCompleted { item } => match &item.body {
                ItemBody::AgentMessage { text, .. } if item.ended_at.is_some() => Some((item.id.0.clone(), text.clone())),
                _ => None,
            },
            _ => None,
        };
        let expected = [(format!("{t}:1:1"), "done".to_string()), (format!("{t}:1:2"), "half an answer".to_string())];
        assert_eq!(events.iter().filter_map(text).collect::<Vec<_>>(), expected);
        let last = events.iter().rposition(|e| matches!(e, ThreadEvent::ItemCompleted { .. })).unwrap();
        assert!(matches!(events[last + 1], ThreadEvent::TurnEnded { .. }), "{:?}", events[last + 1]);
    }
}

#[tokio::test(start_paused = true)]
async fn a_thread_whose_agent_cannot_be_read_does_not_start_without_it() {
    use crate::notices::AGENT_UNREADABLE;

    let h = harness(AdapterCaps::all());
    // The file of the agent was there when the thread was made.
    let request = StartThreadRequest {
        project_id: "p1".into(),
        provider: Some(pid("claude")),
        agent_ref: Some("unimux:broken".into()),
        ..Default::default()
    };
    let t = h.svc.start(request).await.unwrap().id;
    h.svc.set_visible("main", Some(t.clone()));
    let refused = h.svc.send(&t, input("go"), SendMode::Queue).await.unwrap_err();
    assert_eq!((refused.code, refused.key.as_deref()), (ChatErrorCode::Refused, Some(AGENT_UNREADABLE)));
    h.settle().await;
    assert!(h.calls().is_empty());
    let notices = h.events(&t).into_iter().filter(|e| matches!(e, ThreadEvent::Notice { key, .. } if key == AGENT_UNREADABLE));
    assert_eq!(notices.count(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_thread_of_a_built_in_agent_goes_on_while_its_provider_is_turned_off() {
    let h = harness_deps(FakeDeps::default().without_agent("builtin:claude"), AdapterCaps::all());
    let t = h.started_thread().await;
    assert_eq!(t.agent_ref, "builtin:claude");
    h.svc.send(&t.id, input("go"), SendMode::Queue).await.unwrap();
    h.settle().await;
    let spec = h.factory.specs().remove(0);
    assert_eq!((spec.instructions, spec.strict_mcp, spec.agents_json), (None, false, None));
}

#[tokio::test(start_paused = true)]
async fn a_session_another_thread_holds_is_named_as_such() {
    use crate::caps::SessionOwner;
    use crate::notices::OWNED_IN_CHAT;
    use crate::service::SessionClaims;

    let h = harness(AdapterCaps::all());
    let t = h.thread_after_one_turn("s-1").await.id;
    h.svc.close(&t).await.unwrap();
    h.deps.claims.claim("s-1", SessionOwner::Thread("other".into())).unwrap();
    let refused = h.svc.send(&t, input("go"), SendMode::Queue).await.unwrap_err();
    assert_eq!((refused.code, refused.key.as_deref()), (ChatErrorCode::OwnedElsewhere, Some(OWNED_IN_CHAT)));
    h.settle().await;
    assert!(h.events(&t).iter().any(|e| matches!(e, ThreadEvent::Notice { key, .. } if key == OWNED_IN_CHAT)));
}

#[tokio::test(start_paused = true)]
async fn a_secret_of_an_mcp_server_never_replaces_a_variable_of_the_provider() {
    let deps = FakeDeps::default().with_env("GH_TOKEN", "of the provider");
    let mut other = user_server();
    other["def"]["name"] = "other".into();
    other["def"]["secretEnv"] = serde_json::json!(["OTHER"]);
    other["secretValues"] = serde_json::json!([{ "name": "OTHER", "value": "x" }]);
    deps.set_user_servers(vec![user_server(), other]);
    let h = harness_deps(deps, AdapterCaps::all());
    let t = h.thread_after_one_turn("s-1").await;
    let spec = &h.factory.specs()[0];
    let env = |name: &str| spec.env.iter().filter(|(k, _)| k == name).map(|(_, v)| v.clone()).collect::<Vec<_>>();
    assert_eq!((env("GH_TOKEN"), env("OTHER")), (vec!["of the provider".to_string()], vec!["x".to_string()]));
    let names: Vec<_> = spec.mcp.servers.iter().map(|s| s["def"]["name"].clone()).collect();
    assert_eq!(names, ["other"], "the left out server would get the key of the provider");
    let told = |e: &ThreadEvent| matches!(e, ThreadEvent::Notice { key, .. } if key == crate::notices::MCP_SERVER_TAKEN);
    assert!(h.events(&t.id).iter().any(told));
}

/// Codex merges the overrides of a session into the table of the same name in its own config.
#[tokio::test(start_paused = true)]
async fn codex_gets_an_mcp_server_under_a_name_its_own_config_does_not_have() {
    let home = tempfile::tempdir().unwrap();
    std::fs::write(home.path().join("config.toml"), "[mcp_servers.github]\nurl = \"https://x.example\"\n").unwrap();
    let mut server = user_server();
    server["def"]["name"] = "github".into();
    let deps = FakeDeps::default().with_env("CODEX_HOME", &home.path().to_string_lossy());
    deps.set_user_servers(vec![server]);
    let h = harness_deps(deps, AdapterCaps::all());
    for (provider, name) in [("codex", "github-unimux"), ("claude", "github")] {
        let request = StartThreadRequest { project_id: "p1".into(), provider: Some(pid(provider)), ..Default::default() };
        let t = h.svc.start(request).await.unwrap();
        h.svc.send(&t.id, input("go"), SendMode::Queue).await.unwrap();
        h.settle().await;
        assert_eq!(h.factory.specs().last().unwrap().mcp.servers[0]["def"]["name"], name, "{provider}");
    }
}

/// A harness whose folders wait for the user's yes: its trust, the folder of its project and the one the trust is kept in.
pub(crate) fn asking_harness() -> (Harness, std::sync::Arc<crate::trust::FolderTrust>, String, tempfile::TempDir) {
    use crate::trust::{FolderTrust, TrustPlaces, UntrustedFolder};

    let store = tempfile::tempdir().unwrap();
    let trust = std::sync::Arc::new(FolderTrust::open(store.path().join("trusted-folders.json"), TrustPlaces::default()));
    let h = harness_deps(FakeDeps::default().with_folder_trust(trust.clone()), AdapterCaps::all());
    let root = h.dir.path().join("p1");
    std::fs::create_dir(&root).unwrap();
    let root = UntrustedFolder::of(&root).unwrap().path;
    (h, trust, root, store)
}

fn folder_notices(h: &Harness, t: &ThreadId) -> usize {
    use crate::notices::FOLDER_UNTRUSTED;
    h.events(t).iter().filter(|e| matches!(e, ThreadEvent::Notice { key, .. } if key == FOLDER_UNTRUSTED)).count()
}

#[tokio::test(start_paused = true)]
async fn nothing_starts_before_the_user_trusts_the_folder() {
    let (h, trust, root, _store) = asking_harness();
    let t = h.started_thread().await.id;
    let refused = h.svc.send(&t, input("hi"), SendMode::Queue).await.unwrap_err();
    assert_eq!((refused.code, refused.key.as_deref()), (ChatErrorCode::FolderUntrusted, Some(crate::notices::FOLDER_UNTRUSTED)));
    assert_eq!(refused.folder.map(|f| f.path), Some(root.clone()), "what the window asks about");
    h.settle().await;
    // The window asks and still has the message; nothing of it is in the thread.
    assert!(h.calls().is_empty() && shown_messages(&h, &t).is_empty() && shown_queue(&h, &t).is_empty());
    assert_eq!((folder_notices(&h, &t), h.deps.granted_for.lock().len()), (0, 0));
    trust.trust(&root).unwrap();
    h.svc.send(&t, input("hi"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert_eq!(h.calls(), ["start", "send:queue:hi"]);
}

#[tokio::test(start_paused = true)]
async fn a_start_with_work_in_an_untrusted_folder_leaves_no_thread() {
    use crate::orchestration::AutomationOrigin;
    use crate::thread::SpawnInfo;

    let (h, ..) = asking_harness();
    let of = || StartThreadRequest { project_id: "p1".into(), provider: Some(pid("codex")), ..Default::default() };
    let automation = AutomationOrigin::Conductor { channel_id: "ch".into() };
    let spawn = SpawnInfo { by_thread_id: None, by_cell_id: Some("c1".into()), depth: 1 };
    for request in [
        StartThreadRequest { initial_message: Some(input("hi")), ..of() },
        StartThreadRequest { worktree: true, ..of() },
        StartThreadRequest { automation: Some(automation), ..of() },
        StartThreadRequest { spawn: Some(spawn), ..of() },
    ] {
        assert_eq!(h.svc.start(request).await.unwrap_err().code, ChatErrorCode::FolderUntrusted);
    }
    h.settle().await;
    assert!(h.calls().is_empty() && h.svc.list(&ThreadFilter { include_archived: true, ..Default::default() }).is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_start_whose_first_message_is_refused_leaves_nothing() {
    use crate::thread_rules::MAX_OPEN_AGENT_STARTED;

    let deps = FakeDeps::default().with_settings(|s| s.max_live_sessions = 1);
    let h = harness_deps(deps, AdapterCaps::all());
    let busy = working_thread(&h).await;
    let request = |origin| StartThreadRequest {
        project_id: "p1".into(),
        provider: Some(pid("claude")),
        origin,
        worktree: origin.is_some(),
        initial_message: Some(input("work")),
        ..Default::default()
    };
    let all = ThreadFilter { include_archived: true, ..ThreadFilter::default() };
    let ids = || h.svc.list(&all).into_iter().map(|t| t.id).collect::<Vec<_>>();
    // More often than an agent may have threads: none of them counts.
    for tried in 1..=MAX_OPEN_AGENT_STARTED + 1 {
        for (origin, worktrees) in [(None, tried - 1), (Some(TurnOrigin::Agent), tried)] {
            let refused = h.svc.start(request(origin)).await.unwrap_err();
            assert_eq!(refused.code, ChatErrorCode::CapReached, "{}", refused.message);
            assert_eq!((ids(), h.deps.removals.lock().len()), (vec![busy.clone()], worktrees));
        }
    }
    h.deps.set_binary(None);
    // The worktree of another thread is not its own.
    let shared = h.svc.start(StartThreadRequest { initial_message: None, ..request(Some(TurnOrigin::Agent)) }).await.unwrap();
    let removals = h.deps.removals.lock().len();
    let there = StartThreadRequest { cwd: Some(shared.cwd.clone()), worktree: false, ..request(Some(TurnOrigin::Agent)) };
    assert_eq!(h.svc.start(there).await.unwrap_err().code, ChatErrorCode::NotInstalled);
    h.settle().await;
    let mut left = ids();
    left.sort();
    let mut known = vec![busy.clone(), shared.id.clone()];
    known.sort();
    assert_eq!((left, h.deps.removals.lock().len()), (known, removals));
    let logs = std::fs::read_dir(h.svc.shared.dirs.threads_dir()).unwrap();
    let logs: Vec<_> = logs.map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
    assert_eq!(logs, [crate::store::log_file_name(&busy)]);

    // Its pictures, which it already has when its first message is refused. The draft keeps them for the next try.
    let id = ThreadId::new();
    let draft = crate::ids::MediaId::new().0;
    let own = crate::media::MediaOwner::Draft(draft.clone());
    let new = crate::media::NewMedia::new("a.txt", crate::event::MediaOrigin::User);
    let media = h.svc.media().add_bytes(&own, b"x", new).unwrap();
    let with_pictures = StartThreadRequest { thread_id: Some(id.clone()), ..request(None) };
    // Refused before anything was made for it, and by its first message.
    let unknown = StartThreadRequest { project_id: "none".into(), cwd: None, ..with_pictures.clone() };
    for (request, code) in [(unknown, ChatErrorCode::Refused), (with_pictures, ChatErrorCode::NotInstalled)] {
        let sent = h.svc.media().copy_draft(&draft, std::slice::from_ref(&media.id), &id).unwrap();
        assert_eq!(sent, std::slice::from_ref(&media));
        assert!(h.svc.shared.dirs.media_dir().join(&id.0).exists());
        assert_eq!(h.svc.start(request).await.unwrap_err().code, code);
        assert!(!h.svc.shared.dirs.media_dir().join(&id.0).exists());
    }
    assert!(h.svc.media().get(&own, &media.id).is_some_and(|kept| kept.path.is_some()));
}

/// Its sender heard "Ok" and has the message no more. The refused one is still with the caller of the start.
#[tokio::test(start_paused = true)]
async fn a_message_that_a_new_thread_took_stays_when_its_first_one_is_refused() {
    for (worktree, live) in [(true, false), (false, false), (true, true)] {
        let h = harness(AdapterCaps::all());
        h.deps.set_searching(true);
        let request = StartThreadRequest {
            project_id: "p1".into(),
            provider: Some(pid("claude")),
            worktree,
            initial_message: Some(input("first")),
            ..Default::default()
        };
        let svc = h.svc.clone();
        let starting = tokio::spawn(async move { svc.start(request).await });
        h.settle_for(Duration::from_secs(1)).await;
        let id = h.svc.list(&ThreadFilter::default())[0].id.clone();
        h.svc.send(&id, input("second"), SendMode::Queue).await.unwrap();
        h.deps.set_binary(None);
        if live {
            // The search takes too long for the first message only.
            h.settle_for(Duration::from_secs(8)).await;
            h.deps.set_binary(Some("fake-provider"));
        }
        h.deps.set_searching(false);
        starting.await.unwrap().unwrap_err();
        h.settle().await;
        assert_eq!(h.thread(&id).worktree.is_some(), worktree);
        assert!(h.deps.removals.lock().is_empty());
        if !live {
            assert_eq!(shown_queue(&h, &id).iter().map(|m| m.text.as_str()).collect::<Vec<_>>(), ["second"]);
            h.deps.set_binary(Some("fake-provider"));
            h.svc.send(&id, input("third"), SendMode::Queue).await.unwrap();
            h.settle().await;
        }
        let sent: Vec<_> = h.calls().into_iter().filter(|call| call.starts_with("send:")).collect();
        assert_eq!(sent.iter().filter(|call| call.ends_with(":second")).count(), 1, "{sent:?}");
        assert!(!sent.iter().any(|call| call.ends_with(":first")), "{sent:?}");
    }
}

#[tokio::test(start_paused = true)]
async fn an_automation_is_refused_in_an_untrusted_folder_and_the_thread_says_so() {
    let (h, ..) = asking_harness();
    let t = h.started_thread().await.id;
    let origins = [TurnOrigin::Routine, TurnOrigin::Workflow, TurnOrigin::Wait, TurnOrigin::Agent, TurnOrigin::Conductor];
    for (n, origin) in origins.into_iter().enumerate() {
        let refused = h.svc.send_as(&t, input("go"), SendMode::Queue, origin).await.unwrap_err();
        assert_eq!(refused.code, ChatErrorCode::FolderUntrusted);
        assert!(refused.message.starts_with("Nic się nie uruchomiło"), "the text of the user's language: {}", refused.message);
        h.settle().await;
        assert_eq!(folder_notices(&h, &t), n + 1);
    }
    assert!(h.calls().is_empty() && shown_queue(&h, &t).is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_resume_and_a_branch_ask_too() {
    let (h, trust, root, _store) = asking_harness();
    trust.trust(&root).unwrap();
    let t = h.thread_after_one_turn("s-1").await.id;
    h.svc.close(&t).await.unwrap();
    let started = h.calls().len();
    trust.remove(&root).unwrap();
    let branch = h.svc.branch(&t, None).await.unwrap().id;
    for thread in [&t, &branch] {
        let refused = h.svc.send(thread, input("again"), SendMode::Queue).await.unwrap_err();
        assert_eq!(refused.code, ChatErrorCode::FolderUntrusted);
    }
    h.settle().await;
    assert_eq!(h.calls().len(), started);
    trust.trust(&root).unwrap();
    h.svc.send(&t, input("again"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert_eq!(h.calls()[started..], ["start:resume=s-1", "send:queue:again"]);
}

#[tokio::test(start_paused = true)]
async fn a_queued_message_waits_when_the_folder_is_not_trusted_any_more() {
    let (h, trust, root, _store) = asking_harness();
    trust.trust(&root).unwrap();
    let t = queued_thread(&h, &["one", "two"]).await;
    // The next message needs a new process.
    h.factory.set_model_result(false);
    h.svc.set_model(&t, ModelChoice::model(Some("opus".into()))).await.unwrap();
    trust.remove(&root).unwrap();
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    assert_eq!(h.calls(), ["start", "send:queue:one", "set_model:opus", "stop"]);
    let queue = shown_queue(&h, &t);
    assert_eq!((queue.len(), folder_notices(&h, &t)), (1, 1));
    // "Send now" asks as well, and the message stays where it is.
    let refused = h.svc.send_queued(&t, queue[0].id.clone()).await.unwrap_err();
    assert_eq!((refused.code, shown_queue(&h, &t).len()), (ChatErrorCode::FolderUntrusted, 1));
    trust.trust(&root).unwrap();
    h.svc.send_queued(&t, queue[0].id.clone()).await.unwrap();
    h.settle().await;
    assert_eq!(
        h.calls()[4..],
        ["start:resume=".to_string() + &h.thread(&t).provider_session_id.unwrap(), "send:queue:two".into()]
    );
}

#[tokio::test(start_paused = true)]
async fn a_channel_does_not_get_a_message_in_an_untrusted_folder() {
    use futures::FutureExt;
    use futures::future::BoxFuture;

    use crate::adapter::UserInput;
    use crate::orchestration::{SendDecision, SendInterceptor};
    use crate::thread::ChatThread;

    struct Never;

    impl SendInterceptor for Never {
        fn intercept(&self, _: &ChatThread, _: &UserInput) -> BoxFuture<'static, SendDecision> {
            async { panic!("the members would start") }.boxed()
        }
    }

    let (h, ..) = asking_harness();
    h.svc.set_interceptor(std::sync::Arc::new(Never));
    let request = StartThreadRequest {
        project_id: "p1".into(),
        provider: Some(pid("claude")),
        channel_id: Some("ch".into()),
        ..Default::default()
    };
    let t = h.svc.start(request).await.unwrap().id;
    assert_eq!(h.svc.send(&t, input("hi"), SendMode::Queue).await.unwrap_err().code, ChatErrorCode::FolderUntrusted);
}

#[tokio::test(start_paused = true)]
async fn an_acp_agent_needs_trust_in_the_folder_of_the_project_too() {
    let (h, trust, root, _store) = asking_harness();
    let elsewhere = tempfile::tempdir().unwrap();
    trust.trust(&crate::trust::UntrustedFolder::of(elsewhere.path()).unwrap().path).unwrap();
    for (provider, starts) in [("claude", true), ("gemini", false)] {
        let request = StartThreadRequest {
            project_id: "p1".into(),
            provider: Some(pid(provider)),
            cwd: Some(elsewhere.path().to_string_lossy().into_owned()),
            ..Default::default()
        };
        let t = h.svc.start(request).await.unwrap().id;
        assert_eq!(h.svc.send(&t, input("hi"), SendMode::Queue).await.is_ok(), starts, "{provider}, {root}");
        h.settle().await;
    }
    assert_eq!(h.calls(), ["start", "send:queue:hi"]);
}

#[tokio::test(start_paused = true)]
async fn gemini_hears_of_the_trust_only_when_it_starts_in_a_trusted_folder() {
    const NAME: &str = "GEMINI_CLI_TRUST_WORKSPACE";
    let (h, trust, root, _store) = asking_harness();
    let start = |provider: &str| {
        h.svc.start(StartThreadRequest { project_id: "p1".into(), provider: Some(pid(provider)), ..Default::default() })
    };
    let t = start("gemini").await.unwrap().id;
    assert_eq!(h.svc.send(&t, input("hi"), SendMode::Queue).await.unwrap_err().code, ChatErrorCode::FolderUntrusted);
    h.settle().await;
    assert!(h.factory.specs().is_empty());
    trust.trust(&root).unwrap();
    // Sign-in checks and model lists run with this one.
    let deps: &dyn crate::service::ChatDeps = &*h.deps;
    assert!(deps.spawn_env(&pid("gemini")).iter().all(|(name, _)| name != NAME));
    h.svc.send(&t, input("hi"), SendMode::Queue).await.unwrap();
    for provider in ["claude", "cursor"] {
        let t = start(provider).await.unwrap().id;
        h.svc.send(&t, input("hi"), SendMode::Queue).await.unwrap();
    }
    h.deps.set_env(NAME, "false");
    let t = start("gemini").await.unwrap().id;
    h.svc.send(&t, input("hi"), SendMode::Queue).await.unwrap();
    h.settle().await;
    let told = |spec: &crate::adapter::SessionSpec| {
        let values: Vec<String> = spec.env.iter().filter(|(name, _)| name == NAME).map(|(_, v)| v.clone()).collect();
        (spec.provider.as_str().to_string(), values.join(","))
    };
    let told: Vec<_> = h.factory.specs().iter().map(told).collect();
    let expected = [("gemini", "true"), ("claude", ""), ("cursor", ""), ("gemini", "false")];
    assert_eq!(told, expected.map(|(provider, value)| (provider.to_string(), value.to_string())), "the user's own value stays");
}

#[tokio::test(start_paused = true)]
async fn a_folder_that_is_gone_is_not_asked_about() {
    let (h, _, root, _store) = asking_harness();
    let t = h.started_thread().await.id;
    std::fs::remove_dir(root).unwrap();
    let refused = h.svc.send(&t, input("hi"), SendMode::Queue).await.unwrap_err();
    assert_eq!((refused.code, refused.key.as_deref()), (ChatErrorCode::Refused, Some(crate::notices::FOLDER_UNREADABLE)));
    assert!(h.calls().is_empty());
}

/// The message the window shows as the one whose session starts, as the last event says.
fn shown_starting(h: &Harness, t: &ThreadId) -> Option<String> {
    let starting = |e| if let ThreadEvent::Starting { message, .. } = e { Some(message.map(|m| m.text)) } else { None };
    h.events(t).into_iter().rev().find_map(starting).flatten()
}

/// The same for a window that opens the thread now.
async fn read_starting(h: &Harness, t: &ThreadId) -> Option<String> {
    let last = h.svc.read(t, None).await.unwrap().events.pop().map(|e| e.event);
    if let Some(ThreadEvent::Starting { message, .. }) = last { message.map(|m| m.text) } else { None }
}

fn in_worktree(text: &str) -> StartThreadRequest {
    StartThreadRequest {
        project_id: "p1".into(),
        provider: Some(pid("claude")),
        worktree: true,
        initial_message: Some(input(text)),
        ..Default::default()
    }
}

/// The app sends into an archived helper so: its worktree is a part of the start.
fn sent_back(h: &Harness, t: &ThreadId, text: &str) -> tokio::task::JoinHandle<Result<(), ChatError>> {
    let (svc, back, id, message) = (h.svc.clone(), h.svc.clone(), t.clone(), input(text));
    let of = t.clone();
    let before = async move { back.bring_back_in_worktree(&of).await }.boxed();
    tokio::spawn(async move { svc.send_after(&id, message, SendMode::Queue, before).await })
}

const PHASES: [&str; 3] = ["worktree", "search", "session"];

/// A new thread whose start stays in `phase`.
async fn start_that_waits(h: &Harness, phase: &str) -> (ThreadId, tokio::task::JoinHandle<Result<ChatThread, ChatError>>) {
    match phase {
        "worktree" => h.deps.delay_creation(Duration::from_secs(120)),
        "search" => h.deps.set_searching(true),
        _ => h.factory.delay_start(Duration::from_secs(120)),
    }
    let id = ThreadId::new();
    let request = StartThreadRequest { thread_id: Some(id.clone()), worktree: phase == "worktree", ..in_worktree("work") };
    let svc = h.svc.clone();
    let started = tokio::spawn(async move { svc.start(request).await });
    h.settle_for(Duration::from_secs(1)).await;
    (id, started)
}

#[tokio::test(start_paused = true)]
async fn a_message_shows_from_the_send_until_its_turn_begins() {
    for phase in PHASES {
        let h = harness(AdapterCaps::all());
        let (t, started) = start_that_waits(&h, phase).await;
        assert_eq!((h.thread(&t).status, h.thread(&t).title.as_str()), (ThreadStatus::Starting, "work"), "{phase}");
        assert_eq!(shown_starting(&h, &t).as_deref(), Some("work"), "{phase}");
        assert_eq!(read_starting(&h, &t).await.as_deref(), Some("work"), "{phase}");
        // It is in no queue, also when the window writes one.
        assert!(shown_queue(&h, &t).is_empty(), "{phase}");
        h.deps.set_searching(false);
        h.settle_for(Duration::from_secs(300)).await;
        started.await.unwrap().unwrap();
        assert_eq!((shown_starting(&h, &t), read_starting(&h, &t).await), (None, None), "{phase}");
        assert_eq!(shown_messages(&h, &t), ["work"], "{phase}");
        let log = std::fs::read_to_string(crate::store::ChatDirs::in_data_dir(h.dir.path()).log(&t)).unwrap();
        assert!(!log.contains("\"starting\""), "{phase}: the log keeps no such event");
    }
}

#[tokio::test(start_paused = true)]
async fn a_stop_in_any_phase_of_a_start_puts_the_message_into_the_queue() {
    for phase in PHASES {
        let h = harness(AdapterCaps::all());
        let (t, started) = start_that_waits(&h, phase).await;
        let asked = tokio::time::Instant::now();
        h.svc.interrupt(&t).await.unwrap();
        started.await.unwrap().unwrap();
        assert!(asked.elapsed() < Duration::from_secs(1), "{phase}");
        h.settle().await;
        assert_eq!(shown_starting(&h, &t), None, "{phase}");
        let texts: Vec<String> = shown_queue(&h, &t).into_iter().map(|m| m.text).collect();
        assert_eq!(texts, ["work"], "{phase}");
        assert!(!matches!(h.thread(&t).status, ThreadStatus::Starting | ThreadStatus::Resuming), "{phase}");
        h.deps.set_searching(false);
        h.settle_for(Duration::from_secs(300)).await;
        assert!(!h.calls().iter().any(|c| c.starts_with("send")), "{phase}: {:?}", h.calls());
        // Git made one worktree, which the thread has.
        h.svc.send(&t, input("go on"), SendMode::Queue).await.unwrap();
        h.settle_for(Duration::from_secs(300)).await;
        assert_eq!(h.deps.creations.lock().len(), usize::from(phase == "worktree"), "{phase}");
        assert_eq!(h.thread(&t).worktree.is_some(), phase == "worktree", "{phase}");
        assert!(h.calls().iter().any(|c| c == "send:queue:work"), "{phase}: {:?}", h.calls());
    }
}

#[tokio::test(start_paused = true)]
async fn a_message_of_a_program_says_so_while_its_session_starts() {
    for (origin, said) in [(TurnOrigin::Routine, Some(TurnOrigin::Routine)), (TurnOrigin::User, None)] {
        let h = harness(AdapterCaps::all());
        let t = h.started_thread().await.id;
        h.deps.set_searching(true);
        let (svc, id) = (h.svc.clone(), t.clone());
        let sent = tokio::spawn(async move { svc.send_as(&id, input("digest"), SendMode::Queue, origin).await });
        h.settle_for(Duration::from_secs(1)).await;
        let shown =
            |event| if let ThreadEvent::Starting { message, origin } = event { Some((message.is_some(), origin)) } else { None };
        assert_eq!(h.events(&t).into_iter().rev().find_map(shown), Some((true, said)));
        let last = h.svc.read(&t, None).await.unwrap().events.pop().and_then(|e| shown(e.event));
        assert_eq!(last, Some((true, said)), "also for a window that opens the thread now");
        h.deps.set_searching(false);
        h.settle_for(Duration::from_secs(300)).await;
        sent.await.unwrap().unwrap();
    }
}

#[tokio::test(start_paused = true)]
async fn a_refused_start_takes_the_message_off_the_screen_again() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await.id;
    h.deps.set_searching(true);
    let (svc, id) = (h.svc.clone(), t.clone());
    let sent = tokio::spawn(async move { svc.send(&id, input("hello"), SendMode::Queue).await });
    h.settle_for(Duration::from_secs(1)).await;
    assert_eq!(shown_starting(&h, &t).as_deref(), Some("hello"));
    h.deps.set_binary(None);
    h.deps.set_searching(false);
    assert_eq!(sent.await.unwrap().unwrap_err().code, ChatErrorCode::NotInstalled);
    h.settle().await;
    assert_eq!((shown_starting(&h, &t), read_starting(&h, &t).await), (None, None));
    assert!(shown_queue(&h, &t).is_empty() && shown_messages(&h, &t).is_empty());
    assert_eq!((h.thread(&t).status, h.thread(&t).title.as_str()), (ThreadStatus::Idle, ""));
}

#[tokio::test(start_paused = true)]
async fn a_thread_id_of_the_caller_is_a_new_uuid() {
    let h = harness(AdapterCaps::all());
    let request = |id: &str| StartThreadRequest {
        project_id: "p1".into(),
        provider: Some(pid("claude")),
        thread_id: Some(ThreadId(id.into())),
        ..Default::default()
    };
    let id = ThreadId::new();
    assert_eq!(h.svc.start(request(&id.0)).await.unwrap().id, id);
    for taken in [id.0.as_str(), "../../settings", "", &id.0.to_uppercase()] {
        assert_eq!(h.svc.start(request(taken)).await.unwrap_err().code, ChatErrorCode::Refused, "{taken}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_quit_while_git_makes_the_worktree_loses_neither_the_message_nor_the_folder() {
    // Longer than the test: the quit ends Git.
    const NEVER: Duration = Duration::from_secs(1_000_000);
    for new in [true, false] {
        let h = harness(AdapterCaps::all());
        let id = if new {
            h.deps.delay_creation(NEVER);
            let (svc, id) = (h.svc.clone(), ThreadId::new());
            let request = StartThreadRequest { thread_id: Some(id.clone()), ..in_worktree("work") };
            tokio::spawn(async move { svc.start(request).await });
            id
        } else {
            let id = h.svc.start(in_worktree("first")).await.unwrap().id;
            h.settle().await;
            h.svc.archive(&id, true).await.unwrap();
            h.deps.delay_creation(NEVER);
            sent_back(&h, &id, "work");
            id
        };
        h.settle_for(Duration::from_secs(1)).await;
        let made = h.deps.creations.lock().last().cloned().unwrap();
        let removals = h.deps.removals.lock().len();
        let h = next_run(h, false).await;
        h.deps.delay_creation(Duration::ZERO);
        let texts: Vec<String> = read_queue(&h, &id).await.into_iter().map(|m| m.text).collect();
        assert_eq!(texts, ["work"], "new: {new}");
        let due = h.thread(&id).worktree_due.and_then(|due| due.chosen).map(|w| w.path);
        assert_eq!((due, h.thread(&id).archived), (Some(made.clone()), !new), "new: {new}");
        // Its next message goes on where the quit cut it short.
        sent_back(&h, &id, "go on").await.unwrap().unwrap();
        h.settle().await;
        assert_eq!(h.deps.removals.lock()[removals..], [made], "new: {new}");
        let thread = h.thread(&id);
        assert_eq!(
            (thread.archived, thread.worktree_due.is_none(), thread.worktree.is_some()),
            (false, true, true),
            "new: {new}"
        );
        assert!(h.calls().iter().any(|c| c == "send:queue:work"), "new: {new}: {:?}", h.calls());
    }
}

#[tokio::test(start_paused = true)]
async fn a_message_into_an_archived_helper_shows_while_git_works_and_can_be_stopped() {
    let h = harness(AdapterCaps::all());
    let t = h.svc.start(in_worktree("first")).await.unwrap().id;
    h.settle().await;
    h.svc.archive(&t, true).await.unwrap();
    h.deps.delay_creation(Duration::from_secs(60));
    let sent = sent_back(&h, &t, "again");
    h.settle_for(Duration::from_secs(1)).await;
    assert_eq!(read_starting(&h, &t).await.as_deref(), Some("again"));
    assert!(matches!(h.thread(&t).status, ThreadStatus::Starting | ThreadStatus::Resuming));
    assert_eq!(h.svc.starting().len(), 1);
    h.svc.interrupt(&t).await.unwrap();
    sent.await.unwrap().unwrap();
    assert!(h.svc.starting().is_empty());
    h.settle_for(Duration::from_secs(120)).await;
    // Nobody waited for the worktree any more.
    let thread = h.thread(&t);
    assert_eq!((thread.archived, thread.worktree, thread.worktree_due), (true, None, None));
    assert_eq!(h.deps.removals.lock().len(), 2);
    let texts: Vec<String> = read_queue(&h, &t).await.into_iter().map(|m| m.text).collect();
    assert_eq!(texts, ["again"]);

    // A refusal goes to the caller, who still has the text.
    h.svc.set_queue(&t, vec![]).await.unwrap();
    h.deps.fail_creation(Some("no space left"));
    assert!(sent_back(&h, &t, "once more").await.unwrap().unwrap_err().message.contains("no space left"));
    h.settle().await;
    assert!(read_queue(&h, &t).await.is_empty() && shown_starting(&h, &t).is_none());
    assert!(h.thread(&t).archived);
    h.deps.fail_creation(None);
    sent_back(&h, &t, "once more").await.unwrap().unwrap();
    h.settle().await;
    assert_eq!((h.thread(&t).archived, h.thread(&t).worktree.is_some()), (false, true));
    assert_eq!(shown_messages(&h, &t), ["first", "once more"]);
}

/// The chat of an archived thread offers to remove a worktree it has.
#[tokio::test(start_paused = true)]
async fn a_worktree_that_was_made_for_nothing_is_the_one_of_the_thread_only_when_it_stays() {
    use crate::service::WorktreeRemoval;

    for stays in [false, true] {
        let h = harness(AdapterCaps::all());
        let t = h.svc.start(in_worktree("first")).await.unwrap().id;
        h.settle().await;
        h.svc.archive(&t, true).await.unwrap();
        let before = h.deps.removals.lock().len();
        h.deps.delay_creation(Duration::from_secs(60));
        h.deps.delay_removal(Duration::from_secs(60));
        if stays {
            h.deps.set_removal(Ok(WorktreeRemoval::KeptContents));
        }
        let sent = sent_back(&h, &t, "again");
        h.settle_for(Duration::from_secs(1)).await;
        h.svc.interrupt(&t).await.unwrap();
        sent.await.unwrap().unwrap();
        h.settle_for(Duration::from_secs(90)).await;
        assert_eq!(h.deps.removals.lock().len(), before + 1, "it is being removed");
        assert_eq!((h.thread(&t).archived, h.thread(&t).worktree), (true, None), "stays: {stays}");
        h.settle_for(Duration::from_secs(90)).await;
        let thread = h.thread(&t);
        assert_eq!((thread.archived, thread.worktree.is_some(), thread.worktree_due), (true, stays, None), "stays: {stays}");
        assert_eq!(h.deps.removals.lock().len(), before + 1, "stays: {stays}");
        let told = notice_keys(&h, &t).iter().filter(|key| *key == crate::notices::WORKTREE_CONTENTS).count();
        assert_eq!(told, usize::from(stays));
    }
}

/// The same for one that comes back: it leaves the archive with the change that gives it the new worktree.
#[tokio::test(start_paused = true)]
async fn no_archived_thread_shows_the_worktree_it_comes_back_into() {
    use crate::service::WorktreeRemoval;

    for (refused, stays) in [(false, false), (true, false), (true, true)] {
        let h = harness(AdapterCaps::all());
        let t = h.svc.start(in_worktree("first")).await.unwrap().id;
        h.settle().await;
        h.svc.archive(&t, true).await.unwrap();
        let before = h.deps.removals.lock().len();
        h.deps.delay_creation(Duration::from_secs(5));
        h.deps.delay_removal(Duration::from_secs(5));
        if stays {
            h.deps.set_removal(Ok(WorktreeRemoval::KeptContents));
        }
        let seen = std::sync::Arc::new(parking_lot::Mutex::new(Vec::new()));
        let sink = seen.clone();
        h.svc.on_threads(std::sync::Arc::new(move |changed: &[ChatThread], _: &[String]| {
            sink.lock().extend(changed.iter().map(|t| (t.archived, t.worktree.is_some())));
        }));
        let (back, ()) = tokio::join!(h.svc.bring_back_in_worktree(&t), async {
            h.settle_for(Duration::from_secs(1)).await;
            if refused {
                h.deps.remove_project("p1");
            }
            h.settle_for(Duration::from_secs(6)).await;
            // Git is done, and the one that nobody takes is being removed.
            assert!(!seen.lock().contains(&(true, true)), "refused: {refused}, stays: {stays}: {:?}", seen.lock());
        });
        h.settle().await;
        assert_eq!(back.is_err(), refused);
        let thread = h.thread(&t);
        assert_eq!((thread.archived, thread.worktree.is_some(), thread.worktree_due), (refused, !refused || stays, None));
        assert_eq!(seen.lock().contains(&(true, true)), stays, "refused: {refused}");
        assert_eq!(h.deps.removals.lock().len() - before, usize::from(refused), "stays: {stays}");
        let told = notice_keys(&h, &t).iter().filter(|key| *key == crate::notices::WORKTREE_CONTENTS).count();
        assert_eq!(told, usize::from(stays), "refused: {refused}");
    }
}

/// Else it would work in the folder of the project before the window sends the message and brings the thread back.
#[tokio::test(start_paused = true)]
async fn an_edit_of_the_queue_starts_nothing_in_an_archived_thread() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await.id;
    h.svc.archive(&t, true).await.unwrap();
    let later =
        QueuedMessage { id: "m".into(), text: "later".into(), attachments: vec![], created_at: 1, unseen: vec![], parked: false };
    h.svc.set_queue(&t, vec![later]).await.unwrap();
    h.settle().await;
    assert!(h.calls().is_empty(), "{:?}", h.calls());
    let (svc, of) = (h.svc.clone(), t.clone());
    let before = async move { svc.bring_back_in_worktree(&of).await }.boxed();
    h.svc.send_queued_after(&t, "m".into(), before).await.unwrap();
    h.settle().await;
    let thread = h.thread(&t);
    assert_eq!((thread.archived, thread.worktree.is_some()), (false, true));
    assert_eq!(h.calls(), ["start", "send:queue:later"]);
}

/// A picture that was never sent, and that nothing shows any more.
#[tokio::test(start_paused = true)]
async fn the_picture_of_a_message_that_leaves_the_queue_goes_with_it() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await.id;
    h.factory.push_turn(vec![ScriptStep::Hold]);
    h.svc.send(&t, input("work"), SendMode::Queue).await.unwrap();
    h.settle().await;
    let [gone, small, stays] = ["gone", "small", "stays"].map(|name| kept(&h, &t, name, name));
    let with = |id: &str, media: &ChatMedia, small: Option<&ChatMedia>| QueuedMessage {
        id: id.into(),
        text: id.into(),
        created_at: 0,
        unseen: vec![],
        parked: false,
        attachments: vec![Attachment {
            kind: AttachmentKind::Image,
            path: media.name.clone(),
            mime: None,
            media: Some(media.clone()),
            small: small.cloned(),
            copy: None,
        }],
    };
    let queue = vec![with("a", &gone, Some(&small)), with("b", &stays, None)];
    h.svc.set_queue(&t, queue.clone()).await.unwrap();
    // Moved and edited, not removed.
    let edited = QueuedMessage { text: "edited".into(), ..queue[0].clone() };
    h.svc.set_queue(&t, vec![queue[1].clone(), edited]).await.unwrap();
    h.settle().await;
    let has = |media: &ChatMedia| {
        let stored = h.svc.media().get(&crate::media::MediaOwner::from(&t), &media.id);
        stored.is_some_and(|stored| stored.path.is_some())
    };
    assert_eq!([&gone, &small, &stays].map(has), [true; 3]);
    let left = async |expected: [bool; 3]| {
        for _ in 0..500 {
            if [&gone, &small, &stays].map(has) == expected {
                break;
            }
            // On the disk, in a thread of its own.
            std::thread::sleep(Duration::from_millis(10));
            tokio::task::yield_now().await;
        }
        assert_eq!([&gone, &small, &stays].map(has), expected);
    };
    h.svc.set_queue(&t, queue[1..].to_vec()).await.unwrap();
    left([false, false, true]).await;
    h.svc.archive(&t, true).await.unwrap();
    left([false; 3]).await;
}

#[tokio::test(start_paused = true)]
async fn a_new_thread_without_its_worktree_leaves_nothing_behind() {
    for message in [true, false] {
        let h = harness(AdapterCaps::all());
        h.deps.fail_creation(Some("a hook failed"));
        let mut request = in_worktree("work");
        request.initial_message = request.initial_message.filter(|_| message);
        let refused = h.svc.start(request).await.unwrap_err();
        assert!(refused.message.contains("a hook failed"));
        assert!(h.svc.list(&ThreadFilter { include_archived: true, ..Default::default() }).is_empty());
        assert_eq!(*h.deps.removals.lock(), *h.deps.creations.lock(), "message: {message}");
    }
}

/// `undo_start` holds what the start of the second message waits for.
#[tokio::test(start_paused = true)]
async fn a_second_message_goes_on_when_the_start_of_the_thread_is_taken_back() {
    for stopped in [true, false] {
        let h = harness(AdapterCaps::all());
        h.deps.delay_creation(Duration::from_secs(60));
        if !stopped {
            h.deps.fail_creation(Some("a hook failed"));
        }
        let (svc, id) = (h.svc.clone(), ThreadId::new());
        let request = StartThreadRequest { thread_id: Some(id.clone()), origin: Some(TurnOrigin::Agent), ..in_worktree("first") };
        let started = tokio::spawn(async move { svc.start(request).await });
        h.settle_for(Duration::from_secs(1)).await;
        if stopped {
            assert_eq!(h.svc.stop_agent_started().await, 1);
        }
        let (svc, of) = (h.svc.clone(), id.clone());
        let sent = tokio::spawn(async move { svc.send(&of, input("second"), SendMode::Queue).await });
        h.settle_for(Duration::from_secs(30)).await;
        // The next creation works.
        h.deps.fail_creation(None);
        h.settle_for(Duration::from_secs(300)).await;
        assert!(started.is_finished() && sent.is_finished(), "stopped: {stopped}");
        assert!(started.await.unwrap().is_err());
        sent.await.unwrap().unwrap();
        // Whoever started it has the first message.
        assert_eq!(shown_messages(&h, &id), ["second"], "stopped: {stopped}");
        let thread = h.thread(&id);
        assert_eq!((thread.title.as_str(), thread.status), ("second", ThreadStatus::Idle), "stopped: {stopped}");
        assert!(thread.worktree.is_some() && h.svc.starting().is_empty(), "stopped: {stopped}");
    }
}

/// Most of its files are missing: an agent that works there would commit that they are deleted.
#[tokio::test(start_paused = true)]
async fn a_worktree_git_did_not_finish_never_becomes_the_one_of_the_thread() {
    use crate::notices::WORKTREE_UNFINISHED;
    use crate::service::WorktreeRemoval;

    for quit in [true, false] {
        let mut h = harness(AdapterCaps::all());
        let id = h.svc.start(in_worktree("first")).await.unwrap().id;
        h.settle().await;
        h.svc.archive(&id, true).await.unwrap();
        let root = h.thread(&id).cwd;
        h.deps.set_removal(Ok(WorktreeRemoval::KeptUnsafe));
        if quit {
            h.deps.delay_creation(Duration::from_secs(1_000_000));
            sent_back(&h, &id, "work");
            h.settle_for(Duration::from_secs(1)).await;
            h = next_run(h, false).await;
            h.deps.delay_creation(Duration::ZERO);
            h.svc.archive(&id, true).await.unwrap();
        } else {
            h.deps.fail_creation(Some("Git took too long"));
            sent_back(&h, &id, "work").await.unwrap().unwrap_err();
            h.deps.fail_creation(None);
        }
        h.settle().await;
        let thread = h.thread(&id);
        assert_eq!((thread.archived, thread.worktree, thread.cwd), (true, None, root), "quit: {quit}");
        assert!(thread.worktree_due.is_some_and(|due| due.chosen.is_some()), "quit: {quit}");
        assert!(notice_keys(&h, &id).iter().all(|key| key == WORKTREE_UNFINISHED), "quit: {quit}");
        assert!(!notice_keys(&h, &id).is_empty(), "quit: {quit}");

        let made = h.deps.creations.lock().len();
        sent_back(&h, &id, "go on").await.unwrap().unwrap();
        h.settle().await;
        assert_eq!(h.deps.creations.lock().len(), made + 1, "quit: {quit}");
        let thread = h.thread(&id);
        assert_eq!((thread.worktree_due, thread.worktree.map(|w| w.path)), (None, Some(thread.cwd)), "quit: {quit}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_start_that_is_taken_back_tries_the_worktree_that_stayed_once_more() {
    use crate::service::WorktreeRemoval;

    for answer in [Err("a program holds it".to_string()), Ok(WorktreeRemoval::FolderStays)] {
        let h = harness(AdapterCaps::all());
        h.deps.fail_creation(Some("Git took too long"));
        h.deps.set_removal(answer);
        h.svc.start(in_worktree("work")).await.unwrap_err();
        assert!(h.svc.list(&ThreadFilter { include_archived: true, ..Default::default() }).is_empty());
        let made = h.deps.creations.lock()[0].clone();
        assert_eq!(*h.deps.removals.lock(), [made.clone(), made]);
        assert_eq!(*h.deps.unfinished_removals.lock(), *h.deps.removals.lock());
    }
}

#[tokio::test(start_paused = true)]
async fn an_archived_thread_names_the_folder_that_stays_of_a_worktree_git_did_not_finish() {
    let h = harness(AdapterCaps::all());
    let id = h.svc.start(in_worktree("first")).await.unwrap().id;
    h.settle().await;
    h.svc.archive(&id, true).await.unwrap();
    h.settle().await;
    assert!(h.deps.unfinished_removals.lock().is_empty(), "its agent worked there");
    h.deps.fail_creation(Some("Git took too long"));
    h.deps.set_removal(Ok(crate::service::WorktreeRemoval::FolderStays));
    sent_back(&h, &id, "work").await.unwrap().unwrap_err();
    h.settle().await;
    assert_eq!(notice_keys(&h, &id), [crate::notices::WORKTREE_FOLDER]);
    assert_eq!((h.thread(&id).archived, h.thread(&id).worktree_due), (true, None));
}

/// Gives every message to others, from the queue only one that begins with a mention, and keeps what became of it.
#[derive(Default)]
struct ToOthers(std::sync::Arc<parking_lot::Mutex<Vec<String>>>);

impl crate::orchestration::SendInterceptor for ToOthers {
    fn intercept(
        &self,
        _: &ChatThread,
        _: &crate::adapter::UserInput,
    ) -> futures::future::BoxFuture<'static, crate::orchestration::SendDecision> {
        async { crate::orchestration::SendDecision::Handled }.boxed()
    }

    fn handled(&self, _: &ChatThread, input: &crate::adapter::UserInput) -> futures::future::BoxFuture<'static, ()> {
        self.0.lock().push(format!("handled {}", input.text));
        async {}.boxed()
    }

    fn refused(&self, _: &ChatThread, input: &crate::adapter::UserInput) {
        self.0.lock().push(format!("refused {}", input.text));
    }

    fn hand_out(&self, _: &ChatThread, input: &crate::adapter::UserInput) -> Option<crate::orchestration::HandOut> {
        let (told, line) = (self.0.clone(), format!("handed {}", input.text));
        let hand_out = move || {
            told.lock().push(line);
            async {}.boxed()
        };
        input.text.starts_with('@').then(|| Box::new(hand_out) as crate::orchestration::HandOut)
    }
}

/// Lets every message through; the thread has something to wait for first, which counts what ended.
struct Prepares(std::sync::Arc<std::sync::atomic::AtomicUsize>);

impl crate::orchestration::SendInterceptor for Prepares {
    fn intercept(
        &self,
        _: &ChatThread,
        _: &crate::adapter::UserInput,
    ) -> futures::future::BoxFuture<'static, crate::orchestration::SendDecision> {
        async { crate::orchestration::SendDecision::Continue }.boxed()
    }

    fn prepare(&self, _: &ChatThread) -> Option<futures::future::BoxFuture<'static, ()>> {
        let ended = self.0.clone();
        let work = async move {
            tokio::time::sleep(Duration::from_secs(60)).await;
            ended.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        };
        Some(work.boxed())
    }
}

/// What the conductor does before the lead begins is a part of the start: the message is on the screen and on the disk.
#[tokio::test(start_paused = true)]
async fn a_message_to_a_channel_shows_while_the_start_is_prepared() {
    for end in ["done", "stopped", "quit"] {
        let h = harness(AdapterCaps::all());
        let ended = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        h.svc.set_interceptor(std::sync::Arc::new(Prepares(ended.clone())));
        let request =
            StartThreadRequest { channel_id: Some("c".into()), worktree: false, initial_message: None, ..in_worktree("") };
        let t = h.svc.start(request).await.unwrap().id;
        let (svc, of) = (h.svc.clone(), t.clone());
        let sent = tokio::spawn(async move { svc.send(&of, input("one"), SendMode::Queue).await });
        h.settle_for(Duration::from_secs(1)).await;
        assert_eq!((read_starting(&h, &t).await.as_deref(), h.thread(&t).status), (Some("one"), ThreadStatus::Starting));
        assert_eq!(saved_queue(&h, &t), ["one"], "{end}");
        match end {
            "stopped" => h.svc.interrupt(&t).await.unwrap(),
            "quit" => drop(next_run(h, false).await),
            _ => {
                h.settle_for(Duration::from_secs(60)).await;
                assert_eq!(h.calls(), ["start", "send:queue:one"]);
                // Its session lives: the next one does not wait.
                h.svc.send(&t, input("two"), SendMode::Queue).await.unwrap();
                h.settle_for(Duration::from_secs(1)).await;
                assert_eq!(h.calls().last().unwrap(), "send:queue:two");
                h.settle_for(Duration::from_secs(60)).await;
                assert_eq!(ended.load(std::sync::atomic::Ordering::Relaxed), 2, "it is done all the same");
                sent.await.unwrap().unwrap();
                continue;
            }
        }
        sent.await.unwrap().unwrap();
        assert_eq!(ended.load(std::sync::atomic::Ordering::Relaxed), 0);
    }
}

/// The app sends a waiting message of an archived helper so.
async fn send_now(h: &Harness, t: &ThreadId, id: String) -> Result<(), ChatError> {
    let (svc, of) = (h.svc.clone(), t.clone());
    let before = async move { svc.bring_back_in_worktree(&of).await }.boxed();
    h.svc.send_queued_after(t, id, before).await
}

/// It was kept in the queue because the user stopped the wait for the archived thread, or unimux quit.
#[tokio::test(start_paused = true)]
async fn a_kept_message_for_others_goes_to_them_and_not_to_the_agent_of_the_thread() {
    for (quit, now) in [(false, true), (true, true), (false, false), (true, false)] {
        let h = harness(AdapterCaps::all());
        let request = StartThreadRequest { channel_id: Some("c".into()), ..in_worktree("first") };
        let id = h.svc.start(request).await.unwrap().id;
        h.settle().await;
        h.svc.archive(&id, true).await.unwrap();
        let others = std::sync::Arc::new(ToOthers::default());
        h.svc.set_interceptor(others.clone());
        h.deps.delay_creation(Duration::from_secs(60));
        let sent = sent_back(&h, &id, "@a work");
        h.settle_for(Duration::from_secs(1)).await;
        let h = if quit { next_run(h, false).await } else { h };
        if !quit {
            h.svc.interrupt(&id).await.unwrap();
        }
        sent.await.unwrap().unwrap();
        h.settle_for(Duration::from_secs(120)).await;
        h.svc.set_interceptor(others.clone());
        others.0.lock().clear();
        let kept = read_queue(&h, &id).await;
        assert_eq!(texts(&kept), ["@a work"]);
        let calls = h.calls().len();

        h.deps.fail_creation(Some("no space left"));
        assert!(send_now(&h, &id, kept[0].id.clone()).await.is_err());
        h.settle().await;
        assert!(others.0.lock().is_empty() && texts(&read_queue(&h, &id).await) == ["@a work"], "it stays for the next try");
        h.deps.fail_creation(None);
        if now {
            send_now(&h, &id, kept[0].id.clone()).await.unwrap();
        } else {
            // It goes out before the next message, which is for the lead.
            h.svc.archive(&id, false).await.unwrap();
            h.svc.send_as(&id, input("plain"), SendMode::Queue, TurnOrigin::User).await.unwrap();
        }
        h.settle().await;
        assert_eq!(*others.0.lock(), ["handed @a work"], "quit: {quit}, now: {now}");
        let shown = shown_messages(&h, &id);
        assert_eq!(shown.iter().filter(|text| *text == "@a work").count(), 1, "{shown:?}");
        let sent: Vec<String> = h.calls().split_off(calls).into_iter().filter(|c| c.starts_with("send")).collect();
        assert_eq!(sent, if now { vec![] } else { vec!["send:queue:plain"] }, "quit: {quit}, now: {now}");
        assert!(read_queue(&h, &id).await.is_empty() && saved_queue(&h, &id).is_empty());
        assert!(!h.thread(&id).archived);
    }
}

/// Right after a stop, or after the thread was archived: its folder is gone from the disk, and Git is not done.
#[tokio::test(start_paused = true)]
async fn a_message_for_others_waits_until_the_old_worktree_is_gone() {
    use crate::service::WorktreeRemoval;

    for (waits_in_queue, is_lost) in [(true, false), (false, false), (true, true), (false, true)] {
        let (h, trust, root, _store) = asking_harness();
        trust.trust(&root).unwrap();
        let request = StartThreadRequest { channel_id: Some("c".into()), initial_message: None, ..in_worktree("") };
        let id = h.svc.start(request).await.unwrap().id;
        let folder = std::path::PathBuf::from(h.thread(&id).worktree.unwrap().path);
        std::fs::create_dir_all(&folder).unwrap();
        let others = std::sync::Arc::new(ToOthers::default());
        h.svc.set_interceptor(others.clone());
        if is_lost {
            // The folder went without unimux: by hand, or it quit before Git was done.
            h.deps.set_removal(Ok(WorktreeRemoval::KeptUnsafe));
        } else {
            h.deps.delay_removal(Duration::from_secs(60));
        }
        let (svc, of) = (h.svc.clone(), id.clone());
        let archived = tokio::spawn(async move { svc.archive(&of, true).await });
        h.settle_for(Duration::from_secs(1)).await;
        std::fs::remove_dir(&folder).unwrap();
        assert!(archived.is_finished() == is_lost && h.thread(&id).worktree.is_some());
        let told = notice_keys(&h, &id);

        if waits_in_queue {
            let work = QueuedMessage {
                id: "m".into(),
                text: "@a work".into(),
                attachments: vec![],
                created_at: 1,
                unseen: vec![],
                parked: false,
            };
            h.svc.set_queue(&id, vec![work]).await.unwrap();
            send_now(&h, &id, "m".into()).await.unwrap();
        } else {
            sent_back(&h, &id, "@a work").await.unwrap().unwrap();
        }
        h.settle_for(Duration::from_secs(120)).await;
        archived.await.unwrap().unwrap();
        let said = if waits_in_queue { "handed @a work" } else { "handled @a work" };
        assert_eq!(*others.0.lock(), [said]);
        let thread = h.thread(&id);
        assert_eq!((thread.archived, thread.worktree.is_some(), notice_keys(&h, &id)), (false, true, told));
        assert_eq!(shown_messages(&h, &id), ["@a work"]);
    }
}

/// A thread of a member of a channel. Its worktree comes with the first message.
async fn member(h: &Harness) -> ThreadId {
    let request = StartThreadRequest {
        worktree: true,
        worktree_later: true,
        automation: Some(crate::orchestration::AutomationOrigin::Conductor { channel_id: "c".into() }),
        origin: Some(TurnOrigin::Conductor),
        initial_message: None,
        ..in_worktree("")
    };
    h.svc.start(request).await.unwrap().id
}

/// The conductor hands out nothing else until it has the answer. A search that ends soon still gives the right one.
#[tokio::test(start_paused = true)]
async fn the_conductor_does_not_wait_for_a_long_search() {
    use crate::orchestration::Withdrawal;
    for installed in [true, false] {
        let h = harness(AdapterCaps::all());
        let t = h.started_thread().await.id;
        h.deps.set_searching(true);
        let before = tokio::time::Instant::now();
        h.svc.send_as(&t, input("task"), SendMode::Queue, TurnOrigin::Conductor).await.unwrap();
        assert!(before.elapsed() < Duration::from_secs(1));
        assert_eq!((h.thread(&t).status, saved_queue(&h, &t)), (ThreadStatus::Starting, vec!["task".to_string()]));
        if !installed {
            h.deps.set_binary(None);
        }
        h.deps.set_searching(false);
        h.settle().await;
        assert_eq!(h.calls().iter().any(|c| c == "send:queue:task"), installed);
        if !installed {
            assert_eq!(h.thread(&t).status, ThreadStatus::Error);
            let gone = h.svc.withdraw(&t, "task".into()).await.unwrap();
            assert_eq!(gone, Withdrawal::Gone { reason: Some("claude is not installed".into()) });
            assert!(saved_queue(&h, &t).is_empty());
        }
    }
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await.id;
    h.deps.set_searching(true);
    h.deps.set_binary(None);
    let found = async {
        tokio::time::sleep(Duration::from_millis(100)).await;
        h.deps.set_searching(false);
    };
    let (sent, ()) = tokio::join!(h.svc.send_as(&t, input("task"), SendMode::Queue, TurnOrigin::Conductor), found);
    assert_eq!(sent.unwrap_err().code, ChatErrorCode::NotInstalled);
    assert!(saved_queue(&h, &t).is_empty());
}

/// Whoever gives the task hears it at once, before Git works for nothing. When the places are gone later the thread says why.
#[tokio::test(start_paused = true)]
async fn a_member_says_at_once_that_no_session_is_free() {
    let h = harness_deps(FakeDeps::default().with_settings(|s| s.max_live_sessions = 1), AdapterCaps::all());
    let (busy, late) = (member(&h).await, member(&h).await);
    h.deps.delay_creation(Duration::from_secs(60));
    h.svc.send_as(&late, input("task"), SendMode::Queue, TurnOrigin::Conductor).await.unwrap();
    h.deps.delay_creation(Duration::ZERO);
    h.factory.push_turn(vec![ScriptStep::Hold]);
    h.svc.send_as(&busy, input("long"), SendMode::Queue, TurnOrigin::Conductor).await.unwrap();
    h.settle().await;
    let t = member(&h).await;
    let made = h.deps.creations.lock().len();
    let refused = h.svc.send_as(&t, input("task"), SendMode::Queue, TurnOrigin::Conductor).await.unwrap_err();
    assert_eq!((refused.code, refused.message.as_str()), (ChatErrorCode::CapReached, "1 live sessions are running"));
    assert!(h.deps.creations.lock().len() == made && saved_queue(&h, &t).is_empty());

    h.settle_for(Duration::from_secs(60)).await;
    let gone = h.svc.withdraw(&late, "task".into()).await.unwrap();
    assert_eq!(gone, crate::orchestration::Withdrawal::Gone { reason: Some("1 live sessions are running".into()) });
    assert_eq!(h.thread(&late).status, ThreadStatus::Idle);
}

/// Git runs hooks of the project: not in a folder the user does not trust any more.
#[tokio::test(start_paused = true)]
async fn no_worktree_is_made_in_a_folder_that_lost_the_trust() {
    let (h, trust, root, _store) = asking_harness();
    trust.trust(&root).unwrap();
    let t = member(&h).await;
    trust.remove(&root).unwrap();
    for origin in [TurnOrigin::Conductor, TurnOrigin::User] {
        let refused = h.svc.send_as(&t, input("task"), SendMode::Queue, origin).await.unwrap_err();
        assert_eq!(refused.code, ChatErrorCode::FolderUntrusted, "{origin:?}");
    }
    assert!(h.deps.creations.lock().is_empty() && h.thread(&t).worktree_due.is_some());
    trust.trust(&root).unwrap();
    h.svc.send_as(&t, input("task"), SendMode::Queue, TurnOrigin::Conductor).await.unwrap();
    h.settle().await;
    assert_eq!(h.deps.creations.lock().len(), 1);
}

/// Git gets there between the begin of the quit and its end.
#[tokio::test(start_paused = true)]
async fn a_worktree_that_is_ready_during_the_quit_leaves_the_task_in_the_queue() {
    let h = harness(AdapterCaps::all());
    h.deps.delay_creation(Duration::from_secs(60));
    let t = member(&h).await;
    h.svc.send_as(&t, input("task"), SendMode::Queue, TurnOrigin::Conductor).await.unwrap();
    h.svc.shared.shutting_down.store(true, std::sync::atomic::Ordering::SeqCst);
    h.settle_for(Duration::from_secs(61)).await;
    assert!(h.thread(&t).worktree.is_some());
    let h = next_run(h, false).await;
    h.settle().await;
    assert!(h.calls().is_empty(), "nothing starts by itself");
    assert_eq!(saved_queue(&h, &t), ["task"]);
    assert!(h.svc.unqueue(&t, "task".into()).await.unwrap());
}

#[tokio::test(start_paused = true)]
async fn a_waiting_message_the_user_gave_a_mention_goes_to_the_member() {
    for now in [false, true] {
        let h = harness(AdapterCaps::all());
        h.factory.push_turn(vec![ScriptStep::Hold]);
        let request = StartThreadRequest { channel_id: Some("c".into()), worktree: false, ..in_worktree("one") };
        let t = h.svc.start(request).await.unwrap().id;
        h.svc.send(&t, input("fix it"), SendMode::Queue).await.unwrap();
        h.settle().await;
        let others = std::sync::Arc::new(ToOthers::default());
        h.svc.set_interceptor(others.clone());
        let mut queue = shown_queue(&h, &t);
        queue[0].text = "@a fix it".into();
        h.svc.set_queue(&t, queue.clone()).await.unwrap();
        if now {
            h.svc.send_queued(&t, queue[0].id.clone()).await.unwrap();
            h.settle().await;
            assert_eq!(*others.0.lock(), ["handed @a fix it"], "the turn of the lead goes on meanwhile");
        }
        h.factory.release_hold(TurnStatus::Completed);
        h.settle().await;
        assert_eq!(*others.0.lock(), ["handed @a fix it"]);
        assert_eq!(h.calls(), ["start", "send:queue:one"]);
        assert_eq!(shown_messages(&h, &t), ["one", "@a fix it"]);
    }
}

/// A member of a channel: nobody waits for Git, and its thread shows the start from the task on.
#[tokio::test(start_paused = true)]
async fn a_thread_whose_worktree_comes_later_takes_a_task_at_once() {
    for end in ["made", "failed", "stopped", "quit"] {
        let h = harness(AdapterCaps::all());
        h.deps.delay_creation(Duration::from_secs(60));
        h.deps.fail_creation((end == "failed").then_some("no space left"));
        let before = tokio::time::Instant::now();
        let t = member(&h).await;
        assert!(h.thread(&t).worktree_due.is_some() && h.deps.creations.lock().is_empty(), "nothing needs it yet");
        h.svc.send_as(&t, input("task"), SendMode::Queue, TurnOrigin::Conductor).await.unwrap();
        assert_eq!(before.elapsed(), Duration::ZERO, "{end}");
        h.settle_for(Duration::from_secs(1)).await;
        assert_eq!((read_starting(&h, &t).await.as_deref(), h.thread(&t).status), (Some("task"), ThreadStatus::Starting));
        assert_eq!(saved_queue(&h, &t), ["task"], "{end}");
        let h = match end {
            "stopped" => {
                h.svc.interrupt(&t).await.unwrap();
                h
            }
            "quit" => next_run(h, false).await,
            _ => h,
        };
        h.settle_for(Duration::from_secs(120)).await;
        let sent = h.calls().iter().any(|c| c == "send:queue:task");
        assert_eq!(sent, end == "made", "{end}");
        if end != "made" {
            // Whoever gave the task hears that nobody does it.
            let reason = (end == "failed").then(|| "no space left".to_string());
            let withdrawn = h.svc.withdraw(&t, "task".into()).await.unwrap();
            assert_eq!(withdrawn, crate::orchestration::Withdrawal::Gone { reason }, "{end}");
        }
        assert_eq!(saved_queue(&h, &t), Vec::<String>::new(), "{end}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_message_for_others_waits_for_its_archived_thread_like_any_other() {
    for end in ["made", "failed", "stopped", "quit"] {
        let h = harness(AdapterCaps::all());
        let request = StartThreadRequest { channel_id: Some("c".into()), ..in_worktree("first") };
        let id = h.svc.start(request).await.unwrap().id;
        h.settle().await;
        h.svc.archive(&id, true).await.unwrap();
        let calls = h.calls();
        let others = std::sync::Arc::new(ToOthers::default());
        h.svc.set_interceptor(others.clone());
        h.deps.delay_creation(Duration::from_secs(60));
        h.deps.fail_creation((end == "failed").then_some("no space left"));
        let sent = sent_back(&h, &id, "@a work");
        h.settle_for(Duration::from_secs(1)).await;
        assert_eq!(read_starting(&h, &id).await.as_deref(), Some("@a work"), "{end}");
        let queue = std::fs::read_to_string(crate::store::ChatDirs::in_data_dir(h.dir.path()).queue(&id)).unwrap();
        assert!(queue.contains("@a work"), "{end}");
        match end {
            "stopped" => h.svc.interrupt(&id).await.unwrap(),
            // One that comes meanwhile waits too.
            "made" => sent_back(&h, &id, "@b more").await.unwrap().unwrap(),
            _ => {}
        }
        let h = if end == "quit" { next_run(h, false).await } else { h };
        let result = sent.await.unwrap();
        h.settle_for(Duration::from_secs(120)).await;
        let texts: Vec<String> = read_queue(&h, &id).await.into_iter().map(|m| m.text).collect();
        let (told, queued, shown): (&[&str], &[&str], &[&str]) = match end {
            "made" => (&["handled @a work", "handled @b more"], &[], &["first", "@a work", "@b more"]),
            "failed" => (&["refused @a work"], &[], &["first"]),
            _ => (&["refused @a work"], &["@a work"], &["first"]),
        };
        assert_eq!(result.is_err(), end == "failed", "{end}");
        assert_eq!(*others.0.lock(), told, "{end}");
        assert_eq!(texts, queued, "{end}");
        // The window of the next run heard nothing of it.
        assert!(end == "quit" || shown_messages(&h, &id) == shown, "{end}");
        assert_eq!(shown_starting(&h, &id), None, "{end}");
        assert_eq!((h.calls(), h.thread(&id).archived), (calls, end != "made"), "{end}: no session starts");
    }
}

/// After a cancel some agents still send what they had written.
#[tokio::test(start_paused = true)]
async fn text_after_the_end_of_a_turn_ends_in_that_turn() {
    use crate::event::ItemBody;

    let h = harness(AdapterCaps::all());
    let mut started = agent_message_local("late", "");
    if let ThreadEvent::ItemCompleted { item } = started {
        started = ThreadEvent::ItemStarted { item: crate::event::ChatItem { ended_at: None, ..item } };
    }
    let ended =
        ThreadEvent::TurnEnded { turn_id: crate::ids::TurnId(String::new()), status: TurnStatus::Interrupted, duration_ms: 1 };
    let steps = [ended, started, text_delta_local("late", "too late")].map(ScriptStep::Emit);
    h.factory.push_turn(steps.into());
    let t = h.started_thread().await.id;
    h.svc.send(&t, input("one"), SendMode::Queue).await.unwrap();
    h.settle().await;
    h.svc.send(&t, input("two"), SendMode::Queue).await.unwrap();
    h.settle().await;
    let completed = |e| if let ThreadEvent::ItemCompleted { item } = e { Some((item.turn_id.0, item.body)) } else { None };
    let texts: Vec<_> = h.events(&t).into_iter().filter_map(completed).collect();
    assert_eq!(texts, [(format!("{}:1", t.0), ItemBody::AgentMessage { text: "too late".into(), media: Vec::new() })]);
}

/// A finished tool call of the adapter.
fn tool_call_local(id: &str, result: Option<&str>) -> ThreadEvent {
    use crate::event::ItemBody;

    let ThreadEvent::ItemCompleted { mut item } = agent_message_local(id, "") else { unreachable!() };
    let (name, result_summary) = ("shot".into(), result.map(str::to_string));
    item.body = ItemBody::ToolCall {
        server: None,
        name,
        input_summary: String::new(),
        result_summary,
        is_error: false,
        action: None,
        media: Vec::new(),
    };
    ThreadEvent::ItemCompleted { item }
}

fn pictures(count: usize, origin: crate::event::MediaOrigin, notes: Vec<crate::content::Note>) -> crate::content::Found {
    use crate::content::{Found, NewPicture, PictureSource};

    let from = PictureSource::Bytes(crate::content::tests::png());
    Found { pictures: vec![NewPicture { name: "shot".into(), origin, from }; count], notes }
}

/// The completed items of a turn with `steps`.
async fn items_of(h: &Harness, steps: Vec<ScriptStep>) -> (crate::ids::ThreadId, Vec<crate::event::ChatItem>) {
    h.factory.push_turn(steps.into_iter().chain([ScriptStep::EndTurn(TurnStatus::Completed)]).collect());
    let t = h.started_thread().await.id;
    h.svc.send(&t, input("go"), SendMode::Queue).await.unwrap();
    h.settle().await;
    let completed = |e| if let ThreadEvent::ItemCompleted { item } = e { Some(item) } else { None };
    let items = h.events(&t).into_iter().filter_map(completed).collect();
    (t, items)
}

#[tokio::test(start_paused = true)]
async fn pictures_are_kept_before_their_event_and_nothing_overtakes_it() {
    use crate::content::Note;
    use crate::event::{ItemBody, MediaOrigin};
    use crate::media::MediaOwner;

    let h = harness(AdapterCaps::all());
    let found = pictures(2, MediaOrigin::ToolResult, vec![Note::More(3)]);
    let (t, items) = items_of(
        &h,
        vec![
            ScriptStep::EmitWith(tool_call_local("a", Some("done")), found),
            ScriptStep::Emit(agent_message_local("b", "text")),
            // More about the same call: the pictures and the note stay in it.
            ScriptStep::Emit(tool_call_local("a", Some("done, really"))),
            // Only a note is there to stay.
            ScriptStep::EmitWith(tool_call_local("c", None), Note::NoPicture(4).into()),
            ScriptStep::Emit(tool_call_local("c", None)),
        ],
    )
    .await;
    let kinds: Vec<&str> = items.iter().map(|item| item.body.kind_name()).collect();
    assert_eq!(kinds, ["toolCall", "agentMessage", "toolCall", "toolCall", "toolCall"]);
    let shown = |at: usize| match &items[at].body {
        ItemBody::ToolCall { result_summary, media, .. } => (result_summary.clone().unwrap(), media.clone()),
        other => panic!("a tool call: {other:?}"),
    };
    let (text, media) = shown(0);
    assert_eq!(text.lines().next(), Some("done"));
    assert!(text.lines().nth(1).is_some_and(|note| note.contains('3')), "{text}");
    assert_eq!(media.len(), 2);
    for media in &media {
        assert!(h.svc.media().get(&MediaOwner::from(&t), &media.id).is_some_and(|kept| kept.path.is_some()));
    }
    assert_eq!(shown(2), (text.replace("done", "done, really"), media));
    assert!(shown(3).0.contains('4'), "{items:?}");
    assert_eq!(shown(4), shown(3));
    let log = std::fs::read_to_string(h.svc.shared.dirs.log(&t)).unwrap();
    assert!(!log.contains(&crate::content::tests::encoded(&crate::content::tests::png())[..20]));
}

#[tokio::test(start_paused = true)]
async fn a_picture_that_was_made_is_an_item_of_its_own() {
    use crate::content::{Found, NewPicture, Note, PictureSource};
    use crate::event::{ItemBody, MediaOrigin};

    let h = harness(AdapterCaps::all());
    let ThreadEvent::ItemCompleted { item: mut message } = agent_message_local("m", "") else { unreachable!() };
    message.body = ItemBody::Media { items: Vec::new(), caption: None };
    let message = |id: &str| ThreadEvent::ItemCompleted {
        item: crate::event::ChatItem { id: crate::ids::ItemId(format!("local:{id}")), ..message.clone() },
    };
    let made = MediaOrigin::Generated;
    let gone = PictureSource::File { path: "../secret.png".into(), also: Vec::new(), or: None };
    let gone = Found { pictures: vec![NewPicture { name: "image".into(), origin: made, from: gone }], notes: Vec::new() };
    let (t, items) = items_of(
        &h,
        vec![
            ScriptStep::EmitWith(tool_call_local("a", None), pictures(1, made, Vec::new())),
            ScriptStep::EmitWith(message("m"), pictures(1, made, Vec::new())),
            // Nothing is left of it but what there is to say.
            ScriptStep::EmitWith(message("n"), Note::NoPicture(2).into()),
            ScriptStep::EmitWith(tool_call_local("b", None), gone),
        ],
    )
    .await;
    let shape: Vec<_> = items.iter().map(|item| (item.body.kind_name(), item.body.media().len())).collect();
    assert_eq!(shape, [("toolCall", 0), ("media", 1), ("media", 1), ("toolCall", 0)]);
    let ids: std::collections::HashSet<_> = items.iter().map(|item| &item.id).collect();
    assert_eq!(ids.len(), items.len());
    assert!(
        matches!(&items[3].body, ItemBody::ToolCall { result_summary: Some(note), .. } if note == crate::content::NO_FILE),
        "{items:?}"
    );
    let notice = |e: &ThreadEvent| matches!(e, ThreadEvent::Notice { key, .. } if key == crate::content::NO_PICTURE);
    assert_eq!(h.events(&t).iter().filter(|e| notice(e)).count(), 1);
}

/// A window that opens the thread in the middle of a retry hears of it too, until an item or the end of the turn follows.
#[tokio::test(start_paused = true)]
async fn what_the_provider_does_between_its_items_is_in_the_newest_page_and_never_in_the_log() {
    async fn last_of_page(h: &Harness, t: &ThreadId) -> ThreadEvent {
        h.svc.read(t, None).await.unwrap().events.pop().unwrap().event
    }
    let activity = ThreadEvent::Activity { activity: crate::event::Activity::Retry { attempt: 1, max: Some(5), next_at: None } };
    for followed in [false, true] {
        let h = harness(AdapterCaps::all());
        let mut steps = vec![ScriptStep::Emit(agent_message_local("m", "hi")), ScriptStep::Emit(activity.clone())];
        if followed {
            steps.push(ScriptStep::Emit(agent_message_local("n", "there")));
        }
        h.factory.push_turn([steps, vec![ScriptStep::Hold]].concat());
        let t = h.started_thread().await.id;
        h.svc.send(&t, input("go"), SendMode::Queue).await.unwrap();
        h.settle().await;
        assert!(h.events(&t).contains(&activity), "the window hears of it as it comes");
        assert_eq!(last_of_page(&h, &t).await == activity, !followed);
        h.factory.release_hold(TurnStatus::Completed);
        h.settle().await;
        assert!(matches!(last_of_page(&h, &t).await, ThreadEvent::TurnEnded { .. }));
        let log = std::fs::read_to_string(crate::store::ChatDirs::in_data_dir(h.dir.path()).log(&t)).unwrap();
        assert!(!log.contains("\"activity\""), "{log}");
    }
}
