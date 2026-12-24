//! The space the copies take: how much it is, its limits, and what may be taken away.
//!
//! - A picture that came by itself ([`is_automatic`]) goes when the limits are reached, the oldest first. What the user attached,
//!   what an agent handed over and what a provider made goes only on the order of the user ([`MediaStore::clear`]).
//! - Its entry stays and says why it is gone ([`Removal`]), so the chat can tell.
//! - What no thread shows any more goes after a week: the folder of a thread that is not in the index and has no log, the files
//!   whose events went with the oldest part of a log, and drafts nobody sent.
//! - Whether a thread is gone is known only while the index is sound ([`ThreadIndex::is_sound`]). Until then nothing of any thread
//!   goes by itself, except what a chat has above its own limit.
//! - Nothing here follows a link.
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{self, Read};
use std::path::Path;
use std::sync::Arc;
use std::time::SystemTime;

use serde::Serialize;
use serde_json::{Value, json};

use super::store::{
    DRAFTS, INDEX, Index, OPENED_FOR, entry_of, is_file_of, is_folder, is_older, is_store_name, remove_flat, remove_if_there,
    save,
};
use super::{AUTOMATIC_BYTES, CHATS_BYTES, DISK_FREE_BYTES, MIB, MediaError, MediaOwner, MediaStore, Removal};
use crate::event::MediaOrigin;
use crate::ids::{MediaId, ThreadId, is_uuid};
use crate::store::{ThreadIndex, retry_transient};

/// How long something stays that nothing shows.
const UNUSED_FOR: std::time::Duration = OPENED_FOR;

/// Called with a thread some of whose copies were taken away or came back.
pub(super) type RemovedListener = Arc<dyn Fn(&ThreadId) + Send + Sync>;

/// The limits, smaller in tests.
#[derive(Debug, Clone, Copy)]
pub(super) struct Limits {
    pub automatic: u64,
    pub chats: u64,
    pub disk_free: u64,
    /// What goes on top once something has to go for the limit of all chats, so that not every new picture searches them all.
    pub spare: u64,
    pub free_on: fn(&Path) -> Option<u64>,
}

impl Default for Limits {
    fn default() -> Self {
        let (automatic, chats, disk_free) = (AUTOMATIC_BYTES, CHATS_BYTES, DISK_FREE_BYTES);
        Limits { automatic, chats, disk_free, spare: 256 * MIB, free_on }
    }
}

/// What the copies of the chats take, in bytes.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaUsage {
    /// What [`MediaStore::clear`] deletes.
    pub bytes: u64,
    /// Of threads that may have been lost with a damaged index: it stays.
    pub lost_bytes: u64,
}

/// A copy in the folder of a thread.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Held {
    file: String,
    size: u64,
    /// When it was shown last.
    at: SystemTime,
    is_automatic: bool,
}

/// Whether it came into the chat without anybody choosing it.
pub(super) fn is_automatic(origin: MediaOrigin) -> bool {
    match origin {
        MediaOrigin::ToolResult | MediaOrigin::Viewed | MediaOrigin::Answer => true,
        MediaOrigin::HandedOver | MediaOrigin::Generated | MediaOrigin::User => false,
    }
}

impl MediaStore {
    /// Hears of every thread whose [`Self::removed`] changed. No lock is held then.
    pub fn on_removed(&self, listener: Arc<dyn Fn(&ThreadId) + Send + Sync>) {
        *self.on_removed.lock() = Some(listener);
    }

    pub(super) fn tell_removed(&self, thread: &ThreadId) {
        let listener = self.on_removed.lock().clone();
        if let Some(listener) = listener {
            listener(thread);
        }
    }

    /// What `thread` keeps, or all chats without one.
    pub fn usage(&self, thread: Option<&ThreadId>) -> Result<MediaUsage, MediaError> {
        if let Some(thread) = thread {
            let bytes = size_of(&self.folder(&MediaOwner::from(thread))?)?;
            return Ok(MediaUsage { bytes, lost_bytes: 0 });
        }
        let mut usage = MediaUsage::default();
        for thread in self.thread_folders()? {
            let bytes = size_of(&self.folder(&MediaOwner::from(&thread))?)?;
            *(if self.may_be_lost(&thread) { &mut usage.lost_bytes } else { &mut usage.bytes }) += bytes;
        }
        Ok(usage)
    }

