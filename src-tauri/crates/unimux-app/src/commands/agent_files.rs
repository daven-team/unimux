//! Commands of the `agent_files` domain (agentFiles:*): the page Files over the pictures and files of all chats.

use std::future::Future;
use std::sync::Arc;

use serde_json::{Value, json};
use unimux_chat::files::{FileQuery, FolderEdit};
use unimux_chat::media::{MediaError, OpenTarget};
use unimux_chat::{ChatError, ChatService};
use unimux_ipc::{Call, IpcError, Reply, RouterBuilder, Scope, binary};

use super::chat::{chat_of, chat_result, empty, read};
use super::chat_media::{at, is_shown_only, media_error, on_disk};
use crate::context::AppContext;

/// A channel that changes the folders or the list: `{ ok: true, ...value }` or `{ ok: false, error }`. After a change every
/// window reads the page again.
fn change<F, Fut>(r: &mut RouterBuilder, ctx: &Arc<AppContext>, channel: &str, run: F)
where
    F: Fn(Arc<ChatService>, Call) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Result<Result<Value, ChatError>, IpcError>> + Send + 'static,
{
    let (weak, run) = (Arc::downgrade(ctx), Arc::new(run));
    r.invoke(channel, move |call| {
        let (weak, run) = (weak.clone(), run.clone());
        async move {
            let changed = match chat_of(&weak).await {
                Ok(chat) => run(chat, call).await?,
                Err(e) => Err(e),
            };
            Ok(match changed {
                Ok(mut answer) => {
                    if let Some(ctx) = weak.upgrade() {
                        ctx.events.emit(Scope::Broadcast, "agentFiles:changed", Vec::new());
                    }
                    answer["ok"] = json!(true);
                    answer
                }
                Err(e) => json!({ "ok": false, "error": e.key.unwrap_or(e.message) }),
            })
        }
    });
}

pub fn register(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    read(r, ctx, "agentFiles:list", |chat, call| async move {
        let query: Option<FileQuery> = call.arg_as(0)?;
        Ok(chat.agent_files(query.unwrap_or_default()).await)
    });
    read(r, ctx, "agentFiles:folders", |chat, call| async move {
        let all: Option<bool> = call.arg_as(0)?;
        Ok(chat.file_folders(all.unwrap_or_default()).await)
    });
    register_look(r, ctx);
    change(r, ctx, "agentFiles:saveFolder", |chat, call| async move {
        let folder: FolderEdit = call.arg_as(0)?;
        Ok(chat.save_file_folder(folder).await.map(|folder| json!({ "folder": folder })))
    });
    change(r, ctx, "agentFiles:removeFolder", |chat, call| async move {
        let id: String = call.arg_as(0)?;
        Ok(chat.remove_file_folder(&id).await.map(empty))
    });
    change(r, ctx, "agentFiles:move", |chat, call| async move {
        let (ids, folder): (Vec<String>, Option<String>) = (call.arg_as(0)?, call.arg_as(1)?);
        Ok(chat.move_files(&ids, folder.as_deref()).await.map(empty))
    });
    change(r, ctx, "agentFiles:forget", |chat, call| async move {
        let ids: Vec<String> = call.arg_as(0)?;
        Ok(chat.forget_files(&ids).await.map(empty))
    });
}

/// Looking at one file. The page names it by its id, and the service finds where it lies.
fn register_look(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    let weak = Arc::downgrade(ctx);
    r.invoke_reply("agentFiles:preview", move |call| {
        let weak = weak.clone();
        async move {
            let id: String = call.arg_as(0)?;
            let found = match chat_of(&weak).await {
                Ok(chat) => chat.preview_file(&id).await,
                Err(e) => Err(e),
            };
            Ok(match found {
                Ok(mut preview) => match preview.bytes.take() {
                    Some(bytes) => Reply::Binary {
                        value: chat_result(Ok(json!({ "preview": preview, "data": binary::part(0) }))),
                        parts: vec![bytes],
                    },
                    None => chat_result(Ok(json!({ "preview": preview }))).into(),
                },
                Err(e) => chat_result(Err(e)).into(),
            })
        }
    });
    for (channel, may_open) in [("agentFiles:open", true), ("agentFiles:reveal", false)] {
        let weak = Arc::downgrade(ctx);
        r.invoke(channel, move |call| {
            let weak = weak.clone();
            async move {
                let id: String = call.arg_as(0)?;
                Ok(chat_result(show(&weak, id, may_open).await))
            }
        });
    }
}

/// Opens the file with the program of the system. One that may run something, and every one without `may_open`, is only shown in
/// its folder.
async fn show(ctx: &std::sync::Weak<AppContext>, id: String, may_open: bool) -> Result<Value, ChatError> {
    let at = at(ctx).await?;
    let (os, chat) = (at.os()?, at.chat);
    let (OpenTarget { path, is_copy }, opens) = on_disk(move || {
        let target = chat.file_target(&id).map_err(|e| media_error(e.unwrap_or(MediaError::Gone)))?;
        let opens = may_open && !is_shown_only(&target.path);
        Ok((target, opens))
    })
    .await?;
    if opens {
        os.desktop.open_path(&path);
    } else {
        os.desktop.reveal(&path);
    }
    Ok(json!({ "isCopy": is_copy, "revealed": may_open && !opens }))
}

#[cfg(test)]
#[path = "agent_files_tests.rs"]
mod tests;
