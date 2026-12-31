//! The copies of the pictures and files of the chats: `<data>/chat/media/<threadId>/<sha256>.<ext>` with an `index.json` that
//! leads from an id to its file. The same content is there once per thread, however many ids lead to it. Pictures of a message
//! that is not sent yet lie in `media/drafts/<draftId>`. A file is written to `media/tmp` before it gets its place.
//!
//! The index is only a short cut: an id it lost is found again in the log of the thread, as every event holds its `ChatMedia`.
//! Everything here waits for the disk.
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Once};
use std::time::{Duration, SystemTime};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use unimux_core::json_file::{ensure_private_dir, write_private_file};

use super::header::{self, Format, Picture, end_jpeg};
use super::resolve::{open_no_wait, shown_path};
use super::sweep::{Limits, RemovedListener, is_automatic};
use super::{
    DRAFT_BYTES, FILE_BYTES, MOVING_PIXELS, MediaError, MediaPlace, OpenedFile, PICTURE_BYTES, PICTURE_PIXELS, RefuseReason,
    Resolved, mark, mime_of_name, open_resolved, resolve_local, safe_file_name,
};
use crate::adapter::Attachment;
use crate::event::{ChatMedia, MediaKind, MediaOrigin, ThreadEvent};
use crate::ids::{MediaId, ThreadId, is_uuid};
use crate::store::{ChatDirs, ThreadIndex, read_page, retry_transient};

pub(super) const INDEX: &str = "index.json";
pub(super) const DRAFTS: &str = "drafts";
const TEMP: &str = "tmp";
/// How long a copy that another program opened stays.
pub(super) const OPENED_FOR: Duration = Duration::from_secs(7 * 24 * 60 * 60);

/// Whose a picture or a file is: `{ "thread": id }` or `{ "draft": id }`.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MediaOwner {
    Thread(ThreadId),
    /// A message that is not sent yet, by a uuid the page made for it.
    Draft(String),
}

impl From<&ThreadId> for MediaOwner {
    fn from(thread: &ThreadId) -> Self {
        MediaOwner::Thread(thread.clone())
    }
}

/// What the caller of [`MediaStore`] says about a file; the rest comes from its bytes.
#[derive(Debug, Clone)]
pub struct NewMedia {
    /// Kept as [`safe_file_name`] writes it.
    pub name: String,
    pub origin: MediaOrigin,
    /// See [`ChatMedia::src`].
    pub src: Option<String>,
    /// Refuses everything whose bytes are no picture.
    pub only_pictures: bool,
}

impl NewMedia {
    /// Any file.
    pub fn new(name: impl Into<String>, origin: MediaOrigin) -> NewMedia {
        NewMedia { name: name.into(), origin, src: None, only_pictures: false }
    }

    /// A picture, or nothing.
    pub fn picture(name: impl Into<String>, origin: MediaOrigin) -> NewMedia {
        NewMedia { only_pictures: true, ..NewMedia::new(name, origin) }
    }
}

/// What the store has for an id.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredMedia {
    pub media: ChatMedia,
    /// The copy, `None` when it is gone. Only for this app: never for an agent, a page or a text.
    pub path: Option<PathBuf>,
    /// Why the copy is gone, when unimux took it away. Always `None` while there is one.
    pub removed: Option<Removal>,
    mark: Option<String>,
}

impl StoredMedia {
    /// The copy, or why there is none.
    fn copy(&self) -> Result<&PathBuf, MediaError> {
        self.path.as_ref().ok_or(self.removed.map_or(MediaError::Gone, MediaError::Removed))
    }
}

/// Why unimux took a copy away.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Removal {
    /// To keep the limits of `media/sweep.rs`.
    Space,
    /// The user deleted the pictures and files of the chat.
    User,
}

/// The file another program gets.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenTarget {
    /// In the form a program and the user read.
    pub path: String,
    /// The original is gone or changed, so this is a copy of what the chat shows. `false` for what never was a file of the
    /// user (no [`ChatMedia::source_path`], like a pasted picture): it lost no original, so there is nothing to tell.
    pub is_copy: bool,
}

