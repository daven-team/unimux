//! What comes after a stop, an error or the end of unimux: the queue waits for the user, a queued message that is edited stays
//! where it is, and the user goes on with one click that is one turn.
use std::time::Duration;

use super::tests::next_run;
use crate::adapter::{AdapterCaps, SendMode};
use crate::event::{ApprovalQuestion, FailKind, QueuedMessage, SessionEndReason, ThreadEvent, TurnOrigin, TurnStatus};
use crate::ids::{ThreadId, TurnId};
use crate::store::queue::SavedQueue;
use crate::testing::{Harness, ScriptStep, harness, input};
use crate::thread::{Standstill, ThreadSpawn, ThreadStatus};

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
    ScriptStep::EndTurn(TurnStatus::Failed { kind: FailKind::Provider, message: "overloaded".into(), model_refused: false })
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

/// Stops the session; the actor and its queue stay.
async fn end_session(h: &Harness) {
    h.svc.restart_sessions(&crate::testing::pid("claude"), super::RestartWhy::Program).await;
    h.settle().await;
}

#[tokio::test(start_paused = true)]
async fn a_new_message_of_the_user_goes_out_alone_after_a_stop() {
    // With a session that lives, and with one that has to start again.
    for live in [true, false] {
        let h = harness(AdapterCaps::all());
        let t = at_work(&h).await;
        h.svc.stop_turn(&t).await.unwrap();
        h.settle().await;
        if !live {
            end_session(&h).await;
        }
        say(&h, &t, "four").await;
        h.settle_for(Duration::from_secs(600)).await;
        let held = || vec!["two".to_string(), "three".into()];
        assert_eq!((sent(&h), texts(&h, &t)), (vec!["one".to_string(), "four".into()], held()), "live: {live}");
        // The stop was about what stood behind that turn only.
        h.factory.push_turn(vec![ScriptStep::Hold]);
        say(&h, &t, "five").await;
        say(&h, &t, "six").await;
        h.settle().await;
        h.factory.release_hold(TurnStatus::Completed);
        h.settle().await;
        assert_eq!((sent(&h)[2..].to_vec(), texts(&h, &t)), (vec!["five".to_string(), "six".into()], held()), "live: {live}");
        h.svc.send_queued(&t, id_of(&h, &t, "two")).await.unwrap();
        h.settle().await;
        assert_eq!(sent(&h)[4..], ["two", "three"], "live: {live}");
    }
}

/// The window promises that a queued message goes out when the agent is done: not one of these.
#[tokio::test(start_paused = true)]
async fn a_message_that_waits_for_the_user_says_so_also_while_the_agent_works_again() {
    let h = harness(AdapterCaps::all());
    let t = at_work(&h).await;
    let parked = |h: &Harness| -> Vec<(String, bool)> { queue(h, &t).into_iter().map(|m| (m.text, m.parked)).collect() };
    let all = |is_parked: bool| vec![("two".to_string(), is_parked), ("three".into(), is_parked)];
    assert_eq!(parked(&h), all(false));
    h.svc.stop_turn(&t).await.unwrap();
    h.settle().await;
    assert_eq!(parked(&h), all(true));
    h.factory.push_turn(vec![ScriptStep::Hold]);
    say(&h, &t, "new").await;
    say(&h, &t, "later").await;
    h.settle().await;
    let mut mixed = all(true);
    mixed.push(("later".into(), false));
    assert_eq!(parked(&h), mixed);
    // "Go on" during the turn: the first one goes into it, the others follow after it.
    h.svc.send_queued(&t, id_of(&h, &t, "two")).await.unwrap();
    h.settle().await;
    assert_eq!(parked(&h), [("three".to_string(), false), ("later".into(), false)]);
}

#[tokio::test(start_paused = true)]
async fn what_the_user_does_while_the_turn_still_stops_counts() {
    // The commands are there before the end of the turn.
    for steers in [true, false] {
        for mode in [SendMode::Queue, SendMode::Steer] {
            let h = harness(AdapterCaps { steer: steers, ..AdapterCaps::all() });
            let t = at_work(&h).await;
            let (stopped, said) = tokio::join!(h.svc.stop_turn(&t), h.svc.send(&t, input("four"), mode));
            assert!(stopped.is_ok() && said.is_ok());
            h.settle().await;
            let held = vec!["two".to_string(), "three".into()];
            assert_eq!((sent(&h), texts(&h, &t)), (vec!["one".to_string(), "four".into()], held), "steers: {steers}, {mode:?}");
        }
        let h = harness(AdapterCaps { steer: steers, ..AdapterCaps::all() });
        let t = at_work(&h).await;
        let three = id_of(&h, &t, "three");
        let (stopped, resumed) = tokio::join!(h.svc.stop_turn(&t), h.svc.send_queued(&t, three));
        assert!(stopped.is_ok() && resumed.is_ok());
        h.settle().await;
        assert_eq!((sent(&h), texts(&h, &t)), (["one", "three", "two"].map(String::from).to_vec(), vec![]), "steers: {steers}");
        assert!(!h.calls().iter().any(|call| call.starts_with("send:steer")), "it would end with the stopped turn");
    }
}