    /// Deletes the copies `thread` keeps, or those of all chats, for the user. A message that still waits in a queue keeps its
    /// own, and so does a thread that may be lost. Answers how many bytes went; after an error the rest was tried all the same.
    pub fn clear(&self, thread: Option<&ThreadId>) -> Result<u64, MediaError> {
        let threads = match thread {
            Some(thread) => vec![thread.clone()],
            None => self.thread_folders()?.into_iter().filter(|thread| !self.may_be_lost(thread)).collect(),
        };
        let (mut freed, mut failed) = (0, None);
        for thread in &threads {
            let mut waiting = HashSet::new();
            let cleared = add_shas(&self.dirs.queue(thread), &mut waiting).map_err(MediaError::from).and_then(|()| {
                self.take_away(thread, Removal::User, |held| {
                    held.into_iter().filter(|h| !waiting.contains(sha_of(&h.file))).collect()
                })
            });
            match cleared {
                Ok(bytes) => freed += bytes,
                Err(e) => failed = Some(e),
            }
        }
        failed.map_or(Ok(freed), Err)
    }

    /// The copies of `thread` that unimux took away, for the cards that still name them.
    pub fn removed(&self, thread: &ThreadId) -> Result<HashMap<MediaId, Removal>, MediaError> {
        let owner = MediaOwner::from(thread);
        let folder = self.folder(&owner)?;
        let lock = self.lock(&owner);
        let _held = lock.lock();
        let gone = |(id, entry): (String, Value)| {
            let entry = entry_of(&entry)?;
            let removed = entry.removed.filter(|_| !is_file_of(&folder.join(&entry.file), entry.media.size))?;
            Some((MediaId(id), removed))
        };
        Ok(self.load(&owner, &folder)?.into_iter().filter_map(gone).collect())
    }

    /// Clears up what nothing shows any more, and what is above the limit of all chats.
    pub fn sweep(&self) {
        self.sweep_opened();
        self.sweep_drafts();
        let Some(threads) = self.threads.as_ref().filter(|threads| threads.is_sound()) else { return };
        for thread in self.thread_folders().unwrap_or_default() {
            let _ = match threads.get(&thread) {
                Some(_) => self.drop_unshown(&thread),
                None => self.drop_unknown(threads, &thread),
            };
        }
        *self.total.lock() = None;
        let _ = self.make_room_for_all(0);
    }

    /// Makes room for `size` more bytes, or says why there is none.
    pub(super) fn make_room(&self, owner: &MediaOwner, size: u64, is_automatic: bool) -> Result<(), MediaError> {
        self.make_room_for_all(size)?;
        if let (MediaOwner::Thread(thread), true) = (owner, is_automatic) {
            let folder = self.folder(owner)?;
            let index = {
                let lock = self.lock(owner);
                let _held = lock.lock();
                self.load(owner, &folder)?
            };
            let own: u64 = held_in(&folder, &index)?.iter().filter(|held| held.is_automatic).map(|held| held.size).sum();
            let over = (own + size).saturating_sub(self.limits.automatic);
            if over > 0 {
                self.take_away(thread, Removal::Space, |held| oldest(held, over))?;
            }
        }
        Ok(())
    }