/// One entry of the index.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Entry {
    pub(super) file: String,
    pub(super) media: ChatMedia,
    /// The mark of a downloaded original, as the system wrote it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    mark: Option<String>,
    /// Says nothing while the file is there: the same content may have come again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) removed: Option<Removal>,
    /// When it came into the chat (ms). `None`: 1.3.0 wrote it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) at: Option<i64>,
    /// The user put it into a folder of the page Files: it never goes to save space.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(super) is_kept: bool,
}

/// The entries by id, as JSON: one this build cannot read stays.
pub(super) type Index = Map<String, Value>;

pub struct MediaStore {
    pub(super) dirs: ChatDirs,
    /// Who the folders belong to; without it nothing of a thread is swept.
    pub(super) threads: Option<ThreadIndex>,
    pub(super) limits: Limits,
    /// What all copies take, `None` until somebody counts.
    pub(super) total: Mutex<Option<u64>>,
    /// Pictures went for the disk, and it was as full after that; it had not enough space since.
    pub(super) is_disk_stuck: AtomicBool,
    /// The drafts somebody asked for in this run: a message is being written. And those a window saved ([`Self::keep_drafts`]).
    pub(super) drafts_in_use: Mutex<HashSet<String>>,
    /// A window said which drafts it saved; until then no draft is swept.
    pub(super) are_drafts_known: AtomicBool,
    pub(super) on_removed: Mutex<Option<RemovedListener>>,
    /// Hears of every thread whose pictures and files are others now (`media/listed.rs`).
    pub(super) on_changed: Mutex<Option<RemovedListener>>,
    /// Held while the index of an owner is read and written.
    locks: Mutex<HashMap<MediaOwner, Arc<Mutex<()>>>>,
    /// The threads whose log was searched for lost entries in this run.
    searched: Mutex<HashSet<MediaOwner>>,
    /// Whether `media/tmp` was emptied in this run.
    is_temp_empty: Once,
}

/// A file that was read in, not under its name yet.
struct Taken {
    temp: Temp,
    size: u64,
    sha256: String,
    picture: Option<Picture>,
}

/// A new private file; dropping it removes it.
struct Temp {
    path: PathBuf,
    file: Option<File>,
}

impl Temp {
    fn create(folder: &Path) -> io::Result<Temp> {
        let path = folder.join(MediaId::new().0);
        Ok(Temp { file: Some(create_private(&path)?), path })
    }

    fn write(&mut self, bytes: &[u8]) -> io::Result<()> {
        self.file.as_mut().map_or(Ok(()), |file| file.write_all(bytes))
    }

    fn move_to(mut self, to: &Path) -> io::Result<()> {
        self.file = None;
        retry_transient(|| std::fs::rename(&self.path, to))
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        self.file = None;
        let _ = std::fs::remove_file(&self.path);
    }
}

impl MediaStore {
    pub fn new(dirs: &ChatDirs) -> MediaStore {
        MediaStore {
            dirs: dirs.clone(),
            threads: None,
            limits: Limits::default(),
            total: Mutex::default(),
            is_disk_stuck: AtomicBool::default(),
            drafts_in_use: Mutex::default(),
            are_drafts_known: AtomicBool::default(),
            on_removed: Mutex::default(),
            on_changed: Mutex::default(),
            locks: Mutex::default(),
            searched: Mutex::default(),
            is_temp_empty: Once::new(),
        }
    }

    /// The store of the app, which knows the threads: it may take away what nobody needs (`media/sweep.rs`).
    pub fn with_threads(self, threads: ThreadIndex) -> MediaStore {
        MediaStore { threads: Some(threads), ..self }
    }

    /// Keeps a copy of `file`. What was larger or changed while it was read is refused, not cut.
    pub fn add_file(&self, owner: &MediaOwner, mut file: OpenedFile, new: NewMedia) -> Result<ChatMedia, MediaError> {
        if file.size() > FILE_BYTES {
            return Err(if new.only_pictures { MediaError::PictureTooLarge } else { MediaError::FileTooLarge });
        }
        let mark = mark::read(file.path());
        let taken = self.take_in(owner, &mut file, &new)?;
        if taken.size != file.size_now()? || !file.is_in_place() {
            return Err(RefuseReason::Changed.into());
        }
        let source = shown_path(file.path());
        self.keep(owner, taken, new, Some(source), mark)
    }

