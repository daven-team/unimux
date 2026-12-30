use std::time::Duration;

use serde_json::json;

use super::*;
use crate::adapter::{AdapterCaps, SendMode};
use crate::event::{ApprovalQuestion, TurnOrigin};
use crate::notices::{FOLDER_UNREADABLE, FOLDER_UNTRUSTED, GOES_ON_ALREADY, LIMIT_IS_OVER, LIMIT_WITHOUT_END, PROJECT_REMOVED};
use crate::service::ChatDeps;
use crate::service::tests::{asking_harness, next_run};
use crate::testing::{Harness, ScriptStep, agent_message_local, harness, input, pid};
use crate::thread::ThreadStatus;

const HOUR: i64 = 60 * 60 * 1000;

fn window(kind: &str, used_percent: f64, resets_at: i64) -> LimitWindow {
    LimitWindow { kind: kind.into(), used_percent, resets_at, label: None }
}

fn at_limit() -> TurnStatus {
    TurnStatus::Failed { kind: FailKind::Limit, message: "limit".into(), model_refused: false }
}

fn sent(h: &Harness) -> Vec<String> {
    h.calls().iter().filter_map(|c| c.strip_prefix("send:queue:")).map(str::to_string).collect()
}

async fn say(h: &Harness, t: &ThreadId, text: &str) {
    h.svc.send(t, input(text), SendMode::Queue).await.unwrap();
}

fn resume_at(h: &Harness, t: &ThreadId) -> Option<i64> {
    h.thread(t).resume_at
}

/// A second of the clock that lies `ms` ahead.
fn ahead(h: &Harness, ms: i64) -> i64 {
    (h.deps.now_ms() + ms) / 1000
}

/// A thread whose turn `one` met a limit that lasts an hour, after `steps`.
async fn limited(h: &Harness, steps: Vec<ScriptStep>) -> ThreadId {
    let windows = vec![window("5h", 100.0, ahead(h, HOUR))];
    let mut turn = vec![ScriptStep::Emit(ThreadEvent::Limits { provider: pid("claude"), windows })];
    turn.extend(steps);
    turn.push(ScriptStep::EndTurn(at_limit()));
    h.factory.push_turn(turn);
    let t = h.started_thread().await.id;
    say(h, &t, "one").await;
    h.settle().await;
    t
}

/// As [`limited`], and the user armed the timer.
async fn armed(h: &Harness) -> ThreadId {
    let t = limited(h, Vec::new()).await;
    h.svc.resume_at_reset(&t).await.unwrap();
    assert!(resume_at(h, &t).is_some());
    t
}

/// The clock of the computer moves, and whoever looks at it gets the time to.
async fn pass(h: &Harness, ms: i64) {
    h.deps.advance_clock(ms);
    h.settle_for(Duration::from_secs(40)).await;
}

#[tokio::test(start_paused = true)]
async fn it_goes_on_once_a_minute_after_the_limit() {
    let h = harness(AdapterCaps::all());
    let reset = ahead(&h, HOUR) * 1000;
    let t = limited(&h, Vec::new()).await;
    let place = h.thread(&t).updated_at;
    pass(&h, 2 * HOUR).await;
    assert_eq!(sent(&h), ["one"], "nothing goes on without a click");
    h.deps.advance_clock(-2 * HOUR);

    h.svc.resume_at_reset(&t).await.unwrap();
    h.svc.resume_at_reset(&t).await.unwrap();
    assert!((reset..reset + 2_000).contains(&(resume_at(&h, &t).unwrap() - AFTER_RESET_MS)));
    assert_eq!(h.thread(&t).updated_at, place, "it keeps its place in the list");
    pass(&h, HOUR - 60_000).await;
    assert_eq!(sent(&h), ["one"], "not before");
    pass(&h, 3 * 60_000).await;
    assert_eq!((sent(&h), resume_at(&h, &t)), (vec!["one".to_string(), "one".into()], None), "the agent had done nothing");
    pass(&h, 24 * HOUR).await;
    assert_eq!(sent(&h).len(), 2);
}

#[tokio::test(start_paused = true)]
async fn what_the_agent_did_stands_and_it_is_told_to_continue() {
    let h = harness(AdapterCaps::all());
    let t = limited(&h, vec![ScriptStep::Emit(agent_message_local("a", "half of it"))]).await;
    h.svc.resume_at_reset(&t).await.unwrap();
    pass(&h, HOUR + 2 * 60_000).await;
    assert_eq!(sent(&h), ["one", CONTINUE_TEXT]);
}

