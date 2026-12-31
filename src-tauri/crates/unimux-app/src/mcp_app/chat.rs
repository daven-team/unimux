//! `chat`: an agent shows pictures and files in its own Agent mode chat, or leaves questions to the user open there
//! (`ask`). `unimux_chat::media` finds each file and says whether the user is asked first; what is shown is a copy that unimux
//! keeps, so the agent may delete the file. All of a call or none.
//! It works while automation is paused too: the user chats on.
use std::collections::BTreeMap;
use std::sync::Arc;

use serde_json::{Value, json};
use unimux_chat::media::{
    Consent, FILES_PER_CALL, FoundFile, MediaError, MediaOwner, NewMedia, RefuseReason, find_file, shown_path,
};
use unimux_chat::{ApprovalQuestion, AutomationOrigin, ChatMedia, ChatService, ChatThread, MediaOrigin, ThreadId};
use unimux_core::features::FeatureId;
use unimux_mcp::apptools::{Said, THREAD_ACTOR_PREFIX};
use unimux_mcp::{AppCall, ConfirmText, OpError};

use super::{AppBridge, not_implemented};
use crate::app_layer::is_run;
use crate::chat_wiring::chat_if_running;

pub const NOT_A_CHAT: &str =
    "This works only in an Agent mode chat of unimux. In a terminal, tell the user the path of the file instead.";
pub const PATHS: &str = "paths must name 1 to 10 files.";
/// Nobody would answer the question in a turn that a routine or a workflow started.
pub const NOBODY_THERE: &str = "The user has to allow this file, and nobody watches this run. Tell the user its path instead.";
/// The dialog closed by itself: this goes beside the reason that all such questions have.
pub const SHOW_LATER: &str = "Tell the user the path and offer to show the file when the user is back.";
pub const CHANGED: &str = "The file changed while the user was asked. Nothing was shown.";
/// What an agent hears after `ask`.
pub const ASKED: &str = "The question is open in the chat and nothing waits for it. End your turn now: the answer comes as the next message of the user.";
pub const QUESTIONS: &str = "questions must be 1 to 4 of {text, header?, options?, multiSelect?}: text up to 2000 characters, header up to 40, options up to 6 of {label, description?} with different labels of up to 200 characters and descriptions of up to 300. choices, a list of plain labels, may stand in place of options, never beside them.";
/// Claude waits for the answer to its own tool, which is better than none.
pub const OWN_TOOL: &str =
    "Use your own tool AskUserQuestion: a question nobody answers in time stays open in the chat by itself.";
pub const NOT_NOW: &str =
    "Nobody watches this run, so nobody would answer. Decide what is easy to undo yourself and say what you assumed.";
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
        "ask" => ask(&bridge, &call).await,
        _ => Err(not_implemented()),
    }
}

fn paths(call: &AppCall) -> Vec<String> {
    let paths = call.args.get("paths").and_then(Value::as_array).into_iter().flatten();
    paths.filter_map(Value::as_str).map(str::trim).filter(|path| !path.is_empty()).map(str::to_string).collect()
}