    /// The limit of all chats and the space of the disk. Takes pictures away only when that is enough: those that go for nothing
    /// would be missed all the same. Those of archived threads go first.
    fn make_room_for_all(&self, size: u64) -> Result<(), MediaError> {
        let over = |total: u64| (total + size).saturating_sub(self.limits.chats);
        let free = (self.limits.free_on)(&self.dirs.media_dir());
        let short = free.map_or(0, |free| self.limits.disk_free.saturating_sub(free));
        let known = *self.total.lock();
        if short == 0 && known.is_some_and(|total| over(total) == 0) {
            return Ok(());
        }
        let total = self.count()?;
        *self.total.lock() = Some(total);
        let need = over(total).max(short);
        if need == 0 {
            return Ok(());
        }
        let refusal = if short > 0 { MediaError::DiskFull } else { MediaError::NoRoom };
        let Some(threads) = self.threads.as_ref().filter(|threads| threads.is_sound()) else { return Err(refusal) };
        let mut automatic = Vec::new();
        for thread in self.thread_folders()? {
            let Some(archived) = threads.get(&thread).map(|t| t.archived) else { continue };
            let owner = MediaOwner::from(&thread);
            let folder = self.folder(&owner)?;
            let lock = self.lock(&owner);
            let _held = lock.lock();
            let Ok(index) = self.load(&owner, &folder) else { continue };
            let held = held_in(&folder, &index)?.into_iter().filter(|held| held.is_automatic);
            automatic.extend(held.map(|held| (!archived, held.at, held.size, held.file, thread.clone())));
        }
        if automatic.iter().map(|(_, _, size, ..)| size).sum::<u64>() < need {
            return Err(refusal);
        }
        automatic.sort();
        let (mut left, mut chosen) = (need + self.limits.spare, HashMap::<ThreadId, HashSet<String>>::new());
        for (_, _, size, file, thread) in automatic {
            if left == 0 {
                break;
            }
            left = left.saturating_sub(size);
            chosen.entry(thread).or_default().insert(file);
        }
        let mut freed = 0;
        for (thread, files) in chosen {
            let choose = |held: Vec<Held>| held.into_iter().filter(|h| h.is_automatic && files.contains(&h.file)).collect();
            freed += self.take_away(&thread, Removal::Space, choose).unwrap_or(0);
        }
        if freed < need { Err(refusal) } else { Ok(()) }
    }

    /// Takes away the copies of `thread` that `choose` names, and notes why. Answers how many bytes went.
    fn take_away(&self, thread: &ThreadId, why: Removal, choose: impl FnOnce(Vec<Held>) -> Vec<Held>) -> Result<u64, MediaError> {
        let owner = MediaOwner::from(thread);
        let folder = self.folder(&owner)?;
        let mut freed = 0;
        let mut failed = None;
        {
            let lock = self.lock(&owner);
            let _held = lock.lock();
            let mut index = self.load(&owner, &folder)?;
            let mut held = held_in(&folder, &index)?;
            // What a damaged index lost would not know why it is gone.
            let is_named = |file: &str| index.values().any(|entry| entry["file"] == json!(file));
            if held.iter().any(|h| !is_named(&h.file)) && self.find_lost(&owner, &folder, &mut index) {
                held = held_in(&folder, &index)?;
            }
            let chosen = choose(held);
            if chosen.is_empty() {
                return Ok(0);
            }
            let files: HashSet<&str> = chosen.iter().map(|held| held.file.as_str()).collect();
            for entry in index.values_mut() {
                if entry["file"].as_str().is_some_and(|file| files.contains(file)) {
                    entry["removed"] = json!(why);
                }
            }
            // First the note: a copy that stays after all says nothing about it.
            save(&folder, &index)?;
            *self.total.lock() = None;
            for held in &chosen {
                match retry_transient(|| remove_if_there(&folder.join(&held.file))) {
                    Ok(()) => freed += held.size,
                    Err(e) => failed = Some(e),
                }
            }
        }
        if freed > 0 {
            self.tell_removed(thread);
        }
        match failed {
            Some(e) => Err(e.into()),
            None => Ok(freed),
        }
    }