/// The same limit again: the row has its button, and nobody promises anything.
#[tokio::test(start_paused = true)]
async fn a_limit_met_again_arms_nothing_by_itself() {
    let h = harness(AdapterCaps::all());
    let t = armed(&h).await;
    let windows = vec![window("5h", 100.0, ahead(&h, 6 * HOUR))];
    h.factory.push_turn(vec![
        ScriptStep::Emit(ThreadEvent::Limits { provider: pid("claude"), windows }),
        ScriptStep::EndTurn(at_limit()),
    ]);
    pass(&h, HOUR + 2 * 60_000).await;
    assert_eq!((sent(&h).len(), resume_at(&h, &t)), (2, None));
    pass(&h, 10 * HOUR).await;
    assert_eq!(sent(&h).len(), 2);
}

#[tokio::test(start_paused = true)]
async fn a_message_a_stop_a_close_and_the_user_end_the_timer() {
    for how in ["cancel", "message", "stop", "stop all", "archive", "routine"] {
        let h = harness(AdapterCaps::all());
        let t = armed(&h).await;
        match how {
            "cancel" => h.svc.cancel_resume(&t).unwrap(),
            "message" => say(&h, &t, "two").await,
            "stop" => h.svc.stop_turn(&t).await.unwrap(),
            "stop all" => {
                h.svc.shared().index.update(&t, |t| {
                    t.spawn =
                        Some(crate::thread::ThreadSpawn { by_thread_id: None, by_cell_id: Some("c".into()), depth: 1, at: 1 });
                });
                h.svc.stop_agent_started().await;
            }
            "archive" => h.svc.archive(&t, true).await.unwrap(),
            _ => h.svc.send_as(&t, input("two"), SendMode::Queue, TurnOrigin::Routine).await.unwrap(),
        }
        h.settle().await;
        assert_eq!(resume_at(&h, &t), None, "{how}");
        let before = sent(&h).len();
        pass(&h, 2 * HOUR).await;
        assert_eq!(sent(&h).len(), before, "{how}");
    }
}

#[tokio::test(start_paused = true)]
async fn the_next_start_of_unimux_keeps_it() {
    let h = harness(AdapterCaps::all());
    let t = armed(&h).await;
    let h = next_run(h, false).await;
    h.svc.startup_sweep();
    assert!(resume_at(&h, &t).is_some());
    pass(&h, 60_000).await;
    assert_eq!(sent(&h), ["one"]);
    pass(&h, HOUR + 60_000).await;
    assert_eq!((sent(&h), resume_at(&h, &t)), (vec!["one".to_string(), "one".into()], None));

    // Unimux was closed when the limit ended.
    for (late, goes_on) in [(11 * HOUR, true), (14 * HOUR, false)] {
        let h = harness(AdapterCaps::all());
        let t = armed(&h).await;
        let h = next_run(h, false).await;
        h.deps.advance_clock(late);
        h.svc.startup_sweep();
        assert_eq!(resume_at(&h, &t).is_some(), goes_on, "one that is too late says so at once");
        h.settle_for(Duration::from_secs(40)).await;
        assert_eq!((sent(&h).len(), resume_at(&h, &t)), (if goes_on { 2 } else { 1 }, None), "{late}");
    }
}

/// The computer slept through it.
#[tokio::test(start_paused = true)]
async fn one_that_is_too_late_is_dropped_while_unimux_runs_too() {
    let h = harness(AdapterCaps::all());
    let t = armed(&h).await;
    pass(&h, 14 * HOUR).await;
    assert_eq!((sent(&h).len(), resume_at(&h, &t)), (1, None));
}

