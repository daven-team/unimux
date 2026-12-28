//! Questions of an agent that outlive the wait for their answer, against the scripted adapter of `testing`.
use std::collections::BTreeMap;
use std::time::Duration;

use super::tests::next_run;
use crate::adapter::{AdapterCaps, ApprovalDecision, ChatErrorCode, SendMode};
use crate::event::{
    Activity, Answer, ApprovalKind, ApprovalOption, ApprovalQuestion, ApprovalRequest, ChatItem, ItemBody, OptionKind,
    QuestionState, ThreadEvent, TurnOrigin, TurnStatus,
};
use crate::ids::{ItemId, ThreadId, TurnId};
use crate::notices;
use crate::store::queue::SavedQueue;
use crate::testing::{Harness, ScriptStep, command_request, harness, harness_with, input};
use crate::thread::ThreadStatus;

const HOUR: Duration = Duration::from_secs(60 * 60);

fn which() -> ApprovalQuestion {
    let choices = Some(vec!["sqlite".to_string(), "postgres".to_string()]);
    ApprovalQuestion { choices, ..ApprovalQuestion::new("db", "Which database?") }
}

fn question_request(questions: Vec<ApprovalQuestion>) -> ApprovalRequest {
    let option = |id: &str, kind| ApprovalOption { id: id.into(), label: id.into(), kind, label_params: Default::default() };
    let options = vec![option("answer", OptionKind::Answer), option("cancel", OptionKind::Cancel)];
    let (kind, details) = (ApprovalKind::Question, serde_json::Value::Null);
    ApprovalRequest {
        kind,
        summary: questions[0].text.clone(),
        details,
        options,
        questions: Some(questions),
        ..command_request()
    }
}

fn answers(id: &str, text: &str) -> Option<BTreeMap<String, Answer>> {
    Some(BTreeMap::from([(id.to_string(), Answer::from(text))]))
}

/// The question items a window was told about, as they are now, by id.
fn shown(events: impl IntoIterator<Item = ThreadEvent>) -> Vec<(ItemId, QuestionState, Option<String>)> {
    let mut items: Vec<(ItemId, QuestionState, Option<String>)> = Vec::new();
    for event in events {
        let (ThreadEvent::ItemStarted { item } | ThreadEvent::ItemCompleted { item }) = event else { continue };
        let ItemBody::Question { state, answers, .. } = &item.body else { continue };
        assert_eq!(item.ended_at.is_none(), *state == QuestionState::Open);
        let given = answers.iter().flatten().map(|(_, answer)| answer.joined()).next();
        items.retain(|(id, ..)| *id != item.id);
        items.push((item.id, *state, given));
    }
    items
}

fn messages(events: &[ThreadEvent]) -> Vec<String> {
    let text = |e: &ThreadEvent| if let ThreadEvent::UserMessage { text, .. } = e { Some(text.clone()) } else { None };
    events.iter().filter_map(text).collect()
}

/// The only open question of the thread, as a window reads it.
async fn open_one(h: &Harness, t: &ThreadId) -> ItemId {
    let page = h.svc.read(t, None).await.unwrap();
    let items = shown(page.events.into_iter().map(|e| e.event));
    let open: Vec<_> = items.into_iter().filter(|(_, state, _)| *state == QuestionState::Open).collect();
    assert_eq!(open.len(), 1, "{open:?}");
    open[0].0.clone()
}

/// A thread whose agent waits for the answer to `questions`, and ends its turn after it.
async fn asked(h: &Harness, questions: Vec<ApprovalQuestion>) -> ThreadId {
    h.factory.push_turn(vec![ScriptStep::Approval(question_request(questions)), ScriptStep::EndTurn(TurnStatus::Completed)]);
    let t = h.started_thread().await.id;
    h.svc.send(&t, input("go"), SendMode::Queue).await.unwrap();
    h.settle().await;
    t
}

/// A thread at rest with an open question.
async fn with_open_question(h: &Harness) -> ThreadId {
    let t = asked(h, vec![which()]).await;
    h.settle_for(HOUR).await;
    t
}