    /// Removes the old files of a known thread that none of its events names: a log drops its oldest part when it grows.
    fn drop_unshown(&self, thread: &ThreadId) -> Result<(), MediaError> {
        let owner = MediaOwner::from(thread);
        let folder = self.folder(&owner)?;
        let is_old = |file: &str| is_older(&folder.join(file), UNUSED_FOR);
        if is_missing(&self.dirs.old_log(thread))? || !files_in(&folder)?.iter().any(|(file, ..)| is_old(file)) {
            return Ok(());
        }
        // The newer log first: one that becomes the older one meanwhile is read twice, not missed.
        let mut shown = HashSet::new();
        for file in [self.dirs.log(thread), self.dirs.old_log(thread), self.dirs.queue(thread)] {
            add_shas(&file, &mut shown)?;
        }
        for draft in folders_in(&self.dirs.media_dir().join(DRAFTS))? {
            add_shas(&self.dirs.media_dir().join(DRAFTS).join(draft).join(INDEX), &mut shown)?;
        }
        let lock = self.lock(&owner);
        let _held = lock.lock();
        let mut index = self.load(&owner, &folder)?;
        // One of a later version may say in another way who shows it.
        let unread: HashSet<String> =
            index.values().filter(|e| entry_of(e).is_none()).filter_map(|e| e["file"].as_str().map(str::to_string)).collect();
        *self.total.lock() = None;
        for (file, ..) in files_in(&folder)? {
            if is_old(&file) && !shown.contains(sha_of(&file)) && !unread.contains(&file) {
                retry_transient(|| remove_if_there(&folder.join(&file)))?;
            }
        }
        let known = index.len();
        index.retain(|_, entry| {
            entry_of(entry).is_none_or(|e| shown.contains(sha_of(&e.file)) || is_file_of(&folder.join(&e.file), e.media.size))
        });
        if index.len() < known {
            save(&folder, &index)?;
        }
        Ok(())
    }

    /// Removes the old folder of a thread that is not in the index and has no log either.
    fn drop_unknown(&self, threads: &ThreadIndex, thread: &ThreadId) -> Result<(), MediaError> {
        let owner = MediaOwner::from(thread);
        let folder = self.folder(&owner)?;
        let lock = self.lock(&owner);
        let _held = lock.lock();
        let has_log = !is_missing(&self.dirs.log(thread))? || !is_missing(&self.dirs.old_log(thread))?;
        if has_log || threads.get(thread).is_some() || !is_older(&folder, UNUSED_FOR) {
            return Ok(());
        }
        *self.total.lock() = None;
        Ok(remove_flat(&folder)?)
    }

    /// Removes the drafts that nobody sent and nobody has open.
    fn sweep_drafts(&self) {
        let drafts = self.dirs.media_dir().join(DRAFTS);
        for draft in folders_in(&drafts).unwrap_or_default() {
            let folder = drafts.join(&draft);
            let lock = self.lock(&MediaOwner::Draft(draft.clone()));
            let _held = lock.lock();
            if is_older(&folder, UNUSED_FOR) && !self.drafts_in_use.lock().contains(&draft) {
                *self.total.lock() = None;
                let _ = remove_flat(&folder);
            }
        }
    }

    /// The threads that have a folder here.
    fn thread_folders(&self) -> io::Result<Vec<ThreadId>> {
        Ok(folders_in(&self.dirs.media_dir())?.into_iter().map(ThreadId).collect())
    }

    /// Whether the thread is unknown while the index may have lost some.
    fn may_be_lost(&self, thread: &ThreadId) -> bool {
        self.threads.as_ref().is_some_and(|threads| !threads.is_sound() && threads.get(thread).is_none())
    }

    /// What all copies take, those of drafts too.
    fn count(&self) -> io::Result<u64> {
        let media = self.dirs.media_dir();
        let mut total = 0;
        for folder in [media.clone(), media.join(DRAFTS)] {
            for owner in folders_in(&folder)? {
                total += size_of(&folder.join(owner))?;
            }
        }
        Ok(total)
    }
}

/// The oldest automatic ones that take `need` bytes together.
fn oldest(mut held: Vec<Held>, need: u64) -> Vec<Held> {
    held.retain(|held| held.is_automatic);
    held.sort_by(|a, b| (a.at, &a.file).cmp(&(b.at, &b.file)));
    let mut left = need;
    let is_needed = |held: &Held| {
        let is_needed = left > 0;
        left = left.saturating_sub(held.size);
        is_needed
    };
    held.into_iter().take_while(is_needed).collect()
}

/// The copies in the folder of a thread. One is automatic only when every entry that leads to it is known and is.
fn held_in(folder: &Path, index: &Index) -> io::Result<Vec<Held>> {
    let mut automatic: HashMap<String, bool> = HashMap::new();
    for entry in index.values() {
        let Some(file) = entry["file"].as_str() else { continue };
        let is_automatic = entry_of(entry).is_some_and(|entry| is_automatic(entry.media.origin));
        automatic.entry(file.to_string()).and_modify(|all| *all &= is_automatic).or_insert(is_automatic);
    }
    let held = |(file, size, at)| Held { is_automatic: automatic.get(&file).copied().unwrap_or(false), file, size, at };
    Ok(files_in(folder)?.into_iter().map(held).collect())
}