/// The user is not there to be asked: the thread says what kept it from starting, and the lists show that something is wrong.
#[tokio::test(start_paused = true)]
async fn one_that_cannot_start_says_why() {
    for (what, key) in [("trust", FOLDER_UNTRUSTED), ("folder", FOLDER_UNREADABLE), ("project", PROJECT_REMOVED)] {
        let (h, trust, root, _store) = asking_harness();
        trust.trust(&root).unwrap();
        let t = armed(&h).await;
        let h = next_run(h, false).await;
        h.svc.startup_sweep();
        match what {
            "trust" => trust.remove(&root).unwrap(),
            "folder" => std::fs::remove_dir_all(&root).unwrap(),
            _ => h.deps.remove_project("p1"),
        }
        pass(&h, HOUR + 2 * 60_000).await;
        let events = h.svc.read(&t, None).await.unwrap().events;
        let told = |e: &&PersistedEvent| matches!(&e.event, ThreadEvent::Notice { key: k, .. } if k == key);
        assert_eq!(events.iter().filter(told).count(), 1, "{what}");
        let now = h.thread(&t);
        assert_eq!((sent(&h).len(), now.resume_at, now.standstill), (1, None, None), "{what}");
        assert_eq!((now.status, now.unseen_failure), (ThreadStatus::Error, Some(FailKind::Provider)), "{what}");
        if what == "trust" {
            // The row still offers the next try, and the window asks then.
            trust.trust(&root).unwrap();
            let Limited { turn, input, .. } = h.svc.limited(&t).await.unwrap().unwrap();
            h.svc.go_on(&t, turn, input).await.unwrap();
            h.settle().await;
            assert_eq!((sent(&h).len(), h.thread(&t).unseen_failure, h.thread(&t).failure), (2, None, None));
        }
    }
}

/// The user gave up on it at the very moment: that is no failure.
#[tokio::test(start_paused = true)]
async fn what_stands_in_the_way_is_no_word_about_a_thread_that_goes_on() {
    let h = harness(AdapterCaps::all());
    let t = armed(&h).await;
    h.factory.push_turn(vec![ScriptStep::Hold]);
    say(&h, &t, "two").await;
    h.settle().await;
    let error = crate::service::project_removed();
    h.svc.shared().dispatch(&t, Cmd::NotResumed { error }).unwrap();
    h.settle().await;
    assert_eq!((h.thread(&t).status, h.thread(&t).unseen_failure), (ThreadStatus::Working, None));
    assert!(!h.events(&t).iter().any(|e| matches!(e, ThreadEvent::Notice { .. })));
}

#[tokio::test(start_paused = true)]
async fn an_open_question_stays_open() {
    let h = harness(AdapterCaps::all());
    let t = limited(&h, Vec::new()).await;
    h.svc.ask_later(&t, vec![ApprovalQuestion::new("db", "Which database?")]).await.unwrap();
    h.svc.resume_at_reset(&t).await.unwrap();
    pass(&h, HOUR + 2 * 60_000).await;
    assert_eq!((sent(&h).len(), h.thread(&t).open_questions), (2, 1));
}

#[tokio::test(start_paused = true)]
async fn without_a_limit_or_a_time_there_is_no_timer() {
    let h = harness(AdapterCaps::all());
    let well = h.thread_after_one_turn("s-1").await.id;
    h.factory.push_turn(vec![ScriptStep::EndTurn(at_limit())]);
    let unknown = h.started_thread().await.id;
    say(&h, &unknown, "one").await;
    h.settle().await;
    for (t, key) in [(&well, GOES_ON_ALREADY), (&unknown, LIMIT_WITHOUT_END)] {
        let refused = h.svc.resume_at_reset(t).await.unwrap_err();
        assert_eq!((refused.code, refused.key.as_deref()), (ChatErrorCode::Refused, Some(key)));
        assert_eq!(resume_at(&h, t), None);
    }
    assert_eq!(h.svc.cancel_resume(&ThreadId("nobody".into())).unwrap_err().code, ChatErrorCode::UnknownThread);

    let h = harness(AdapterCaps::all());
    let t = limited(&h, Vec::new()).await;
    // The click came a moment after the reset.
    h.deps.advance_clock(HOUR + 1_000);
    assert_eq!(h.svc.resume_at_reset(&t).await.unwrap_err().key.as_deref(), Some(LIMIT_IS_OVER));
    h.deps.advance_clock(-HOUR - 1_000);
    h.factory.push_turn(vec![ScriptStep::Hold]);
    say(&h, &t, "two").await;
    h.settle().await;
    assert!(h.svc.resume_at_reset(&t).await.is_err(), "it works");
    assert_eq!(h.thread(&t).status, ThreadStatus::Working);
}

