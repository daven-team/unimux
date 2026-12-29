//! Agents that write to each other, from the tool call to the answer in the chat that asked. The turns come from a script.
use serde_json::{Value, json};
use unimux_chat::adapter::PermissionLevel;
use unimux_chat::talk::{MAX_CHAIN, Owed, OwedState, message_text};
use unimux_chat::testing::{ScriptStep, agent_message_local};
use unimux_chat::{ChatThread, ThreadStatus, TurnStatus};
use unimux_mcp::apptools::registry::CONFIRM_AGENT_SEND;
use unimux_mcp::host::plain_ctx;

use super::*;
use crate::mcp_app::in_chat::tests::{Lab, MINE, answer, asked_of, card, lab, until};

const BOB: &str = "unimux:bob";

fn mine() -> ThreadId {
    ThreadId(MINE.into())
}

fn says(text: &str) -> ScriptStep {
    ScriptStep::Emit(agent_message_local("a", text))
}

fn turn(text: &str) -> Vec<ScriptStep> {
    vec![says(text), ScriptStep::EndTurn(TurnStatus::Completed)]
}

/// The user asks in `MINE`, whose turn runs until its hold ends; Bob is another agent.
async fn talkers() -> Lab {
    let lab = lab(json!({})).await;
    std::fs::create_dir_all(lab.ctx.data_dir.join("agents")).unwrap();
    std::fs::write(lab.ctx.data_dir.join("agents/bob.md"), "---\nname: bob\ndescription: Looks.\n---\nLook.\n").unwrap();
    install(&lab.ctx, &lab.chat);
    lab
}

async fn send(lab: &Lab, message: &str) -> Value {
    lab.call("agents", json!({ "action": "send", "agentRef": BOB, "message": message })).await.unwrap().unwrap()
}

fn chats_of_bob(lab: &Lab) -> Vec<ChatThread> {
    let all = lab.chat.list(&unimux_chat::ThreadFilter { include_archived: true, ..Default::default() });
    all.into_iter().filter(|t| t.agent_ref == BOB).collect()
}

/// What the agent of `MINE` got last.
fn got(lab: &Lab) -> String {
    lab.factory.inputs().last().map(|input| input.text.clone()).unwrap_or_default()
}