#[tokio::test(start_paused = true)]
async fn what_the_user_writes_while_a_stop_hangs_shows_at_once_and_is_on_disk() {
    let h = harness(AdapterCaps::all());
    let t = at_work(&h).await;
    h.factory.delay_stop(Duration::from_secs(5));
    let (svc, id) = (h.svc.clone(), t.clone());
    let stop = tokio::spawn(async move { svc.stop_turn(&id).await });
    h.settle().await;
    say(&h, &t, "four").await;
    h.settle().await;
    assert!(!stop.is_finished());
    assert_eq!(texts(&h, &t), ["two", "three", "four"]);
    let saved = SavedQueue::load(&h.svc.shared.dirs, &t).unwrap();
    assert!(saved.items.iter().any(|m| m.message.text == "four"), "a hard end now would lose it");
    // "Send now" counts too, and so does the queue as the user leaves it.
    let three = id_of(&h, &t, "three");
    h.svc.send_queued(&t, three).await.unwrap();
    h.settle().await;
    assert_eq!(texts(&h, &t), ["three", "two", "four"]);
    assert!(!stop.is_finished());
    h.settle_for(Duration::from_secs(6)).await;
    assert!(stop.await.unwrap().is_ok());
    assert_eq!((sent(&h), texts(&h, &t)), (["one", "three", "two", "four"].map(String::from).to_vec(), vec![]));
}

