//! What agents owe each other, over the scripted adapter: every message has exactly one end.
use std::time::Duration;

use super::*;
use crate::adapter::PermissionLevel::{Ask, Auto};
use crate::adapter::{AdapterCaps, ChatErrorCode};
use crate::event::{FailKind, TurnStatus};
use crate::made::Made;
use crate::talk::{Answer, answers_text, message_text};
use crate::testing::{Harness, ScriptStep, agent_message_local, harness, input, pid};
use crate::thread::{SpawnInfo, StartThreadRequest};

const DONE: TurnStatus = TurnStatus::Completed;

/// The words of the agent, as the last text of the turn.
fn says(text: &str) -> ScriptStep {
    ScriptStep::Emit(agent_message_local(text, text))
}

fn owed(id: &str, to: &ThreadId, batch: &str) -> Owed {
    Owed { id: id.into(), to: to.clone(), batch: batch.into(), at: 1, chain: 3, state: OwedState::Sending, root: None }
}

async fn ask(h: &Harness, asked: &ThreadId, by: &ThreadId, id: &str) {
    let text = message_text(id, &format!("thread:{}", by.0), "Ann", true, "Which colour?");
    let batch = h.svc.running_turn(by).map_or_else(|| id.to_string(), |turn| turn.0);
    h.svc.send_from_agent(asked, text, Some(owed(id, by, &batch)), Ask).await.unwrap();
    h.settle().await;
}

/// Two chats, `(asks, asked)`; nobody looks at them.
async fn two(h: &Harness) -> (ThreadId, ThreadId) {
    let (a, b) = (h.started_thread().await.id, h.started_thread().await.id);
    h.svc.set_visible("main", None);
    (a, b)
}

fn due(h: &ChatService) -> Vec<(ThreadId, Vec<(String, Ending)>)> {
    h.answers_due().into_iter().map(|d| (d.to, d.answers.into_iter().map(|(_, id, how)| (id, how)).collect())).collect()
}

fn answered(text: &str) -> Ending {
    Ending::Answered { text: text.into(), asks_on: false, made: Made::default() }
}

fn states(h: &Harness, thread: &ThreadId) -> Vec<OwedState> {
    h.thread(thread).talk.owed.into_iter().map(|o| o.state).collect()
}