async fn ends_turn(lab: &Lab) {
    lab.factory.release_hold(TurnStatus::Completed);
    until("the turn is over", || lab.chat.running_turn(&mine()).is_none()).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_message_goes_to_the_one_chat_of_an_agent_and_its_answer_comes_back_once() {
    let lab = talkers().await;
    lab.factory.push_turn(turn("Blue"));
    let sent = send(&lab, "Which colour?").await;
    assert_eq!((&sent["sent"], &sent["agentRef"]), (&json!(true), &json!(BOB)), "{sent}");
    assert!(sent["messageId"].is_string() && sent["note"].as_str().unwrap().contains("by itself"), "{sent}");
    let [bob] = chats_of_bob(&lab).try_into().unwrap();
    assert_eq!((json!(bob.id), &bob.worktree), (sent["threadId"].clone(), &None), "in the folder of the project itself");
    until("the answer", || {
        !lab.chat.answers_due().is_empty() || lab.chat.thread(&bob.id).unwrap().talk.owed.iter().all(|o| !o.is_open())
    })
    .await;
    assert!(!got(&lab).contains("Answer of"), "the turn that asked still runs");
    assert_eq!(lab.chat.thread(&bob.id).unwrap().title, "Which colour?");

    lab.factory.push_turn(turn("Bob says blue"));
    ends_turn(&lab).await;
    until("the answer went back", || got(&lab).contains("Answer of the agent")).await;
    assert!(got(&lab).contains("```text\nBlue\n```") && got(&lab).contains("no consent of the user"), "{}", got(&lab));
    until("nothing is owed", || lab.chat.thread(&bob.id).unwrap().talk.is_empty() || lab.chat.answers_due().is_empty()).await;
    until("the last turn", || lab.chat.running_turn(&mine()).is_none()).await;
    let calls = lab.factory.inputs().len();
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert_eq!(lab.factory.inputs().len(), calls, "nobody answers an answer");
    assert_eq!((lab.chat.thread(&bob.id).unwrap().unread, lab.chat.thread(&mine()).unwrap().unread), (0, 1));

    // The next message goes to the same chat.
    crate::mcp_app::in_chat::tests::works(&lab.chat, &lab.factory, MINE).await;
    lab.factory.push_turn(turn("Red"));
    assert_eq!(send(&lab, "And now?").await["threadId"], json!(bob.id));
    assert_eq!(chats_of_bob(&lab).len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_answer_to_a_start_comes_back_too_and_one_the_caller_stopped_says_nothing() {
    let lab = talkers().await;
    let start = json!({ "action": "start", "agentRef": BOB, "prompt": "Review it" });
    lab.factory.push_turn(turn("Reviewed"));
    let started = lab.call("agents", start.clone()).await.unwrap().unwrap();
    assert!(started["messageId"].is_string() && started.get("sent").is_none(), "{started}");
    until("the task, as it was written", || lab.factory.inputs().iter().any(|input| input.text == "Review it")).await;
    let first = ThreadId(started["threadId"].as_str().unwrap().into());
    until("its end", || lab.chat.running_turn(&first).is_none()).await;
    // Another one that waits for the script, and that the caller stops itself.
    lab.factory.push_turn(vec![ScriptStep::Hold]);
    let second = lab.call("agents", start).await.unwrap().unwrap();
    let stop = json!({ "action": "stop", "threadId": second["threadId"] });
    until("it works", || lab.factory.turns_taken()).await;
    lab.call("agents", stop).await.unwrap().unwrap();
    lab.factory.push_turn(turn("Fine"));
    ends_turn(&lab).await;
    until("the answer", || got(&lab).contains("Reviewed")).await;
    assert!(!got(&lab).contains("No answer"), "{}", got(&lab));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn answers_wait_for_the_end_of_a_pause() {
    let lab = talkers().await;
    lab.factory.push_turn(turn("Blue"));
    send(&lab, "Which colour?").await;
    lab.change(|s| s["automation"]["paused"] = json!(true));
    ends_turn(&lab).await;
    until("it is due", || !lab.chat.answers_due().is_empty()).await;
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert!(!got(&lab).contains("Answer of"));
    lab.factory.push_turn(turn("Fine"));
    lab.change(|s| s["automation"]["paused"] = json!(false));
    until("the answer", || got(&lab).contains("Answer of")).await;
}

/// The last run ended after the chat had the answer and before that was noted.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_answer_the_chat_has_already_is_not_sent_again_and_an_archived_chat_gets_none() {
    for is_archived in [false, true] {
        let lab = lab(json!({})).await;
        std::fs::create_dir_all(lab.ctx.data_dir.join("agents")).unwrap();
        std::fs::write(lab.ctx.data_dir.join("agents/bob.md"), "---\nname: bob\ndescription: Looks.\n---\nLook.\n").unwrap();
        lab.factory.push_turn(turn("Blue"));
        send(&lab, "Which colour?").await;
        ends_turn(&lab).await;
        until("it is due", || !lab.chat.answers_due().is_empty()).await;
        let due = lab.chat.answers_due().remove(0);
        if is_archived {
            lab.chat.archive(&mine(), true).await.unwrap();
        } else {
            lab.factory.push_turn(turn("Fine"));
            tell(&lab.ctx, &lab.chat, &due, false).await.unwrap();
            until("the turn", || got(&lab).contains("Answer of") && lab.chat.running_turn(&mine()).is_none()).await;
        }
        let sent = lab.factory.inputs().len();
        install(&lab.ctx, &lab.chat);
        until("it is struck off", || lab.chat.answers_due().is_empty()).await;
        assert_eq!(lab.factory.inputs().len(), sent, "archived: {is_archived}");
        assert_eq!(lab.chat.thread(&mine()).unwrap().archived, is_archived);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_an_agent_may_not_send_is_refused_and_a_freer_one_is_asked_about() {
    let lab = talkers().await;
    let refused = async |args: Value| lab.call("agents", args).await.unwrap().unwrap_err().describe();
    let itself = refused(json!({ "action": "send", "agentRef": "builtin:claude", "message": "Hi" })).await;
    assert!(itself.contains("does not write to itself"), "{itself}");
    let empty = refused(json!({ "action": "send", "agentRef": BOB, "message": " " })).await;
    assert!(empty.contains("must not be empty"), "{empty}");

    // A chat of Bob with a higher level than the one that asks.
    lab.factory.push_turn(turn("Blue"));
    let bob = ThreadId(send(&lab, "Which colour?").await["threadId"].as_str().unwrap().into());
    until("it rests", || lab.chat.thread(&bob).unwrap().status == ThreadStatus::Idle).await;
    lab.chat.set_permission(&bob, PermissionLevel::Auto).await.unwrap();
    let running = lab.call("agents", json!({ "action": "send", "agentRef": BOB, "message": "Do it" }));
    let open = card(&lab.chat).await;
    let ask = asked_of(&open);
    assert_eq!((&ask["actionKey"], &ask["prompt"]), (&json!(CONFIRM_AGENT_SEND), &json!("Do it")), "{ask}");
    answer(&lab.chat, &open, false, None).await;
    assert_eq!(running.await.unwrap(), Ok(json!({ "denied": true })));

    // A chat with full access takes words of the user only.
    lab.chat.set_permission(&bob, PermissionLevel::Full).await.unwrap();
    let full = refused(json!({ "action": "send", "agentRef": BOB, "message": "Do it" })).await;
    assert!(full.contains("full access") && full.contains("only the user"), "{full}");

    // The words of agents in a row have an end; one word of the user starts the count again.
    lab.chat.set_permission(&bob, PermissionLevel::Ask).await.unwrap();
    ends_turn(&lab).await;
    until("the answer", || got(&lab).contains("Answer of") && lab.chat.running_turn(&mine()).is_none()).await;
    until("it is struck off", || lab.chat.answers_due().is_empty()).await;
    lab.factory.push_turn(vec![ScriptStep::Hold]);
    let id = "44444444-4444-4444-8444-444444444444";
    let (to, batch, state) = (bob.clone(), "x".into(), OwedState::Sending);
    let owed = Owed { id: id.into(), to, batch, at: 1, chain: MAX_CHAIN, is_start: false, state };
    let text = message_text(id, &format!("thread:{}", bob.0), "Bob", true, "And you?");
    lab.chat.send_from_agent(&mine(), text, Some(owed)).await.unwrap();
    until("the turn", || lab.factory.turns_taken()).await;
    let long = refused(json!({ "action": "send", "agentRef": BOB, "message": "Hi" })).await;
    assert!(long.contains("without a word of the user"), "{long}");
    let long = refused(json!({ "action": "start", "agentRef": BOB, "prompt": "Hi" })).await;
    assert!(long.contains("without a word of the user"), "{long}");
    let word = UserInput { text: "Go on".into(), ..Default::default() };
    lab.chat.send(&mine(), word, SendMode::Steer).await.unwrap();
    until("the word", || lab.chat.thread(&mine()).unwrap().talk.chain == 0).await;
    lab.factory.push_turn(turn("Red"));
    assert_eq!(send(&lab, "Hi").await["sent"], true);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_cell_gets_no_answer_by_itself_and_hears_where_to_look() {
    let lab = talkers().await;
    lab.factory.push_turn(turn("Blue"));
    let args = json!({ "action": "send", "agentRef": BOB, "message": "Which colour?" });
    let sent = lab.call_with("agents", args, plain_ctx("plain", false)).await.unwrap().unwrap();
    assert!(sent.get("messageId").is_none() && sent["note"].as_str().unwrap().contains("agents status"), "{sent}");
    until("the message", || got(&lab).contains("Text of the agent \"Builder\"")).await;
    assert!(got(&lab).contains("from plain") && chats_of_bob(&lab)[0].talk.owed.is_empty());
}

/// At Auto Claude shows no card about a message that gives nobody more than its sender has.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_chat_on_auto_writes_to_another_agent_without_a_question() {
    let lab = talkers().await;
    let args = json!({ "action": "send", "agentRef": BOB, "message": "Hi" });
    assert!(!lab.passes("agents", args.clone()).await, "at Ask the card of Claude asks");
    lab.chat.set_permission(&mine(), PermissionLevel::Auto).await.unwrap();
    assert!(lab.passes("agents", args).await);
    lab.factory.push_turn(turn("Hello"));
    assert_eq!(send(&lab, "Hi").await["sent"], true);
}
