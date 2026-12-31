//! `chat:media:*` and `chat:link:resolve`: the pictures and files of the chats (`unimux_chat::media`). The page names ids. The
//! one path it may name is one that this process gave it ([`GivenPaths`]) or one in a project or a worktree the user works in.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Weak};

use parking_lot::Mutex;
use serde_json::{Value, json};
use unimux_chat::media::{
    MediaError, MediaOwner, MediaPlace, MediaStore, NewMedia, OpenTarget, RefuseReason, Removal, Resolved, Roots, open_resolved,
    resolve_link, resolve_local, shown_path,
};
use unimux_chat::{ChatError, ChatErrorCode, ChatMedia, ChatService, MediaId, MediaKind, MediaOrigin, ThreadFilter, ThreadId};
use unimux_core::i18n::translate;
use unimux_ipc::{Call, IpcError, Reply, RouterBuilder, binary};

use super::chat::{chat_of, chat_result};
use super::chat_pictures::{SavePlace, save_to_project};
use super::git::worktree_paths;
use super::os::{OsService, SaveRequest, language};
use crate::context::AppContext;

const PICTURE_TOO_LARGE: &str = "Ten obraz jest większy niż 20 MB.";
const FILE_TOO_LARGE: &str = "Ten plik jest większy niż 100 MB.";
const DRAFT_FULL: &str = "Obrazy w tej wiadomości mają razem więcej niż 200 MB.";
const NOT_A_PICTURE: &str = "Tego pliku nie da się pokazać jako obrazu. Działają PNG, JPG, GIF i WebP.";
const TOO_LARGE_TO_SHOW: &str = "Ten obraz jest za duży, żeby go tu pokazać.";
const GONE: &str = "Tego pliku już nie ma.";
const UNUSABLE: &str = "Nie udało się użyć tego pliku. Spróbuj jeszcze raz.";
const NOT_A_FILE: &str = "To nie jest plik. Folderu nie da się dodać do czatu.";
const ELSEWHERE: &str = "Ten plik jest na innym komputerze. Najpierw skopiuj go na ten.";
const PRIVATE: &str = "To są dane unimux. Nie da się ich użyć w czacie.";
const UNREADABLE: &str = "unimux nie może odczytać tego pliku. Może używa go inny program albo nie masz do niego dostępu.";
const NO_PATH: &str = "Ta ścieżka nie prowadzi do pliku.";
const NOT_GIVEN: &str = "Ten plik nie jest w projekcie. Przeciągnij go do czatu albo wybierz w oknie.";
const REMOVED_FOR_SPACE: &str = "Ten plik usunięto, aby zwolnić miejsce.";
const REMOVED_BY_USER: &str = "Ten plik usunięto z czatu.";
const NO_ROOM: &str = "Obrazy i pliki czatów zajmują już 5 GB. Usuń je w Ustawienia > Zaawansowane i spróbuj jeszcze raz.";
const DISK_FULL: &str = "Na dysku jest mniej niż 2 GB wolnego miejsca. Zwolnij go trochę albo usuń obrazy i pliki czatów w Ustawienia > Zaawansowane i spróbuj jeszcze raz.";
const NOT_ALL_DELETED: &str = "Nie udało się usunąć wszystkich plików. Może używa ich inny program. Spróbuj jeszcze raz.";
const NOT_COUNTED: &str = "Nie udało się sprawdzić, ile miejsca zajmują obrazy i pliki.";
const SAVE_TITLE: &str = "Zapisz plik z czatu";

/// Types that run code or load from the network in the program that opens them, on top of `launches_program`. From a chat they
/// are only shown in their folder. The file tree opens them as before. The older formats of Office (`doc`, `xls`, `ppt`) have
/// their macros without saying so, `slk` to `odc` are queries that ask a server.
const SHOWN_ONLY: &[&str] = &[
    "html", "htm", "xhtml", "xht", "shtml", "mht", "mhtml", "url", "svg", "svgz", "docm", "dotm", "xlsm", "xltm", "xlam", "xlsb",
    "pptm", "potm", "ppam", "ppsm", "sldm", "doc", "dot", "wbk", "wll", "xls", "xlt", "xla", "xlm", "xlw", "ppt", "pps", "pot",
    "ppa", "slk", "iqy", "oqy", "dqy", "rqy", "odc",
];

// ---- the paths the page may name ----

/// The files the user dropped on a window or chose in the dialog in this run, the newest last. Each is good for one
/// file in a chat: one that could not be added is given back.
#[derive(Default)]
pub struct GivenPaths(Mutex<VecDeque<String>>);