#[test]
fn the_reset_is_the_last_one_of_the_windows_that_count() {
    let now = 1_000_000;
    let at = |windows: &[LimitWindow], model| reset_at(windows, now, model);
    assert_eq!(at(&[], None), None);
    assert_eq!(at(&[window("5h", 99.0, 5_000), window("7d", 100.0, 900)], None), None, "room, and one that is over");
    assert_eq!(at(&[window("5h", 100.0, 5_000), window("7d", 100.0, 9_000)], None), Some(9_000_000));
    let opus = [window("5h", 100.0, 5_000), window("7d-opus", 100.0, 9_000)];
    assert_eq!(at(&opus, Some("claude-opus-4-1")), Some(9_000_000));
    assert_eq!(at(&opus, Some("sonnet")), Some(5_000_000));
    assert_eq!((at(&opus, None), at(&opus[1..], None)), (Some(5_000_000), Some(9_000_000)), "a guess");
}

#[test]
fn an_account_read_later_knows_better_than_the_sessions() {
    let (old, new) = (vec![window("5h", 100.0, 5)], vec![window("5h", 10.0, 9)]);
    let account = |read_at| Some(AccountWindows { windows: new.clone(), read_at });
    let both = [old.clone(), new.clone()].concat();
    assert_eq!(windows_now(None, old.clone(), 5), old);
    assert_eq!(windows_now(account(Some(6)), old.clone(), 5), new);
    assert_eq!(windows_now(account(Some(4)), old.clone(), 5), both);
    assert_eq!(windows_now(account(None), old, 5), both);
}

/// The same cases as `nextInput` of the windows.
#[test]
fn it_sends_the_message_again_only_when_nothing_was_done() {
    let thread = ThreadId("t".into());
    let turn = |seq: u32| TurnId::of(&thread, seq).0;
    let user = |turn: &str, n: u32, text: &str| json!({ "type": "userMessage", "itemId": format!("{turn}:{n}"), "text": text, "attachments": [] });
    let begin = |seq: u32| json!({ "type": "turnStarted", "turnId": turn(seq), "origin": "user" });
    let end = |seq: u32| json!({ "type": "turnEnded", "turnId": turn(seq), "durationMs": 1, "status": { "status": "failed", "kind": "limit", "message": "m" } });
    let item = |seq: u32, kind: &str| json!({ "type": "itemCompleted", "item": { "id": format!("{}:9", turn(seq)), "turnId": turn(seq), "startedAt": 1, "endedAt": 2, "kind": kind, "text": "t" } });
    let queued = json!({ "type": "queueChanged", "items": [{ "id": "q", "text": "later", "attachments": [], "createdAt": 1 }] });
    let next = |events: &[serde_json::Value]| {
        let event = |(seq, event): (usize, &serde_json::Value)| PersistedEvent {
            seq: seq as u64,
            at: 1,
            event: serde_json::from_value(event.clone()).unwrap_or_else(|e| panic!("{e}: {event}")),
        };
        limited_turn(&events.iter().enumerate().map(event).collect::<Vec<_>>()).map(|limited| limited.input.text)
    };
    let (one, two) = (user(&turn(1), 0, "one"), user(&turn(1), 1, "two"));
    let is = |text: &str| Some(text.to_string());
    assert_eq!(next(&[begin(1), one.clone(), end(1)]), is("one"));
    assert_eq!(next(&[begin(1), one.clone(), item(1, "reasoning"), two.clone(), end(1)]), is("one\n\ntwo"));
    assert_eq!(next(&[begin(1), one.clone(), item(1, "agentMessage"), end(1)]), is(CONTINUE_TEXT));
    assert_eq!(next(&[begin(1), one.clone(), user(&turn(1), 1, "later"), end(1), queued]), is("one"), "it waits in the queue");
    assert_eq!(next(&[two, end(1)]), is(CONTINUE_TEXT), "the beginning is not read");
    assert_eq!(next(&[begin(1), one.clone(), end(1), user("x", 0, "to others")]), None);
    assert_eq!(next(&[begin(1), one.clone(), end(1), begin(2)]), None);
    assert_eq!(next(&[begin(1), one]), None);
}