#[tokio::test(start_paused = true)]
async fn a_question_nobody_answered_stays_open_and_its_late_answer_is_the_next_message() {
    let h = harness_with(|s| s.approval_timeout_minutes = 5, AdapterCaps::all());
    let t = asked(&h, vec![which()]).await;
    h.settle_for(Duration::from_secs(4 * 60)).await;
    assert_eq!((h.thread(&t).status, h.thread(&t).open_questions), (ThreadStatus::NeedsYou, 0));
    h.settle_for(Duration::from_secs(2 * 60)).await;
    let thread = h.thread(&t);
    assert_eq!((thread.status, thread.needs_you, thread.open_questions), (ThreadStatus::Idle, true, 1));
    // The agent was told that nobody answered, and the user hears of no request for a permission.
    assert!(h.calls().contains(&"respond:cancel".to_string()), "{:?}", h.calls());
    assert!(!h.events(&t).iter().any(|e| matches!(e, ThreadEvent::Notice { key, .. } if key == notices::APPROVAL_EXPIRED)));

    // It holds neither the session nor its slot.
    h.settle_for(HOUR).await;
    assert_eq!(h.calls().last().unwrap(), "stop");
    assert!(h.svc.shared.live.lock().entries.is_empty());
    assert!(h.svc.shared.actors.lock().is_empty());
    let item = open_one(&h, &t).await;

    h.svc.answer_question(&t, item.clone(), answers("db", "sqlite")).await.unwrap();
    h.settle().await;
    let thread = h.thread(&t);
    assert_eq!((thread.needs_you, thread.open_questions), (false, 0));
    assert_eq!(messages(&h.events(&t)), ["go", "> Which database?\nsqlite"]);
    assert_eq!(h.calls().last().unwrap(), "send:queue:> Which database?\nsqlite");
    assert_eq!(shown(h.events(&t)), [(item.clone(), QuestionState::Answered, Some("sqlite".to_string()))]);
    // The second answer comes too late.
    let late = h.svc.answer_question(&t, item, answers("db", "postgres")).await.unwrap_err();
    assert_eq!((late.code, late.key.as_deref()), (ChatErrorCode::Refused, Some(notices::QUESTION_NOT_OPEN)));
}

#[tokio::test(start_paused = true)]
async fn the_agent_hears_of_a_skipped_question_that_it_was_skipped_and_not_refused() {
    let h = harness(AdapterCaps::all());
    h.factory.push_turn(vec![ScriptStep::Hold]);
    let t = h.started_thread().await.id;
    h.svc.send(&t, input("go"), SendMode::Queue).await.unwrap();
    h.settle().await;
    let asks = serde_json::json!({ "tool_name": "AskUserQuestion", "input": { "questions": [{ "question": "Which one?" }] } });
    for (note, told) in [(None, crate::expired::SKIPPED), (Some("later"), "The user denied this. The user's reason: later")] {
        let call = tokio::spawn(h.svc.approval_from_tool(&t, asks.clone()));
        h.settle().await;
        let skip = ApprovalDecision { option_id: "cancel".into(), note: note.map(str::to_string), ..Default::default() };
        h.svc.respond(&h.pending_request(&t), skip).await.unwrap();
        assert_eq!(call.await.unwrap(), serde_json::json!({ "behavior": "deny", "message": told }));
    }
    h.settle().await;
    // The log has no words that the user did not say.
    let notes: Vec<_> = h
        .events(&t)
        .into_iter()
        .filter_map(|e| match e {
            ThreadEvent::ApprovalDone { decision, .. } => Some(decision.note),
            _ => None,
        })
        .collect();
    assert_eq!(notes, [None, Some("later".to_string())]);
}