impl GivenPaths {
    const KEPT: usize = 256;

    pub fn give(&self, paths: &[String]) {
        let mut given = self.0.lock();
        given.extend(paths.iter().filter(|path| !path.is_empty()).cloned());
        let old = given.len().saturating_sub(Self::KEPT);
        given.drain(..old);
    }

    fn take(&self, path: &str) -> bool {
        let mut given = self.0.lock();
        let at = given.iter().position(|p| p == path);
        at.and_then(|at| given.remove(at)).is_some()
    }
}

/// The folders the user works in: the projects, and the worktrees of the cells and the threads, which lie beside their
/// project. A draft names no thread, so those of all.
fn work_folders(ctx: &AppContext, chat: &ChatService) -> Vec<PathBuf> {
    let state = ctx.state.get();
    let mut folders = Vec::new();
    for project in state.get("projects").and_then(Value::as_array).into_iter().flatten() {
        folders.extend(project.get("path").and_then(Value::as_str).map(str::to_string));
        folders.extend(project.get("id").into_iter().flat_map(|id| worktree_paths(ctx, id)));
    }
    for thread in chat.list(&ThreadFilter { include_archived: true, ..ThreadFilter::default() }) {
        folders.extend(thread.worktree.map(|worktree| worktree.path));
        folders.push(thread.cwd);
    }
    folders.into_iter().filter(|folder| !folder.is_empty()).map(PathBuf::from).collect()
}

fn is_of_the_app(ctx: &AppContext, real: &Path) -> bool {
    std::fs::canonicalize(&ctx.data_dir).is_ok_and(|data| real.starts_with(data))
}

/// The real path of a file the page may put into a chat. `is_given`: the user dropped or chose it.
fn allowed_file(ctx: &AppContext, chat: &ChatService, path: &str, is_given: bool) -> Result<PathBuf, ChatError> {
    // A relative one means nothing here.
    if !Path::new(path).is_absolute() {
        return Err(media_error(RefuseReason::BadPath.into()));
    }
    if is_given {
        // The user chose this very file, so its folder may also lie on a share.
        let folder = Path::new(path).parent().unwrap_or(Path::new(path));
        match resolve_local(path, folder, &Roots::new([folder.to_path_buf()])) {
            Resolved::Inside(real) | Resolved::Outside(real) if !is_of_the_app(ctx, &real) => return Ok(real),
            Resolved::Refused(reason) => return Err(media_error(reason.into())),
            // The data of unimux is private, unless a project lies in it.
            _ => {}
        }
    }
    // Only the folders the path names: nobody has to wait for a server that another one lies on.
    let mut folders = work_folders(ctx, chat);
    folders.retain(|folder| Path::new(path).starts_with(folder));
    let folder = folders.first().cloned().ok_or_else(|| match is_given {
        true => media_error(RefuseReason::Private.into()),
        false => refused("not a given file", NOT_GIVEN),
    })?;
    match resolve_local(path, &folder, &Roots::new(folders).never(&ctx.data_dir)) {
        Resolved::Inside(real) => Ok(real),
        Resolved::Outside(_) => Err(refused("outside the project", NOT_GIVEN)),
        Resolved::Refused(reason) => Err(media_error(reason.into())),
    }
}

fn add_path(ctx: &AppContext, chat: &ChatService, owner: &MediaOwner, path: &str) -> Result<ChatMedia, ChatError> {
    check_owner(chat, owner)?;
    let is_given = ctx.given_paths.take(path);
    let added = allowed_file(ctx, chat, path, is_given).and_then(|real| {
        let name = real.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let file = open_resolved(&real).map_err(|reason| media_error(reason.into()))?;
        chat.media().add_file(owner, file, NewMedia::new(name, MediaOrigin::User)).map_err(media_error)
    });
    if is_given && added.is_err() {
        // The user chose it all the same, and may be told to try again.
        ctx.given_paths.give(&[path.to_string()]);
    }
    added
}

// ---- answers ----

fn refused(message: &str, key: &str) -> ChatError {
    ChatError::new(ChatErrorCode::Refused, message).with_key(key)
}

