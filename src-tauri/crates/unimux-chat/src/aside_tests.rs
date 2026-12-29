//! Summaries, side questions and how full a chat is, against the scripted adapter of `testing`.
use std::time::Duration;

use super::*;
use crate::adapter::{AdapterCaps, SendMode, UserInput};
use crate::event::{Activity, ContextUse, FailKind, SessionEndReason};
use crate::service::tests::next_run;
use crate::testing::{Harness, ScriptStep, agent_message_local, harness, input};
use crate::thread::{ModelChoice, ThreadStatus};

fn ended() -> ScriptStep {
    ScriptStep::EndTurn(TurnStatus::Completed)
}

/// The notices about summaries that the window got, with their params.
fn told(h: &Harness, t: &ThreadId) -> Vec<String> {
    let of = |e| match e {
        ThreadEvent::Notice { key, params, .. } if is_compact_notice(&key) => {
            Some([key].into_iter().chain(params.into_values()).collect::<Vec<_>>().join(" "))
        }
        _ => None,
    };
    h.events(t).into_iter().filter_map(of).collect()
}

fn notices(h: &Harness, t: &ThreadId) -> usize {
    h.events(t).iter().filter(|e| matches!(e, ThreadEvent::Notice { .. })).count()
}

async fn log_of(h: &Harness, t: &ThreadId) -> String {
    // The thread writes down what it has before it reads.
    h.svc.read(t, None).await.unwrap();
    std::fs::read_to_string(h.svc.shared().dirs.log(t)).unwrap()
}

fn context(used: u64) -> Option<ContextUse> {
    Some(ContextUse { used, window: 1_000, compact_at: Some(900) })
}

/// What the lists show of the chat beside its context.
fn place(h: &Harness, t: &ThreadId) -> (i64, u32, ThreadStatus, Option<String>) {
    let t = h.thread(t);
    (t.updated_at, t.unread, t.status, t.provider_session_id)
}

fn code<T: std::fmt::Debug>(result: Result<T, ChatError>) -> ChatErrorCode {
    result.unwrap_err().code
}

async fn say(h: &Harness, t: &ThreadId, text: &str) {
    h.svc.send(t, input(text), SendMode::Queue).await.unwrap();
    h.settle().await;
}

#[test]
fn a_notice_says_how_a_summary_went() {
    let of = |event| match event {
        ThreadEvent::Notice { level, key, params } => (level, key, params.into_values().collect::<Vec<_>>()),
        e => panic!("{e:?}"),
    };
    assert_eq!(of(compacted(Some(9), Some(2))), (NoticeLevel::Info, COMPACTED.into(), vec!["2".into(), "9".into()]));
    for (before, after) in [(None, None), (Some(9), None), (None, Some(2))] {
        assert_eq!(of(compacted(before, after)), (NoticeLevel::Info, COMPACTED_PLAIN.into(), vec![]));
    }
    for why in ["Nothing to compact", "Error: Not enough messages to compact.", "Already compacted"] {
        assert_eq!(of(compact_failed(why)), (NoticeLevel::Info, COMPACT_NOTHING.into(), vec![]), "{why}");
    }
    assert_eq!(of(compact_failed(" overloaded. ")), (NoticeLevel::Warning, COMPACT_FAILED.into(), vec!["overloaded".into()]));
    assert_eq!(of(compact_failed("")).2, ["?"]);
    assert_eq!(of(compact_unsure(" ")), (NoticeLevel::Info, notices::COMPACT_UNSURE.into(), vec![]));
    assert_eq!(of(compact_unsure("Done.\n\nMore")), (NoticeLevel::Info, notices::COMPACT_SAID.into(), vec!["Done. More".into()]));
    assert_eq!(shown_value(&"\u{17c}".repeat(500), &[]).chars().count(), REASON_CHARS + 3);
    assert_eq!(shown_value("short", &[]), "short");
}

#[test]
fn a_secret_at_the_cut_is_hidden_whole() {
    let secret = "supersecretvalue".to_string();
    let shown = shown_value(&format!("{} {secret} tail", "x".repeat(REASON_CHARS - 6)), &[secret]);
    assert!(shown.ends_with("*** t...") && !shown.contains("super"), "{shown}");
}