#[tokio::test(start_paused = true)]
async fn the_session_that_an_answer_starts_can_ask_and_stops_when_idle() {
    for is_answer in [true, false] {
        for restarted in [true, false] {
            let h = harness(AdapterCaps::all());
            let t = with_open_question(&h).await;
            let h = if restarted { next_run(h, false).await } else { h };
            assert!(h.svc.shared.live.lock().entries.is_empty());
            h.factory.push_turn(vec![ScriptStep::Hold]);
            if is_answer {
                h.svc.answer_question(&t, open_one(&h, &t).await, answers("db", "sqlite")).await.unwrap();
            } else {
                h.svc.send(&t, input("use sqlite"), SendMode::Queue).await.unwrap();
            }
            h.settle().await;
            assert!(h.svc.uses_approval_tool(&t), "answer {is_answer}, restarted {restarted}");
            let bash = serde_json::json!({ "tool_name": "Bash", "input": { "command": "ls" }, "tool_use_id": "toolu_1" });
            let call = tokio::spawn(h.svc.approval_from_tool(&t, bash));
            h.settle().await;
            assert_eq!(h.thread(&t).status, ThreadStatus::NeedsYou);
            let allow = ApprovalDecision { option_id: "allowOnce".into(), ..Default::default() };
            h.svc.respond(&h.pending_request(&t), allow).await.unwrap();
            assert_eq!(call.await.unwrap()["behavior"], "allow");
            h.factory.release_hold(TurnStatus::Completed);
            h.settle_for(HOUR).await;
            assert_eq!(h.thread(&t).status, ThreadStatus::Stopped, "answer {is_answer}, restarted {restarted}");
        }
    }
}

#[tokio::test(start_paused = true)]
async fn an_open_question_outlives_unimux() {
    for crash in [false, true] {
        for expired in [false, true] {
            let h = harness(AdapterCaps::all());
            let t = asked(&h, vec![which()]).await;
            if expired {
                h.settle_for(HOUR).await;
            } else {
                h.settle_for(Duration::from_secs(10)).await;
            }
            let h = next_run(h, crash).await;
            let thread = h.thread(&t);
            assert_eq!((thread.needs_you, thread.open_questions), (true, 1), "crash {crash}, expired {expired}");
            let item = open_one(&h, &t).await;
            h.svc.answer_question(&t, item, answers("db", "postgres")).await.unwrap();
            h.settle().await;
            assert_eq!(h.calls().last().unwrap(), "send:queue:> Which database?\npostgres");
            assert_eq!((h.thread(&t).needs_you, h.thread(&t).open_questions), (false, 0));
            // And stays answered.
            let h = next_run(h, crash).await;
            assert_eq!((h.thread(&t).needs_you, h.thread(&t).open_questions), (false, 0));
        }
    }
}

#[tokio::test(start_paused = true)]
async fn an_answer_goes_into_the_turn_that_runs_when_the_agent_can_take_it() {
    for steer in [true, false] {
        let h = harness(AdapterCaps { steer, ..AdapterCaps::all() });
        let t = with_open_question(&h).await;
        let item = open_one(&h, &t).await;
        h.factory.push_turn(vec![ScriptStep::Hold]);
        h.svc.send_as(&t, input("a routine"), SendMode::Queue, TurnOrigin::Routine).await.unwrap();
        h.settle().await;
        assert_eq!(h.thread(&t).open_questions, 1, "only the user's own message answers it");
        h.svc.answer_question(&t, item, answers("db", "sqlite")).await.unwrap();
        h.settle().await;
        let sent = |mode: &str| h.calls().contains(&format!("send:{mode}:> Which database?\nsqlite"));
        assert_eq!((sent("steer"), sent("queue"), h.thread(&t).open_questions), (steer, false, 0));
        h.factory.release_hold(TurnStatus::Completed);
        h.settle().await;
        assert_eq!((sent("steer"), sent("queue")), (steer, !steer));
    }
}