/// The user lets the agent go on by itself: at the limit the timer is armed as with their click.
#[tokio::test(start_paused = true)]
async fn an_agent_that_may_goes_on_by_itself_and_no_other_does() {
    for may in [false, true] {
        let h = harness(AdapterCaps::all());
        if may {
            h.deps.let_resume(true);
        }
        let reset = ahead(&h, HOUR) * 1000;
        let t = limited(&h, Vec::new()).await;
        let at = resume_at(&h, &t);
        assert_eq!(at.is_some(), may);
        assert!(at.is_none_or(|at| (reset..reset + 2_000).contains(&(at - AFTER_RESET_MS))));
        pass(&h, HOUR + 2 * 60_000).await;
        assert_eq!((sent(&h).len(), resume_at(&h, &t)), (if may { 2 } else { 1 }, None));
    }
}

/// "Cancel" ends this timer as any other, and the next limit asks nobody again.
#[tokio::test(start_paused = true)]
async fn the_user_can_cancel_the_timer_an_agent_armed() {
    let h = harness(AdapterCaps::all());
    h.deps.let_resume(true);
    let t = limited(&h, Vec::new()).await;
    h.svc.cancel_resume(&t).unwrap();
    pass(&h, 3 * HOUR).await;
    assert_eq!((sent(&h).len(), resume_at(&h, &t)), (1, None));
}

/// The user takes the choice back while the limit lasts: the row asks again, and nothing is sent.
#[tokio::test(start_paused = true)]
async fn the_choice_taken_back_ends_the_timer_it_armed() {
    for is_told in [true, false] {
        let h = harness(AdapterCaps::all());
        h.deps.let_resume(true);
        let t = limited(&h, Vec::new()).await;
        h.svc.agent_prefs_changed();
        assert!(resume_at(&h, &t).is_some(), "the choice is still there");
        h.deps.let_resume(false);
        if is_told {
            h.svc.agent_prefs_changed();
            assert_eq!(resume_at(&h, &t), None);
        }
        pass(&h, 3 * HOUR).await;
        assert_eq!((sent(&h).len(), resume_at(&h, &t)), (1, None), "{is_told}");
        assert!(h.thread(&t).standstill.is_some());
    }
}

/// A click is a word of its own, also on a chat whose first timer came from the setting.
#[tokio::test(start_paused = true)]
async fn a_timer_the_user_armed_outlives_the_choice() {
    for was_by_setting in [false, true] {
        let h = harness(AdapterCaps::all());
        h.deps.let_resume(was_by_setting);
        let t = limited(&h, Vec::new()).await;
        h.svc.cancel_resume(&t).unwrap();
        h.svc.resume_at_reset(&t).await.unwrap();
        h.deps.let_resume(false);
        h.svc.agent_prefs_changed();
        assert!(resume_at(&h, &t).is_some());
        pass(&h, HOUR + 2 * 60_000).await;
        assert_eq!((sent(&h).len(), resume_at(&h, &t)), (2, None));
    }
}

/// Nobody knows when the limit ends, or it is over already: the row asks, and nothing is tried again and again.
#[tokio::test(start_paused = true)]
async fn a_limit_without_a_known_end_arms_nothing_by_itself() {
    let nobody_knows = |_: &Harness| Vec::new();
    let is_over = |h: &Harness| vec![window("5h", 100.0, ahead(h, -60_000))];
    for windows in [&nobody_knows as &dyn Fn(&Harness) -> Vec<LimitWindow>, &is_over] {
        let h = harness(AdapterCaps::all());
        h.deps.let_resume(true);
        let windows = windows(&h);
        h.factory.push_turn(vec![
            ScriptStep::Emit(ThreadEvent::Limits { provider: pid("claude"), windows }),
            ScriptStep::EndTurn(at_limit()),
        ]);
        let t = h.started_thread().await.id;
        say(&h, &t, "one").await;
        h.settle().await;
        assert_eq!(resume_at(&h, &t), None);
        pass(&h, 10 * HOUR).await;
        assert_eq!(sent(&h).len(), 1);
    }
}

/// What it began by itself waits for another limit too, but not for one that is always over in a moment.
#[tokio::test(start_paused = true)]
async fn a_limit_met_again_waits_only_for_an_end_that_is_not_near() {
    for (ms, waits) in [(6 * HOUR, true), (2 * 60_000, false)] {
        let h = harness(AdapterCaps::all());
        h.deps.let_resume(true);
        let t = limited(&h, Vec::new()).await;
        let next = vec![window("5h", 100.0, ahead(&h, HOUR + 2 * 60_000 + ms))];
        h.factory.push_turn(vec![
            ScriptStep::Emit(ThreadEvent::Limits { provider: pid("claude"), windows: next }),
            ScriptStep::EndTurn(at_limit()),
        ]);
        pass(&h, HOUR + 2 * 60_000).await;
        assert_eq!((sent(&h).len(), resume_at(&h, &t).is_some()), (2, waits), "{ms}");
    }
}

