//! The question about the pause over a real chat service whose provider is a script: once, where the user talks to the agent.
use std::time::Duration;

use unimux_chat::adapter::PermissionLevel;
use unimux_chat::testing::ScriptStep;
use unimux_chat::{ApprovalOption, SendMode, StartThreadRequest, TurnStatus, UserInput};
use unimux_mcp::apptools::AppTools;
use unimux_mcp::host::plain_ctx;
use unimux_providers::ProviderId;

use super::*;
use crate::mcp_app::Emit;
use crate::mcp_app::db_query::tests::nth_confirm;
use crate::mcp_app::in_chat::tests::{Lab, MINE, OTHER, answer, asked_of, card, lab as chat_lab, until, works};
use crate::mcp_app::tests::{Member, last};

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
    assert!(!is_paused(&lab));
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
    assert_eq!(
        asked_of(&open)["notes"],
        json!([{ "key": HELD_LATER, "params": {} }]),
        "it is made, so not that it does not start"
    );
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

/// To end the pause for a call that cannot run anyway would only wake everything else.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_call_that_cannot_run_anyway_says_so_and_asks_nothing() {
    let lab = lab().await;
    let error = |lab: &Lab, group: &str, args: Value| {
        let calling = lab.call(group, args);
        async move { calling.await.unwrap().unwrap_err().describe() }
    };
    let empty = json!({ "action": "start", "agentRef": "builtin:claude", "prompt": " " });
    assert_eq!(error(&lab, "agents", empty).await, "prompt must not be empty.");
    let unknown = json!({ "action": "start", "agentRef": "unimux:nobody", "prompt": "x" });
    assert!(!error(&lab, "agents", unknown).await.contains("pause"));
    lab.change(|s| s["settings"]["agentMode"] = json!({ "caps": { "maxDepth": 0 } }));
    let limit = error(&lab, "agents", start()).await;
    assert!(limit != PAUSED && limit != KEPT, "{limit}");
    for receiver in [json!({}), json!({ "cellId": "plain", "threadId": OTHER })] {
        let mut args = json!({ "action": "send", "itemId": "s" });
        args.as_object_mut().unwrap().extend(receiver.as_object().unwrap().clone());
        assert_eq!(error(&lab, "library", args).await, "Give exactly one of cellId and threadId.");
    }
    let gone = json!({ "action": "send", "itemId": "s", "cellId": "gone" });
    assert_eq!(error(&lab, "library", gone).await, "Cell not found: gone.");
    no_card(&lab).await;
    assert!(is_paused(&lab));
}

/// The wait is there either way; the question says that nothing wakes the agent until then.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_wait_asks_to_go_on_and_stays_after_a_no() {
    let lab = lab().await;
    let wait = |name: &str| json!({ "action": "create", "name": name, "timeoutMinutes": 30 });
    let making = lab.call("waits", wait("ci"));
    let open = card(&lab.chat).await;
    assert_eq!(asked_of(&open)["notes"], json!([{ "key": HELD_LATER, "params": {} }]));
    let service = crate::routines::RoutineService::ensure(&lab.ctx);
    assert_eq!(service.waits.list(None).len(), 1, "saved before the question");
    answer(&lab.chat, &open, false, None).await;
    let made = making.await.unwrap().unwrap();
    assert!(made["paused"].is_string() && made["command"].is_string(), "{made}");
    next_turn(&lab, true).await;
    let making = lab.call("waits", wait("deploy"));
    answer(&lab.chat, &card(&lab.chat).await, true, None).await;
    let made = making.await.unwrap().unwrap();
    assert!(made.get("paused").is_none() && !is_paused(&lab), "{made}");
}