#[tokio::test(start_paused = true)]
async fn the_last_text_of_the_turn_that_took_a_message_is_owed_once() {
    let h = harness(AdapterCaps::all());
    let (a, b) = two(&h).await;
    h.factory.push_turn(vec![says("I look"), says("Blue"), ScriptStep::EndTurn(DONE)]);
    ask(&h, &b, &a, "m1").await;
    let first = h.svc.answers_due();
    assert_eq!(due(&h.svc), [(a.clone(), vec![("m1".into(), answered("Blue"))])]);
    assert_eq!((h.thread(&b).unread, h.thread(&b).talk.chain), (0, 3), "no news for the user");
    h.svc.answers_told(&first[0]).await;
    assert!(h.svc.answers_due().is_empty() && h.thread(&b).talk.owed.is_empty());

    // The next turn of the chat owes nothing, and the user starts the count again.
    h.factory.push_turn(vec![says("Red"), ScriptStep::EndTurn(DONE)]);
    h.svc.send(&b, input("and now?"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert!(h.svc.answers_due().is_empty());
    let talk = Talk { partners: vec![a], ..Talk::default() };
    assert_eq!((h.thread(&b).unread, h.thread(&b).talk), (1, talk));
}

#[tokio::test(start_paused = true)]
async fn a_busy_chat_answers_in_a_turn_of_its_own_and_a_word_of_the_user_in_it_changes_nothing() {
    let h = harness(AdapterCaps::all());
    let (a, b) = two(&h).await;
    h.factory.push_turn(vec![says("Mine"), ScriptStep::Hold]);
    h.svc.send(&b, input("work"), SendMode::Queue).await.unwrap();
    h.settle().await;
    ask(&h, &b, &a, "m1").await;
    assert_eq!(states(&h, &b), [OwedState::Waiting]);
    h.factory.push_turn(vec![says("Blue"), ScriptStep::Hold]);
    h.factory.release_hold(DONE);
    h.settle().await;
    assert_eq!(states(&h, &b), [OwedState::Working], "the turn of the user is none of its business");
    assert!(!h.svc.is_user_turn(&b).await);
    h.svc.send(&b, input("light blue, please"), SendMode::Steer).await.unwrap();
    h.settle().await;
    assert_eq!((h.svc.is_user_turn(&b).await, h.thread(&b).talk.chain), (true, 0));
    h.factory.release_hold(DONE);
    h.settle().await;
    assert_eq!(due(&h.svc), [(a, vec![("m1".into(), answered("Blue"))])]);
}

#[tokio::test(start_paused = true)]
async fn the_answers_to_one_turn_wait_for_each_other_and_for_its_end() {
    let h = harness(AdapterCaps::all());
    let (a, b) = two(&h).await;
    let c = h.started_thread().await.id;
    h.factory.push_turn(vec![ScriptStep::Hold]);
    h.svc.send(&a, input("ask them"), SendMode::Queue).await.unwrap();
    h.settle().await;
    h.factory.push_turn(vec![says("Blue"), ScriptStep::EndTurn(DONE)]);
    ask(&h, &b, &a, "m1").await;
    assert!(h.svc.answers_due().is_empty(), "the turn still asks");
    h.factory.push_turn(vec![says("Red"), ScriptStep::Hold]);
    ask(&h, &c, &a, "m2").await;
    let turn = h.svc.running_turn(&a).unwrap();
    assert!(h.svc.shared().is_owed(&a, &turn));
    // The first hold is the one of the chat that asks.
    h.factory.release_hold(DONE);
    h.settle().await;
    assert!(h.svc.running_turn(&a).is_none() && h.svc.answers_due().is_empty(), "one still works");
    h.factory.release_hold(DONE);
    h.settle().await;
    let mut all = due(&h.svc);
    all[0].1.sort_by(|x, y| x.0.cmp(&y.0));
    assert_eq!(all, [(a, vec![("m1".into(), answered("Blue")), ("m2".into(), answered("Red"))])]);
}

#[tokio::test(start_paused = true)]
async fn a_message_that_gets_no_answer_says_why() {
    let limit = TurnStatus::Failed { kind: FailKind::Limit, message: "limit".into(), model_refused: false };
    let broken = TurnStatus::Failed { kind: FailKind::Provider, message: "boom".into(), model_refused: false };
    for (what, how) in [
        ("limit", Ending::Limit),
        ("broken", Ending::Failed { why: "boom".into() }),
        ("silent", Ending::Silent),
        ("stop", Ending::Stopped),
        ("close", Ending::Stopped),
        ("archive", Ending::Stopped),
        ("archive while it waits", Ending::Stopped),
        ("taken out", Ending::Removed),
        ("crash", Ending::Failed { why: "the provider process ended during the turn".into() }),
    ] {
        let h = harness(AdapterCaps::all());
        let (a, b) = two(&h).await;
        let is_queued = matches!(what, "archive while it waits" | "taken out");
        if is_queued {
            h.factory.push_turn(vec![ScriptStep::Hold]);
            h.svc.send(&b, input("work"), SendMode::Queue).await.unwrap();
            h.settle().await;
        }
        h.factory.push_turn(match what {
            "limit" => vec![says("half"), ScriptStep::EndTurn(limit.clone())],
            "broken" => vec![says("half"), ScriptStep::EndTurn(broken.clone())],
            "silent" => vec![ScriptStep::EndTurn(DONE)],
            "crash" => vec![says("half"), ScriptStep::Crash],
            _ => vec![says("half"), ScriptStep::Hold],
        });
        ask(&h, &b, &a, "m1").await;
        match what {
            "stop" => h.svc.interrupt(&b).await.unwrap(),
            "close" => h.svc.close(&b).await.unwrap(),
            "taken out" => h.svc.set_queue(&b, Vec::new()).await.unwrap(),
            _ if what.starts_with("archive") => h.svc.archive(&b, true).await.unwrap(),
            _ => {}
        }
        h.settle().await;
        assert_eq!(due(&h.svc), [(a.clone(), vec![("m1".into(), how)])], "{what}");
        h.settle().await;
        assert_eq!(states(&h, &b).len(), 1, "{what}: once");
    }
}

#[tokio::test(start_paused = true)]
async fn a_refused_message_is_owed_nothing() {
    let h = harness(AdapterCaps::all());
    let (a, b) = two(&h).await;
    h.deps.set_binary(None);
    let text = message_text("m1", "thread:a", "Ann", true, "Hi");
    let refused = h.svc.send_from_agent(&b, text, Some(owed("m1", &a, "x")), Ask).await.unwrap_err();
    assert_eq!(refused.code, ChatErrorCode::NotInstalled);
    h.settle().await;
    assert!(h.thread(&b).talk.owed.is_empty() && h.svc.answers_due().is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_stop_while_the_session_starts_ends_the_message() {
    let h = harness(AdapterCaps::all());
    let (a, b) = two(&h).await;
    h.factory.delay_start(Duration::from_secs(5));
    ask(&h, &b, &a, "m1").await;
    assert_eq!(states(&h, &b), [OwedState::Waiting]);
    h.svc.close(&b).await.unwrap();
    h.settle().await;
    let ends = due(&h.svc);
    assert_eq!(ends.len(), 1);
    assert_eq!(ends[0].1[0].1, Ending::Stopped);
}

/// An answer starts a turn that owes nobody anything, so two agents never go on by themselves, and it is no word of the user.
#[tokio::test(start_paused = true)]
async fn an_answer_is_owed_no_answer_and_counts_in_the_chain() {
    let h = harness(AdapterCaps::all());
    let (a, b) = two(&h).await;
    h.factory.push_turn(vec![says("Blue"), ScriptStep::EndTurn(DONE)]);
    ask(&h, &b, &a, "m1").await;
    let first = h.svc.answers_due().remove(0);
    let answer = Answer { id: "m1".into(), from: b.clone(), name: "Bob".into(), how: first.answers[0].2.clone() };
    h.svc.answers_told(&first).await;
    h.factory.push_turn(vec![says("Thanks"), ScriptStep::Hold]);
    h.svc.send_from_agent(&a, answers_text(&[answer]), None, Ask).await.unwrap();
    h.settle().await;
    assert!(!h.svc.is_user_turn(&a).await);
    assert_eq!(h.thread(&a).talk.chain, 2, "the message and its answer");
    h.factory.release_hold(DONE);
    h.settle().await;
    assert!(h.svc.answers_due().is_empty());
    assert_eq!((h.thread(&a).unread, h.thread(&b).talk.owed.len()), (1, 0), "the last word for the user");
}

/// The first turn of a thread that an agent started answers; what comes later does not.
#[tokio::test(start_paused = true)]
async fn a_started_thread_owes_the_answer_to_its_task() {
    let h = harness(AdapterCaps::all());
    let a = h.started_thread().await.id;
    h.factory.push_turn(vec![says("Reviewed"), ScriptStep::EndTurn(DONE)]);
    let request = StartThreadRequest {
        project_id: "p1".into(),
        provider: Some(pid("claude")),
        origin: Some(TurnOrigin::Agent),
        spawn: Some(SpawnInfo { by_thread_id: Some(a.0.clone()), by_cell_id: None, depth: 1 }),
        initial_message: Some(input(&message_text("s1", "thread:a", "Ann", true, "Review it"))),
        owed: Some(owed("s1", &a, "x")),
        ..Default::default()
    };
    h.svc.set_visible("main", None);
    let started = h.svc.start(request).await.unwrap().id;
    h.settle().await;
    assert_eq!(due(&h.svc), [(a.clone(), vec![("s1".into(), answered("Reviewed"))])]);
    // The lists show that something is new there, without a number.
    let started = h.thread(&started);
    assert_eq!((started.unread, started.letters(), started.title.as_str()), (1, 0, "Review it"));
    assert_eq!((started.talk.partners, h.thread(&a).talk.partners), (vec![a], vec![started.id]));
}

/// The turn that unimux cut off owes its answer until it goes on, or until the thread is closed. A message that no turn took is
/// not waited for: its queue waits for the user now.
#[tokio::test(start_paused = true)]
async fn what_is_owed_survives_a_restart() {
    for closes in [false, true] {
        let h = harness(AdapterCaps::all());
        let (a, b) = two(&h).await;
        h.factory.push_turn(vec![says("half"), ScriptStep::Hold]);
        ask(&h, &b, &a, "m1").await;
        ask(&h, &b, &a, "m2").await;
        h.svc.shutdown(Duration::ZERO).await;
        assert_eq!(states(&h, &b), [OwedState::Working, OwedState::Waiting]);
        assert!(h.svc.answers_due().is_empty());

        let svc = ChatService::with_factory(h.deps.clone(), h.dir.path().to_path_buf(), h.factory.clone());
        let h = Harness { svc, ..h };
        let ended = |how| OwedState::Ended { how };
        assert_eq!(states(&h, &b), [OwedState::Working, ended(Ending::Lost)]);
        assert!(!h.svc.has_queued(&b).await && h.svc.answers_due().len() == 1);
        if closes {
            h.svc.close(&b).await.unwrap();
            h.settle().await;
            assert_eq!(states(&h, &b), [ended(Ending::Stopped), ended(Ending::Lost)]);
            continue;
        }
        h.factory.push_turn(vec![says("Blue"), ScriptStep::EndTurn(DONE)]);
        h.svc.send(&b, input("continue"), SendMode::Queue).await.unwrap();
        h.settle().await;
        let ends: Vec<_> = due(&h.svc).into_iter().flat_map(|(_, ends)| ends).collect();
        assert_eq!(ends, [("m1".into(), answered("Blue")), ("m2".into(), Ending::Lost)]);
    }
}

#[tokio::test(start_paused = true)]
async fn an_answer_that_was_ready_is_still_due_after_a_restart_and_the_chat_knows_what_it_has() {
    let h = harness(AdapterCaps::all());
    let (a, b) = two(&h).await;
    h.factory.push_turn(vec![says("Blue"), ScriptStep::EndTurn(DONE)]);
    ask(&h, &b, &a, "m1").await;
    h.svc.shutdown(Duration::ZERO).await;
    let svc = ChatService::with_factory(h.deps.clone(), h.dir.path().to_path_buf(), h.factory.clone());
    assert_eq!(due(&svc), [(a.clone(), vec![("m1".into(), answered("Blue"))])]);
    assert!(svc.has_message(&b, "unimux: new message m1 from ") && !svc.has_message(&a, "unimux: new message m1 from "));
}

fn limit() -> TurnStatus {
    TurnStatus::Failed { kind: FailKind::Limit, message: "limit".into(), model_refused: false }
}

/// The queue stands after a failure until somebody writes: the one that asked hears why, and its other answers do not wait.
#[tokio::test(start_paused = true)]
async fn a_message_behind_a_turn_that_failed_or_a_start_that_failed_has_its_end() {
    let broken = TurnStatus::Failed { kind: FailKind::Provider, message: "boom".into(), model_refused: false };
    for (status, how) in [(limit(), Ending::Limit), (broken, Ending::Failed { why: "boom".into() })] {
        let h = harness(AdapterCaps::all());
        let (a, b) = two(&h).await;
        h.factory.push_turn(vec![ScriptStep::Hold]);
        h.svc.send(&b, input("work"), SendMode::Queue).await.unwrap();
        h.svc.send(&b, input("and this"), SendMode::Queue).await.unwrap();
        h.settle().await;
        ask(&h, &b, &a, "m1").await;
        h.factory.release_hold(status);
        h.settle().await;
        assert_eq!(due(&h.svc), [(a, vec![("m1".into(), how)])]);
        // What the user queued stays.
        h.svc.send(&b, input("go on"), SendMode::Queue).await.unwrap();
        h.settle().await;
        let sent: Vec<String> = h.factory.inputs().into_iter().map(|input| input.text).collect();
        assert_eq!(sent, ["work", "and this", "go on"]);
    }
    let h = harness(AdapterCaps::all());
    let (a, b) = two(&h).await;
    h.factory.fail_start("no start");
    ask(&h, &b, &a, "m1").await;
    assert_eq!(due(&h.svc), [(a, vec![("m1".into(), Ending::Failed { why: "no start".into() })])]);
    assert!(!h.svc.has_queued(&b).await);
}

/// A Stop holds: an answer starts the chat again only after the user wrote there, or another agent gave it new work.
#[tokio::test(start_paused = true)]
async fn an_answer_waits_while_the_user_has_stopped_the_chat_that_asked() {
    for how in ["stop", "close"] {
        let h = harness(AdapterCaps::all());
        let (a, b) = two(&h).await;
        h.factory.push_turn(vec![ScriptStep::Hold]);
        h.svc.send(&a, input("ask them"), SendMode::Queue).await.unwrap();
        h.settle().await;
        h.factory.push_turn(vec![says("Blue"), ScriptStep::EndTurn(DONE)]);
        ask(&h, &b, &a, "m1").await;
        match how {
            "stop" => h.svc.stop_turn(&a).await.unwrap(),
            _ => h.svc.close(&a).await.unwrap(),
        }
        h.settle().await;
        assert_eq!(states(&h, &b), [OwedState::Ended { how: answered("Blue") }], "{how}");
        assert!(h.svc.answers_due().is_empty(), "{how}");
        h.factory.push_turn(vec![says("Well"), ScriptStep::Hold]);
        h.svc.send(&a, input("only blue or red"), SendMode::Queue).await.unwrap();
        h.settle().await;
        assert!(h.svc.answers_due().is_empty(), "{how}: it works, and a stop of this turn has to hold too");
        h.factory.release_hold(DONE);
        h.settle().await;
        assert_eq!(due(&h.svc), [(a, vec![("m1".into(), answered("Blue"))])], "{how}");
    }
}

#[tokio::test(start_paused = true)]
async fn an_answer_waits_while_the_chat_that_asked_stands_at_a_limit() {
    let h = harness(AdapterCaps::all());
    let (a, b) = two(&h).await;
    h.factory.push_turn(vec![ScriptStep::Hold]);
    h.svc.send(&a, input("ask them"), SendMode::Queue).await.unwrap();
    h.settle().await;
    h.factory.push_turn(vec![says("Blue"), ScriptStep::EndTurn(DONE)]);
    ask(&h, &b, &a, "m1").await;
    h.factory.release_hold(limit());
    h.settle().await;
    assert!(h.svc.answers_due().is_empty(), "it would take the place of the turn that goes on after the limit");
    h.factory.push_turn(vec![says("Well"), ScriptStep::EndTurn(DONE)]);
    h.svc.send(&a, input("continue"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert_eq!(due(&h.svc).len(), 1);
}

/// "Stop all agents": nobody hears of it, for that would start the next agent. The user's own work goes on.
#[tokio::test(start_paused = true)]
async fn stop_all_agents_ends_the_messages_and_starts_nobody() {
    let h = harness(AdapterCaps::all());
    let (a, b) = two(&h).await;
    let c = h.started_thread().await.id;
    let request = StartThreadRequest {
        project_id: "p1".into(),
        provider: Some(pid("claude")),
        origin: Some(TurnOrigin::Agent),
        spawn: Some(SpawnInfo { by_thread_id: Some(a.0.clone()), by_cell_id: None, depth: 1 }),
        initial_message: Some(input(&message_text("s1", "thread:a", "Ann", true, "Review it"))),
        owed: Some(owed("s1", &a, "x")),
        ..Default::default()
    };
    h.factory.push_turn(vec![ScriptStep::Hold]);
    let helper = h.svc.start(request).await.unwrap().id;
    h.settle().await;
    // A chat of the user works for the helper, and another one has a message behind the work of the user.
    h.factory.push_turn(vec![ScriptStep::Hold]);
    ask(&h, &b, &helper, "m1").await;
    h.factory.push_turn(vec![says("Mine"), ScriptStep::Hold]);
    h.svc.send(&c, input("work"), SendMode::Queue).await.unwrap();
    h.settle().await;
    ask(&h, &c, &helper, "m2").await;
    let turns = h.factory.inputs().len();
    assert_eq!(h.svc.asked_by_agents().len(), 2);

    assert_eq!(h.svc.stop_agent_started().await, 3);
    h.settle().await;
    assert!(h.svc.running_turn(&b).is_none() && h.svc.running_turn(&helper).is_none());
    assert!(h.svc.running_turn(&c).is_some() && !h.svc.has_queued(&c).await, "the work of the user goes on");
    for thread in [&b, &c, &helper] {
        assert!(states(&h, thread).is_empty());
    }
    assert!(h.svc.answers_due().is_empty());
    assert_eq!(h.factory.inputs().len(), turns);
}

/// B asked C, and C was done before B ended its turn: what B says then is still not its last word.
#[tokio::test(start_paused = true)]
async fn a_turn_that_asked_an_agent_that_was_quick_says_that_there_is_more_and_is_no_news_yet() {
    let h = harness(AdapterCaps::all());
    let (a, b) = two(&h).await;
    let c = h.started_thread().await.id;
    h.svc.set_visible("main", None);
    h.factory.push_turn(vec![says("I asked Cid"), ScriptStep::Hold]);
    ask(&h, &b, &a, "m1").await;
    h.factory.push_turn(vec![says("Red"), ScriptStep::EndTurn(DONE)]);
    ask(&h, &c, &b, "m2").await;
    h.factory.release_hold(DONE);
    h.settle().await;
    let all = due(&h.svc);
    let how = Ending::Answered { text: "I asked Cid".into(), asks_on: true, made: Made::default() };
    assert!(all.contains(&(a.clone(), vec![("m1".into(), how)])), "{all:?}");
    assert!(all.contains(&(b, vec![("m2".into(), answered("Red"))])), "{all:?}");

    // The user hears of the last answer, not of "I asked".
    h.factory.push_turn(vec![says("I asked Cid"), ScriptStep::Hold]);
    h.svc.send(&a, input("ask Cid"), SendMode::Queue).await.unwrap();
    h.settle().await;
    h.factory.push_turn(vec![says("Red"), ScriptStep::EndTurn(DONE)]);
    ask(&h, &c, &a, "m3").await;
    h.factory.release_hold(DONE);
    h.settle().await;
    assert_eq!(h.thread(&a).unread, 0);
}

fn is_told(h: &Harness, thread: &ThreadId) -> bool {
    let page = read_page(&h.svc.shared().dirs, thread, None, PAGE_EVENTS).unwrap();
    page.events.iter().any(|e| matches!(&e.event, ThreadEvent::Notice { key, .. } if key == crate::notices::MESSAGE_DROPPED))
}

/// The level a message was let through for is kept with it. The file of an earlier build has none, and nobody knows it then.
#[tokio::test(start_paused = true)]
async fn after_a_restart_a_message_that_waited_runs_only_at_the_level_it_was_sent_for() {
    for (what, raises, forgets, breaks) in [
        ("the same level", false, false, false),
        ("a higher one", true, false, false),
        ("an old file", false, true, false),
        ("a broken file", false, false, true),
    ] {
        let h = harness(AdapterCaps::all());
        let (_, b) = two(&h).await;
        h.factory.push_turn(vec![ScriptStep::Hold]);
        h.svc.send(&b, input("work"), SendMode::Queue).await.unwrap();
        h.settle().await;
        // One of a terminal cell: it stays in the queue, for nobody waits for its answer.
        let text = message_text("m1", "cell-1", "Ann", false, "Hi");
        h.svc.send_from_agent(&b, text.clone(), None, Ask).await.unwrap();
        h.settle().await;
        h.svc.shutdown(Duration::ZERO).await;
        if forgets {
            let file = h.svc.shared().dirs.queue(&b);
            let mut saved: serde_json::Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
            for item in saved["items"].as_array_mut().unwrap() {
                item.as_object_mut().unwrap().remove("agreed");
            }
            std::fs::write(&file, saved.to_string()).unwrap();
        }
        if breaks {
            std::fs::write(h.svc.shared().dirs.queue(&b), "{").unwrap();
        }

        let svc = ChatService::with_factory(h.deps.clone(), h.dir.path().to_path_buf(), h.factory.clone());
        let h = Harness { svc, ..h };
        assert!(h.svc.has_queued(&b).await, "{what}");
        if raises {
            h.svc.set_permission(&b, Auto).await.unwrap();
        }
        for _ in 0..2 {
            h.factory.push_turn(vec![ScriptStep::EndTurn(DONE)]);
        }
        h.svc.send(&b, input("go on"), SendMode::Queue).await.unwrap();
        h.settle().await;
        let ran = h.factory.inputs().iter().any(|input| input.text == text);
        assert_eq!((ran, is_told(&h, &b)), (!raises && !forgets && !breaks, raises || forgets || breaks), "{what}");
        assert!(!h.svc.has_queued(&b).await, "{what}");
    }
}

/// The task of a start is a message too: the user raised the level while its session started.
#[tokio::test(start_paused = true)]
async fn a_task_whose_chat_was_raised_while_it_started_does_not_run() {
    let h = harness(AdapterCaps::all());
    let a = h.started_thread().await.id;
    let sent = h.factory.inputs().len();
    h.factory.delay_start(Duration::from_secs(5));
    let request = StartThreadRequest {
        project_id: "p1".into(),
        provider: Some(pid("claude")),
        permission: Some(Ask),
        origin: Some(TurnOrigin::Agent),
        initial_message: Some(input(&message_text("s1", "thread:a", "Ann", true, "Review it"))),
        owed: Some(owed("s1", &a, "x")),
        ..Default::default()
    };
    let started = h.svc.start(request).await.unwrap().id;
    h.svc.set_permission(&started, Auto).await.unwrap();
    tokio::time::sleep(Duration::from_secs(6)).await;
    h.settle().await;
    assert_eq!(due(&h.svc), [(a, vec![("s1".into(), Ending::Raised)])]);
    assert_eq!((h.factory.inputs().len(), is_told(&h, &started)), (sent, true));
}

/// A message was let through for the level the chat had. With a higher one it does not run.
#[tokio::test(start_paused = true)]
async fn a_message_that_waited_while_the_user_raised_the_level_does_not_run() {
    let h = harness(AdapterCaps::all());
    let (a, b) = two(&h).await;
    h.factory.push_turn(vec![ScriptStep::Hold]);
    h.svc.send(&b, input("work"), SendMode::Queue).await.unwrap();
    h.settle().await;
    ask(&h, &b, &a, "m1").await;
    // One of a terminal cell, which is owed nothing.
    h.svc.send_from_agent(&b, message_text("m2", "cell-1", "Ann", false, "Hi"), None, Ask).await.unwrap();
    h.svc.set_permission(&b, Auto).await.unwrap();
    h.factory.release_hold(DONE);
    h.settle().await;
    assert_eq!(due(&h.svc), [(a, vec![("m1".into(), Ending::Raised)])]);
    assert_eq!(h.factory.inputs().len(), 1);
    assert!(!h.svc.has_queued(&b).await && is_told(&h, &b));
}