/// What Activity calls the call: the names of its files, or its first question.
pub fn named(call: &AppCall) -> String {
    if call.action == "ask" {
        return questions(call).and_then(|asked| asked.into_iter().next()).map(|q| one_line(&q.text)).unwrap_or_default();
    }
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

/// The chat of the agent that calls.
fn chat_of(bridge: &AppBridge, call: &AppCall) -> Result<(Arc<ChatService>, ChatThread), OpError> {
    let ctx = bridge.ctx()?;
    let thread = call.cell.strip_prefix(THREAD_ACTOR_PREFIX).map(|id| ThreadId(id.to_string()));
    let chat = chat_if_running(&ctx).filter(|_| ctx.features.on(FeatureId::AgentMode));
    let (Some(thread), Some(chat)) = (thread, chat) else { return fail(NOT_A_CHAT) };
    let Some(about) = chat.thread(&thread) else { return fail(NOT_A_CHAT) };
    Ok((chat, about))
}

/// The questions of an `ask`; nothing when one of them is not as the tool describes it.
fn questions(call: &AppCall) -> Option<Vec<ApprovalQuestion>> {
    let asked = call.args.get("questions")?.as_array().filter(|asked| (1..=4).contains(&asked.len()))?;
    let read = |(n, question): (usize, &Value)| {
        let fields = question.as_object()?;
        if fields.keys().any(|key| !["text", "header", "options", "choices", "multiSelect"].contains(&key.as_str())) {
            return None;
        }
        let text = |value: &Value, max: usize| {
            let text = value.as_str()?.trim();
            (!text.is_empty() && text.chars().count() <= max).then(|| text.to_string())
        };
        let list = |key: &str| optional(fields.get(key)).map_or(Some(&[][..]), |list| list.as_array().map(Vec::as_slice));
        let (plain, told) = (list("choices")?, list("options")?);
        (plain.is_empty() || told.is_empty()).then_some(())?;
        let mut choices: Vec<String> = Vec::new();
        let mut choice_descriptions = BTreeMap::new();
        for choice in plain.iter().chain(told) {
            let (label, about) = if told.is_empty() {
                (choice, None)
            } else {
                let option = choice.as_object()?;
                option.keys().all(|key| ["label", "description"].contains(&key.as_str())).then_some(())?;
                (option.get("label")?, optional(option.get("description")))
            };
            let label = text(label, 200).filter(|label| !choices.contains(label))?;
            if let Some(about) = about.filter(|about| about.as_str().is_none_or(|about| !about.trim().is_empty())) {
                choice_descriptions.insert(label.clone(), text(about, 300)?);
            }
            choices.push(label);
        }
        let header = optional(fields.get("header")).map_or(Some(None), |header| text(header, 40).map(Some))?;
        let several = optional(fields.get("multiSelect")).map_or(Some(false), Value::as_bool)?;
        (choices.len() <= 6).then_some(())?;
        Some(ApprovalQuestion {
            header,
            multi_select: several && !choices.is_empty(),
            choices: Some(choices).filter(|choices| !choices.is_empty()),
            choice_descriptions,
            ..ApprovalQuestion::new(&(n + 1).to_string(), &text(fields.get("text")?, 2000)?)
        })
    };
    asked.iter().enumerate().map(read).collect()
}

/// A field that is there; agents write `null` for one they leave out.
fn optional(field: Option<&Value>) -> Option<&Value> {
    field.filter(|value| !value.is_null())
}

/// Whether nobody reads the answers of this run before it is over: a step of a workflow, or a run of a quiet routine.
fn is_unwatched(bridge: &AppBridge, about: &ChatThread) -> Result<bool, OpError> {
    let ctx = bridge.ctx()?;
    Ok(match &about.automation {
        Some(AutomationOrigin::Workflow { .. }) => true,
        Some(AutomationOrigin::Routine { routine_id, .. }) => {
            ctx.routines.get().is_some_and(|service| service.is_quiet(routine_id))
        }
        _ => false,
    })
}

async fn ask(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let (chat, about) = chat_of(bridge, call)?;
    let Some(questions) = questions(call) else { return fail(QUESTIONS) };
    if chat.uses_approval_tool(&about.id) {
        return fail(OWN_TOOL);
    }
    if is_unwatched(bridge, &about)? && !chat.is_user_turn(&about.id).await {
        return fail(NOT_NOW);
    }
    let asked = chat.ask_later(&about.id, questions).await;
    asked.map_err(|e| OpError::message(format!("Nothing was asked: {}.", e.message)))?;
    Ok(json!({ "asked": true, "note": ASKED }))
}

async fn show(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let (chat, about) = chat_of(bridge, call)?;
    let thread = about.id.clone();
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
            Said::Yes => {}
            Said::YesForTurn | Said::No | Said::Refused(_) => return Ok(json!({ "denied": true })),
            Said::Nothing => return Ok(json!({ "denied": true, "note": SHOW_LATER })),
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
