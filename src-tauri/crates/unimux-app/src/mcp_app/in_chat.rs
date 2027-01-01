//! A question about what the agent of an Agent mode thread wants unimux to do: a card in its chat, above what the user writes.
//! It waits as long as a permission of the agent, goes when the turn ends, and the user's words of a refusal reach the agent.
//! Passwords and host keys never come this way: they stay a dialog of the main window ([`super::confirm`]).

use serde_json::{Value, json};
use unimux_chat::{AppAnswer, AppAsk, AppAskFile, AppAskLine, ThreadId};
use unimux_mcp::ConfirmText;
use unimux_mcp::approval::thread_key;
use unimux_mcp::apptools::{AskedFile, Said, name_of};

use super::AppBridge;
use super::caller::caller_of;
use super::ssh::key_name;
use crate::chat_wiring::chat_if_running;

/// Asks everything in `texts` in one card. Without a live session nobody waits for the answer, so nothing happens.
pub(super) async fn ask(bridge: &AppBridge, thread: &str, mut texts: Vec<ConfirmText>) -> Said {
    let chat = bridge.ctx().ok().and_then(|ctx| chat_if_running(&ctx));
    if let Some(first) = texts.first_mut() {
        name_items(bridge, first).await;
    }
    let (Some(chat), Some(ask)) = (chat, card_of(texts)) else { return Said::Nothing };
    match chat.ask_app(&ThreadId(thread.to_string()), ask).await {
        Ok(AppAnswer::Allowed) => Said::Yes,
        Ok(AppAnswer::AllowedForTurn) => Said::YesForTurn,
        Ok(AppAnswer::Denied { note: Some(note) }) => Said::Refused(note),
        Ok(AppAnswer::Denied { note: None }) => Said::No,
        Ok(AppAnswer::Expired | AppAnswer::Closed) | Err(_) => Said::Nothing,
    }
}

/// Puts names in place of the IDs a person cannot read, and takes out the one the question itself names.
async fn name_items(bridge: &AppBridge, text: &mut ConfirmText) {
    let Some(input) = text.input.as_object_mut() else { return };
    if let Some(about) = text.about {
        input.remove(about);
    }
    let state = bridge.state();
    for (key, value) in input.iter_mut() {
        let Some(id) = value.as_str().filter(|id| !id.is_empty()) else { continue };
        let name = match key.as_str() {
            "keyId" => key_name(bridge, id).await,
            "threadId" => caller_of(bridge, &thread_key(id)).await.map(|caller| caller.name),
            "cellId" => caller_of(bridge, id).await.map(|caller| caller.name),
            _ => name_of(&state, key, id),
        };
        if let Some(name) = name {
            *value = json!(name);
        }
    }
}

fn line_of(key: &str, params: Vec<(&'static str, String)>) -> AppAskLine {
    AppAskLine { key: key.into(), params: params.into_iter().map(|(name, value)| (name.to_string(), value)).collect() }
}

/// Everything the dialog would show; `None` without a question. The first question is the title, so also what is left of the
/// card says what it was about.
fn card_of(mut texts: Vec<ConfirmText>) -> Option<AppAsk> {
    let buttons = texts.first()?.buttons;
    // Several questions in one card have no yes for longer.
    let turn_key = texts.first()?.turn_key.filter(|_| texts.len() == 1);
    let diff = texts.iter_mut().find_map(|text| text.diff.take());
    let prompt = texts.iter_mut().find_map(|text| text.prompt.take());
    let input: Value = texts.first_mut()?.input.take();
    let picture = texts.iter_mut().find_map(|text| text.picture.take());
    let is_typed = texts.iter().any(|text| text.is_typed);
    let may_be_secret = texts.iter().any(|text| text.may_be_secret);
    let is_from_screen = texts.iter().any(|text| text.is_from_screen);
    let notes = texts.iter_mut().flat_map(|text| std::mem::take(&mut text.notes));
    let notes = notes.map(|(key, params)| line_of(key, params)).collect();
    let files = texts.iter_mut().flat_map(|text| std::mem::take(&mut text.files));
    let files =
        files.map(|AskedFile { path, text, bytes, truncated, binary }| AppAskFile { path, text, bytes, truncated, binary });
    let files = files.collect();
    let agents = texts.iter_mut().flat_map(|text| std::mem::take(&mut text.agents)).collect();
    let mut lines = texts.into_iter().map(|ConfirmText { action_key, target, mut params, .. }| {
        params.push(("target", target));
        line_of(action_key, params)
    });
    let title = lines.next()?;
    Some(AppAsk {
        title_key: title.key,
        params: title.params,
        lines: lines.collect(),
        notes,
        files,
        agents,
        cancel_first: true,
        allow_key: buttons.map(|(yes, _)| yes.into()),
        deny_key: buttons.map(|(_, no)| no.into()),
        turn_key: turn_key.map(Into::into),
        diff,
        prompt,
        input: input.is_object().then_some(input),
        picture,
        is_typed,
        may_be_secret,
        is_from_screen,
        masked: None,
    })
}

#[cfg(test)]
#[path = "in_chat_tests.rs"]
pub(crate) mod tests;
