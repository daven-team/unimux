//! Commands of the `agent_files` domain (agentFiles:*): the page Files over the pictures and files of all chats.

use std::future::Future;
use std::sync::Arc;

use serde_json::{Value, json};
use unimux_chat::files::{FileQuery, FolderEdit};
use unimux_chat::{ChatError, ChatService};
use unimux_ipc::{Call, IpcError, RouterBuilder, Scope};

use super::chat::{chat_of, empty, read};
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
                Err(e) => json!({ "ok": false, "error": e.message }),
            })
        }
    });
}

pub fn register(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    read(r, ctx, "agentFiles:list", |chat, call| async move {
        let query: Option<FileQuery> = call.arg_as(0)?;
        Ok(chat.agent_files(query.unwrap_or_default()).await)
    });
    read(r, ctx, "agentFiles:folders", |chat, _| async move { Ok(chat.file_folders().await) });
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