/// The user stops a turn that left a question open, with a message in the queue: the answer is a new message like any other.
#[tokio::test(start_paused = true)]
async fn an_answer_after_a_stop_goes_out_alone_and_the_queue_waits() {
    // While the turn still stops, and once it has.
    for at_once in [true, false] {
        let h = harness(AdapterCaps::all());
        h.factory.push_turn(vec![ScriptStep::Hold]);
        let t = h.started_thread().await.id;
        h.svc.send(&t, input("go"), SendMode::Queue).await.unwrap();
        h.svc.send(&t, input("later"), SendMode::Queue).await.unwrap();
        h.settle().await;
        h.svc.ask_later(&t, vec![which()]).await.unwrap();
        let item = open_one(&h, &t).await;
        let answer = h.svc.answer_question(&t, item, answers("db", "sqlite"));
        if at_once {
            let (stopped, answered) = tokio::join!(h.svc.stop_turn(&t), answer);
            assert!(stopped.is_ok() && answered.is_ok());
        } else {
            h.svc.stop_turn(&t).await.unwrap();
            h.settle().await;
            assert_eq!(h.thread(&t).open_questions, 1, "the stop is no answer");
            answer.await.unwrap();
        }
        h.settle_for(Duration::from_secs(60)).await;
        assert_eq!(messages(&h.events(&t)), ["go", "> Which database?\nsqlite"], "at once: {at_once}");
        assert!(!h.calls().iter().any(|call| call.starts_with("send:steer")), "it would end with the stopped turn");
        assert_eq!(h.thread(&t).open_questions, 0);
        assert!(h.svc.has_queued(&t).await, "at once: {at_once}");
    }
}

#[tokio::test(start_paused = true)]
async fn an_answer_while_a_stop_hangs_counts_at_once_and_goes_out_before_a_later_message() {
    let h = harness(AdapterCaps::all());
    h.factory.push_turn(vec![ScriptStep::Hold]);
    let t = h.started_thread().await.id;
    h.svc.send(&t, input("go"), SendMode::Queue).await.unwrap();
    h.settle().await;
    h.svc.ask_later(&t, vec![which()]).await.unwrap();
    let item = open_one(&h, &t).await;
    h.factory.delay_stop(Duration::from_secs(5));
    let (svc, id) = (h.svc.clone(), t.clone());
    let stop = tokio::spawn(async move { svc.stop_turn(&id).await });
    h.settle().await;
    let answer = "> Which database?\nsqlite";
    h.svc.answer_question(&t, item.clone(), answers("db", "sqlite")).await.unwrap();
    h.settle().await;
    assert!(!stop.is_finished());
    let saved = SavedQueue::load(&h.svc.shared.dirs, &t).unwrap();
    assert!(saved.items.iter().any(|m| m.message.text == answer), "a hard end now would lose it");
    assert_eq!(shown(h.events(&t)), [(item, QuestionState::Answered, Some("sqlite".to_string()))]);
    h.svc.send(&t, input("four"), SendMode::Queue).await.unwrap();
    h.settle_for(Duration::from_secs(60)).await;
    assert!(stop.await.unwrap().is_ok());
    assert_eq!(messages(&h.events(&t)), ["go", answer, "four"]);
}

#[tokio::test(start_paused = true)]
async fn an_agent_has_one_question_open_at_a_time() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await.id;
    assert!(h.svc.ask_later(&t, vec![which()]).await.is_err(), "nothing was said in the thread yet");
    h.factory.push_turn(vec![ScriptStep::Hold]);
    h.svc.send(&t, input("go"), SendMode::Queue).await.unwrap();
    h.settle().await;
    let secret = ApprovalQuestion { secret: true, ..which() };
    assert!(h.svc.ask_later(&t, vec![secret]).await.is_err());
    h.svc.ask_later(&t, vec![which()]).await.unwrap();
    // The turn goes on: nothing waits for the answer.
    let thread = h.thread(&t);
    assert_eq!((thread.status, thread.needs_you, thread.open_questions), (ThreadStatus::Working, true, 1));
    let second = h.svc.ask_later(&t, vec![which()]).await.unwrap_err();
    assert!(second.message.contains("still open"), "{second:?}");
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    assert_eq!((h.thread(&t).status, h.thread(&t).open_questions), (ThreadStatus::Idle, 1));
    // The user may also say that it needs no answer.
    let calls = h.calls().len();
    h.svc.answer_question(&t, open_one(&h, &t).await, None).await.unwrap();
    h.settle().await;
    assert_eq!((h.thread(&t).needs_you, h.calls().len()), (false, calls));
    assert_eq!(shown(h.events(&t))[0].1, QuestionState::Closed);
}