/// Refused each time, with an end that is always a few hours ahead: after three times the user is asked, and their own message or
/// click begins anew.
#[tokio::test(start_paused = true)]
async fn it_does_not_try_for_ever() {
    let h = harness(AdapterCaps::all());
    h.deps.let_resume(true);
    let refuse = |h: &Harness, ms: i64| {
        let windows = vec![window("5h", 100.0, ahead(h, ms))];
        h.factory.push_turn(vec![
            ScriptStep::Emit(ThreadEvent::Limits { provider: pid("claude"), windows }),
            ScriptStep::EndTurn(at_limit()),
        ]);
    };
    let t = limited(&h, Vec::new()).await;
    for tries in [2, 3] {
        assert!(resume_at(&h, &t).is_some());
        refuse(&h, 8 * HOUR);
        pass(&h, 7 * HOUR).await;
        assert_eq!(sent(&h).len(), tries);
    }
    assert_eq!(resume_at(&h, &t), None);
    pass(&h, 7 * HOUR).await;
    assert_eq!(sent(&h).len(), 3);
    refuse(&h, 5 * HOUR);
    say(&h, &t, "again").await;
    h.settle().await;
    assert_eq!(sent(&h).len(), 4);
    assert!(resume_at(&h, &t).is_some());
}

/// Work was done each time: the next limit is one of its own.
#[test]
fn only_tries_without_any_work_count() {
    let turn = |n| TurnId::of(&ThreadId::new(), n);
    let (one, two, three) = (turn(1), turn(2), turn(3));
    let begin = |id: &TurnId| ThreadEvent::TurnStarted { turn_id: id.clone(), origin: TurnOrigin::User };
    let end = |id: &TurnId, status| ThreadEvent::TurnEnded { turn_id: id.clone(), status, duration_ms: 1 };
    let said = |id: &TurnId| {
        let ThreadEvent::ItemCompleted { item } = agent_message_local("a", "half") else { unreachable!() };
        ThreadEvent::ItemCompleted { item: crate::event::ChatItem { turn_id: id.clone(), ..item } }
    };
    let count = |events: &[ThreadEvent]| {
        let kept = |(n, event): (usize, &ThreadEvent)| PersistedEvent { seq: n as u64, at: 0, event: event.clone() };
        tries_in_vain(&events.iter().enumerate().map(kept).collect::<Vec<_>>())
    };
    let vain = |id: &TurnId| [begin(id), end(id, at_limit())];
    assert_eq!(count(&[vain(&one), vain(&two), vain(&three)].concat()), 3);
    assert_eq!(
        count(&[vain(&one).to_vec(), vec![begin(&two), said(&two), end(&two, at_limit())], vain(&three).to_vec()].concat()),
        1
    );
    assert_eq!(
        count(&[vain(&one).to_vec(), vec![begin(&two), end(&two, TurnStatus::Completed)], vain(&three).to_vec()].concat()),
        1
    );
    assert_eq!(count(&[]), 0);
}

#[tokio::test(start_paused = true)]
async fn the_turn_of_a_routine_arms_nothing_also_in_a_chat_of_the_user() {
    let h = harness(AdapterCaps::all());
    h.deps.let_resume(true);
    let t = h.started_thread().await.id;
    say(&h, &t, "hello").await;
    h.settle().await;
    let windows = vec![window("5h", 100.0, ahead(&h, HOUR))];
    h.factory.push_turn(vec![
        ScriptStep::Emit(ThreadEvent::Limits { provider: pid("claude"), windows }),
        ScriptStep::EndTurn(at_limit()),
    ]);
    h.svc.send_as(&t, input("two"), SendMode::Queue, TurnOrigin::Routine).await.unwrap();
    h.settle().await;
    assert!(h.thread(&t).is_the_users() && h.thread(&t).standstill.is_some());
    assert_eq!(resume_at(&h, &t), None);
}