pub(super) fn media_error(e: MediaError) -> ChatError {
    let key = match &e {
        MediaError::PictureTooLarge => PICTURE_TOO_LARGE,
        MediaError::FileTooLarge => FILE_TOO_LARGE,
        MediaError::DraftFull => DRAFT_FULL,
        MediaError::NotAPicture => NOT_A_PICTURE,
        MediaError::Gone | MediaError::Refused(RefuseReason::NotFound) => GONE,
        MediaError::Removed(Removal::Space) => REMOVED_FOR_SPACE,
        MediaError::Removed(Removal::User) => REMOVED_BY_USER,
        MediaError::NoRoom => NO_ROOM,
        MediaError::DiskFull => DISK_FULL,
        MediaError::Io(e) if e.kind() == std::io::ErrorKind::StorageFull => DISK_FULL,
        MediaError::Refused(RefuseReason::NotAFile) => NOT_A_FILE,
        MediaError::Refused(RefuseReason::Network) => ELSEWHERE,
        MediaError::Refused(RefuseReason::Private) => PRIVATE,
        MediaError::Refused(RefuseReason::Unreadable) => UNREADABLE,
        MediaError::Refused(RefuseReason::BadPath | RefuseReason::TooManyLinks) => NO_PATH,
        MediaError::Refused(RefuseReason::Changed) | MediaError::UnknownOwner | MediaError::Io(_) => UNUSABLE,
    };
    refused(&e.to_string(), key)
}

/// The refusal for a copy that is not there.
fn why_gone(removed: Option<Removal>) -> ChatError {
    media_error(removed.map_or(MediaError::Gone, MediaError::Removed))
}

/// Runs work that waits for the disk.
pub(super) async fn on_disk<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, ChatError> + Send + 'static,
) -> Result<T, ChatError> {
    let done = tokio::task::spawn_blocking(work).await;
    done.unwrap_or_else(|e| Err(ChatError::new(ChatErrorCode::Failed, e.to_string()).with_key(UNUSABLE)))
}

fn unknown(thread: &ThreadId) -> ChatError {
    ChatError::new(ChatErrorCode::UnknownThread, format!("unknown thread {thread}"))
}

/// The owner a page names: a thread there is, or a draft.
fn check_owner(chat: &ChatService, owner: &MediaOwner) -> Result<(), ChatError> {
    match owner {
        MediaOwner::Thread(thread) if chat.thread(thread).is_none() => Err(unknown(thread)),
        _ => Ok(()),
    }
}

// ---- open, show in folder, save ----

/// Whether a click may only show the file in its folder.
pub(super) fn is_shown_only(path: &str) -> bool {
    let extension = Path::new(path).extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    // A `webarchive` is a page that Safari saved.
    SHOWN_ONLY.contains(&extension.as_str()) || extension == "webarchive" || unimux_platform::shell::launches_program(path)
}

async fn target_of(chat: &Arc<ChatService>, thread: ThreadId, id: MediaId) -> Result<(OpenTarget, bool), ChatError> {
    let chat = chat.clone();
    on_disk(move || {
        let place: MediaPlace = chat.media_place(&thread).ok_or_else(|| unknown(&thread))?;
        let target = chat.media().open_target(&MediaOwner::Thread(thread), &id, &place).map_err(media_error)?;
        let is_shown_only = is_shown_only(&target.path);
        Ok((target, is_shown_only))
    })
    .await
}

async fn open(os: &OsService, chat: &Arc<ChatService>, thread: ThreadId, id: MediaId) -> Result<Value, ChatError> {
    let (target, revealed) = target_of(chat, thread, id).await?;
    if revealed {
        os.desktop.reveal(&target.path);
    } else {
        os.desktop.open_path(&target.path);
    }
    Ok(json!({ "isCopy": target.is_copy, "revealed": revealed }))
}

async fn reveal(os: &OsService, chat: &Arc<ChatService>, thread: ThreadId, id: MediaId) -> Result<Value, ChatError> {
    let (target, _) = target_of(chat, thread, id).await?;
    os.desktop.reveal(&target.path);
    Ok(json!({ "isCopy": target.is_copy }))
}

async fn save_as(
    ctx: &AppContext,
    os: &OsService,
    chat: &Arc<ChatService>,
    label: &str,
    thread: ThreadId,
    id: MediaId,
) -> Result<Value, ChatError> {
    let (store, owner): (Arc<MediaStore>, _) = (chat.media(), MediaOwner::Thread(thread));
    let name = {
        let (store, owner, id) = (store.clone(), owner.clone(), id.clone());
        let copy = move || match store.get(&owner, &id) {
            Some(stored) if stored.path.is_some() => Ok(stored.media.name),
            gone => Err(why_gone(gone.and_then(|stored| stored.removed))),
        };
        on_disk(copy).await?
    };
    let title = translate(&language(&ctx.state.get()), SAVE_TITLE, &[]);
    let request = SaveRequest { title, default_path: name, filters: Vec::new() };
    let Some(to) = os.desktop.save(os.dialog_parent(label), request).await else { return Ok(json!({ "saved": false })) };
    on_disk(move || store.save_as(&owner, &id, Path::new(&to)).map_err(media_error)).await?;
    Ok(json!({ "saved": true }))
}