#[tokio::test(start_paused = true)]
async fn an_ordinary_message_closes_the_question() {
    for stopped in [false, true] {
        let h = harness(AdapterCaps::all());
        let t = with_open_question(&h).await;
        if stopped {
            h.svc.close(&t).await.unwrap();
            h.settle().await;
            assert_eq!(h.thread(&t).open_questions, 1, "the next message resumes the thread, so its question stays");
        }
        h.svc.send(&t, input("use sqlite"), SendMode::Queue).await.unwrap();
        h.settle().await;
        assert_eq!((h.thread(&t).needs_you, h.thread(&t).open_questions), (false, 0));
        assert_eq!(shown(h.events(&t))[0].1, QuestionState::Closed);
        assert_eq!(h.calls().last().unwrap(), "send:queue:use sqlite");
    }
}

#[tokio::test(start_paused = true)]
async fn a_question_stays_open_when_its_answer_cannot_go_out() {
    let h = harness(AdapterCaps::all());
    let t = with_open_question(&h).await;
    h.svc.close(&t).await.unwrap();
    h.deps.set_binary(None);
    let item = open_one(&h, &t).await;
    assert!(h.svc.answer_question(&t, item.clone(), answers("db", "sqlite")).await.is_err());
    assert!(h.svc.answer_question(&t, item.clone(), answers("db", " ")).await.is_err());
    assert!(h.svc.answer_question(&t, item.clone(), answers("other", "sqlite")).await.is_err());
    h.settle().await;
    assert_eq!((h.thread(&t).open_questions, open_one(&h, &t).await), (1, item));
}

#[tokio::test(start_paused = true)]
async fn an_answer_and_a_message_during_a_start_keep_their_order() {
    let h = harness(AdapterCaps::all());
    let t = with_open_question(&h).await;
    h.svc.close(&t).await.unwrap();
    let item = open_one(&h, &t).await;
    h.factory.delay_start(Duration::from_millis(500));
    h.svc.send_as(&t, input("a routine"), SendMode::Queue, TurnOrigin::Routine).await.unwrap();
    h.svc.answer_question(&t, item.clone(), answers("db", "sqlite")).await.unwrap();
    h.svc.send(&t, input("and hurry"), SendMode::Queue).await.unwrap();
    h.settle_for(Duration::from_secs(2)).await;
    let calls = h.calls();
    let sent = &calls[calls.len() - 3..];
    // Like any message of the user the answer goes into the turn that begins, and "and hurry" was to wait for its end.
    assert_eq!(sent, ["send:queue:a routine", "send:steer:> Which database?\nsqlite", "send:queue:and hurry"]);
    assert_eq!(shown(h.events(&t)), [(item, QuestionState::Answered, Some("sqlite".to_string()))]);
}

#[tokio::test(start_paused = true)]
async fn a_question_closed_just_before_a_crash_stays_closed() {
    let h = harness_with(|s| s.approval_timeout_minutes = 1, AdapterCaps::all());
    // The session is live: nothing else writes the log.
    let t = asked(&h, vec![which()]).await;
    h.settle_for(Duration::from_secs(70)).await;
    h.svc.answer_question(&t, open_one(&h, &t).await, None).await.unwrap();
    let h = next_run(h, true).await;
    let page = h.svc.read(&t, None).await.unwrap();
    let states: Vec<_> = shown(page.events.into_iter().map(|e| e.event)).into_iter().map(|(_, state, _)| state).collect();
    assert_eq!((states, h.thread(&t).open_questions), (vec![QuestionState::Closed], 0));
}