/// Nobody is there to ask, and a pause that holds only the starts would let the rest of the run go on.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_agent_of_a_run_changes_nothing_until_the_user_writes_to_it() {
    let lab = lab().await;
    // The script ends the turns in the order they began.
    lab.factory.release_hold(TurnStatus::Completed);
    until("the end of the first turn", || lab.ctx.pauses.turn_of(&thread_key(MINE), None).is_none()).await;
    let run = AutomationOrigin::Workflow { run_id: "r".into(), step_id: "s".into() };
    lab.factory.push_turn(vec![ScriptStep::Hold]);
    let request = StartThreadRequest {
        project_id: "p".into(),
        provider: ProviderId::new(ProviderId::CLAUDE),
        automation: Some(run),
        origin: Some(TurnOrigin::Workflow),
        initial_message: Some(UserInput { text: "go".into(), ..Default::default() }),
        ..Default::default()
    };
    let id = lab.chat.start(request).await.unwrap().id;
    let key = thread_key(&id.0);
    let turn = || lab.ctx.pauses.turn_of(&key, None);
    until("the turn of the run", || turn().is_some()).await;
    let ask = |group: &str, args: Value| lab.call_with(group, args, plain_ctx(&key, false));
    let remove = || json!({ "action": "remove", "noteId": "n" });
    for (group, args) in [("agents", start()), ("notes", remove())] {
        assert_eq!(ask(group, args).await.unwrap().unwrap_err().describe(), PAUSED, "{group}");
    }
    ask("agents", json!({ "action": "list" })).await.unwrap().unwrap();
    // Also where no question would stop it.
    lab.change(|s| s["settings"]["agentToolsConfirm"] = json!(false));
    assert_eq!(ask("notes", remove()).await.unwrap().unwrap_err().describe(), PAUSED);
    no_card(&lab).await;
    // The user writes to it: now it works for them.
    lab.factory.release_hold(TurnStatus::Completed);
    until("the end of the turn", || turn().is_none()).await;
    works(&lab.chat, &lab.factory, &id.0).await;
    until("the turn of the user", || turn().is_some()).await;
    let starting = ask("agents", start());
    let open = card(&lab.chat).await;
    assert_eq!(asked_of(&open)["actionKey"], RESUME_ASK);
    answer(&lab.chat, &open, true, None).await;
    starting.await.unwrap().unwrap();
}

/// The words of another agent are none of the user's, also in a chat that the user started.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_turn_that_another_agent_began_asks_nobody_to_end_a_pause() {
    let lab = lab().await;
    let key = thread_key(MINE);
    lab.factory.release_hold(TurnStatus::Completed);
    until("the end of the first turn", || lab.ctx.pauses.turn_of(&key, None).is_none()).await;
    lab.factory.push_turn(vec![ScriptStep::Hold]);
    let mine = ThreadId(MINE.into());
    lab.chat.send_from_agent(&mine, "Start it".into(), None, PermissionLevel::Ask).await.unwrap();
    until("the turn", || lab.ctx.pauses.turn_of(&key, None).is_some()).await;
    assert_eq!(lab.call("agents", start()).await.unwrap().unwrap_err().describe(), PAUSED);
    let word = UserInput { text: "Yes, start it".into(), ..Default::default() };
    lab.chat.send(&mine, word, SendMode::Steer).await.unwrap();
    let starting = lab.call("agents", start());
    let open = card(&lab.chat).await;
    assert_eq!(asked_of(&open)["actionKey"], RESUME_ASK);
    answer(&lab.chat, &open, false, None).await;
    assert_eq!(starting.await.unwrap().unwrap_err().describe(), KEPT);
}

/// After a command in the background ended the CLI begins a turn itself: in a chat of the user it goes on with their work.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_turn_that_the_cli_began_itself_is_still_the_users() {
    let lab = lab().await;
    lab.change(|s| s["automation"]["paused"] = json!(true));
    TurnObserver::new(&lab.ctx).turn_started(&ThreadId(MINE.into()), TurnOrigin::Agent, "");
    assert!(is_attended(&lab.bridge, &thread_key(MINE)).await);
    TurnObserver::new(&lab.ctx).turn_started(&ThreadId(MINE.into()), TurnOrigin::Agent, "Start it");
    assert!(!is_attended(&lab.bridge, &thread_key(MINE)).await);
}

/// What a command of another agent's turn brings later goes on with the work of that agent, and what unimux goes on with too.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_turn_that_nobody_wrote_belongs_to_whoever_began_the_one_before() {
    let lab = lab().await;
    let (mine, actor, turns) = (ThreadId(MINE.into()), thread_key(MINE), TurnObserver::new(&lab.ctx));
    let is_users = async || is_attended(&lab.bridge, &actor).await;
    let by_itself = || {
        lab.ctx.pauses.ends(MINE);
        turns.turn_started(&mine, TurnOrigin::Agent, "");
    };
    let goes_on = |text: &str| {
        lab.ctx.pauses.ends(MINE);
        turns.begins_alone(&mine);
        turns.turn_started(&mine, TurnOrigin::Queue, text);
    };
    turns.turn_started(&mine, TurnOrigin::Agent, "Start it");
    by_itself();
    assert!(!is_users().await);
    by_itself();
    assert!(!is_users().await, "however many follow");
    for text in ["", "continue"] {
        goes_on(text);
        assert!(!is_users().await, "{text:?}");
    }
    let wakes = || {
        lab.ctx.pauses.ends(MINE);
        turns.turn_started(&mine, TurnOrigin::Wait, "unimux: wait \"build\" (w1) woke up.");
    };
    wakes();
    assert!(!is_users().await, "a wait it set");
    by_itself();
    assert!(!is_users().await, "nor what follows the wait");
    lab.ctx.pauses.ends(MINE);
    assert!(!is_users().await, "a command it left in the background calls between two turns");
    by_itself();
    turns.message_joined(&mine, "Yes, do");
    assert!(is_users().await);
    by_itself();
    assert!(is_users().await, "the user wrote");
    goes_on("continue");
    assert!(is_users().await);
    wakes();
    assert!(is_users().await);
    lab.ctx.pauses.ends(MINE);
    assert!(is_users().await);

    // Of the turns before a restart the chat knows only whose words they came from.
    let other = ThreadId(OTHER.into());
    let known = lab.chat.thread(&other).unwrap();
    for (chain, is_users) in [(0, true), (2, false)] {
        let talk = unimux_chat::talk::Talk { chain, ..Default::default() };
        lab.chat.put_thread(unimux_chat::ChatThread { talk, ..known.clone() });
        lab.ctx.pauses.book.lock().last.clear();
        turns.turn_started(&other, TurnOrigin::Agent, "");
        assert_eq!(is_attended(&lab.bridge, &thread_key(OTHER)).await, is_users, "{chain}");
    }
}