    /// Keeps content that never was a file.
    pub fn add_bytes(&self, owner: &MediaOwner, mut bytes: &[u8], new: NewMedia) -> Result<ChatMedia, MediaError> {
        let taken = self.take_in(owner, &mut bytes, &new)?;
        self.keep(owner, taken, new, None, None)
    }

    pub fn get(&self, owner: &MediaOwner, id: &MediaId) -> Option<StoredMedia> {
        let folder = self.folder(owner).ok()?;
        let lock = self.lock(owner);
        let _held = lock.lock();
        let mut index = self.load(owner, &folder).ok()?;
        self.look_up(owner, &folder, &mut index, id)
    }

    /// [`Self::get`] for one who has the lock of the owner and its index.
    fn look_up(&self, owner: &MediaOwner, folder: &Path, index: &mut Index, id: &MediaId) -> Option<StoredMedia> {
        if !index.contains_key(&id.0) && !self.find_lost(owner, folder, index) {
            return None;
        }
        let entry = entry_of(index.get(&id.0)?)?;
        let path = folder.join(&entry.file);
        let is_there = is_file_of(&path, entry.media.size);
        let removed = entry.removed.filter(|_| !is_there);
        Some(StoredMedia { media: entry.media, path: is_there.then_some(path), removed, mark: entry.mark })
    }

    /// A picture and its content for the page, a cut-off JPEG with an end ([`end_jpeg`]); `None` for a file, which nobody draws.
    pub fn read_picture(&self, owner: &MediaOwner, id: &MediaId) -> Option<(ChatMedia, Vec<u8>)> {
        let stored = self.get(owner, id).filter(|s| s.media.kind == MediaKind::Image)?;
        let mut bytes = Vec::new();
        open_no_wait(&stored.path?).ok()?.take(PICTURE_BYTES + 1).read_to_end(&mut bytes).ok()?;
        // The type of the answer is the one of the content, whatever the index says.
        let is_picture = Format::of(&bytes).is_some_and(|format| format.mime() == stored.media.mime);
        if !is_picture || bytes.len() as u64 > PICTURE_BYTES {
            return None;
        }
        end_jpeg(&mut bytes);
        Some((stored.media, bytes))
    }

    /// The file to open or to show in its folder: the original while it still is what the chat shows, else a copy under its
    /// proper name. The copy can only be read, so that a program asks where to save what the user changes in it: it goes after a
    /// week. `place` is the one of the thread.
    pub fn open_target(&self, owner: &MediaOwner, id: &MediaId, place: &MediaPlace) -> Result<OpenTarget, MediaError> {
        let stored = self.get(owner, id).ok_or(MediaError::Gone)?;
        if let Some(path) = original_of(&stored.media, place) {
            return Ok(OpenTarget { path, is_copy: false });
        }
        stored.copy()?;
        self.sweep_opened();
        let folder = self.dirs.media_open_dir().join(MediaId::new().0);
        ensure_private_dir(&folder)?;
        let path = folder.join(safe_file_name(&stored.media.name));
        copy_out(&stored, create_private(&path)?, &path, mark::write)?;
        set_read_only(&path, true)?;
        Ok(OpenTarget { path: shown_path(&path), is_copy: stored.media.source_path.is_some() })
    }

    /// Writes the copy to `to`, a path the user chose. A file from the internet stays marked as one, on every disk that can
    /// hold a mark: a USB stick mostly cannot, and gets the file without it, as from every other program.
    pub fn save_as(&self, owner: &MediaOwner, id: &MediaId, to: &Path) -> Result<(), MediaError> {
        self.save_with(owner, id, to, mark::write)
    }

    fn save_with(&self, owner: &MediaOwner, id: &MediaId, to: &Path, write_mark: MarkWriter) -> Result<(), MediaError> {
        let stored = self.get(owner, id).ok_or(MediaError::Gone)?;
        stored.copy()?;
        // Beside it first: a copy that fails leaves the file of before as it was.
        let mut name = to.file_name().ok_or(RefuseReason::BadPath)?.to_owned();
        name.push(format!(".{}.tmp", MediaId::new()));
        let temp = to.with_file_name(name);
        copy_out(&stored, File::create_new(&temp)?, &temp, |path, mark| match write_mark(path, mark) {
            Err(e) if !mark::can_hold(path, &e) => Ok(()),
            done => done,
        })?;
        retry_transient(|| std::fs::rename(&temp, to)).map_err(|e| {
            let _ = std::fs::remove_file(&temp);
            e.into()
        })
    }