#[tokio::test(start_paused = true)]
async fn a_summary_is_no_turn_of_the_conversation() {
    let h = harness(AdapterCaps::all());
    let t = h.thread_after_one_turn("s1").await.id;
    let before = place(&h, &t);
    h.settle_for(Duration::from_secs(5)).await;
    let from = h.events(&t).len();
    h.factory.push_summary(vec![
        ScriptStep::Emit(ThreadEvent::Activity { activity: Activity::Compacting }),
        ScriptStep::Emit(agent_message_local("m", "The summary itself")),
        ScriptStep::Emit(compacted(Some(900), Some(100))),
        ended(),
    ]);
    h.factory.tell_context(context(100));
    h.svc.compact(&t).await.unwrap();
    h.settle().await;
    let events = h.events(&t)[from..].to_vec();
    let turns = |events: &[ThreadEvent]| events.iter().filter(|e| matches!(e, ThreadEvent::TurnStarted { .. })).count();
    assert_eq!((turns(&events), told(&h, &t)), (1, vec!["chat.compacted 100 900".to_string()]));
    assert!(!events.iter().any(|e| matches!(e, ThreadEvent::ItemCompleted { .. })), "{events:?}");
    assert_eq!((place(&h, &t), h.thread(&t).context), (before, context(100)));

    let log = log_of(&h, &t).await;
    assert!(log.contains("chat.compacted") && !log.contains(":compact:") && !log.contains("The summary itself"), "{log}");
    assert!(!log.contains("\"context\""), "{log}");
    // The next turn has the number after the one before.
    say(&h, &t, "two").await;
    assert!(h.item_ids(&t).contains(&format!("{}:2:0", t.0)), "{:?}", h.item_ids(&t));
    assert_eq!(told(&h, &t).len(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_summary_that_runs_shows_to_a_late_reader_holds_the_queue_and_can_be_stopped() {
    let h = harness(AdapterCaps::all());
    let t = h.thread_after_one_turn("s1").await.id;
    h.factory.push_summary(vec![ScriptStep::Hold]);
    h.svc.compact(&t).await.unwrap();
    h.settle().await;
    assert_eq!(h.thread(&t).status, ThreadStatus::Working);
    let page = h.svc.read(&t, None).await.unwrap();
    let is_open = |e: &ThreadEvent| matches!(e, ThreadEvent::TurnStarted { turn_id, .. } if turn_id.0.contains(":compact:"));
    assert_eq!(page.events.iter().filter(|e| is_open(&e.event)).count(), 1);
    assert_eq!(code(h.svc.compact(&t).await), ChatErrorCode::Busy);
    // No word goes into it, also not one meant for a running turn.
    h.svc.send(&t, input("next"), SendMode::Steer).await.unwrap();
    h.settle().await;
    assert_eq!(h.calls(), ["start", "send:queue:first", "compact"]);
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    // Nobody said that it worked.
    assert_eq!(told(&h, &t), [notices::COMPACT_UNSURE]);
    assert_eq!(h.calls()[3..], ["send:queue:next"]);

    h.factory.push_summary(vec![ScriptStep::Hold]);
    h.svc.compact(&t).await.unwrap();
    h.svc.stop_turn(&t).await.unwrap();
    h.settle().await;
    assert_eq!((h.thread(&t).status, told(&h, &t).len()), (ThreadStatus::Idle, 1));
    say(&h, &t, "after").await;
    assert_eq!(h.calls().last().unwrap(), "send:queue:after");
}

#[tokio::test(start_paused = true)]
async fn a_summary_that_nobody_confirms_is_no_success() {
    let h = harness(AdapterCaps::all());
    h.factory.push_turn(vec![ScriptStep::Emit(ThreadEvent::Context { context: context(900) }), ended()]);
    let t = h.thread_after_one_turn("s1").await.id;
    let says = |text: &str| ScriptStep::Emit(agent_message_local("m", text));
    // The agent has only its words to say so.
    h.factory.push_summary(vec![says("Compression failed: sk-ant-api03-abcdefghijklmnop is overloaded."), ended()]);
    h.svc.compact(&t).await.unwrap();
    h.settle().await;
    let said = format!("{} Compression failed: *** is overloaded.", notices::COMPACT_SAID);
    assert_eq!(told(&h, &t), std::slice::from_ref(&said));
    assert_eq!(h.thread(&t).context, context(900));
    // The conversation holds less: that is proof enough.
    h.factory.push_summary(vec![
        ScriptStep::Emit(ThreadEvent::Context { context: context(100) }),
        says("The conversation is shorter now."),
        ended(),
    ]);
    h.svc.compact(&t).await.unwrap();
    h.settle().await;
    assert_eq!(told(&h, &t), [said, "chat.compacted 100 900".into()]);
    assert!(!log_of(&h, &t).await.contains("sk-ant"));
}

#[tokio::test(start_paused = true)]
async fn what_the_provider_says_of_a_summary_shows_no_secret() {
    let h = harness(AdapterCaps::all());
    let t = h.thread_after_one_turn("s1").await.id;
    h.factory.push_summary(vec![ScriptStep::Emit(compact_failed("401 for Bearer abc.def-ghi")), ended()]);
    h.svc.compact(&t).await.unwrap();
    h.settle().await;
    assert_eq!(told(&h, &t), ["chat.compact.failed 401 for Bearer ***"]);
}

#[tokio::test(start_paused = true)]
async fn a_process_that_ends_beside_the_chat_leaves_no_word_in_it() {
    let h = harness(AdapterCaps::all());
    let t = h.thread_after_one_turn("s1").await.id;
    let crashed = |h: &Harness| {
        let is_crash = |e: &ThreadEvent| matches!(e, ThreadEvent::SessionEnded { reason: SessionEndReason::Crashed });
        h.events(&t).iter().filter(|e| is_crash(e)).count()
    };
    let before = notices(&h, &t);
    // More often than a chat may crash.
    for _ in 0..4 {
        h.svc.close(&t).await.unwrap();
        h.svc.ask_aside(&t, "why?".into()).await.unwrap();
        h.factory.emit(ThreadEvent::SessionEnded { reason: SessionEndReason::Crashed });
        h.settle().await;
        assert_eq!((h.thread(&t).status, notices(&h, &t), crashed(&h)), (ThreadStatus::Stopped, before, 0));
    }
    // Also in a session that the chat had before, while the question waits.
    say(&h, &t, "on").await;
    h.factory.hold_asides(true);
    let asked = tokio::spawn({
        let (svc, t) = (h.svc.clone(), t.clone());
        async move { svc.ask_aside(&t, "and?".into()).await }
    });
    h.settle().await;
    h.factory.emit(ThreadEvent::SessionEnded { reason: SessionEndReason::Crashed });
    h.settle().await;
    assert_eq!((h.thread(&t).status, notices(&h, &t), crashed(&h)), (ThreadStatus::Stopped, before, 0));
    asked.abort();
    // A summary that ends the process says it once, and marks no chat as broken either.
    for n in 1..=4 {
        h.factory.push_summary(vec![ScriptStep::Crash]);
        h.svc.compact(&t).await.unwrap();
        h.settle().await;
        assert_eq!((h.thread(&t).status, notices(&h, &t), crashed(&h)), (ThreadStatus::Stopped, before + n, 0));
    }
    // One that crashes at rest after a message still says so.
    h.factory.hold_asides(false);
    say(&h, &t, "on").await;
    h.factory.emit(ThreadEvent::SessionEnded { reason: SessionEndReason::Crashed });
    h.settle().await;
    assert_eq!((notices(&h, &t), crashed(&h)), (before + 5, 1));
}

#[tokio::test(start_paused = true)]
async fn a_summary_that_fails_says_why() {
    let h = harness(AdapterCaps::all());
    let t = h.thread_after_one_turn("s1").await.id;
    let failed = |message: &str| {
        ScriptStep::EndTurn(TurnStatus::Failed { kind: FailKind::Provider, message: message.into(), model_refused: false })
    };
    h.factory.push_summary(vec![failed("overloaded")]);
    h.svc.compact(&t).await.unwrap();
    h.settle().await;
    h.factory.push_summary(vec![failed("Nothing to compact")]);
    h.svc.compact(&t).await.unwrap();
    h.settle().await;
    assert_eq!(told(&h, &t), ["chat.compact.failed overloaded", COMPACT_NOTHING]);
    assert_eq!(h.thread(&t).status, ThreadStatus::Idle);
    // A process that ends with it: one notice, and the next message starts anew.
    h.factory.push_summary(vec![ScriptStep::Crash]);
    h.svc.compact(&t).await.unwrap();
    h.settle().await;
    assert_eq!((told(&h, &t).len(), notices(&h, &t)), (3, 3));
    say(&h, &t, "on").await;
    assert_eq!(h.calls()[h.calls().len() - 2..], ["start:resume=s1", "send:queue:on"]);
    // One the provider does not take leaves no trace.
    let from = h.events(&t).len();
    assert_eq!(code(h.svc.compact(&t).await), ChatErrorCode::Failed);
    h.settle().await;
    assert_eq!(h.events(&t).len(), from);
}

#[tokio::test(start_paused = true)]
async fn there_is_something_to_sum_up_only_in_an_open_chat_with_an_answer() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await.id;
    let e = h.svc.compact(&t).await.unwrap_err();
    assert_eq!((e.code, e.key.as_deref()), (ChatErrorCode::Refused, Some(crate::notices::NOTHING_TO_COMPACT)));
    assert_eq!(code(h.svc.ask_aside(&t, "why?".into()).await), ChatErrorCode::Refused);
    assert!(h.calls().is_empty());

    h.factory.push_turn(vec![ScriptStep::Hold]);
    say(&h, &t, "one").await;
    assert_eq!(code(h.svc.compact(&t).await), ChatErrorCode::Busy);
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    h.svc.archive(&t, true).await.unwrap();
    let calls = h.calls();
    assert_eq!(code(h.svc.compact(&t).await), ChatErrorCode::Refused);
    assert_eq!(code(h.svc.ask_aside(&t, "why?".into()).await), ChatErrorCode::Refused);
    assert_eq!(h.calls(), calls);
    assert_eq!(code(h.svc.ask_aside(&ThreadId("nobody".into()), "why?".into()).await), ChatErrorCode::UnknownThread);

    let h = harness(AdapterCaps { compact: Some(false), side: Some(false), ..AdapterCaps::all() });
    let t = h.thread_after_one_turn("s1").await.id;
    assert_eq!(code(h.svc.compact(&t).await), ChatErrorCode::Refused);
    assert_eq!(code(h.svc.ask_aside(&t, "why?".into()).await), ChatErrorCode::Refused);
    assert_eq!(h.calls(), ["start", "send:queue:first"]);
}

#[tokio::test(start_paused = true)]
async fn a_side_question_leaves_the_chat_as_it_was() {
    let h = harness(AdapterCaps::all());
    let t = h.thread_after_one_turn("s1").await.id;
    h.svc.set_visible("main", None);
    h.settle_for(Duration::from_secs(5)).await;
    let (before, log) = (place(&h, &t), log_of(&h, &t).await);
    assert_eq!(h.svc.ask_aside(&t, " why? ".into()).await.unwrap(), "why? after 0");
    assert_eq!(h.svc.ask_aside(&t, "sure?".into()).await.unwrap(), "sure? after 1");
    h.settle().await;
    assert_eq!((place(&h, &t), log_of(&h, &t).await), (before, log));
    // Closed: the next one knows nothing of them.
    h.svc.close_aside(&t).await.unwrap();
    assert_eq!(h.svc.ask_aside(&t, "new".into()).await.unwrap(), "new after 0");

    // It runs beside a turn.
    h.svc.set_visible("main", Some(t.clone()));
    h.factory.push_turn(vec![ScriptStep::Hold]);
    say(&h, &t, "two").await;
    assert_eq!(h.svc.ask_aside(&t, "and?".into()).await.unwrap(), "and? after 1");
    assert_eq!(h.thread(&t).status, ThreadStatus::Working);
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    assert_eq!(h.thread(&t).status, ThreadStatus::Idle);
}

#[tokio::test(start_paused = true)]
async fn one_side_question_at_a_time_and_a_stop_ends_it() {
    let h = harness(AdapterCaps::all());
    let t = h.thread_after_one_turn("s1").await.id;
    for question in [String::new(), "  \n".into(), "x".repeat(MAX_ASIDE + 1)] {
        assert_eq!(code(h.svc.ask_aside(&t, question).await), ChatErrorCode::Refused);
    }
    assert!(h.svc.ask_aside(&t, "\u{17c}".repeat(MAX_ASIDE)).await.is_ok());
    h.svc.close_aside(&t).await.unwrap();

    h.factory.hold_asides(true);
    let ask = |text: &'static str| {
        let (svc, t) = (h.svc.clone(), t.clone());
        tokio::spawn(async move { svc.ask_aside(&t, text.into()).await })
    };
    let first = ask("slow");
    h.settle().await;
    assert_eq!(code(h.svc.ask_aside(&t, "two".into()).await), ChatErrorCode::Busy);
    // The session stays while somebody waits for the answer.
    h.settle_for(Duration::from_secs(30 * 60)).await;
    assert!(!h.calls().contains(&"stop".to_string()));
    h.svc.stop_aside(&t).await.unwrap();
    assert_eq!(code(first.await.unwrap()), ChatErrorCode::Refused);
    h.settle().await;
    assert_eq!(h.calls().last().unwrap(), "stop_aside");

    let second = ask("slow too");
    h.settle().await;
    h.svc.close_aside(&t).await.unwrap();
    assert_eq!(code(second.await.unwrap()), ChatErrorCode::Refused);
    // The panel that asked is gone with its window: the next one may ask.
    let third = ask("lost");
    h.settle().await;
    third.abort();
    h.settle().await;
    h.factory.hold_asides(false);
    assert_eq!(h.svc.ask_aside(&t, "now".into()).await.unwrap(), "now after 0");
    // Nothing to stop.
    h.svc.stop_aside(&t).await.unwrap();
    assert_eq!(h.svc.ask_aside(&t, "again".into()).await.unwrap(), "again after 1");
}

#[tokio::test(start_paused = true)]
async fn a_side_question_knows_the_last_twenty() {
    let h = harness(AdapterCaps::all());
    let t = h.thread_after_one_turn("s1").await.id;
    for n in 0..MAX_PAIRS + 3 {
        assert_eq!(h.svc.ask_aside(&t, "q".into()).await.unwrap(), format!("q after {}", n.min(MAX_PAIRS)));
    }
}

#[tokio::test(start_paused = true)]
async fn a_sleeping_chat_wakes_for_a_side_question_and_nobody_sees_it() {
    let h = harness(AdapterCaps::all());
    let t = h.thread_after_one_turn("s1").await.id;
    h.svc.close(&t).await.unwrap();
    h.settle_for(Duration::from_secs(5)).await;
    let (before, told_before) = (place(&h, &t), notices(&h, &t));
    h.factory.delay_start(Duration::from_secs(2));
    let asked = tokio::spawn({
        let (svc, t) = (h.svc.clone(), t.clone());
        async move { svc.ask_aside(&t, "why?".into()).await }
    });
    h.settle_for(Duration::from_secs(1)).await;
    assert_eq!(place(&h, &t).2, before.2);
    assert_eq!(asked.await.unwrap().unwrap(), "why? after 0");
    assert_eq!(h.calls()[2..4], ["stop", "start:resume=s1"]);
    assert_eq!(place(&h, &t).0, before.0);
    // It sleeps again, and says nothing about it.
    h.settle_for(Duration::from_secs(30 * 60)).await;
    assert_eq!((h.calls().last().unwrap().as_str(), notices(&h, &t)), ("stop", told_before));

    // A start that fails is told to the one who asked, and the chat stays as it is.
    h.factory.delay_start(Duration::ZERO);
    let before = place(&h, &t);
    h.factory.fail_start("no network");
    let e = h.svc.ask_aside(&t, "why?".into()).await.unwrap_err();
    assert!(e.message.contains("no network"), "{e:?}");
    h.factory.fail_start("no network");
    assert!(h.svc.compact(&t).await.is_err());
    h.settle().await;
    assert_eq!((place(&h, &t), notices(&h, &t)), (before, told_before));
    say(&h, &t, "on").await;
    assert_eq!(h.calls().last().unwrap(), "send:queue:on");
}

#[tokio::test(start_paused = true)]
async fn a_message_that_comes_while_the_chat_wakes_goes_out_with_that_start() {
    let h = harness(AdapterCaps::all());
    let t = h.thread_after_one_turn("s1").await.id;
    h.svc.close(&t).await.unwrap();
    h.settle().await;
    h.factory.delay_start(Duration::from_secs(2));
    let asked = tokio::spawn({
        let (svc, t) = (h.svc.clone(), t.clone());
        async move { svc.ask_aside(&t, "why?".into()).await }
    });
    h.settle_for(Duration::from_secs(1)).await;
    say(&h, &t, "two").await;
    assert_eq!(h.thread(&t).status, ThreadStatus::Resuming);
    assert!(asked.await.unwrap().is_ok());
    h.settle().await;
    let calls = h.calls();
    assert_eq!(calls.iter().filter(|c| c.starts_with("start:")).count(), 1, "{calls:?}");
    assert!(calls.contains(&"send:queue:two".to_string()));
}

#[tokio::test(start_paused = true)]
async fn how_full_a_chat_is_stays_with_it_until_its_model_or_session_changes() {
    let h = harness(AdapterCaps::all());
    h.factory.push_turn(vec![ScriptStep::Emit(ThreadEvent::Context { context: context(200) }), ended()]);
    let t = h.thread_after_one_turn("s1").await.id;
    assert_eq!(h.thread(&t).context, context(200));
    let shown = h.events(&t).iter().filter(|e| matches!(e, ThreadEvent::Context { .. })).count();
    assert_eq!(shown, 1);
    assert!(!log_of(&h, &t).await.contains("\"context\""));
    // The next run knows it before any session starts.
    let h = next_run(h, false).await;
    assert_eq!(h.thread(&t).context, context(200));
    // One tells it after a turn, not as an event.
    h.factory.tell_context(context(300));
    h.svc.set_visible("main", Some(t.clone()));
    say(&h, &t, "two").await;
    assert_eq!(h.thread(&t).context, context(300));

    h.svc.set_model(&t, ModelChoice { model: Some("other".into()), effort: None }).await.unwrap();
    assert_eq!(h.thread(&t).context, None);
    h.factory.tell_context(context(400));
    say(&h, &t, "three").await;
    assert_eq!(h.thread(&t).context, context(400));
    // Another effort has the same window.
    h.svc.set_model(&t, ModelChoice { model: Some("other".into()), effort: Some("high".into()) }).await.unwrap();
    assert_eq!(h.thread(&t).context, context(400));
    // In a terminal it goes on without us.
    h.svc.release_for_terminal(&t).await.unwrap();
    assert_eq!(h.thread(&t).context, None);
}

#[tokio::test(start_paused = true)]
async fn a_model_that_is_chosen_again_has_its_number_again() {
    let h = harness(AdapterCaps::all());
    h.factory.push_turn(vec![ScriptStep::Emit(ThreadEvent::Context { context: context(200) }), ended()]);
    let t = h.thread_after_one_turn("s1").await.id;
    let choose = async |model: Option<&str>| {
        h.svc.set_model(&t, ModelChoice { model: model.map(str::to_string), effort: None }).await.unwrap();
        h.settle().await;
        h.thread(&t).context
    };
    // The session is live, then it sleeps.
    for _ in 0..2 {
        assert_eq!((choose(Some("a")).await, choose(Some("b")).await), (None, None));
        assert_eq!(choose(None).await, context(200));
        h.svc.close(&t).await.unwrap();
    }
    // What the turn that runs says of the first model is kept for it.
    h.factory.push_turn(vec![ScriptStep::Hold]);
    say(&h, &t, "two").await;
    assert_eq!(choose(Some("a")).await, None);
    h.factory.emit(ThreadEvent::Context { context: context(300) });
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    assert_eq!(h.thread(&t).context, None);
    assert_eq!(choose(None).await, context(300));
    // After a turn with another model nobody knows it any more.
    assert_eq!(choose(Some("a")).await, None);
    say(&h, &t, "three").await;
    assert_eq!(choose(None).await, None);
}

#[tokio::test(start_paused = true)]
async fn a_list_of_chats_from_before_loads_with_and_without_the_context() {
    let h = harness(AdapterCaps::all());
    let t = h.thread_after_one_turn("s1").await.id;
    h.svc.shutdown(Duration::from_secs(2)).await;
    let file = h.dir.path().join("chat").join("threads.json");
    let saved: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
    assert!(!saved.to_string().contains("\"context\""), "{saved}");
    let known = serde_json::json!({ "used": 5, "window": 1_000, "compactAt": 900 });
    // Without it, as 1.3.0 writes it, and one that a later build made.
    for (value, wanted) in [(None, None), (Some(known), context(5))] {
        let mut changed = saved.clone();
        let list = if changed.is_array() { &mut changed } else { &mut changed["threads"] };
        if let Some(value) = value {
            list[0]["context"] = value;
        }
        std::fs::write(&file, changed.to_string()).unwrap();
        let svc = ChatService::with_factory(h.deps.clone(), h.dir.path().to_path_buf(), h.factory.clone());
        assert_eq!(svc.thread(&t).expect("the chat").context, wanted);
    }
}

#[test]
fn a_side_question_goes_with_the_ones_before_it() {
    let text = as_message("why?", &[("a".into(), "b".into())]);
    assert!(text.ends_with("Earlier side question: a\nYour answer: b\n\nSide question: why?"), "{text}");
    let UserInput { attachments, .. } = input(&text);
    assert!(attachments.is_empty());
}
