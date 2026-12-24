//! The pictures of a message the page sends (`chat:start`, `chat:send`): until then they are in the drafts of the composer.
//! Each attachment says in `draft` which one has it; what the threads and the agents see has no such field.
//!
//! The thread gets copies before the message goes, and the drafts are given up only after it was taken: a refused message is
//! whole in the composer, and nothing of it stays in the thread.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::pin::pin;
use std::sync::Arc;
use std::task::Poll;

use parking_lot::Mutex;
use serde::Deserialize;
use serde_json::{Value, json};
use unimux_chat::media::{MediaError, MediaOwner, MediaStore, shown_path};
use unimux_chat::{ChatError, ChatErrorCode, ChatService, MediaId, ThreadId};

use super::chat_media::{media_error, on_disk};
use crate::context::AppContext;

/// How many names are tried for a picture that is saved into a project.
const NAMES_TRIED: usize = 1000;
const NO_FOLDER: &str = "Folder już nie istnieje.";

/// The pictures that a message brought into its thread.
pub struct Brought {
    store: Arc<MediaStore>,
    thread: ThreadId,
    drafts: Vec<String>,
    /// Not in the thread before.
    added: Vec<MediaId>,
}

impl Brought {
    /// The message was taken or refused.
    pub async fn settle(self, is_taken: bool) {
        let done = on_disk(move || {
            if is_taken {
                self.drafts.into_iter().try_for_each(|draft| self.store.remove_all(&MediaOwner::Draft(draft)))
            } else {
                let owner = MediaOwner::from(&self.thread);
                self.added.iter().try_for_each(|id| self.store.remove(&owner, id).map(drop))
            }
            .map_err(media_error)
        });
        // What stays takes some room and nothing else.
        let _ = done.await;
    }
}

/// Gives `thread` the pictures that the attachments of `message` (a `UserInput`) have in drafts, and the message their copies.
pub async fn bring(chat: &ChatService, thread: &ThreadId, message: &mut Value) -> Result<Brought, ChatError> {
    let mut brought = Brought { store: chat.media(), thread: thread.clone(), drafts: Vec::new(), added: Vec::new() };
    let Some(mut attachments) = message.get_mut("attachments").filter(|a| a.is_array()).map(Value::take) else {
        return Ok(brought);
    };
    let done = on_disk(move || {
        let copied = attachments.as_array_mut().into_iter().flatten().try_for_each(|a| brought.copy(a));
        if let Err(e) = copied {
            let owner = MediaOwner::from(&brought.thread);
            for id in &brought.added {
                let _ = brought.store.remove(&owner, id);
            }
            return Err(media_error(e));
        }
        Ok((attachments, brought))
    });
    let (attachments, brought) = done.await?;
    message["attachments"] = attachments;
    Ok(brought)
}

impl Brought {
    fn copy(&mut self, attachment: &mut Value) -> Result<(), MediaError> {
        let draft = attachment.as_object_mut().and_then(|a| a.remove("draft"));
        let Some(draft) = draft.as_ref().and_then(Value::as_str) else { return Ok(()) };
        let owner = MediaOwner::from(&self.thread);
        for field in ["media", "small"] {
            let Some(id) = attachment[field]["id"].as_str().map(|id| MediaId(id.to_string())) else { continue };
            let is_new = self.store.get(&owner, &id).is_none();
            // What the store knows of it, not what the page says.
            let copied = self.store.copy_draft(draft, std::slice::from_ref(&id), &self.thread)?;
            attachment[field] = json!(copied.first());
            if is_new {
                self.added.push(id);
            }
        }
        if !self.drafts.iter().any(|known| known == draft) {
            self.drafts.push(draft.to_string());
        }
        Ok(())
    }
}

/// The messages of a thread reach it in the order they were sent: a short one does not overtake one whose pictures are still
/// being copied.
#[derive(Default)]
pub struct SendOrder(Mutex<HashMap<ThreadId, Arc<tokio::sync::Mutex<()>>>>);

/// A message is on its way to its thread; the next one waits until this is gone.
pub struct SendTurn {
    _guard: tokio::sync::OwnedMutexGuard<()>,
}

impl SendOrder {
    /// Waits until the thread has the messages that were sent before.
    pub async fn wait(&self, thread: &ThreadId) -> SendTurn {
        let lock = {
            let mut threads = self.0.lock();
            threads.retain(|_, lock| Arc::strong_count(lock) > 1);
            threads.entry(thread.clone()).or_default().clone()
        };
        SendTurn { _guard: lock.lock_owned().await }
    }
}

impl SendTurn {
    /// Sends the message. The thread has it once `sending` was polled; its answer may take long and holds nobody up.
    pub async fn hand_over<T>(self, sending: impl Future<Output = T>) -> T {
        let mut sending = pin!(sending);
        let answer = futures::poll!(&mut sending);
        drop(self);
        match answer {
            Poll::Ready(answer) => answer,
            Poll::Pending => sending.await,
        }
    }
}

/// Where a picture is saved for an agent that sees none: the folder the thread works in, or the one of the project.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SavePlace {
    Thread(ThreadId),
    Project(String),
}

impl SavePlace {
    fn folder(&self, ctx: &AppContext, chat: &ChatService) -> Option<PathBuf> {
        let folder = match self {
            SavePlace::Thread(thread) => chat.thread(thread)?.cwd,
            SavePlace::Project(id) => {
                let state = ctx.state.get();
                let projects = state.get("projects")?.as_array()?;
                projects.iter().find(|p| p["id"] == json!(id))?["path"].as_str()?.to_string()
            }
        };
        Some(PathBuf::from(folder)).filter(|folder| folder.is_absolute() && folder.is_dir())
    }
}

/// Saves a picture under a name that is free there; its path.
pub fn save_to_project(
    ctx: &AppContext,
    chat: &ChatService,
    owner: &MediaOwner,
    id: &MediaId,
    place: &SavePlace,
) -> Result<String, ChatError> {
    let store = chat.media();
    let media = store.get(owner, id).ok_or_else(|| media_error(MediaError::Gone))?.media;
    let no_folder = || ChatError::new(ChatErrorCode::Refused, "the folder of the project is not there").with_key(NO_FOLDER);
    let folder = place.folder(ctx, chat).ok_or_else(no_folder)?;
    let to =
        free_name(&folder, &media.name).ok_or_else(|| media_error(MediaError::Io(std::io::ErrorKind::AlreadyExists.into())))?;
    store.save_as(owner, id, &to).map_err(media_error)?;
    Ok(shown_path(&to))
}

fn free_name(folder: &Path, name: &str) -> Option<PathBuf> {
    let (stem, extension) = match name.rsplit_once('.') {
        Some((stem, extension)) if !stem.is_empty() => (stem, format!(".{extension}")),
        _ => (name, String::new()),
    };
    let numbered = (2..NAMES_TRIED).map(|n| format!("{stem} ({n}){extension}"));
    let mut names = std::iter::once(name.to_string()).chain(numbered).map(|name| folder.join(name));
    // A link that leads nowhere is there too.
    names.find(|path| std::fs::symlink_metadata(path).is_err())
}

#[cfg(test)]
#[path = "chat_pictures_tests.rs"]
mod tests;
