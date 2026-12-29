//! `agents send`: a message to the chat of another agent. Limits, questions and the pause are those of a start
//! ([`super::order_work`]); here is which chat gets it, how it goes out and whose answer comes back.
use std::sync::Arc;

use serde_json::{Value, json};
use unimux_chat::talk::{MAX_CHAIN, Owed, OwedState, message_text};
use unimux_chat::{ChatError, ChatService, ChatThread, ThreadId};
use unimux_core::time::now_ms;
use unimux_mcp::service::model::uid;
use unimux_mcp::{AppCall, OpError};

use super::super::AppBridge;
use super::super::caller::{Caller, CallerKind, threads};
use super::{chat_answer, thread_view};
use crate::catalog_wiring::name_of_agent;
use crate::chat_wiring::ensure_chat;

pub(super) const NO_MESSAGE: &str = "message must not be empty.";
pub(super) const FULL_CHAT: &str =
    "The chat of this agent has full access, so only the user writes there. start gives the agent a chat of its own for you.";
const ITSELF: &str = "This is you: an agent does not write to itself. To work beside this chat, use start.";
/// What the caller hears about the answer.
const COMES_BACK: &str = "The answer comes to this chat by itself, as your next message. End your turn when you have nothing else to do; do not wait, ask for the status or send it again.";
const LOOK_THERE: &str = "No answer comes to you by itself. When you need it, ask with agents status and the threadId, then read it with threads read.";

/// Refuses what goes out after [`MAX_CHAIN`] messages of agents in a row.
pub(super) fn check_chain(bridge: &AppBridge, caller: &Caller) -> Result<(), OpError> {
    match thread_of_caller(bridge, caller).map_or(0, |(_, thread)| thread.talk.chain) {
        0..MAX_CHAIN => Ok(()),
        _ => Err(OpError::message(format!(
            "{MAX_CHAIN} messages of agents followed one another without a word of the user, so nothing was sent. End your turn and tell the user where things stand; it can go on when they write."
        ))),
    }
}

/// The chat behind the caller, read in this process: what it owes and the turn it is in.
fn thread_of_caller(bridge: &AppBridge, caller: &Caller) -> Option<(Arc<ChatService>, ChatThread)> {
    if caller.kind != CallerKind::Thread {
        return None;
    }
    let chat = crate::chat_wiring::chat_if_running(&*bridge.ctx().ok()?)?;
    let thread = chat.thread(&ThreadId(caller.id.clone()))?;
    Some((chat, thread))
}

/// The chat of `agent` that a message goes to: the newest open one of the project, unless a routine, a workflow or a group
/// made it. `None`: the agent gets a new one.
pub(super) async fn receiver(
    bridge: &AppBridge,
    caller: &Caller,
    agent: &str,
    project: &str,
) -> Result<Option<ChatThread>, OpError> {
    if caller.agent_ref.as_deref() == Some(agent) {
        return Err(OpError::message(ITSELF));
    }
    let is_open = |t: &ChatThread| !t.archived && t.automation.is_none() && t.channel_id.is_none();
    let is_it = |t: &ChatThread| t.agent_ref == agent && is_open(t) && t.id.0 != caller.id;
    Ok(threads(bridge, Some(project)).await.into_iter().find(is_it))
}

/// The answer to what the caller asks now goes back to it. Not to a cell, nor to the chat of a routine, a workflow or a group:
/// those have a course of their own.
pub(super) fn owed_to(bridge: &AppBridge, caller: &Caller, is_start: bool) -> Option<Owed> {
    let (chat, thread) = thread_of_caller(bridge, caller).filter(|(_, t)| t.automation.is_none() && t.channel_id.is_none())?;
    let id = uid();
    Some(Owed {
        // What is asked in one turn is answered in one.
        batch: chat.running_turn(&thread.id).map_or_else(|| id.clone(), |turn| turn.0),
        id,
        at: now_ms(),
        chain: thread.talk.chain + 1,
        to: thread.id,
        is_start,
        state: OwedState::Sending,
    })
}

/// `view` of the thread with what the caller has to know about the answer. That a message was sent stands first: a chat keeps
/// the start of an answer, and the window finds the thread there (`src/shared/agentTalk.ts`).
pub(super) fn with_answer(view: Value, id: Option<&str>, is_message: bool) -> Value {
    let mut answer = if is_message { json!({ "sent": true }) } else { json!({}) };
    if let (Some(answer), Value::Object(view)) = (answer.as_object_mut(), view) {
        answer.extend(view);
    }
    if let Some(id) = id {
        answer["messageId"] = json!(id);
    }
    answer["note"] = json!(if id.is_some() { COMES_BACK } else { LOOK_THERE });
    answer
}

/// The message as the other agent reads it.
pub(super) fn text_for(bridge: &AppBridge, caller: &Caller, cell: &str, text: &str, owed: Option<&Owed>) -> String {
    let id = owed.map_or_else(uid, |owed| owed.id.clone());
    let name = match (&caller.agent_ref, bridge.ctx()) {
        (Some(agent), Ok(ctx)) if caller.kind == CallerKind::Thread => name_of_agent(&ctx, agent),
        _ => caller.name.clone(),
    };
    message_text(&id, cell, &name, owed.is_some(), text)
}

/// Sends the message into the chat that stands already.
pub(super) async fn send_now(
    bridge: &AppBridge,
    caller: &Caller,
    call: &AppCall,
    to: &ChatThread,
    text: &str,
) -> Result<Value, OpError> {
    let chat = ensure_chat(&bridge.ctx()?);
    let owed = owed_to(bridge, caller, false);
    let id = owed.as_ref().map(|owed| owed.id.clone());
    let text = text_for(bridge, caller, &call.cell, text, owed.as_ref());
    chat.send_from_agent(&to.id, text, owed).await.map_err(refused)?;
    bridge.spawns.record(&to.project_id, now_ms());
    let thread = chat.thread(&to.id).unwrap_or_else(|| to.clone());
    Ok(with_answer(thread_view(&thread), id.as_deref(), true))
}

/// A refusal of the chat in the words that a start has for it.
fn refused(error: ChatError) -> OpError {
    let answer = json!({ "ok": false, "code": error.code, "message": error.message });
    chat_answer(answer).err().unwrap_or_else(|| OpError::message("Agent mode could not do this."))
}