    /// Takes one picture or file out; whether it was there. Its content goes when no other id leads to it.
    pub fn remove(&self, owner: &MediaOwner, id: &MediaId) -> Result<bool, MediaError> {
        let folder = self.folder(owner)?;
        let lock = self.lock(owner);
        let _held = lock.lock();
        let mut index = self.load(owner, &folder)?;
        let Some(entry) = index.remove(&id.0) else { return Ok(false) };
        save(&folder, &index)?;
        self.tell_changed(owner);
        if let Some(entry) = entry_of(&entry)
            && !index.values().any(|other| other["file"] == json!(entry.file))
        {
            *self.total.lock() = None;
            retry_transient(|| remove_if_there(&folder.join(&entry.file)))?;
        }
        Ok(true)
    }

    /// Gives a message that is about to be sent what its draft has: the same ids, now in the thread too. All of them, or an
    /// error and none.
    ///
    /// The draft keeps everything, as the message may still be refused and a pasted picture has no other original. Only when
    /// the message was accepted it goes, with [`Self::remove_all`]. Until then this can be called again. An id that the draft
    /// has no more is taken as the thread has it; one that neither has is [`MediaError::Gone`].
    pub fn copy_draft(&self, draft: &str, ids: &[MediaId], thread: &ThreadId) -> Result<Vec<ChatMedia>, MediaError> {
        self.copy(&MediaOwner::Draft(draft.to_string()), ids, thread)
    }

    /// Gives `to` what `from` shows, for a message that goes on into another thread: the same ids, all of them or none.
    pub fn copy_to_thread(&self, from: &ThreadId, ids: &[MediaId], to: &ThreadId) -> Result<Vec<ChatMedia>, MediaError> {
        self.copy(&MediaOwner::from(from), ids, to)
    }

    fn copy(&self, from: &MediaOwner, ids: &[MediaId], thread: &ThreadId) -> Result<Vec<ChatMedia>, MediaError> {
        let to = MediaOwner::from(thread);
        let (_, folder) = (self.folder(from)?, self.make_folder(&to)?);
        let lock = self.lock(&to);
        let held = lock.lock();
        let mut index = self.load(&to, &folder)?;
        let (mut copied, mut ready, mut is_back, at) = (Vec::new(), Vec::new(), false, Some(now_ms()));
        for id in ids {
            let Some(StoredMedia { media, path: Some(path), mark, .. }) = self.get(from, id) else {
                let known = self.look_up(&to, &folder, &mut index, id).filter(|known| known.path.is_some());
                let known = known.ok_or(MediaError::Gone)?;
                known.path.iter().for_each(|path| touch(path));
                copied.push(known.media);
                continue;
            };
            let file = path.file_name().and_then(|name| name.to_str()).ok_or(MediaError::Gone)?.to_string();
            if !is_file_of(&folder.join(&file), media.size) {
                let mut temp = self.new_temp()?;
                if io::copy(&mut open_no_wait(&path)?, temp.file.as_mut().ok_or(MediaError::Gone)?)? != media.size {
                    return Err(MediaError::Gone);
                }
                ready.push((temp, folder.join(&file)));
            } else {
                touch(&folder.join(&file));
            }
            is_back |= bring_back(&mut index, &file);
            let entry = Entry { file, media: media.clone(), mark, removed: None, at, is_kept: false };
            index.insert(media.id.0.clone(), json!(entry));
            copied.push(media);
        }
        *self.total.lock() = None;
        for (temp, place) in ready {
            temp.move_to(&place)?;
        }
        save(&folder, &index)?;
        drop(held);
        self.tell_changed(&to);
        if is_back {
            self.tell_removed(thread);
        }
        Ok(copied)
    }

    /// Takes everything of `owner` out.
    pub fn remove_all(&self, owner: &MediaOwner) -> Result<(), MediaError> {
        let folder = self.folder(owner)?;
        let lock = self.lock(owner);
        let _held = lock.lock();
        if let MediaOwner::Draft(draft) = owner {
            self.drafts_in_use.lock().remove(draft);
        }
        *self.total.lock() = None;
        remove_flat(&folder)?;
        self.tell_changed(owner);
        Ok(())
    }

