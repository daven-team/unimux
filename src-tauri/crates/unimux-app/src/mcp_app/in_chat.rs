//! A question about what the agent of an Agent mode thread wants unimux to do: a card in its chat, above what the user writes.
//! It waits as long as a permission of the agent, goes when the turn ends, and the user's words of a refusal reach the agent.
//! Passwords and host keys never come this way: they stay a dialog of the main window ([`super::confirm`]).

use std::collections::BTreeMap;

use unimux_chat::{AppAnswer, AppAsk, AppAskLine, ThreadId};
use unimux_mcp::ConfirmText;
use unimux_mcp::apptools::Said;

use super::AppBridge;
use crate::chat_wiring::chat_if_running;

/// The title of a card with several questions about one act (`src/shared/messages.ts`).
const ASKS: &str = "Agent prosi o zgodę";

/// Asks everything in `texts` in one card. Without a live session nobody waits for the answer, so nothing happens.
pub(super) async fn ask(bridge: &AppBridge, thread: &str, texts: Vec<ConfirmText>) -> Said {
    let chat = bridge.ctx().ok().and_then(|ctx| chat_if_running(&ctx));
    let (Some(chat), Some(ask)) = (chat, card_of(texts)) else { return Said::Nothing };
    match chat.ask_app(&ThreadId(thread.to_string()), ask).await {
        Ok(AppAnswer::Allowed) => Said::Yes,
        Ok(AppAnswer::Denied { note: Some(note) }) => Said::Refused(note),
        Ok(AppAnswer::Denied { note: None }) => Said::No,
        Ok(AppAnswer::Expired | AppAnswer::Closed) | Err(_) => Said::Nothing,
    }
}

/// Everything the dialog would show; `None` without a question.
fn card_of(mut texts: Vec<ConfirmText>) -> Option<AppAsk> {
    let diff = texts.iter_mut().find_map(|text| text.diff.take());
    let prompt = texts.iter_mut().find_map(|text| text.prompt.take());
    let input = texts.first_mut()?.input.take();
    let mut lines: Vec<AppAskLine> = texts
        .into_iter()
        .map(|ConfirmText { action_key, target, params, .. }| {
            let mut params: BTreeMap<String, String> =
                params.into_iter().map(|(name, value)| (name.to_string(), value)).collect();
            params.insert("target".into(), target);
            AppAskLine { key: action_key.into(), params }
        })
        .collect();
    let title = if lines.len() == 1 { lines.remove(0) } else { AppAskLine { key: ASKS.into(), params: BTreeMap::new() } };
    Some(AppAsk {
        title_key: title.key,
        params: title.params,
        lines,
        cancel_first: true,
        diff,
        prompt,
        input: input.is_object().then_some(input),
    })
}

#[cfg(test)]
#[path = "in_chat_tests.rs"]
pub(crate) mod tests;