#[tokio::test(start_paused = true)]
async fn a_stop_pressed_again_while_the_turn_stops_keeps_what_was_written_since() {
    let h = harness(AdapterCaps::all());
    let t = at_work(&h).await;
    h.factory.delay_stop(Duration::from_secs(5));
    let again = async {
        h.svc.send(&t, input("four"), SendMode::Queue).await.unwrap();
        h.svc.stop_turn(&t).await
    };
    let done = tokio::join!(h.svc.stop_turn(&t), again);
    assert!(done.0.is_ok() && done.1.is_ok());
    h.settle_for(Duration::from_secs(600)).await;
    assert_eq!((sent(&h), texts(&h, &t)), (vec!["one".to_string()], ["two", "three", "four"].map(String::from).to_vec()));
    assert_eq!(h.calls().iter().filter(|call| *call == "interrupt").count(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_message_after_a_stop_of_the_session_is_not_lost_while_the_turn_still_stops() {
    for all in [true, false] {
        let h = harness(AdapterCaps::all());
        let t = at_work(&h).await;
        h.svc.shared.index.update(&t, |t| t.spawn = Some(ThreadSpawn { by_thread_id: None, by_cell_id: None, depth: 1, at: 1 }));
        h.factory.delay_stop(Duration::from_secs(5));
        let (svc, id) = (h.svc.clone(), t.clone());
        let stop = tokio::spawn(async move { svc.stop_turn(&id).await });
        h.settle().await;
        let (svc, id) = (h.svc.clone(), t.clone());
        let whole =
            tokio::spawn(
                async move { if all { svc.stop_agent_started().await } else { svc.close(&id).await.map(|()| 1).unwrap() } },
            );
        h.settle().await;
        say(&h, &t, "four").await;
        h.settle_for(Duration::from_secs(60)).await;
        assert!(stop.await.unwrap().is_ok());
        assert_eq!(whole.await.unwrap(), 1, "all: {all}");
        assert_eq!((sent(&h), texts(&h, &t)), (vec!["one".to_string(), "four".into()], vec![]), "all: {all}");
    }
}

#[tokio::test(start_paused = true)]
async fn the_index_says_why_the_status_is_an_error() {
    let h = harness(AdapterCaps::all());
    let auth = TurnStatus::Failed { kind: FailKind::Auth, message: "401".into(), model_refused: false };
    h.factory.push_turn(vec![ScriptStep::EndTurn(auth)]);
    let t = h.started_thread().await.id;
    // The user sees it fail.
    h.svc.set_visible("main", Some(t.clone()));
    h.svc.set_focus("main", true);
    say(&h, &t, "one").await;
    h.settle().await;
    let now = h.thread(&t);
    assert_eq!((now.status, now.failure, now.unseen_failure), (ThreadStatus::Error, Some(FailKind::Auth), None));
    say(&h, &t, "two").await;
    h.settle().await;
    let now = h.thread(&t);
    assert_eq!((now.status, now.failure), (ThreadStatus::Idle, None));
}

#[tokio::test(start_paused = true)]
async fn nothing_goes_into_a_turn_that_still_stops_however_much_the_user_does() {
    let steered = |h: &Harness| h.calls().iter().any(|call| call.starts_with("send:steer"));
    let all = |rest: [&str; 2]| (["one"].into_iter().chain(rest).map(String::from).collect::<Vec<_>>(), Vec::<String>::new());

    let h = harness(AdapterCaps::all());
    let t = at_work(&h).await;
    let (two, three) = (id_of(&h, &t, "two"), id_of(&h, &t, "three"));
    let done = tokio::join!(h.svc.stop_turn(&t), h.svc.send_queued(&t, two), h.svc.send_queued(&t, three));
    assert!(done.0.is_ok() && done.1.is_ok() && done.2.is_ok());
    h.settle().await;
    // The one sent last stands first, as in any queue.
    assert_eq!((sent(&h), texts(&h, &t)), all(["three", "two"]));
    assert!(!steered(&h));

    // A stop of the user and one of the app.
    let after_stop = ["queue:one", "queue:two", "steer:four", "queue:three"];
    for by_user in [true, false] {
        let h = harness(AdapterCaps::all());
        let t = at_work(&h).await;
        let two = id_of(&h, &t, "two");
        let stop = async { if by_user { h.svc.stop_turn(&t).await } else { h.svc.interrupt(&t).await } };
        let done = tokio::join!(stop, h.svc.send_queued(&t, two), h.svc.send(&t, input("four"), SendMode::Steer));
        assert!(done.0.is_ok() && done.1.is_ok() && done.2.is_ok());
        h.settle().await;
        // "four" goes into the turn after the one that stopped, before "three", which is to wait.
        assert_eq!((got(&h), texts(&h, &t).len()), (after_stop.map(String::from).to_vec(), 0), "by the user: {by_user}");
        // The next turn takes them too.
        h.factory.push_turn(vec![ScriptStep::Hold]);
        say(&h, &t, "five").await;
        h.settle().await;
        h.svc.send(&t, input("six"), SendMode::Steer).await.unwrap();
        h.settle().await;
        assert_eq!(got(&h).last().unwrap(), "steer:six", "by the user: {by_user}");
    }
}

#[tokio::test(start_paused = true)]
async fn going_on_after_a_stop_leaves_the_queue_to_the_user_too() {
    let h = harness(AdapterCaps::all());
    let t = at_work(&h).await;
    h.svc.stop_turn(&t).await.unwrap();
    h.settle().await;
    h.svc.go_on(&t, TurnId::of(&t, 1), input("continue")).await.unwrap();
    h.settle().await;
    assert_eq!((sent(&h), texts(&h, &t)), (vec!["one".to_string(), "continue".into()], vec!["two".into(), "three".into()]));
}

#[tokio::test(start_paused = true)]
async fn going_on_leaves_an_open_question_open() {
    let ask = || vec![ApprovalQuestion::new("db", "Which database?")];
    for (live, same) in [(true, false), (false, false), (false, true)] {
        let h = harness(AdapterCaps::all());
        let t = at_work(&h).await;
        h.svc.ask_later(&t, ask()).await.unwrap();
        // One that unimux cut off, or one that failed.
        let h = if live {
            h.factory.release_hold(TurnStatus::Failed {
                kind: FailKind::Provider,
                message: "overloaded".into(),
                model_refused: false,
            });
            h.settle().await;
            h
        } else {
            next_run(h, false).await
        };
        let text = if same { "two" } else { "continue" };
        h.svc.go_on(&t, TurnId::of(&t, 1), input(text)).await.unwrap();
        h.settle().await;
        assert_eq!(sent(&h)[1], text, "live: {live}");
        assert_eq!(h.thread(&t).open_questions, 1, "live: {live}, waited already: {same}");
        say(&h, &t, "sqlite").await;
        h.settle().await;
        assert_eq!(h.thread(&t).open_questions, 0, "what the user writes closes it");
    }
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
async fn a_message_written_during_an_edit_does_not_wait_for_it() {
    let said = |h: &Harness| sent(h)[1..].to_vec();
    let waiting = || vec!["two".to_string(), "three".into()];
    for live in [true, false] {
        let h = harness(AdapterCaps::all());
        let t = at_work(&h).await;
        h.svc.hold_queued(&t, Some(id_of(&h, &t, "two"))).await.unwrap();
        // While the agent works, and at rest.
        say(&h, &t, "four").await;
        h.factory.release_hold(TurnStatus::Completed);
        h.settle().await;
        assert_eq!((said(&h), texts(&h, &t)), (vec!["four".to_string()], waiting()));
        if !live {
            end_session(&h).await;
        }
        say(&h, &t, "five").await;
        h.settle_for(Duration::from_secs(60)).await;
        assert_eq!((said(&h), texts(&h, &t)), (vec!["four".to_string(), "five".into()], waiting()), "live: {live}");
        h.svc.hold_queued(&t, None).await.unwrap();
        h.settle().await;
        assert_eq!(said(&h), ["four", "five", "two", "three"], "live: {live}");
    }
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
        h.factory.release_hold(TurnStatus::Failed {
            kind: FailKind::Provider,
            message: "overloaded".into(),
            model_refused: false,
        });
        h.settle().await;
        assert_eq!(sent(&h), ["one"]);
        if !live {
            end_session(&h).await;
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
async fn going_on_again_after_a_stopped_start_leaves_the_queue_to_the_user() {
    let h = harness(AdapterCaps::all());
    let t = at_work(&h).await;
    h.factory.release_hold(TurnStatus::Failed { kind: FailKind::Provider, message: "overloaded".into(), model_refused: false });
    h.settle().await;
    end_session(&h).await;
    let turn = TurnId::of(&t, 1);
    h.factory.delay_start(Duration::from_secs(60));
    h.svc.go_on(&t, turn.clone(), input("one")).await.unwrap();
    h.settle().await;
    h.svc.stop_turn(&t).await.unwrap();
    h.settle().await;
    assert_eq!(texts(&h, &t), ["one", "two", "three"]);
    h.factory.delay_start(Duration::ZERO);
    h.svc.go_on(&t, turn, input("one")).await.unwrap();
    h.settle_for(Duration::from_secs(600)).await;
    assert_eq!((sent(&h).join(" "), texts(&h, &t).join(" ")), ("one one".to_string(), "two three".to_string()));
    h.svc.send_queued(&t, id_of(&h, &t, "two")).await.unwrap();
    h.settle().await;
    assert_eq!(sent(&h)[2..], ["two", "three"]);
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
        assert_eq!(h.thread(&t).standstill, Some(Standstill::CutOff), "crash: {crash}");
        h.svc.go_on(&t, TurnId::of(&t, 1), input("continue")).await.unwrap();
        h.settle().await;
        assert_eq!(sent(&h), ["one", "continue", "two", "three"], "crash: {crash}");
        assert_eq!(h.thread(&t).standstill, None, "crash: {crash}");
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

/// The board and the count on its tile have it from the index, also of a thread whose messages no window reads.
#[tokio::test(start_paused = true)]
async fn the_index_says_that_the_queue_stands_still_until_the_user_lets_it_go() {
    let failed = |kind| TurnStatus::Failed { kind, message: "x".into(), model_refused: false };
    let ends = [
        (Some(TurnStatus::Completed), None),
        (Some(failed(FailKind::Provider)), Some(Standstill::Queue)),
        (Some(failed(FailKind::Limit)), Some(Standstill::Limit)),
        // The user stops the turn.
        (None, Some(Standstill::Queue)),
    ];
    for (end, stands) in ends {
        let h = harness(AdapterCaps::all());
        h.svc.set_focus("main", true);
        let t = at_work(&h).await;
        assert_eq!(h.thread(&t).standstill, None, "the turn runs");
        match end.clone() {
            Some(status) => h.factory.release_hold(status),
            None => h.svc.stop_turn(&t).await.unwrap(),
        }
        h.settle().await;
        // The harness shows the thread, so the user saw how it ended.
        let thread = h.thread(&t);
        assert_eq!((thread.standstill, thread.unseen_failure), (stands, None), "{end:?}");
        if stands.is_none() {
            continue;
        }
        let h = next_run(h, false).await;
        assert_eq!(h.thread(&t).standstill, stands, "{end:?}, in the next run");
        h.svc.send_queued(&t, id_of_page(&h, &t, "two").await).await.unwrap();
        h.settle().await;
        assert_eq!((h.thread(&t).standstill, sent(&h)), (None, ["one", "two", "three"].map(String::from).to_vec()), "{end:?}");
    }
}

/// `id_of` in a run that has not changed the queue yet.
async fn id_of_page(h: &Harness, t: &ThreadId, text: &str) -> String {
    let events = h.svc.read(t, None).await.unwrap().events;
    let items =
        events.into_iter().rev().find_map(|e| if let ThreadEvent::QueueChanged { items } = e.event { Some(items) } else { None });
    items.unwrap_or_default().into_iter().find(|m| m.text == text).unwrap().id
}

#[tokio::test(start_paused = true)]
async fn a_queue_that_only_waits_for_an_edit_does_not_stand_still_nor_does_one_the_user_emptied() {
    let h = harness(AdapterCaps::all());
    let t = at_work(&h).await;
    h.svc.hold_queued(&t, Some(id_of(&h, &t, "two"))).await.unwrap();
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    assert_eq!((h.thread(&t).standstill, texts(&h, &t)), (None, vec!["two".to_string(), "three".into()]));

    let h = harness(AdapterCaps::all());
    let t = at_work(&h).await;
    h.svc.stop_turn(&t).await.unwrap();
    h.settle().await;
    assert_eq!(h.thread(&t).standstill, Some(Standstill::Queue));
    h.svc.set_queue(&t, Vec::new()).await.unwrap();
    h.settle().await;
    assert_eq!(h.thread(&t).standstill, None);
}

/// As the composer sends: into the turn when that is possible.
async fn say_now(h: &Harness, t: &ThreadId, text: &str) {
    h.svc.send(t, input(text), SendMode::Steer).await.unwrap();
}

/// What the agent got after its start, with the way it got there.
fn got(h: &Harness) -> Vec<String> {
    h.calls().iter().filter_map(|c| c.strip_prefix("send:")).map(str::to_string).collect()
}

#[tokio::test(start_paused = true)]
async fn what_is_written_during_a_start_goes_into_the_turn_that_begins_except_what_waits_on_purpose() {
    let h = harness(AdapterCaps::all());
    h.factory.delay_start(Duration::from_secs(5));
    h.factory.push_turn(vec![ScriptStep::Hold]);
    let t = h.started_thread().await.id;
    say_now(&h, &t, "one").await;
    say_now(&h, &t, "two").await;
    say(&h, &t, "later").await;
    say_now(&h, &t, "three").await;
    h.svc.send_as(&t, input("step"), SendMode::Queue, TurnOrigin::Workflow).await.unwrap();
    h.settle_for(Duration::from_secs(1)).await;
    assert_eq!(texts(&h, &t), ["two", "later", "three", "step"]);
    h.settle_for(Duration::from_secs(5)).await;
    assert_eq!(got(&h), ["queue:one", "steer:two", "steer:three"]);
    assert_eq!(texts(&h, &t), ["later", "step"]);
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    assert_eq!(got(&h)[3..], ["queue:later", "queue:step"]);
}

#[tokio::test(start_paused = true)]
async fn what_is_written_while_a_turn_stops_goes_into_the_next_one_and_the_queue_still_waits() {
    let h = harness(AdapterCaps::all());
    let t = at_work(&h).await;
    h.factory.delay_stop(Duration::from_secs(5));
    let (svc, id) = (h.svc.clone(), t.clone());
    let stop = tokio::spawn(async move { svc.stop_turn(&id).await });
    h.settle().await;
    h.factory.push_turn(vec![ScriptStep::Hold]);
    for text in ["new", "and this"] {
        say_now(&h, &t, text).await;
    }
    h.settle_for(Duration::from_secs(10)).await;
    assert!(stop.await.unwrap().is_ok());
    assert_eq!(got(&h), ["queue:one", "queue:new", "steer:and this"]);
    assert_eq!(texts(&h, &t), ["two", "three"]);
}

#[tokio::test(start_paused = true)]
async fn what_an_agent_that_takes_nothing_into_a_turn_gets_waits_in_its_order() {
    let h = harness(AdapterCaps { steer: false, ..AdapterCaps::all() });
    h.factory.delay_start(Duration::from_secs(5));
    h.factory.push_turn(vec![ScriptStep::Hold]);
    let t = h.started_thread().await.id;
    say_now(&h, &t, "one").await;
    say_now(&h, &t, "two").await;
    h.settle_for(Duration::from_secs(6)).await;
    say_now(&h, &t, "three").await;
    h.settle().await;
    assert_eq!((got(&h), texts(&h, &t)), (vec!["queue:one".to_string()], vec!["two".into(), "three".into()]));
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    assert_eq!(got(&h), ["queue:one", "queue:two", "queue:three"]);
}

/// The user stopped the start: what they wrote during it goes out one by one once they let it.
#[tokio::test(start_paused = true)]
async fn what_a_stopped_start_left_goes_out_turn_by_turn() {
    let h = harness(AdapterCaps::all());
    h.factory.delay_start(Duration::from_secs(60));
    let t = h.started_thread().await.id;
    say_now(&h, &t, "one").await;
    say_now(&h, &t, "two").await;
    h.settle().await;
    h.svc.stop_turn(&t).await.unwrap();
    h.settle().await;
    assert_eq!((got(&h), texts(&h, &t)), (vec![], vec!["one".to_string(), "two".into()]));
    h.factory.delay_start(Duration::ZERO);
    h.factory.push_turn(vec![ScriptStep::Hold]);
    h.svc.send_queued(&t, id_of(&h, &t, "one")).await.unwrap();
    h.settle().await;
    assert_eq!((got(&h), texts(&h, &t)), (vec!["queue:one".to_string()], vec!["two".into()]));
}

#[tokio::test(start_paused = true)]
async fn a_message_that_is_edited_during_a_start_goes_into_the_turn_once_the_edit_is_over() {
    let h = harness(AdapterCaps::all());
    h.factory.delay_start(Duration::from_secs(5));
    h.factory.push_turn(vec![ScriptStep::Hold]);
    let t = h.started_thread().await.id;
    say_now(&h, &t, "one").await;
    say_now(&h, &t, "two").await;
    h.settle_for(Duration::from_secs(1)).await;
    let two = queue(&h, &t).remove(0);
    h.svc.hold_queued(&t, Some(two.id.clone())).await.unwrap();
    h.settle_for(Duration::from_secs(6)).await;
    assert_eq!(got(&h), ["queue:one"]);
    h.svc.set_queue(&t, vec![QueuedMessage { text: "two, better".into(), ..two }]).await.unwrap();
    h.svc.hold_queued(&t, None).await.unwrap();
    h.settle().await;
    assert_eq!(got(&h), ["queue:one", "steer:two, better"]);
}

#[tokio::test(start_paused = true)]
async fn a_message_goes_into_a_turn_that_waits_for_a_permission_and_answers_nothing() {
    let h = harness(AdapterCaps::all());
    let t = h.thread_waiting_for_approval().await.id;
    say_now(&h, &t, "use the other folder").await;
    h.settle().await;
    let thread = h.thread(&t);
    assert_eq!((thread.status, thread.needs_you), (ThreadStatus::NeedsYou, true));
    assert_eq!(got(&h).last().unwrap(), "steer:use the other folder");
    assert!(!h.events(&t).iter().any(|e| matches!(e, ThreadEvent::ApprovalDone { .. })));
}

#[tokio::test(start_paused = true)]
async fn the_thread_says_that_the_agent_did_not_read_a_message_before_its_turn_was_cut() {
    use crate::notices;
    let said = |h: &Harness, t: &ThreadId| {
        h.events(t).iter().filter(|e| matches!(e, ThreadEvent::Notice { key, .. } if key == notices::NOT_READ)).count()
    };
    for status in [TurnStatus::Interrupted, TurnStatus::Completed] {
        let h = harness(AdapterCaps::all());
        h.factory.defer_steers();
        h.factory.push_turn(vec![ScriptStep::Hold]);
        let t = h.started_thread().await.id;
        h.svc.set_visible("main", Some(t.clone()));
        say_now(&h, &t, "one").await;
        say_now(&h, &t, "left").await;
        h.settle().await;
        assert!(texts(&h, &t).is_empty(), "it stands in the chat");
        if status == TurnStatus::Completed {
            // It goes out at once: nothing waits.
            h.factory.release_hold(status);
            h.settle().await;
            assert_eq!((said(&h, &t), got(&h).last().unwrap().as_str()), (0, "queue:left"));
        } else {
            h.svc.stop_turn(&t).await.unwrap();
            h.settle().await;
            assert_eq!((said(&h, &t), texts(&h, &t)), (1, vec!["left".to_string()]));
        }
    }
}