#[tokio::test(start_paused = true)]
async fn a_card_on_the_page_can_be_settled_whatever_the_index_says() {
    for how in ["answer", "close", "write"] {
        let h = harness(AdapterCaps::all());
        let t = with_open_question(&h).await;
        // An earlier build saved the index without what it does not know.
        h.svc.shared.index.update(&t, |t| (t.open_questions, t.needs_you) = (0, false));
        let item = open_one(&h, &t).await;
        h.settle().await;
        assert_eq!((h.thread(&t).open_questions, h.thread(&t).needs_you), (1, true), "the board has it again");
        match how {
            "answer" => h.svc.answer_question(&t, item, answers("db", "sqlite")).await.unwrap(),
            "close" => h.svc.answer_question(&t, item, None).await.unwrap(),
            _ => h.svc.send(&t, input("go on"), SendMode::Queue).await.unwrap(),
        }
        h.settle().await;
        let state = if how == "answer" { QuestionState::Answered } else { QuestionState::Closed };
        assert_eq!((h.thread(&t).open_questions, shown(h.events(&t))[0].1), (0, state), "{how}");
        // The other way round: a count without a question.
        h.svc.close(&t).await.unwrap();
        h.settle().await;
        h.svc.shared.index.update(&t, |t| (t.open_questions, t.needs_you) = (1, true));
        h.svc.read(&t, None).await.unwrap();
        h.settle().await;
        assert_eq!((h.thread(&t).open_questions, h.thread(&t).needs_you), (0, false), "{how}");
    }
}

#[tokio::test(start_paused = true)]
async fn an_answer_on_its_way_is_the_only_one() {
    for second in [answers("db", "postgres"), None] {
        let h = harness(AdapterCaps::all());
        let t = with_open_question(&h).await;
        let item = open_one(&h, &t).await;
        h.deps.set_searching(true);
        let end_search = async {
            tokio::time::sleep(Duration::from_millis(300)).await;
            h.deps.set_searching(false);
        };
        let late = async {
            tokio::time::sleep(Duration::from_millis(100)).await;
            h.svc.answer_question(&t, item.clone(), second).await
        };
        let first = h.svc.answer_question(&t, item.clone(), answers("db", "sqlite"));
        let (first, late, ()) = tokio::join!(first, late, end_search);
        h.settle().await;
        assert_eq!(first.map_err(|e| e.message), Ok(()));
        assert_eq!(late.unwrap_err().key.as_deref(), Some(notices::QUESTION_NOT_OPEN));
        assert_eq!(messages(&h.events(&t)), ["go", "> Which database?\nsqlite"]);
        assert_eq!(shown(h.events(&t)), [(item, QuestionState::Answered, Some("sqlite".to_string()))]);
    }
}

#[tokio::test(start_paused = true)]
async fn a_message_while_the_agent_waits_answers_its_question() {
    for mode in [SendMode::Queue, SendMode::Steer] {
        let h = harness(AdapterCaps::all());
        let t = asked(&h, vec![which()]).await;
        h.svc.send(&t, input("use postgres"), mode).await.unwrap();
        h.settle_for(HOUR).await;
        assert_eq!((h.thread(&t).needs_you, shown(h.events(&t))), (false, Vec::new()));
        assert_eq!(messages(&h.events(&t)), ["go", "use postgres"]);
        // It was no request for a permission either.
        let is_expired = |e: &ThreadEvent| matches!(e, ThreadEvent::Notice { key, .. } if key == notices::APPROVAL_EXPIRED);
        assert!(!h.events(&t).iter().any(is_expired));
    }
}

#[tokio::test(start_paused = true)]
async fn a_question_asked_again_is_open_once() {
    for answered in [true, false] {
        let h = harness_with(|s| s.approval_timeout_minutes = 1, AdapterCaps::all());
        let ask = || ScriptStep::Approval(question_request(vec![which()]));
        h.factory.push_turn(vec![ask(), ask(), ScriptStep::EndTurn(TurnStatus::Completed)]);
        let t = h.started_thread().await.id;
        h.svc.send(&t, input("go"), SendMode::Queue).await.unwrap();
        h.settle_for(Duration::from_secs(70)).await;
        let states = || shown(h.events(&t)).into_iter().map(|(_, state, _)| state).collect::<Vec<_>>();
        assert_eq!((h.thread(&t).status, states()), (ThreadStatus::NeedsYou, vec![QuestionState::Closed]));
        if answered {
            let decision =
                ApprovalDecision { option_id: "answer".into(), answers: answers("db", "sqlite"), ..Default::default() };
            h.svc.respond(&h.pending_request(&t), decision).await.unwrap();
        }
        h.settle_for(HOUR).await;
        let after = if answered { vec![QuestionState::Closed] } else { vec![QuestionState::Closed, QuestionState::Open] };
        assert_eq!((states(), h.thread(&t).open_questions), (after, u32::from(!answered)));
    }
}

