//! The page Files over the chats ([`crate::files`]).
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use crate::adapter::{ChatError, ChatErrorCode};
use crate::files::folders::{FILE_GONE, refused};
use crate::files::made::Change;
use crate::files::preview::{TEXT_BYTES, changed_at};
use crate::files::{FileFolder, FilePage, FilePreview, FileQuery, FolderEdit, FolderList, PreviewKind, book, made};
use crate::ids::{MediaId, ThreadId};
use crate::media::{MediaError, MediaOwner, MediaPlace, OpenTarget, header, open_resolved, shown_path};
use crate::service::{ChatService, Shared};
use crate::thread::ChatThread;

impl Shared {
    /// Where the files of `thread` may lie, without a folder on another computer: this page asks no server.
    fn near_place(&self, thread: &ChatThread) -> MediaPlace {
        let MediaPlace { base, roots } = self.media_place(thread);
        MediaPlace { base, roots: roots.on_this_computer() }
    }

    /// Notes what the turn of `thread` that ended did to files, off the runtime.
    pub(crate) fn note_made(self: &Arc<Self>, thread: &ThreadId, changes: Vec<Change>) {
        let Some(thread) = self.index.get(thread).filter(|_| !changes.is_empty()) else { return };
        let shared = self.clone();
        tokio::task::spawn_blocking(move || shared.files.note_made(&thread.id, &shared.near_place(&thread), &changes));
    }

    fn all_threads(&self) -> HashMap<ThreadId, ChatThread> {
        self.index.all().into_iter().map(|thread| (thread.id.clone(), thread)).collect()
    }

    fn file_preview(&self, id: &str) -> Result<FilePreview, ChatError> {
        let (thread, rest) = self.thread_of_file(id)?;
        let place = self.near_place(&thread);
        if let Some(hash) = book::made_of(rest) {
            let Some(real) = self.made_file(&thread, hash, &place) else { return Ok(FilePreview::gone()) };
            let unread = |e: std::io::Error| refused(&e.to_string(), UNREADABLE);
            let changed_at = changed_at(&real);
            let file = match open_resolved(&real) {
                Ok(file) => file,
                Err(crate::media::RefuseReason::NotFound) => return Ok(FilePreview::gone()),
                Err(why) => return Err(refused(&format!("{why:?}"), UNREADABLE)),
            };
            return Ok(FilePreview { changed_at, ..FilePreview::of_file(file).map_err(unread)? });
        }
        let gone = || refused("no such file", FILE_GONE);
        let stored = self.media.get(&MediaOwner::from(&thread.id), &MediaId(rest.into())).ok_or_else(gone)?;
        let original = self.media.original(&stored.media, &place);
        let size = stored.media.size;
        if stored.path.is_none() {
            return Ok(FilePreview { size, original, ..FilePreview::gone() });
        }
        if stored.media.width.is_some() {
            let is_image = stored.media.kind == crate::event::MediaKind::Image;
            return Ok(FilePreview {
                kind: if is_image { PreviewKind::Image } else { PreviewKind::None },
                size,
                original,
                ..FilePreview::default()
            });
        }
        let start = self.media.read_start(&stored, TEXT_BYTES).map_err(|e| refused(&e.to_string(), UNREADABLE))?;
        // One that says it is a picture and cannot be read as one.
        let preview = if header::Format::of(&start).is_some() {
            FilePreview { size, ..FilePreview::default() }
        } else {
            FilePreview::of_start(&start, size)
        };
        Ok(FilePreview { original, ..preview })
    }

    fn thread_of_file<'a>(&self, id: &'a str) -> Result<(ChatThread, &'a str), ChatError> {
        let (thread, rest) = book::parts_of(id).ok_or_else(|| refused("no id of a file", FILE_GONE))?;
        Ok((self.index.get(&thread).ok_or_else(|| refused("no such chat", FILE_GONE))?, rest))
    }

    fn made_file(&self, thread: &ChatThread, hash: &str, place: &MediaPlace) -> Option<PathBuf> {
        let made = self.files.made(&thread.id, hash)?;
        made::locate(&made, place, self.deps.project_root(&thread.project_id).as_deref())
    }
}