// ---- channels ----

/// What a channel works with: the app and its chat service.
pub(super) struct At {
    ctx: Arc<AppContext>,
    pub(super) chat: Arc<ChatService>,
}

pub(super) async fn at(ctx: &Weak<AppContext>) -> Result<At, ChatError> {
    let chat = chat_of(ctx).await?;
    let ctx = ctx.upgrade().ok_or_else(|| ChatError::new(ChatErrorCode::Failed, "the app is closing"))?;
    Ok(At { ctx, chat })
}

impl At {
    pub(super) fn os(&self) -> Result<Arc<OsService>, ChatError> {
        self.ctx.os.get().cloned().ok_or_else(|| ChatError::new(ChatErrorCode::Failed, "the desktop is not ready"))
    }
}

/// A channel that answers a `ChatResult`.
fn action<F, Fut>(r: &mut RouterBuilder, ctx: &Arc<AppContext>, channel: &str, run: F)
where
    F: Fn(At, Call) -> Fut + Clone + Send + Sync + 'static,
    Fut: Future<Output = Result<Result<Value, ChatError>, IpcError>> + Send + 'static,
{
    let ctx = Arc::downgrade(ctx);
    r.invoke(channel, move |call| {
        let (ctx, run) = (ctx.clone(), run.clone());
        async move {
            match at(&ctx).await {
                Ok(at) => run(at, call).await.map(chat_result),
                Err(e) => Ok(chat_result(Err(e))),
            }
        }
    });
}

pub fn register(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    // The picture is the raw body of the call.
    action(r, ctx, "chat:media:add", |at, call| async move {
        let (owner, name): (MediaOwner, Option<String>) = (call.arg_as(0)?, call.arg_as(2)?);
        let Some(bytes) = call.body else {
            return Err(IpcError::BadArgs { command: call.command, message: "argument 1: no bytes".into() });
        };
        let new = NewMedia::picture(name.unwrap_or_default(), MediaOrigin::User);
        Ok(on_disk(move || {
            check_owner(&at.chat, &owner)?;
            let media = at.chat.media().add_bytes(&owner, &bytes, new).map_err(media_error)?;
            Ok(json!({ "media": media }))
        })
        .await)
    });
    action(r, ctx, "chat:media:addPath", |at, call| async move {
        let (owner, path): (MediaOwner, String) = (call.arg_as(0)?, call.arg_as(1)?);
        Ok(on_disk(move || Ok(json!({ "media": add_path(&at.ctx, &at.chat, &owner, &path)? }))).await)
    });
    action(r, ctx, "chat:media:remove", |at, call| async move {
        let (owner, id): (MediaOwner, MediaId) = (call.arg_as(0)?, call.arg_as(1)?);
        Ok(on_disk(move || {
            check_owner(&at.chat, &owner)?;
            Ok(json!({ "removed": at.chat.media().remove(&owner, &id).map_err(media_error)? }))
        })
        .await)
    });
    register_read(r, ctx);
    action(r, ctx, "chat:media:open", |at, call| async move {
        let (thread, id) = (call.arg_as(0)?, call.arg_as(1)?);
        Ok(match at.os() {
            Ok(os) => open(&os, &at.chat, thread, id).await,
            Err(e) => Err(e),
        })
    });
    action(r, ctx, "chat:media:reveal", |at, call| async move {
        let (thread, id) = (call.arg_as(0)?, call.arg_as(1)?);
        Ok(match at.os() {
            Ok(os) => reveal(&os, &at.chat, thread, id).await,
            Err(e) => Err(e),
        })
    });
    action(r, ctx, "chat:media:saveAs", |at, call| async move {
        let (thread, id) = (call.arg_as(0)?, call.arg_as(1)?);
        Ok(match at.os() {
            Ok(os) => save_as(&at.ctx, &os, &at.chat, &call.caller.label, thread, id).await,
            Err(e) => Err(e),
        })
    });
    action(r, ctx, "chat:media:saveToProject", |at, call| async move {
        let (owner, id, place): (MediaOwner, MediaId, SavePlace) = (call.arg_as(0)?, call.arg_as(1)?, call.arg_as(2)?);
        Ok(on_disk(move || {
            check_owner(&at.chat, &owner)?;
            Ok(json!({ "path": save_to_project(&at.ctx, &at.chat, &owner, &id, &place)? }))
        })
        .await)
    });
    register_space(r, ctx);
    action(r, ctx, "chat:link:resolve", |at, call| async move {
        let (thread, text): (ThreadId, String) = (call.arg_as(0)?, call.arg_as(1)?);
        Ok(on_disk(move || {
            let place = at.chat.media_place(&thread).ok_or_else(|| unknown(&thread))?;
            Ok(json!({ "target": link_target(resolve_link(&text, &place.base, &place.roots), &place.roots) }))
        })
        .await)
    });
}