    /// A window still has these drafts, saved with the text of a composer that may not be open: they stay in this run.
    pub fn keep_drafts(&self, drafts: Vec<String>) {
        self.drafts_in_use.lock().extend(drafts);
        self.are_drafts_known.store(true, Ordering::Release);
    }

    pub(super) fn folder(&self, owner: &MediaOwner) -> Result<PathBuf, MediaError> {
        let media = self.dirs.media_dir();
        match owner {
            MediaOwner::Thread(thread) if is_uuid(&thread.0) => Ok(media.join(&thread.0)),
            MediaOwner::Draft(draft) if is_uuid(draft) => {
                self.drafts_in_use.lock().insert(draft.clone());
                Ok(media.join(DRAFTS).join(draft))
            }
            _ => Err(MediaError::UnknownOwner),
        }
    }

    /// The folder of an owner, made when it is not there.
    fn make_folder(&self, owner: &MediaOwner) -> Result<PathBuf, MediaError> {
        let folder = self.folder(owner)?;
        ensure_private_dir(&self.dirs.media_dir())?;
        ensure_private_dir(&folder)?;
        if is_folder(&folder) { Ok(folder) } else { Err(MediaError::UnknownOwner) }
    }

    /// A file to write to before it has its place. The first one of a run removes what a run that was killed left behind.
    fn new_temp(&self) -> io::Result<Temp> {
        let folder = self.dirs.media_dir().join(TEMP);
        ensure_private_dir(&folder)?;
        if !is_folder(&folder) {
            return Err(io::Error::other("not a folder of the store"));
        }
        self.is_temp_empty.call_once(|| {
            for left in std::fs::read_dir(&folder).into_iter().flatten().flatten() {
                let _ = std::fs::remove_file(left.path());
            }
        });
        Temp::create(&folder)
    }

    pub(super) fn lock(&self, owner: &MediaOwner) -> Arc<Mutex<()>> {
        let mut locks = self.locks.lock();
        locks.retain(|_, lock| Arc::strong_count(lock) > 1);
        locks.entry(owner.clone()).or_default().clone()
    }

    /// Keeps every copy for `owner` waiting while `work` runs.
    #[cfg(test)]
    pub(crate) fn hold_for_test(&self, owner: &MediaOwner, work: impl FnOnce()) {
        let lock = self.lock(owner);
        let _held = lock.lock();
        work();
    }

    /// Reads `from` into a new file for the owner.
    fn take_in(&self, owner: &MediaOwner, from: &mut impl Read, new: &NewMedia) -> Result<Taken, MediaError> {
        self.make_folder(owner)?;
        let mut start = Vec::new();
        from.by_ref().take(header::MAGIC_BYTES as u64).read_to_end(&mut start)?;
        if Format::of(&start).is_some() {
            // Whole, as its frames are counted to the end.
            from.by_ref().take(PICTURE_BYTES + 1 - start.len() as u64).read_to_end(&mut start)?;
            if start.len() as u64 > PICTURE_BYTES && new.only_pictures {
                return Err(MediaError::PictureTooLarge);
            }
        }
        let picture = Some(&start).filter(|s| s.len() as u64 <= PICTURE_BYTES).and_then(|s| header::read(s));
        if picture.is_none() && new.only_pictures {
            return Err(MediaError::NotAPicture);
        }
        let mut temp = self.new_temp()?;
        let mut hash = Sha256::new();
        let mut size = start.len() as u64;
        temp.write(&start)?;
        hash.update(&start);
        let mut rest = from.take(FILE_BYTES + 1 - size);
        let mut buffer = vec![0; 64 * 1024];
        loop {
            let len = match rest.read(&mut buffer) {
                Ok(0) => break,
                Ok(len) => len,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => return Err(e.into()),
            };
            temp.write(&buffer[..len])?;
            hash.update(&buffer[..len]);
            size += len as u64;
        }
        if size > FILE_BYTES {
            return Err(MediaError::FileTooLarge);
        }
        Ok(Taken { temp, size, sha256: hex(&hash.finalize()), picture })
    }