/// The copies in a folder: names of the store only, and no links.
fn files_in(folder: &Path) -> io::Result<Vec<(String, u64, SystemTime)>> {
    let mut files = Vec::new();
    for entry in entries_of(folder)? {
        let about = entry.metadata()?;
        if let Some(name) = entry.file_name().to_str().filter(|name| is_store_name(name) && about.is_file()) {
            files.push((name.to_string(), about.len(), about.modified()?));
        }
    }
    Ok(files)
}

fn size_of(folder: &Path) -> io::Result<u64> {
    Ok(files_in(folder)?.iter().map(|(_, size, _)| size).sum())
}

/// The folders with the id of a thread or a draft, and no links to one.
fn folders_in(folder: &Path) -> io::Result<Vec<String>> {
    let names = entries_of(folder)?.into_iter().filter_map(|entry| entry.file_name().into_string().ok());
    Ok(names.filter(|name| is_uuid(name) && is_folder(&folder.join(name))).collect())
}

/// Nothing for a folder that is not there. A link to one is not read.
fn entries_of(folder: &Path) -> io::Result<Vec<std::fs::DirEntry>> {
    match std::fs::symlink_metadata(folder) {
        Ok(about) if about.is_dir() => std::fs::read_dir(folder)?.collect(),
        Ok(_) => Ok(Vec::new()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(e),
    }
}

/// Whether nothing is at `path`; an error when nobody can say.
fn is_missing(path: &Path) -> io::Result<bool> {
    match std::fs::symlink_metadata(path) {
        Ok(_) => Ok(false),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(true),
        Err(e) => Err(e),
    }
}

/// The hash of the content in the name of a copy.
fn sha_of(file: &str) -> &str {
    file.split('.').next().unwrap_or(file)
}

/// Adds every SHA-256 a file writes. Not by its events: one of a later version, or a line that is damaged, counts too.
fn add_shas(path: &Path, shas: &mut HashSet<String>) -> io::Result<()> {
    let mut file = match retry_transient(|| File::open(path)) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        file => file?,
    };
    const LEN: usize = 64;
    let (mut buffer, mut run) = (vec![0; 64 * 1024], String::with_capacity(LEN + 1));
    loop {
        let len = match file.read(&mut buffer) {
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            len => len?,
        };
        for byte in &buffer[..len] {
            if matches!(byte, b'0'..=b'9' | b'a'..=b'f') {
                if run.len() <= LEN {
                    run.push(char::from(*byte));
                }
            } else {
                if run.len() == LEN {
                    shas.insert(run.clone());
                }
                run.clear();
            }
        }
        if len == 0 {
            return Ok(());
        }
    }
}

/// How much the user may still write on the disk of `folder`.
fn free_on(folder: &Path) -> Option<u64> {
    #[cfg(windows)]
    {
        use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
        let mut free = 0;
        // SAFETY: the path ends with a zero and lives as long as the call, and `free` is a u64 to write to.
        unsafe { GetDiskFreeSpaceExW(&windows::core::HSTRING::from(folder), Some(&mut free), None, None) }.ok()?;
        Some(free)
    }
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        let path = std::ffi::CString::new(folder.as_os_str().as_bytes()).ok()?;
        let mut about = std::mem::MaybeUninit::<libc::statvfs>::uninit();
        // SAFETY: the path ends with a zero, and `about` is read only after the call says it filled it.
        let about = unsafe { (libc::statvfs(path.as_ptr(), about.as_mut_ptr()) == 0).then(|| about.assume_init()) }?;
        #[allow(clippy::unnecessary_cast)] // The types of the fields differ between the systems.
        Some((about.f_bavail as u64).saturating_mul(about.f_frsize as u64))
    }
}

#[cfg(test)]
#[path = "sweep_tests.rs"]
mod tests;
