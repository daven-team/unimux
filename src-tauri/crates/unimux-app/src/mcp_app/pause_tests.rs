//! The question about the pause over a real chat service whose provider is a script: once, where the user talks to the agent.
use std::time::Duration;

use unimux_chat::{ApprovalOption, TurnStatus};
use unimux_mcp::host::plain_ctx;

use super::*;
use crate::mcp_app::db_query::tests::nth_confirm;
use crate::mcp_app::in_chat::tests::{Lab, MINE, OTHER, answer, asked_of, card, lab as chat_lab, until, works};
use crate::mcp_app::tests::last;

fn pause(lab: &Lab, paused: bool) {
    lab.change(|s| match paused {
        true => s["automation"]["paused"] = json!(true),
        false => model::end_pause(s),
    });
}

/// A chat whose agent works for the user while everything is paused.
async fn lab() -> Lab {
    let lab = chat_lab(json!({ "agentToolsConfirm": false, "routinesEnabled": true })).await;
    next_turn(&lab, true).await;
    lab
}

/// The user writes to the agent again.
async fn next_turn(lab: &Lab, paused: bool) {
    lab.factory.release_hold(TurnStatus::Completed);
    let turn = || lab.ctx.pauses.turn_of(&thread_key(MINE), None);
    until("the end of the turn", || turn().is_none()).await;
    pause(lab, paused);
    works(&lab.chat, &lab.factory, MINE).await;
    until("the next turn", || turn().is_some()).await;
}

fn is_paused(lab: &Lab) -> bool {
    model::paused(&lab.ctx.state.get())
}

fn start() -> Value {
    json!({ "action": "start", "agentRef": "builtin:claude", "prompt": "Look around." })
}

fn nightly(name: &str) -> Value {
    json!({ "action": "create", "name": name, "agentRef": "builtin:claude", "prompt": "Sum up.", "scheduleKind": "daily", "time": "02:00" })
}

/// Allows the open card and answers the one that comes after it.
async fn after_yes(lab: &Lab, first: &unimux_chat::OpenApproval) -> unimux_chat::OpenApproval {
    answer(&lab.chat, first, true, None).await;
    let is_next = |open: &unimux_chat::OpenApproval| open.request.request_id != first.request.request_id;
    until("the next card", || lab.chat.pending_all().iter().any(is_next)).await;
    card(&lab.chat).await
}