    /// Gives a file that was read in its name and its id.
    fn keep(
        &self,
        owner: &MediaOwner,
        taken: Taken,
        new: NewMedia,
        source_path: Option<String>,
        mark: Option<String>,
    ) -> Result<ChatMedia, MediaError> {
        let folder = self.folder(owner)?;
        let name = safe_file_name(&new.name);
        let Taken { temp, size, sha256, picture } = taken;
        let media = ChatMedia {
            id: MediaId::new(),
            mime: picture.map_or_else(|| mime_of_name(&name), |p| p.format.mime()).to_string(),
            size,
            width: picture.map(|p| p.width),
            height: picture.map(|p| p.height),
            frames: picture.map(|p| p.frames).filter(|n| *n > 1),
            kind: if picture.is_some_and(is_drawable) { MediaKind::Image } else { MediaKind::File },
            origin: new.origin,
            source_path,
            src: new.src,
            from_internet: mark.is_some(),
            name,
            sha256,
        };
        let known = || file_with(&folder, &media.sha256).filter(|file| is_file_of(&folder.join(file), size));
        if known().is_none() {
            self.make_room(owner, size, is_automatic(media.origin))?;
        }
        let lock = self.lock(owner);
        let held = lock.lock();
        let mut index = self.load(owner, &folder)?;
        let known = known();
        if let (MediaOwner::Draft(_), None) = (owner, &known)
            && size_of(&folder) + size > DRAFT_BYTES
        {
            return Err(MediaError::DraftFull);
        }
        let extension = || picture.map_or_else(|| extension_of(&media.name), |p| p.format.extension().to_string());
        let file = known.clone().unwrap_or_else(|| format!("{}.{}", media.sha256, extension()));
        if known.is_none() {
            temp.move_to(&folder.join(&file))?;
            self.total.lock().iter_mut().for_each(|total| *total += size);
        } else {
            touch(&folder.join(&file));
        }
        let is_back = bring_back(&mut index, &file);
        let entry = Entry { file, media: media.clone(), mark, removed: None, at: Some(now_ms()), is_kept: false };
        index.insert(media.id.0.clone(), json!(entry));
        save(&folder, &index)?;
        drop(held);
        self.tell_changed(owner);
        if let (true, MediaOwner::Thread(thread)) = (is_back, owner) {
            self.tell_removed(thread);
        }
        Ok(media)
    }

    /// The index of an owner. An unreadable one is an error, a damaged one is empty: its entries come back from the log.
    pub(super) fn load(&self, owner: &MediaOwner, folder: &Path) -> Result<Index, MediaError> {
        let text = match retry_transient(|| std::fs::read(folder.join(INDEX))) {
            Ok(text) => text,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Index::new()),
            Err(e) => return Err(e.into()),
        };
        match serde_json::from_slice(&text) {
            Ok(Value::Object(mut whole)) => match whole.remove("items") {
                Some(Value::Object(items)) => return Ok(items),
                _ => drop(self.searched.lock().remove(owner)),
            },
            _ => drop(self.searched.lock().remove(owner)),
        }
        Ok(Index::new())
    }

    /// Adds the entries that the log of a thread has and the index lost. Once in a run; whether it looked.
    pub(super) fn find_lost(&self, owner: &MediaOwner, folder: &Path, index: &mut Index) -> bool {
        let MediaOwner::Thread(thread) = owner else { return false };
        if !self.searched.lock().insert(owner.clone()) {
            return false;
        }
        let Ok(page) = read_page(&self.dirs, thread, None, usize::MAX) else { return false };
        let mut is_found = false;
        for (at, media) in page.events.iter().flat_map(|e| media_of(&e.event).into_iter().map(|media| (e.at, media))) {
            if index.contains_key(&media.id.0) || !is_uuid(&media.id.0) {
                continue;
            }
            let file = file_with(folder, &media.sha256);
            // Without its copy it still leads to the original.
            let file = file.unwrap_or_else(|| format!("{}.{}", media.sha256, extension_of(&media.name)));
            let entry = Entry { file, media: media.clone(), mark: None, removed: None, at: Some(at), is_kept: false };
            index.insert(media.id.0.clone(), json!(entry));
            is_found = true;
        }
        if is_found {
            let _ = save(folder, index);
        }
        is_found
    }

    /// Removes the copies that other programs opened long ago. A folder with a file that can be written holds work of the user,
    /// who saved it over the copy or beside it: it stays.
    pub(super) fn sweep_opened(&self) {
        let Ok(entries) = std::fs::read_dir(self.dirs.media_open_dir()) else { return };
        for entry in entries.flatten().filter(|e| e.file_name().to_str().is_some_and(is_uuid)) {
            if is_older(&entry.path(), OPENED_FOR) && is_folder(&entry.path()) {
                let _ = remove_opened(&entry.path());
            }
        }
    }
}