#[tokio::test(start_paused = true)]
async fn the_search_for_open_questions_ends_with_the_last_one_it_needs() {
    let h = harness(AdapterCaps::all());
    let t = with_open_question(&h).await;
    let dirs = &h.svc.shared.dirs;
    let mut log = crate::store::EventLog::open(dirs, &t);
    let body = ItemBody::Question { questions: vec![which()], state: QuestionState::Open, answers: None };
    let item = ChatItem { id: ItemId("newer".into()), turn_id: TurnId::of(&t, 1), started_at: 1, ended_at: None, body };
    log.append(1, &ThreadEvent::ItemStarted { item });
    log.flush().unwrap();
    let found = |at_most| crate::store::open_questions(dirs, &t, at_most).into_iter().map(|q| q.id.0).collect::<Vec<_>>();
    assert_eq!((found(0).len(), found(1), found(9).len()), (0, vec!["newer".to_string()], 2));
}

#[tokio::test(start_paused = true)]
async fn a_question_of_a_turn_the_user_stopped_and_of_an_archived_thread_is_over() {
    let h = harness(AdapterCaps::all());
    let t = asked(&h, vec![which()]).await;
    h.svc.interrupt(&t).await.unwrap();
    h.settle().await;
    assert_eq!((h.thread(&t).needs_you, shown(h.events(&t))), (false, Vec::new()));

    let t = asked(&h, vec![which()]).await;
    h.svc.archive(&t, true).await.unwrap();
    h.settle().await;
    assert_eq!((h.thread(&t).needs_you, shown(h.events(&t))), (false, Vec::new()));

    let t = with_open_question(&h).await;
    h.svc.archive(&t, true).await.unwrap();
    h.settle().await;
    assert_eq!((h.thread(&t).open_questions, shown(h.events(&t))[0].1), (0, QuestionState::Closed));
}

