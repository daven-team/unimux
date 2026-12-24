//! `chat`: an agent shows pictures and files in its own Agent mode chat. `unimux_chat::media` finds each file and says whether
//! the user is asked first; what is shown is a copy that unimux keeps, so the agent may delete the file. All of a call or none.
//! It works while automation is paused too: the user chats on.
use std::sync::Arc;

use serde_json::{Value, json};
use unimux_chat::media::{
    Consent, FILES_PER_CALL, FoundFile, MediaError, MediaOwner, NewMedia, RefuseReason, find_file, shown_path,
};
use unimux_chat::{ChatMedia, ChatService, MediaOrigin, ThreadId};
use unimux_core::features::FeatureId;
use unimux_mcp::apptools::THREAD_ACTOR_PREFIX;
use unimux_mcp::{AppCall, ConfirmText, OpError};

use super::{AppBridge, not_implemented};
use crate::app_layer::is_run;
use crate::chat_wiring::chat_if_running;

pub const NOT_A_CHAT: &str =
    "This works only in an Agent mode chat of unimux. In a terminal, tell the user the path of the file instead.";
pub const PATHS: &str = "paths must name 1 to 10 files.";
/// Nobody would answer the question in a turn that a routine or a workflow started.
pub const NOBODY_THERE: &str = "The user has to allow this file, and nobody watches this run. Tell the user its path instead.";
/// The dialog closed by itself: no word of the user.
pub const NOBODY_ANSWERED: &str = "Nobody answered in time whether you may show this, which is not a decision of the user. Nothing was shown. Tell the user the path and offer to show the file when the user is back.";
pub const CHANGED: &str = "The file changed while the user was asked. Nothing was shown.";
const SEEN: &str = "The user sees it in the chat now. Do not repeat the path or the content.";

/// In `src/shared/handoverMessages.ts`, like the next one. `{target}`: the full paths.
pub const CONFIRM_OUTSIDE: &str = "pokazać w czacie coś spoza projektu: {target}";
pub const CONFIRM_SECRET: &str = "pokazać w czacie {target} (może zawierać hasła lub klucze)";

fn fail<T>(text: impl Into<String>) -> Result<T, OpError> {
    Err(OpError::message(text))
}

pub async fn run(bridge: Arc<AppBridge>, call: AppCall) -> Result<Value, OpError> {
    match call.action.as_str() {
        "show" => show(&bridge, &call).await,
        _ => Err(not_implemented()),
    }
}

fn paths(call: &AppCall) -> Vec<String> {
    let paths = call.args.get("paths").and_then(Value::as_array).into_iter().flatten();
    paths.filter_map(Value::as_str).map(str::trim).filter(|path| !path.is_empty()).map(str::to_string).collect()
}

/// What Activity calls the call: the names of its files.
pub fn named(call: &AppCall) -> String {
    let names = paths(call).into_iter().take(FILES_PER_CALL);
    names.map(|path| path.rsplit(['/', '\\']).next().unwrap_or_default().to_string()).collect::<Vec<_>>().join(", ")
}

/// Runs work that waits for the disk.
async fn on_disk<T: Send + 'static>(work: impl FnOnce() -> Result<T, OpError> + Send + 'static) -> Result<T, OpError> {
    tokio::task::spawn_blocking(work).await.unwrap_or_else(|_| fail("The files could not be read."))
}

fn why(path: &str, e: &MediaError) -> OpError {
    let reason = match e {
        MediaError::Refused(RefuseReason::NotFound) => {
            "not found; use a path relative to your folder, or an absolute one as the system writes it".to_string()
        }
        MediaError::Refused(RefuseReason::NotAFile) => "not a file".to_string(),
        MediaError::Refused(RefuseReason::Network) => "it is on another computer; copy it into your folder first".to_string(),
        MediaError::Refused(RefuseReason::Private) => "the data of unimux cannot be shown".to_string(),
        MediaError::Refused(RefuseReason::Unreadable) => "it cannot be read; another program may use it".to_string(),
        MediaError::Refused(RefuseReason::BadPath | RefuseReason::TooManyLinks) => "this is no path of a file".to_string(),
        MediaError::Refused(RefuseReason::Changed) => "it changed while it was read; try again".to_string(),
        e => e.to_string(),
    };
    OpError::message(format!("{path}: {reason}. Nothing was shown."))
}