const UNREADABLE: &str = "unimux nie może odczytać tego pliku. Może używa go inny program albo nie masz do niego dostępu.";

impl ChatService {
    /// Runs work that waits for the disk.
    async fn on_files<T: Send + 'static>(
        &self,
        work: impl FnOnce(&Arc<Shared>) -> Result<T, ChatError> + Send + 'static,
    ) -> Result<T, ChatError> {
        let shared = self.shared().clone();
        let done = tokio::task::spawn_blocking(move || work(&shared)).await;
        done.unwrap_or_else(|e| Err(ChatError::new(ChatErrorCode::Failed, e.to_string())))
    }

    /// Tells once that the list is not the newest any more; the next time after somebody asked for it again.
    pub fn on_files_changed(&self, listener: Arc<dyn Fn() + Send + Sync>) {
        self.shared().files.on_changed(listener);
    }

    pub async fn agent_files(&self, query: FileQuery) -> FilePage {
        let list = move |shared: &Arc<Shared>| {
            let place = |thread: &ChatThread| (shared.near_place(thread), shared.deps.project_root(&thread.project_id));
            Ok(shared.files.list(&shared.all_threads(), &query, &place))
        };
        self.on_files(list).await.unwrap_or_default()
    }

    /// `all`: the counts have what the list leaves out by itself too.
    pub async fn file_folders(&self, all: bool) -> FolderList {
        self.on_files(move |shared| Ok(shared.files.folders(&shared.all_threads(), all))).await.unwrap_or_default()
    }

    pub async fn save_file_folder(&self, folder: FolderEdit) -> Result<FileFolder, ChatError> {
        self.on_files(move |shared| shared.files.save_folder(folder)).await
    }

    /// Removes it with the folders in it. Its files stay, in no folder.
    pub async fn remove_file_folder(&self, id: &str) -> Result<(), ChatError> {
        let id = id.to_string();
        self.on_files(move |shared| shared.files.remove_folder(&id)).await
    }

    /// `None`: out of every folder.
    pub async fn move_files(&self, ids: &[String], folder: Option<&str>) -> Result<(), ChatError> {
        let (ids, folder) = (ids.to_vec(), folder.map(str::to_string));
        self.on_files(move |shared| {
            // While the index is damaged, a thread nobody knows may be one that was lost.
            let is_known = |thread: &ThreadId| !shared.index.is_sound() || shared.index.get(thread).is_some();
            shared.files.place(&ids, folder.as_deref(), is_known)
        })
        .await
    }

    /// Takes them off the list, and deletes the copies unimux keeps of those of a chat. Never touches a file of a project.
    pub async fn forget_files(&self, ids: &[String]) -> Result<(), ChatError> {
        let ids = ids.to_vec();
        self.on_files(move |shared| shared.files.forget(&ids)).await
    }

    /// What the page shows of a file.
    pub async fn preview_file(&self, id: &str) -> Result<FilePreview, ChatError> {
        let id = id.to_string();
        self.on_files(move |shared| shared.file_preview(&id)).await
    }

    /// The file to open or to show in its folder: a file of a project where it lies, of a chat the original or a copy
    /// ([`crate::media::MediaStore::open_target`]). `Err(None)`: `id` names no file this service knows. Waits for the disk.
    pub fn file_target(&self, id: &str) -> Result<OpenTarget, Option<MediaError>> {
        let shared = self.shared();
        let (thread, rest) = shared.thread_of_file(id).map_err(|_| None)?;
        let place = shared.near_place(&thread);
        match book::made_of(rest) {
            Some(hash) => {
                let real = shared.made_file(&thread, hash, &place).ok_or(Some(MediaError::Gone))?;
                let file = open_resolved(&real).map_err(|why| Some(why.into()))?;
                Ok(OpenTarget { path: shown_path(file.path()), is_copy: false })
            }
            None => shared.media.open_target(&MediaOwner::from(&thread.id), &MediaId(rest.into()), &place).map_err(Some),
        }
    }
}

#[cfg(test)]
#[path = "files_tests.rs"]
mod tests;
