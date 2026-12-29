//! Carries the answers of agents to the chats that asked for them ([`unimux_chat::talk`]). One task does it, so nothing goes out
//! twice: what is due goes to its chat in one message, and only then it is struck off. While automation is paused, or a chat
//! cannot take it now, it waits, also until a later run of unimux.
use std::collections::HashMap;
use std::sync::{Arc, Weak};
use std::time::Duration;

use tokio::time::Instant;
use unimux_chat::notices::STOPPED;
use unimux_chat::talk::{Answer, answers_line, answers_text};
use unimux_chat::{AnswersDue, ChatErrorCode, ChatService, SendMode, ThreadId, TurnOrigin, UserInput};
use unimux_core::features::FeatureId;
use unimux_mcp::service::model;

use crate::catalog_wiring::name_of_agent;
use crate::context::AppContext;

/// When a chat that could not take an answer is asked again.
const TELL_AGAIN: Duration = Duration::from_secs(60);

pub fn install(ctx: &Arc<AppContext>, chat: &Arc<ChatService>) {
    tokio::spawn(carry(Arc::downgrade(ctx), Arc::downgrade(chat)));
}

async fn carry(ctx: Weak<AppContext>, chat: Weak<ChatService>) {
    let Some((changed, mut state)) = chat.upgrade().map(|c| c.answers_changed()).zip(ctx.upgrade().map(|c| c.state.watch()))
    else {
        return;
    };
    /// When the answers to a turn are tried again.
    type Later = HashMap<(ThreadId, String), Instant>;
    let mut later = Later::new();
    loop {
        let is_paused = {
            let (Some(ctx), Some(chat)) = (ctx.upgrade(), chat.upgrade()) else { return };
            if ctx.lifecycle.is_quitting() {
                return;
            }
            state.borrow_and_update();
            let is_paused = model::paused(&ctx.state.get());
            if !is_paused {
                let all = chat.answers_due();
                later.retain(|(to, batch), _| all.iter().any(|due| due.to == *to && due.batch == *batch));
                for due in all {
                    let key = (due.to.clone(), due.batch.clone());
                    let again = later.get(&key).copied();
                    if again.is_some_and(|at| at > Instant::now()) {
                        continue;
                    }
                    match tell(&ctx, &chat, &due, again.is_some()).await {
                        Ok(()) => {
                            chat.answers_told(&due).await;
                            later.remove(&key);
                        }
                        Err(why) => {
                            if again.is_none() {
                                ctx.crash.warn(&format!("talk: a chat did not take the answers it asked for yet: {why}"));
                            }
                            later.insert(key, Instant::now() + TELL_AGAIN);
                        }
                    }
                }
            }
            is_paused
        };
        let next = later.values().min().copied();
        tokio::select! {
            () = changed.notified() => {}
            is_there = state.changed(), if is_paused => {
                if is_there.is_err() {
                    return;
                }
            }
            () = tokio::time::sleep_until(next.unwrap_or_else(Instant::now)), if next.is_some() && !is_paused => {}
        }
    }
}

/// `Ok` once the chat has the answers, or nobody is there for them; an error when it has to be tried again.
async fn tell(ctx: &Arc<AppContext>, chat: &ChatService, due: &AnswersDue, again: bool) -> Result<(), String> {
    if !ctx.features.on(FeatureId::AgentMode) {
        return Err("Agent mode is off".into());
    }
    if chat.thread(&due.to).is_none_or(|thread| thread.archived) {
        return Ok(());
    }
    let named = |(thread, id, how): &(unimux_chat::ChatThread, String, _)| Answer {
        id: id.clone(),
        from: thread.id.clone(),
        name: name_of_agent(ctx, &thread.agent_ref),
        how: Clone::clone(how),
    };
    let answers: Vec<Answer> = due.answers.iter().map(named).collect();
    // The last run ended between the message and the note about it.
    if chat.has_message(&due.to, &answers_line(&answers)) {
        return Ok(());
    }
    let input = UserInput { text: answers_text(&answers), attachments: Vec::new() };
    let sent = match again {
        false => chat.send_as(&due.to, input, SendMode::Queue, TurnOrigin::Agent).await,
        true => chat.send_again_as(&due.to, input, SendMode::Queue, TurnOrigin::Agent).await,
    };
    match sent {
        // The user stopped the chat, and what it got then goes with it.
        Err(error) if error.key.as_deref() != Some(STOPPED) && error.code != ChatErrorCode::UnknownThread => Err(error.message),
        _ => Ok(()),
    }
}

#[cfg(test)]
#[path = "talk_tests.rs"]
mod tests;