/// The question about the files that need one, `None` when none does.
fn question(files: &[FoundFile]) -> Option<ConfirmText> {
    let asked: Vec<&FoundFile> = files.iter().filter(|file| file.consent != Consent::NotNeeded).collect();
    let key = match asked.iter().map(|file| file.consent).max()? {
        Consent::Secret => CONFIRM_SECRET,
        _ => CONFIRM_OUTSIDE,
    };
    Some(ConfirmText::new(key, asked.iter().map(|file| shown_path(file.file.path())).collect::<Vec<_>>().join(", ")))
}

/// Copies all files into the store, or none.
fn keep(chat: &ChatService, owner: &MediaOwner, files: Vec<FoundFile>) -> Result<Vec<ChatMedia>, OpError> {
    let mut kept: Vec<ChatMedia> = Vec::new();
    for FoundFile { file, name, .. } in files {
        let path = shown_path(file.path());
        match chat.media().add_file(owner, file, NewMedia::new(name, MediaOrigin::HandedOver)) {
            Ok(media) => kept.push(media),
            Err(e) => {
                forget(chat, owner, kept.iter());
                return Err(why(&path, &e));
            }
        }
    }
    Ok(kept)
}

fn forget<'a>(chat: &ChatService, owner: &MediaOwner, items: impl Iterator<Item = &'a ChatMedia>) {
    for media in items {
        let _ = chat.media().remove(owner, &media.id);
    }
}

async fn show(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let ctx = bridge.ctx()?;
    let thread = call.cell.strip_prefix(THREAD_ACTOR_PREFIX).map(|id| ThreadId(id.to_string()));
    let chat = chat_if_running(&ctx).filter(|_| ctx.features.on(FeatureId::AgentMode));
    let (Some(thread), Some(chat)) = (thread, chat) else { return fail(NOT_A_CHAT) };
    let Some(about) = chat.thread(&thread) else { return fail(NOT_A_CHAT) };
    let paths = paths(call);
    if !(1..=FILES_PER_CALL).contains(&paths.len()) {
        return fail(PATHS);
    }
    let caption = call.args.get("caption").and_then(Value::as_str).map(one_line).filter(|text| !text.is_empty());

    let files = on_disk({
        let (chat, thread) = (chat.clone(), thread.clone());
        move || {
            let Some(place) = chat.show_place(&thread) else { return fail(NOT_A_CHAT) };
            paths.iter().map(|path| find_file(path, &place).map_err(|e| why(path, &e))).collect::<Result<Vec<_>, _>>()
        }
    })
    .await?;
    let asks = question(&files);
    let was_asked = asks.is_some();
    if let Some(text) = asks {
        if is_run(&about) && !chat.is_user_turn(&thread).await {
            return fail(NOBODY_THERE);
        }
        // The files stay open meanwhile.
        match bridge.user_says(call, text).await {
            Some(true) => {}
            Some(false) => return Ok(json!({ "denied": true })),
            None => return fail(NOBODY_ANSWERED),
        }
    }
    let owner = MediaOwner::from(&thread);
    let kept = on_disk({
        let (chat, owner) = (chat.clone(), owner.clone());
        move || {
            if was_asked && !files.iter().all(|file| file.file.is_unchanged()) {
                return fail(CHANGED);
            }
            keep(&chat, &owner, files)
        }
    })
    .await?;
    let shown = chat.show_media(&thread, kept.clone(), caption).await;
    // What the turn showed already keeps its first copy.
    let is_shown = |media: &ChatMedia| shown.as_ref().is_ok_and(|shown| shown.iter().any(|other| other.id == media.id));
    let left: Vec<ChatMedia> = kept.into_iter().filter(|media| !is_shown(media)).collect();
    if !left.is_empty() {
        on_disk(move || {
            forget(&chat, &owner, left.iter());
            Ok(())
        })
        .await?;
    }
    let shown = shown.map_err(|e| OpError::message(format!("Nothing was shown: {}.", e.message)))?;
    let rows: Vec<Value> = shown.iter().map(|media| json!({ "id": media.id, "name": media.name })).collect();
    Ok(json!({ "shown": rows, "note": SEEN }))
}

/// A caption is one line.
fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
#[path = "chat_tests.rs"]
mod tests;