/// The copy of `stored`, open.
pub(super) fn open_copy(stored: &StoredMedia) -> Result<File, MediaError> {
    Ok(open_no_wait(stored.copy()?)?)
}

/// What the store has of an attachment.
fn copies(attachment: &Attachment) -> impl Iterator<Item = &ChatMedia> {
    attachment.media.iter().chain(&attachment.small)
}

/// Every picture and file an event shows.
fn media_of(event: &ThreadEvent) -> Vec<&ChatMedia> {
    match event {
        ThreadEvent::UserMessage { attachments, .. } => attachments.iter().flat_map(copies).collect(),
        ThreadEvent::QueueChanged { items } => items.iter().flat_map(|m| &m.attachments).flat_map(copies).collect(),
        ThreadEvent::ItemStarted { item } | ThreadEvent::ItemCompleted { item } => item.body.media().iter().collect(),
        _ => Vec::new(),
    }
}

/// Whether the chat can draw it without taking the memory of the window.
pub(crate) fn is_drawable(picture: Picture) -> bool {
    let pixels = u64::from(picture.width) * u64::from(picture.height);
    pixels <= PICTURE_PIXELS && (picture.frames == 1 || pixels.saturating_mul(u64::from(picture.frames)) <= MOVING_PIXELS)
}

/// The original of `media`, while it still has the same content.
pub(super) fn original_of(media: &ChatMedia, place: &MediaPlace) -> Option<String> {
    let (Resolved::Inside(real) | Resolved::Outside(real)) =
        resolve_local(media.source_path.as_deref()?, &place.base, &place.roots)
    else {
        return None;
    };
    let mut file = open_resolved(&real).ok().filter(|file| file.size() == media.size)?;
    let mut hash = Sha256::new();
    let mut buffer = vec![0; 64 * 1024];
    let mut left = media.size + 1;
    loop {
        let len = file.read(&mut buffer).ok()?;
        if len == 0 {
            break;
        }
        // One that grows is another one.
        left = left.checked_sub(len as u64)?;
        hash.update(&buffer[..len]);
    }
    (hex(&hash.finalize()) == media.sha256 && file.is_unchanged()).then(|| shown_path(&real))
}

/// Marks a file, like [`mark::write`].
type MarkWriter = fn(&Path, Option<&str>) -> io::Result<()>;

/// Writes the copy of `stored` to the new file `to` at `path`, with its mark. A file that is not whole is removed.
fn copy_out(
    stored: &StoredMedia,
    mut to: File,
    path: &Path,
    write_mark: impl FnOnce(&Path, Option<&str>) -> io::Result<()>,
) -> Result<(), MediaError> {
    let copy = || -> Result<(), MediaError> {
        let from = open_no_wait(stored.copy()?)?;
        if io::copy(&mut from.take(FILE_BYTES), &mut to)? != stored.media.size {
            return Err(MediaError::Gone);
        }
        drop(to);
        if stored.media.from_internet {
            write_mark(path, stored.mark.as_deref())?;
        }
        Ok(())
    };
    let done = copy();
    if done.is_err() {
        let _ = std::fs::remove_file(path);
    }
    done
}

/// The content of `file` is there again, so no entry that leads to it says any more why it was gone. Whether one did.
fn bring_back(index: &mut Index, file: &str) -> bool {
    let mut is_back = false;
    for entry in index.values_mut().filter(|entry| entry["file"].as_str() == Some(file)) {
        is_back |= entry.as_object_mut().is_some_and(|entry| entry.remove("removed").is_some());
    }
    is_back
}

pub(super) fn save(folder: &Path, index: &Index) -> Result<(), MediaError> {
    let text = json!({ "version": 1, "items": index }).to_string();
    Ok(write_private_file(&folder.join(INDEX), &text)?)
}

/// An entry whose file name is one this module writes: a changed index leads to no other file.
pub(super) fn entry_of(value: &Value) -> Option<Entry> {
    serde_json::from_value::<Entry>(value.clone()).ok().filter(|entry| is_store_name(&entry.file))
}

