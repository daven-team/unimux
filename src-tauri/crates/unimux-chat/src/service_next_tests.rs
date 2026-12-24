//! What comes after a stop, an error or the end of unimux: the queue waits for the user, a queued message that is edited stays
//! where it is, and the user goes on with one click that is one turn.
use std::time::Duration;

use super::tests::next_run;
use crate::adapter::{AdapterCaps, SendMode};
use crate::event::{FailKind, QueuedMessage, SessionEndReason, ThreadEvent, TurnOrigin, TurnStatus};
use crate::ids::{ThreadId, TurnId};
use crate::testing::{Harness, ScriptStep, harness, input};

fn sent(h: &Harness) -> Vec<String> {
    h.calls().iter().filter_map(|c| c.strip_prefix("send:queue:")).map(str::to_string).collect()
}

fn queue(h: &Harness, t: &ThreadId) -> Vec<QueuedMessage> {
    let items = |e| if let ThreadEvent::QueueChanged { items } = e { Some(items) } else { None };
    h.events(t).into_iter().rev().find_map(items).unwrap_or_default()
}

fn texts(h: &Harness, t: &ThreadId) -> Vec<String> {
    queue(h, t).into_iter().map(|m| m.text).collect()
}

fn id_of(h: &Harness, t: &ThreadId, text: &str) -> String {
    queue(h, t).into_iter().find(|m| m.text == text).unwrap().id
}

async fn say(h: &Harness, t: &ThreadId, text: &str) {
    h.svc.send(t, input(text), SendMode::Queue).await.unwrap();
}

/// At work on `one`, with `two` and `three` in the queue.
async fn at_work(h: &Harness) -> ThreadId {
    h.factory.push_turn(vec![ScriptStep::Hold]);
    let t = h.started_thread().await.id;
    for text in ["one", "two", "three"] {
        say(h, &t, text).await;
    }
    h.settle().await;
    t
}

fn failed() -> ScriptStep {
    ScriptStep::EndTurn(TurnStatus::Failed { kind: FailKind::Provider, message: "overloaded".into() })
}

/// A thread whose first turn, `one`, failed.
async fn after_error(h: &Harness) -> (ThreadId, TurnId) {
    h.factory.push_turn(vec![failed()]);
    let t = h.started_thread().await.id;
    say(h, &t, "one").await;
    h.settle().await;
    let turn = TurnId::of(&t, 1);
    (t, turn)
}