#[tokio::test(start_paused = true)]
async fn a_question_whose_process_dies_stays_open() {
    let h = harness(AdapterCaps::all());
    let steps = vec![ScriptStep::Emit(ThreadEvent::Approval { request: question_request(vec![which()]) }), ScriptStep::Crash];
    h.factory.push_turn(steps);
    let t = h.started_thread().await.id;
    h.svc.send(&t, input("go"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert_eq!((h.thread(&t).status, h.thread(&t).open_questions), (ThreadStatus::Stopped, 1));
    open_one(&h, &t).await;
}

#[tokio::test(start_paused = true)]
async fn the_questions_codex_writes_with_a_message_stay_open_behind_it() {
    let h = harness(AdapterCaps::all());
    let body = ItemBody::Question { questions: vec![which()], state: QuestionState::Open, answers: None };
    let (id, turn_id) = (ItemId("local:m:questions".into()), TurnId(String::new()));
    let item = ChatItem { id, turn_id, started_at: 1, ended_at: None, body };
    h.factory.push_turn(vec![
        ScriptStep::Emit(crate::testing::agent_message_local("m", "One thing.")),
        ScriptStep::Emit(ThreadEvent::ItemStarted { item }),
        ScriptStep::EndTurn(TurnStatus::Completed),
    ]);
    let t = h.started_thread().await.id;
    h.svc.send(&t, input("go"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert_eq!((h.thread(&t).status, h.thread(&t).open_questions), (ThreadStatus::Idle, 1));
    h.svc.answer_question(&t, open_one(&h, &t).await, answers("db", "sqlite")).await.unwrap();
    h.settle().await;
    assert_eq!(h.calls().last().unwrap(), "send:queue:> Which database?\nsqlite");
}

/// Every file below `dir`, as text.
fn files(dir: &std::path::Path) -> Vec<(String, String)> {
    let entries = std::fs::read_dir(dir).unwrap().flatten();
    let read = |entry: std::fs::DirEntry| {
        if entry.path().is_dir() {
            return files(&entry.path());
        }
        let text = String::from_utf8_lossy(&std::fs::read(entry.path()).unwrap_or_default()).into_owned();
        vec![(entry.path().to_string_lossy().into_owned(), text)]
    };
    entries.flat_map(read).collect()
}

#[tokio::test(start_paused = true)]
async fn a_secret_is_asked_again_and_its_answer_is_nowhere() {
    const MARKER: &str = "s3cr3t-marker";
    let h = harness(AdapterCaps::all());
    // One secret is enough for the whole set.
    let set = || vec![which(), ApprovalQuestion { secret: true, ..ApprovalQuestion::new("key", "Which key?") }];
    let t = asked(&h, set()).await;
    h.settle_for(HOUR).await;
    assert_eq!((h.thread(&t).needs_you, shown(h.events(&t))), (false, Vec::new()));
    let item = ItemId("t:1".into());
    assert!(h.svc.answer_question(&t, item, answers("key", MARKER)).await.is_err());

    // The same after the end of unimux.
    h.factory.push_turn(vec![ScriptStep::Approval(question_request(set()))]);
    h.svc.send(&t, input("again"), SendMode::Queue).await.unwrap();
    h.settle().await;
    let h = next_run(h, false).await;
    assert_eq!((h.thread(&t).needs_you, h.thread(&t).open_questions), (false, 0));

    // The answer goes to the request that waits, and to nothing else.
    h.factory.push_turn(vec![ScriptStep::Approval(question_request(set())), ScriptStep::EndTurn(TurnStatus::Completed)]);
    h.svc.send(&t, input("once more"), SendMode::Queue).await.unwrap();
    h.settle().await;
    h.svc.set_visible("main", Some(t.clone()));
    let request = h.pending_request(&t);
    let decision = ApprovalDecision { option_id: "answer".into(), answers: answers("key", MARKER), ..Default::default() };
    h.svc.respond(&request, decision).await.unwrap();
    h.settle().await;
    assert!(h.calls().contains(&"respond:answer".to_string()));
    // The packet of a branch too.
    h.svc.branch(&t, None).await.unwrap();
    h.settle_for(Duration::from_secs(10)).await;
    let events = serde_json::to_string(&h.events(&t)).unwrap();
    assert!(events.contains("Which key?") && !events.contains(MARKER));
    let files = files(h.dir.path());
    assert!(files.iter().any(|(_, text)| text.contains("Which key?")));
    assert!(files.iter().all(|(_, text)| !text.contains(MARKER)), "{:?}", files.iter().map(|f| &f.0).collect::<Vec<_>>());
    assert!(!h.svc.diagnostics(&t).unwrap().contains(MARKER));
}

/// What the user does with a question is no sign of the provider: a window that opens then still hears of the retry.
#[tokio::test(start_paused = true)]
async fn a_question_the_user_closes_does_not_end_what_the_provider_does() {
    let h = harness(AdapterCaps::all());
    let t = with_open_question(&h).await;
    let item = open_one(&h, &t).await;
    let retry = ThreadEvent::Activity { activity: Activity::Retry { attempt: 2, max: None, next_at: None } };
    h.factory.push_turn(vec![ScriptStep::Emit(retry.clone()), ScriptStep::Hold]);
    h.svc.send_as(&t, input("a routine"), SendMode::Queue, TurnOrigin::Routine).await.unwrap();
    h.settle().await;
    h.svc.answer_question(&t, item, None).await.unwrap();
    h.settle().await;
    assert_eq!(h.thread(&t).open_questions, 0);
    assert_eq!(h.svc.read(&t, None).await.unwrap().events.pop().unwrap().event, retry);
}