async fn no_card(lab: &Lab) {
    assert!(lab.chat.pending_all().is_empty() && last(&lab.sent, "mcp:confirm").is_none(), "nobody is asked");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_yes_in_the_chat_ends_the_pause_and_the_same_call_goes_on() {
    let lab = lab().await;
    // What the flag of an earlier build held goes on with it.
    lab.change(|s| s["settings"]["dashboardScriptsPaused"] = json!(true));
    let starting = lab.call("agents", start());
    let open = card(&lab.chat).await;
    let asked = asked_of(&open);
    assert_eq!(asked["actionKey"], RESUME_ASK);
    assert_eq!(asked["notes"], json!([{ "key": HELD_NOW, "params": {} }]));
    let labels = |options: &[ApprovalOption]| options.iter().map(|option| option.label.clone()).collect::<Vec<_>>();
    assert_eq!(labels(&open.request.options), [RESUME, NOT_NOW]);
    assert!(open.request.app.as_ref().unwrap().cancel_first);
    assert!(is_paused(&lab), "nothing ends before the answer");
    answer(&lab.chat, &open, true, None).await;
    let started = starting.await.unwrap().unwrap();
    assert!(started["threadId"].is_string(), "{started}");
    assert!(!is_paused(&lab) && !scripts_paused(&lab.ctx.state.get()));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_no_holds_for_the_turn_and_the_agent_hears_why() {
    let lab = lab().await;
    let starting = lab.call("agents", start());
    answer(&lab.chat, &card(&lab.chat).await, false, Some("after lunch")).await;
    let refused = starting.await.unwrap().unwrap_err().describe();
    assert!(refused.starts_with(KEPT) && refused.ends_with("after lunch"), "{refused}");
    for again in [start(), json!({ "action": "start", "agentRef": "builtin:codex", "prompt": "x" })] {
        assert_eq!(lab.call("agents", again).await.unwrap().unwrap_err().describe(), KEPT);
    }
    no_card(&lab).await;
    assert!(is_paused(&lab));
    // The user asks for something new.
    next_turn(&lab, true).await;
    let starting = lab.call("agents", start());
    answer(&lab.chat, &card(&lab.chat).await, true, None).await;
    starting.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn two_starts_share_one_question() {
    let lab = lab().await;
    for allow in [false, true] {
        let both = [lab.call("agents", start()), lab.call("agents", start())];
        let open = card(&lab.chat).await;
        tokio::time::sleep(Duration::from_millis(50)).await;
        card(&lab.chat).await;
        answer(&lab.chat, &open, allow, None).await;
        for starting in both {
            assert_eq!(starting.await.unwrap().is_ok(), allow);
        }
        no_card(&lab).await;
        if !allow {
            next_turn(&lab, true).await;
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_pause_that_ends_on_a_page_takes_the_question_away_and_the_call_goes_on() {
    let lab = lab().await;
    let starting = lab.call("agents", start());
    card(&lab.chat).await;
    pause(&lab, false);
    starting.await.unwrap().unwrap();
    until("the card goes", || lab.chat.pending_all().is_empty()).await;
}

/// The user paused everything while the agent worked: to ask at once whether to end that would be nagging.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_pause_in_the_middle_of_a_turn_is_not_asked_about() {
    let lab = chat_lab(json!({})).await;
    pause(&lab, true);
    assert_eq!(lab.call("agents", start()).await.unwrap().unwrap_err().describe(), KEPT);
    no_card(&lab).await;
    // Ended and begun again it is the same.
    pause(&lab, false);
    pause(&lab, true);
    assert_eq!(lab.call("agents", start()).await.unwrap().unwrap_err().describe(), KEPT);
    next_turn(&lab, true).await;
    let starting = lab.call("agents", start());
    answer(&lab.chat, &card(&lab.chat).await, true, None).await;
    starting.await.unwrap().unwrap();
}

/// The answer is not hostage of the question: what was made is made.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_automation_is_saved_first_and_then_asks_to_start_by_itself() {
    let lab = lab().await;
    let note = |made: &Value| made["note"].clone();
    let making = lab.call("routines", nightly("Kept"));
    let first = card(&lab.chat).await;
    assert_ne!(asked_of(&first)["actionKey"], RESUME_ASK);
    let open = after_yes(&lab, &first).await;
    assert_eq!(asked_of(&open)["actionKey"], RESUME_ASK);
    let service = crate::routines::RoutineService::ensure(&lab.ctx);
    assert_eq!(service.engine.list().len(), 1, "saved before the question");
    answer(&lab.chat, &open, false, None).await;
    let made = making.await.unwrap().unwrap();
    assert_eq!(note(&made), "Saved. It starts once the user resumes the automations.");
    assert!(made["routineId"].is_string() && made.get("nextRun").is_none(), "{made}");

    // Nobody answers: the turn ends.
    next_turn(&lab, true).await;
    let making = lab.call("routines", nightly("Left"));
    after_yes(&lab, &card(&lab.chat).await).await;
    lab.chat.interrupt(&ThreadId(MINE.into())).await.unwrap();
    let made = making.await.unwrap().unwrap();
    assert_eq!(
        (note(&made), made["routineId"].is_string()),
        (json!("Saved. It starts once the user resumes the automations."), true)
    );
    until("the end of the turn", || lab.ctx.pauses.turn_of(&thread_key(MINE), None).is_none()).await;

    works(&lab.chat, &lab.factory, MINE).await;
    until("the next turn", || lab.ctx.pauses.turn_of(&thread_key(MINE), None).is_some()).await;
    let making = lab.call("routines", nightly("Goes"));
    let open = after_yes(&lab, &card(&lab.chat).await).await;
    answer(&lab.chat, &open, true, None).await;
    let made = making.await.unwrap().unwrap();
    assert!(made["nextRun"].is_string() && note(&made).is_null(), "{made}");
    assert!(!is_paused(&lab));
}

/// The one yes that also turns the automations on says what that means; a start turns nothing on.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_an_automation_lets_them_all_start_by_themselves() {
    let lab = lab().await;
    lab.change(|s| s["settings"]["routinesEnabled"] = json!(false));
    let starting = lab.call("agents", start());
    let open = card(&lab.chat).await;
    assert_eq!(asked_of(&open)["notes"].as_array().unwrap().len(), 1);
    answer(&lab.chat, &open, true, None).await;
    starting.await.unwrap().unwrap();
    assert!(!routines_on(&lab.ctx.state.get()));

    // Another one there would wake with it, so its own question said nothing of that.
    let service = crate::routines::RoutineService::ensure(&lab.ctx);
    let mine = json!({ "id": "", "name": "Mine", "enabled": true, "prompt": "Go.", "timezone": "UTC",
        "target": { "kind": "agent", "agentRef": "builtin:claude", "projectId": "p" }, "schedule": { "kind": "daily", "time": "08:00" } });
    service.save(serde_json::from_value(mine).unwrap()).unwrap();
    let making = lab.call("routines", nightly("Goes"));
    let open = after_yes(&lab, &card(&lab.chat).await).await;
    assert_eq!(asked_of(&open)["notes"][1]["key"], WAKES);
    answer(&lab.chat, &open, true, None).await;
    assert!(making.await.unwrap().unwrap()["nextRun"].is_string());
    assert!(routines_on(&lab.ctx.state.get()));
}

/// The pause that comes while the question of the start itself is open still holds it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_pause_set_while_the_start_is_asked_about_still_refuses_it() {
    let lab = chat_lab(json!({})).await;
    let codex = json!({ "action": "start", "agentRef": "builtin:codex", "prompt": "x" });
    let starting = lab.call("agents", codex);
    let open = card(&lab.chat).await;
    assert_ne!(asked_of(&open)["actionKey"], RESUME_ASK);
    pause(&lab, true);
    answer(&lab.chat, &open, true, None).await;
    assert_eq!(starting.await.unwrap().unwrap_err().describe(), PAUSED);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_the_user_did_not_start_hears_only_that_it_is_paused() {
    let lab = lab().await;
    lab.change(|s| {
        let cells = s["projects"][0]["tabs"][0]["cells"].as_array_mut().unwrap();
        cells.push(json!({ "id": "helper", "name": "Helper", "profileId": "claude", "team": "plain" }));
    });
    assert_eq!(model::stand_in(&lab.ctx.state.get(), "helper"), Some(Stand::Started));
    let call = lab.call_with("agents", start(), plain_ctx("helper", false));
    assert_eq!(call.await.unwrap().unwrap_err().describe(), PAUSED);
    no_card(&lab).await;
    // A chat of a workflow, until the user writes to it.
    let bridge = lab.bridge.clone();
    assert!(is_users(&bridge, &thread_key(OTHER)).await);
    assert!(!is_users(&bridge, &thread_key("nobody")).await);
}

/// The agent of a terminal cell has no card: the dialog asks, with the same words and buttons.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_cell_is_asked_in_the_dialog() {
    let lab = lab().await;
    let starting = lab.call_with("agents", start(), plain_ctx("plain", false));
    let question = nth_confirm(&lab.sent, 0).await;
    assert_eq!(
        (&question["actionKey"], &question["buttons"], &question["notes"][0]["key"]),
        (&json!(RESUME_ASK), &json!({ "allow": RESUME, "deny": NOT_NOW }), &json!(HELD_NOW))
    );
    lab.bridge.dialogs.answer_confirm(question["id"].as_str().unwrap(), false);
    assert_eq!(starting.await.unwrap().unwrap_err().describe(), KEPT);
    let again = lab.call_with("agents", start(), plain_ctx("plain", false));
    assert_eq!(again.await.unwrap().unwrap_err().describe(), KEPT, "once until it rests");
}

/// Making and showing goes on during a pause, without a word about it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_only_makes_or_changes_something_asks_nothing() {
    let lab = lab().await;
    let note = json!({ "action": "create", "name": "Shopping", "text": "milk" });
    let hand = json!({ "action": "create", "name": "By hand", "trigger": "manual",
        "steps": "[{\"id\":\"a\",\"kind\":\"notify\",\"title\":\"Done\",\"text\":\"x\"}]" });
    lab.call("agents", json!({ "action": "list" })).await.unwrap().unwrap();
    let making = lab.call("workflows", hand);
    let open = card(&lab.chat).await;
    assert_ne!(asked_of(&open)["actionKey"], RESUME_ASK, "the question about the automation itself");
    answer(&lab.chat, &open, true, None).await;
    assert_eq!(making.await.unwrap().unwrap().get("note"), None);
    let writing = lab.call("notes", note);
    lab.window_answers().await;
    writing.await.unwrap().unwrap();
    no_card(&lab).await;
    assert!(is_paused(&lab));
}