#[tokio::test(start_paused = true)]
async fn the_queue_waits_after_a_stop_of_the_user_and_goes_on_after_one_of_the_app() {
    for interrupt in [true, false] {
        let h = harness(AdapterCaps { interrupt, ..AdapterCaps::all() });
        let t = at_work(&h).await;
        h.svc.interrupt(&t).await.unwrap();
        h.settle().await;
        assert_eq!(sent(&h), ["one", "two", "three"], "interrupt: {interrupt}");

        let h = harness(AdapterCaps { interrupt, ..AdapterCaps::all() });
        let t = at_work(&h).await;
        h.svc.stop_turn(&t).await.unwrap();
        h.settle_for(Duration::from_secs(600)).await;
        assert_eq!((sent(&h), texts(&h, &t)), (vec!["one".to_string()], vec!["two".into(), "three".into()]));
        // Nobody would hear that a routine waits.
        h.svc.send_as(&t, input("routine"), SendMode::Queue, TurnOrigin::Routine).await.unwrap();
        h.settle().await;
        assert_eq!((sent(&h), texts(&h, &t)), (vec!["one".to_string(), "routine".into()], vec!["two".into(), "three".into()]));
        // "Go on" sends the first one, and the others follow.
        h.svc.send_queued(&t, id_of(&h, &t, "two")).await.unwrap();
        h.settle().await;
        assert_eq!(sent(&h), ["one", "routine", "two", "three"], "interrupt: {interrupt}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_new_message_of_the_user_ends_the_wait_after_a_stop() {
    let h = harness(AdapterCaps::all());
    let t = at_work(&h).await;
    h.svc.stop_turn(&t).await.unwrap();
    h.settle().await;
    say(&h, &t, "four").await;
    h.settle().await;
    assert_eq!(sent(&h), ["one", "two", "three", "four"]);
    // The stop was about that turn only.
    h.factory.push_turn(vec![ScriptStep::Hold]);
    say(&h, &t, "five").await;
    say(&h, &t, "six").await;
    h.settle().await;
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    assert_eq!(sent(&h).last().unwrap(), "six");
}

#[tokio::test(start_paused = true)]
async fn a_message_the_agent_did_not_take_before_the_stop_waits_too() {
    let h = harness(AdapterCaps::all());
    h.factory.defer_steers();
    let t = at_work(&h).await;
    h.svc.send(&t, input("left"), SendMode::Steer).await.unwrap();
    h.svc.stop_turn(&t).await.unwrap();
    h.settle().await;
    assert_eq!((sent(&h), texts(&h, &t)), (vec!["one".to_string()], vec!["left".into(), "two".into(), "three".into()]));
}

#[tokio::test(start_paused = true)]
async fn a_start_the_user_stopped_waits_for_them_while_a_routine_goes_past_it() {
    let h = harness(AdapterCaps::all());
    h.factory.delay_start(Duration::from_secs(60));
    let t = h.started_thread().await.id;
    say(&h, &t, "one").await;
    h.settle().await;
    h.svc.stop_turn(&t).await.unwrap();
    h.settle().await;
    h.factory.delay_start(Duration::ZERO);
    h.svc.send_as(&t, input("routine"), SendMode::Queue, TurnOrigin::Routine).await.unwrap();
    h.settle().await;
    assert_eq!((sent(&h), texts(&h, &t)), (vec!["routine".to_string()], vec!["one".into()]));
}

#[tokio::test(start_paused = true)]
async fn a_queued_message_that_is_edited_does_not_go_out_and_the_ones_behind_it_wait() {
    let h = harness(AdapterCaps::all());
    let t = at_work(&h).await;
    h.svc.hold_queued(&t, Some(id_of(&h, &t, "two"))).await.unwrap();
    h.factory.release_hold(TurnStatus::Completed);
    h.settle_for(Duration::from_secs(60)).await;
    assert_eq!(sent(&h), ["one"]);
    h.svc.send_as(&t, input("routine"), SendMode::Queue, TurnOrigin::Routine).await.unwrap();
    h.settle().await;
    assert_eq!(sent(&h), ["one", "routine"]);
    let mut items = queue(&h, &t);
    items[0].text = "two, better".into();
    h.svc.set_queue(&t, items).await.unwrap();
    h.settle().await;
    assert_eq!(sent(&h), ["one", "routine"], "saved, not closed yet");
    h.svc.hold_queued(&t, None).await.unwrap();
    h.settle().await;
    assert_eq!(sent(&h), ["one", "routine", "two, better", "three"]);
}

#[tokio::test(start_paused = true)]
async fn an_edit_nobody_closes_ends_after_a_while() {
    let h = harness(AdapterCaps::all());
    let t = at_work(&h).await;
    let two = id_of(&h, &t, "two");
    h.svc.hold_queued(&t, Some(two.clone())).await.unwrap();
    h.factory.release_hold(TurnStatus::Completed);
    h.settle_for(Duration::from_secs(4 * 60)).await;
    // Opened again: the time of the first edit is not that of this one.
    h.svc.hold_queued(&t, Some(two)).await.unwrap();
    h.settle_for(Duration::from_secs(4 * 60)).await;
    assert_eq!(sent(&h), ["one"]);
    h.settle_for(Duration::from_secs(2 * 60)).await;
    assert_eq!(sent(&h), ["one", "two", "three"]);
}

#[tokio::test(start_paused = true)]
async fn going_on_after_an_error_is_one_turn_before_the_queue() {
    // With a session that lives, and with one that has to start again.
    for live in [true, false] {
        let h = harness(AdapterCaps::all());
        h.factory.push_turn(vec![ScriptStep::Hold]);
        let t = h.started_thread().await.id;
        say(&h, &t, "one").await;
        say(&h, &t, "later").await;
        h.settle().await;
        h.factory.release_hold(TurnStatus::Failed { kind: FailKind::Provider, message: "overloaded".into() });
        h.settle().await;
        assert_eq!(sent(&h), ["one"]);
        if !live {
            h.svc.restart_sessions(&crate::testing::pid("claude"), super::RestartWhy::Program).await;
            h.settle().await;
        }
        let turn = TurnId::of(&t, 1);
        let again = || h.svc.go_on(&t, turn.clone(), input("one"));
        let (first, second) = tokio::join!(again(), again());
        assert!(first.is_ok() && second.is_ok());
        h.settle().await;
        // A click that comes late is about a turn that is no longer the last one.
        again().await.unwrap();
        h.settle().await;
        assert_eq!(sent(&h), ["one", "one", "later"], "live: {live}");
        assert_eq!(texts(&h, &t), Vec::<String>::new());
    }
}

#[tokio::test(start_paused = true)]
async fn going_on_does_nothing_while_another_message_is_on_its_way() {
    let h = harness(AdapterCaps::all());
    let (t, turn) = after_error(&h).await;
    h.svc.close(&t).await.unwrap();
    h.factory.delay_start(Duration::from_secs(5));
    say(&h, &t, "other").await;
    h.svc.go_on(&t, turn.clone(), input("one")).await.unwrap();
    h.settle_for(Duration::from_secs(60)).await;
    h.svc.go_on(&t, turn, input("one")).await.unwrap();
    h.settle().await;
    assert_eq!(sent(&h), ["one", "other"]);
}

#[tokio::test(start_paused = true)]
async fn a_message_that_waits_already_goes_out_itself_when_the_user_goes_on() {
    let h = harness(AdapterCaps::all());
    let (t, turn) = after_error(&h).await;
    h.svc.close(&t).await.unwrap();
    // The start was stopped after the thread took the message.
    h.factory.delay_start(Duration::from_secs(60));
    h.svc.go_on(&t, turn.clone(), input("one")).await.unwrap();
    h.settle().await;
    h.svc.stop_turn(&t).await.unwrap();
    h.settle().await;
    assert_eq!(texts(&h, &t), ["one"]);
    h.factory.delay_start(Duration::ZERO);
    h.svc.go_on(&t, turn, input("one")).await.unwrap();
    h.settle().await;
    assert_eq!((sent(&h), texts(&h, &t)), (vec!["one".to_string(), "one".into()], vec![]));
}

#[tokio::test(start_paused = true)]
async fn a_refused_start_leaves_nothing_behind_when_the_user_goes_on() {
    let h = harness(AdapterCaps::all());
    let (t, turn) = after_error(&h).await;
    h.svc.close(&t).await.unwrap();
    h.deps.set_binary(None);
    for _ in 0..2 {
        assert!(h.svc.go_on(&t, turn.clone(), input("one")).await.is_err());
    }
    h.settle().await;
    assert_eq!((sent(&h), texts(&h, &t)), (vec!["one".to_string()], vec![]));
}

/// The window shows the same card after a quit and after a hard stop, and can go on from both.
#[tokio::test(start_paused = true)]
async fn a_turn_the_end_of_unimux_cut_off_says_so_in_the_log_and_goes_on_in_the_next_run() {
    for crash in [false, true] {
        let h = harness(AdapterCaps::all());
        let t = at_work(&h).await;
        let h = next_run(h, crash).await;
        let log = h.svc.read(&t, None).await.unwrap().events;
        let ends: Vec<_> = log.iter().map(|e| &e.event).filter(|e| !matches!(e, ThreadEvent::QueueChanged { .. })).collect();
        let [.., ThreadEvent::TurnEnded { status, .. }, ThreadEvent::SessionEnded { reason }] = ends[..] else {
            panic!("crash: {crash}: {ends:?}")
        };
        assert_eq!((status, reason), (&TurnStatus::Interrupted, &SessionEndReason::Crashed), "crash: {crash}");
        h.settle().await;
        assert_eq!(sent(&h), ["one"], "nothing starts by itself");
        h.svc.go_on(&t, TurnId::of(&t, 1), input("continue")).await.unwrap();
        h.settle().await;
        assert_eq!(sent(&h), ["one", "continue", "two", "three"], "crash: {crash}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_quit_at_rest_cuts_nothing_off() {
    let h = harness(AdapterCaps::all());
    let t = h.thread_after_one_turn("s").await.id;
    let h = next_run(h, false).await;
    let log = h.svc.read(&t, None).await.unwrap().events;
    assert!(log.iter().any(|e| e.event == ThreadEvent::SessionEnded { reason: SessionEndReason::Exit }));
}