/// What the pictures and files take, and their removal. Without a thread: those of all chats.
fn register_space(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    let check = |chat: &ChatService, thread: &Option<ThreadId>| match thread {
        Some(thread) => check_owner(chat, &MediaOwner::from(thread)),
        None => Ok(()),
    };
    action(r, ctx, "chat:media:keepDrafts", |at, call| async move {
        let drafts: Vec<String> = call.arg_as(0)?;
        at.chat.media().keep_drafts(drafts);
        Ok(Ok(json!({})))
    });
    action(r, ctx, "chat:media:usage", move |at, call| async move {
        let thread: Option<ThreadId> = call.arg_as(0)?;
        Ok(on_disk(move || {
            check(&at.chat, &thread)?;
            let usage = at.chat.media().usage(thread.as_ref()).map_err(|e| refused(&e.to_string(), NOT_COUNTED))?;
            Ok(json!({ "usage": usage }))
        })
        .await)
    });
    action(r, ctx, "chat:media:clear", move |at, call| async move {
        let thread: Option<ThreadId> = call.arg_as(0)?;
        Ok(on_disk(move || {
            check(&at.chat, &thread)?;
            let freed = at.chat.media().clear(thread.as_ref()).map_err(|e| refused(&e.to_string(), NOT_ALL_DELETED))?;
            Ok(json!({ "freed": freed }))
        })
        .await)
    });
    action(r, ctx, "chat:media:removed", move |at, call| async move {
        let thread: ThreadId = call.arg_as(0)?;
        Ok(on_disk(move || {
            check_owner(&at.chat, &MediaOwner::from(&thread))?;
            Ok(json!({ "removed": at.chat.media().removed(&thread).map_err(media_error)? }))
        })
        .await)
    });
}

/// The picture `read` answers with, or why there is none.
fn read_picture(chat: &ChatService, owner: &MediaOwner, id: &MediaId) -> Result<(ChatMedia, Vec<u8>), ChatError> {
    check_owner(chat, owner)?;
    let store = chat.media();
    store.read_picture(owner, id).ok_or_else(|| match store.get(owner, id) {
        // Only a picture has a width.
        Some(stored) if stored.path.is_some() && stored.media.kind == MediaKind::File => match stored.media.width {
            Some(_) => refused("the picture is too large to be drawn", TOO_LARGE_TO_SHOW),
            None => media_error(MediaError::NotAPicture),
        },
        gone => why_gone(gone.and_then(|stored| stored.removed)),
    })
}

/// `chat:media:read`: the bytes travel as they are.
fn register_read(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    let ctx = Arc::downgrade(ctx);
    r.invoke_reply("chat:media:read", move |call| {
        let ctx = ctx.clone();
        async move {
            let (owner, id): (MediaOwner, MediaId) = (call.arg_as(0)?, call.arg_as(1)?);
            let found = match at(&ctx).await {
                Ok(at) => on_disk(move || read_picture(&at.chat, &owner, &id)).await,
                Err(e) => Err(e),
            };
            Ok(match found {
                Ok((media, bytes)) => Reply::Binary {
                    value: chat_result(Ok(json!({ "media": media, "data": binary::part(0) }))),
                    parts: vec![bytes],
                },
                Err(e) => chat_result(Err(e)).into(),
            })
        }
    });
}

fn link_target((found, line): (Resolved, Option<u32>), roots: &Roots) -> Value {
    match found {
        Resolved::Inside(real) => {
            let mut target = json!({ "kind": "inside", "path": roots.path_for_user(&real) });
            if let Some(line) = line {
                target["line"] = json!(line);
            }
            target
        }
        Resolved::Outside(real) => json!({ "kind": "outside", "path": shown_path(&real) }),
        Resolved::Refused(reason) => json!({ "kind": "refused", "reason": reason }),
    }
}

#[cfg(test)]
#[path = "chat_media_tests.rs"]
pub(super) mod tests;