/// A cell that works when the user pauses everything is not to ask at once; after its rest it may.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_cell_that_worked_when_the_pause_began_asks_only_after_its_rest() {
    let lab = chat_lab(json!({})).await;
    let team = crate::commands::automation::create(&lab.ctx);
    let sent = crate::mcp_app::tests::Sent::default();
    let events = sent.clone();
    let emit: Emit = Arc::new(move |event, payload| events.lock().push((event.to_string(), payload)));
    let bridge = AppBridge::new(&lab.ctx, Some(&team), emit, Arc::new(|_| {}));
    bridge.window_ready();
    let tools = Arc::new(AppTools::new(bridge.clone()));
    let begin = || {
        let (tools, member) = (tools.clone(), Member(Arc::clone(&lab.ctx)));
        tokio::spawn(async move { tools.call(&member, "agents", start(), &plain_ctx("plain", false)).await })
    };
    team.statuses.set("plain", "working");
    pause(&lab, true);
    assert_eq!(begin().await.unwrap().unwrap_err().describe(), KEPT);
    assert!(last(&sent, "mcp:confirm").is_none());
    team.statuses.set("plain", "ready");
    team.statuses.set("plain", "working");
    let starting = begin();
    let question = nth_confirm(&sent, 0).await;
    assert_eq!(question["actionKey"], RESUME_ASK);
    bridge.dialogs.answer_confirm(question["id"].as_str().unwrap(), true);
    starting.await.unwrap().unwrap();
    assert!(!is_paused(&lab));
}

/// A cell that a routine or a workflow gave its prompt works for that run: the pause holds it and it asks nothing, until its turn
/// ends or the user writes to it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_cell_that_works_for_an_automation_is_not_the_users() {
    let lab = chat_lab(json!({ "agentToolsConfirm": false })).await;
    let team = crate::commands::automation::create(&lab.ctx);
    let sent = crate::mcp_app::tests::Sent::default();
    let events = sent.clone();
    let emit: Emit = Arc::new(move |event, payload| events.lock().push((event.to_string(), payload)));
    let bridge = AppBridge::new(&lab.ctx, Some(&team), emit, Arc::new(|_| {}));
    bridge.window_ready();
    let tools = Arc::new(AppTools::new(bridge.clone()));
    let call = |group: &'static str, args: Value| {
        let (tools, member) = (tools.clone(), Member(Arc::clone(&lab.ctx)));
        tokio::spawn(async move { tools.call(&member, group, args, &plain_ctx("plain", false)).await })
    };
    let note = || json!({ "action": "create", "name": "Shopping", "text": "milk" });
    pause(&lab, true);
    team.statuses.set("plain", "working");
    lab.ctx.pauses.works_alone("plain", "run", &team);
    assert!(!is_users(&bridge, "plain").await && !is_attended(&bridge, "plain").await);
    assert_eq!(call("agents", start()).await.unwrap().unwrap_err().describe(), PAUSED);
    assert_eq!(call("notes", note()).await.unwrap().unwrap_err().describe(), PAUSED);
    assert!(last(&sent, "mcp:confirm").is_none());

    lab.ctx.pauses.user_wrote("plain");
    assert!(is_attended(&bridge, "plain").await, "the user writes to it");
    lab.ctx.pauses.works_alone("plain", "run", &team);
    team.statuses.set("plain", "ready");
    assert!(is_attended(&bridge, "plain").await, "its turn is over");
    lab.ctx.pauses.works_alone("plain", "run", &team);
    assert!(is_attended(&bridge, "plain").await, "it was over before anybody looked");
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