pub(super) fn is_store_name(name: &str) -> bool {
    name.split_once('.').is_some_and(|(sha, extension)| is_sha256(sha) && is_extension(extension))
}

fn is_sha256(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn is_extension(text: &str) -> bool {
    (1..=8).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

/// The extension a stored file gets.
fn extension_of(name: &str) -> String {
    let extension = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase());
    extension.filter(|e| is_extension(e)).unwrap_or_else(|| "bin".to_string())
}

/// The file in `folder` with this content.
fn file_with(folder: &Path, sha256: &str) -> Option<String> {
    if !is_sha256(sha256) {
        return None;
    }
    let names = std::fs::read_dir(folder).ok()?.flatten().filter_map(|e| e.file_name().into_string().ok());
    names.into_iter().find(|name| name.starts_with(sha256) && is_store_name(name))
}

/// Whether `path` is a file of this size, not a link to one.
pub(super) fn is_file_of(path: &Path, size: u64) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|about| about.is_file() && about.len() == size)
}

/// Whether `path` is a folder, not a link to one.
pub(super) fn is_folder(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|about| about.is_dir())
}

/// Whether nothing changed at `path` for this long.
pub(super) fn is_older(path: &Path, than: Duration) -> bool {
    let changed = std::fs::symlink_metadata(path).and_then(|about| about.modified()).ok();
    changed.and_then(|at| at.elapsed().ok()).is_some_and(|age| age > than)
}

/// Makes a file new again that the chat shows once more: the sweep goes by its age.
fn touch(path: &Path) {
    let _ = std::fs::OpenOptions::new().write(true).open(path).and_then(|file| file.set_modified(SystemTime::now()));
}

fn size_of(folder: &Path) -> u64 {
    let files = std::fs::read_dir(folder).into_iter().flatten().flatten();
    files.filter(|e| e.file_name().to_str().is_some_and(is_store_name)).filter_map(|e| e.metadata().ok()).map(|m| m.len()).sum()
}

pub(super) fn remove_if_there(path: &Path) -> io::Result<()> {
    match std::fs::remove_file(path) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// Removes a folder and the files in it. It has no folders of its own, so nothing is removed through a link.
pub(super) fn remove_flat(folder: &Path) -> io::Result<()> {
    match std::fs::symlink_metadata(folder) {
        Ok(about) if about.is_dir() => {}
        Ok(_) => return Err(io::Error::other("not a folder of the store")),
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    }
    for entry in std::fs::read_dir(folder)?.flatten() {
        retry_transient(|| remove_if_there(&entry.path()))?;
    }
    retry_transient(|| std::fs::remove_dir(folder))
}

/// Removes the folder of an opened copy, unless something in it can be written.
fn remove_opened(folder: &Path) -> io::Result<()> {
    let files: Vec<_> = std::fs::read_dir(folder)?.collect::<Result<_, _>>()?;
    for file in &files {
        if !file.metadata()?.permissions().readonly() {
            return Ok(());
        }
    }
    for file in files {
        // Windows removes no file that can only be read.
        #[cfg(windows)]
        set_read_only(&file.path(), false)?;
        std::fs::remove_file(file.path()).inspect_err(|_| {
            // A program still has it open: the next sweep must not take it for the user's work.
            let _ = set_read_only(&file.path(), true);
        })?;
    }
    std::fs::remove_dir(folder)
}

/// Clears it on Windows only, where it is one flag.
fn set_read_only(path: &Path, is_read_only: bool) -> io::Result<()> {
    let mut permissions = std::fs::metadata(path)?.permissions();
    permissions.set_readonly(is_read_only);
    std::fs::set_permissions(path, permissions)
}

fn create_private(path: &Path) -> io::Result<File> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)
}

pub(crate) fn now_ms() -> i64 {
    ms_of(SystemTime::now())
}

pub(super) fn ms_of(time: SystemTime) -> i64 {
    let since = time.duration_since(SystemTime::UNIX_EPOCH).unwrap_or_default();
    i64::try_from(since.as_millis()).unwrap_or(i64::MAX)
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    bytes.iter().fold(String::with_capacity(bytes.len() * 2), |mut out, byte| {
        let _ = write!(out, "{byte:02x}");
        out
    })
}

#[cfg(test)]
#[path = "store_tests.rs"]
mod tests;
