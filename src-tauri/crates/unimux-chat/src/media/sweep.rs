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
use std::io::{self, BufRead, BufReader, Read};
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::SystemTime;

use serde::Serialize;
use serde_json::{Value, json};

use super::store::{
    DRAFTS, INDEX, Index, OPENED_FOR, entry_of, is_file_of, is_folder, is_older, is_store_name, ms_of, remove_flat,
    remove_if_there, save,
};
use super::{AUTOMATIC_BYTES, CHATS_BYTES, DISK_FREE_BYTES, MIB, MediaError, MediaOwner, MediaStore, Removal};
use crate::event::MediaOrigin;
use crate::ids::{MediaId, ThreadId, is_uuid};
use crate::store::{ThreadIndex, retry_transient};

/// How long something stays that nothing shows.
const UNUSED_FOR: std::time::Duration = OPENED_FOR;
/// How many files that another program holds are waited for in one go; the others get a single try.
const WAITED_FOR: usize = 3;

/// Called with a thread some of whose copies were taken away or came back.
pub(super) type RemovedListener = Arc<dyn Fn(&ThreadId) + Send + Sync>;

/// The limits, smaller in tests.
#[derive(Debug, Clone, Copy)]
pub(super) struct Limits {
    pub automatic: u64,
    /// What goes on top once a chat is over its limit, so that not every new picture takes another one away. More than the
    /// largest picture: one that another program holds leaves room all the same.
    pub automatic_spare: u64,
    pub chats: u64,
    pub disk_free: u64,
    /// The same for the limit of all chats and the disk.
    pub spare: u64,
    pub free_on: fn(&Path) -> Option<u64>,
}

impl Default for Limits {
    fn default() -> Self {
        let (automatic, chats, disk_free) = (AUTOMATIC_BYTES, CHATS_BYTES, DISK_FREE_BYTES);
        Limits { automatic, automatic_spare: automatic / 10, chats, disk_free, spare: 256 * MIB, free_on }
    }
}

/// What the copies of the chats take, in bytes.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaUsage {
    /// What [`MediaStore::clear`] deletes.
    pub bytes: u64,
    /// Of messages that still wait in a queue: it stays.
    pub waiting_bytes: u64,
    /// Of threads that may have been lost with a damaged index: it stays.
    pub lost_bytes: u64,
}

/// A copy in the folder of a thread.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Held {
    pub(super) file: String,
    size: u64,
    /// When it was shown last.
    at: SystemTime,
    pub(super) is_automatic: bool,
}

/// What [`MediaStore::take_away`] did.
#[derive(Default)]
pub(super) struct TakenAway {
    pub(super) freed: u64,
    /// Why some of the copies are still there.
    pub(super) failed: Option<io::Error>,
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
            return self.usage_of(thread);
        }
        let mut usage = MediaUsage::default();
        for thread in self.thread_folders()? {
            if self.may_be_lost(&thread) {
                usage.lost_bytes += size_of(&self.folder(&MediaOwner::from(&thread))?)?;
            } else {
                let own = self.usage_of(&thread)?;
                usage.bytes += own.bytes;
                usage.waiting_bytes += own.waiting_bytes;
            }
        }
        Ok(usage)
    }

    fn usage_of(&self, thread: &ThreadId) -> Result<MediaUsage, MediaError> {
        let waiting = self.waiting(thread)?;
        let mut usage = MediaUsage::default();
        for (file, size, _) in files_in(&self.folder(&MediaOwner::from(thread))?)? {
            *(if waiting.contains(sha_of(&file)) { &mut usage.waiting_bytes } else { &mut usage.bytes }) += size;
        }
        Ok(usage)
    }

    /// What the messages of `thread` that wait in its queue need, by the hash of the content.
    pub(super) fn waiting(&self, thread: &ThreadId) -> io::Result<HashSet<String>> {
        let mut waiting = HashSet::new();
        add_shas(&self.dirs.queue(thread), &mut waiting)?;
        Ok(waiting)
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
            let cleared = self.waiting(thread).map_err(MediaError::from).and_then(|waiting| {
                self.take_away(thread, Removal::User, |held| {
                    held.into_iter().filter(|h| !waiting.contains(sha_of(&h.file))).collect()
                })
            });
            match cleared {
                Ok(taken) => {
                    freed += taken.freed;
                    failed = taken.failed.map(MediaError::from).or(failed);
                }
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

    /// Removes the copies `ids` of a message that left the queue of `thread` unsent, except those that the chat or another
    /// message of the queue shows. The file of the queue has to be saved by now.
    pub(crate) fn drop_unsent(&self, thread: &ThreadId, ids: &[MediaId]) -> Result<(), MediaError> {
        let mut shown = HashSet::new();
        // A message goes from the queue into the log, and the log becomes the older one: in this order none is missed.
        add_shas(&self.dirs.queue(thread), &mut shown)?;
        for file in [self.dirs.log(thread), self.dirs.old_log(thread)] {
            add_shown_shas(&file, &mut shown)?;
        }
        let owner = MediaOwner::from(thread);
        for id in ids {
            if self.get(&owner, id).is_some_and(|stored| !shown.contains(&stored.media.sha256)) {
                self.remove(&owner, id)?;
            }
        }
        Ok(())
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
            // The new picture stays, whatever comes of the older ones: the next one tries again.
            let _ = self.make_room_in(thread, size);
        }
        Ok(())
    }

    /// The limit of one chat.
    fn make_room_in(&self, thread: &ThreadId, size: u64) -> Result<(), MediaError> {
        let owner = MediaOwner::from(thread);
        let folder = self.folder(&owner)?;
        let index = {
            let lock = self.lock(&owner);
            let _held = lock.lock();
            self.load(&owner, &folder)?
        };
        let own: u64 = held_in(&folder, &index)?.iter().filter(|held| held.is_automatic).map(|held| held.size).sum();
        let over = (own + size).saturating_sub(self.limits.automatic);
        if over > 0 {
            self.take_away(thread, Removal::Space, |held| oldest(held, over + self.limits.automatic_spare))?;
        }
        Ok(())
    }

    /// The limit of all chats and the space of the disk. Takes pictures away only when that is enough: those that go for nothing
    /// would be missed all the same. Those of archived threads go first. When the disk is as full after that (a snapshot of the
    /// system may still hold it), none goes for the disk again until it had enough space once.
    fn make_room_for_all(&self, size: u64) -> Result<(), MediaError> {
        let over = |total: u64| (total + size).saturating_sub(self.limits.chats);
        let free = (self.limits.free_on)(&self.dirs.media_dir());
        let short = free.map_or(0, |free| self.limits.disk_free.saturating_sub(free));
        let known = *self.total.lock();
        if short == 0 {
            self.is_disk_stuck.store(false, Ordering::Relaxed);
        }
        if short == 0 && known.is_some_and(|total| over(total) == 0) {
            return Ok(());
        }
        if short > 0 && self.is_disk_stuck.load(Ordering::Relaxed) {
            return Err(MediaError::DiskFull);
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
            freed += self.take_away(&thread, Removal::Space, choose).unwrap_or_default().freed;
        }
        let now = if short > 0 && freed > 0 { (self.limits.free_on)(&self.dirs.media_dir()) } else { None };
        if let (Some(before), Some(now)) = (free, now) {
            // Other programs write meanwhile, so not to the byte.
            if now < self.limits.disk_free && now.saturating_sub(before) < freed / 2 {
                self.is_disk_stuck.store(true, Ordering::Relaxed);
                return Err(MediaError::DiskFull);
            }
        }
        if freed < need { Err(refusal) } else { Ok(()) }
    }

    /// Takes away the copies of `thread` that `choose` names, and notes why. One that cannot go does not stop the others.
    pub(super) fn take_away(
        &self,
        thread: &ThreadId,
        why: Removal,
        choose: impl FnOnce(Vec<Held>) -> Vec<Held>,
    ) -> Result<TakenAway, MediaError> {
        let owner = MediaOwner::from(thread);
        let folder = self.folder(&owner)?;
        let (mut taken, mut held_by_others) = (TakenAway::default(), 0);
        {
            let lock = self.lock(&owner);
            let _held = lock.lock();
            let mut index = self.load(&owner, &folder)?;
            let mut held = held_in(&folder, &index)?;
            // What a damaged index lost would not know why it is gone.
            let is_any_unnamed = {
                let named: HashSet<&str> = index.values().filter_map(|entry| entry["file"].as_str()).collect();
                held.iter().any(|h| !named.contains(h.file.as_str()))
            };
            if is_any_unnamed && self.find_lost(&owner, &folder, &mut index) {
                held = held_in(&folder, &index)?;
            }
            let chosen = choose(held);
            if chosen.is_empty() {
                return Ok(taken);
            }
            let files: HashMap<&str, SystemTime> = chosen.iter().map(|held| (held.file.as_str(), held.at)).collect();
            for entry in index.values_mut() {
                let Some(at) = entry["file"].as_str().and_then(|file| files.get(file)) else { continue };
                entry["removed"] = json!(why);
                // Its copy told when it came, for an entry of 1.3.0.
                if entry["at"].is_null() {
                    entry["at"] = json!(ms_of(*at));
                }
            }
            // First the note: a copy that stays after all says nothing about it.
            save(&folder, &index)?;
            for held in &chosen {
                let remove = || remove_if_there(&folder.join(&held.file));
                match if held_by_others < WAITED_FOR { retry_transient(remove) } else { remove() } {
                    Ok(()) => taken.freed += held.size,
                    Err(e) => {
                        held_by_others += 1;
                        taken.failed = Some(e);
                    }
                }
            }
            self.total.lock().iter_mut().for_each(|total| *total = total.saturating_sub(taken.freed));
        }
        self.tell_changed(&owner);
        if taken.freed > 0 {
            self.tell_removed(thread);
        }
        Ok(taken)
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
        // And one in a folder of the page Files stays.
        let is_held = |entry: &Value| entry_of(entry).is_none_or(|entry| entry.is_kept);
        let unread: HashSet<String> =
            index.values().filter(|e| is_held(e)).filter_map(|e| e["file"].as_str().map(str::to_string)).collect();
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
            self.tell_changed(&owner);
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

    /// Removes the drafts that nobody sent and nobody has open or saved.
    fn sweep_drafts(&self) {
        if !self.are_drafts_known.load(Ordering::Acquire) {
            return;
        }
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
    pub(super) fn thread_folders(&self) -> io::Result<Vec<ThreadId>> {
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
        let is_automatic = entry_of(entry).is_some_and(|entry| is_automatic(entry.media.origin) && !entry.is_kept);
        automatic.entry(file.to_string()).and_modify(|all| *all &= is_automatic).or_insert(is_automatic);
    }
    let held = |(file, size, at)| Held { is_automatic: automatic.get(&file).copied().unwrap_or(false), file, size, at };
    Ok(files_in(folder)?.into_iter().map(held).collect())
}

/// The copies in a folder: names of the store only, and no links. Without the lock of its owner files come and go meanwhile.
pub(super) fn files_in(folder: &Path) -> io::Result<Vec<(String, u64, SystemTime)>> {
    let mut files = Vec::new();
    for entry in entries_of(folder)? {
        let Some(name) = entry.file_name().to_str().filter(|name| is_store_name(name)).map(str::to_string) else { continue };
        match entry.metadata() {
            Ok(about) if about.is_file() => files.push((name, about.len(), about.modified()?)),
            Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
            _ => {}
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

/// Nothing for a folder that is not there, or that goes while it is read. A link to one is not read.
fn entries_of(folder: &Path) -> io::Result<Vec<std::fs::DirEntry>> {
    let read = || match std::fs::symlink_metadata(folder)?.is_dir() {
        true => std::fs::read_dir(folder)?.collect(),
        false => Ok(Vec::new()),
    };
    match read() {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        entries => entries,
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
pub(super) fn sha_of(file: &str) -> &str {
    file.split('.').next().unwrap_or(file)
}

/// Adds every SHA-256 a file writes. Not by its events: one of a later version, or a line that is damaged, counts too.
fn add_shas(path: &Path, shas: &mut HashSet<String>) -> io::Result<()> {
    let Some(mut file) = open_if_there(path)? else { return Ok(()) };
    let (mut buffer, mut run) = (vec![0; 64 * 1024], String::with_capacity(SHA_LEN + 1));
    loop {
        match file.read(&mut buffer) {
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Ok(0) => return Ok(()),
            len => add_shas_in(&buffer[..len?], &mut run, shas),
        }
    }
}

/// [`add_shas`] of a log without what it says about the queue: a line for every change of it, with all that waited then.
fn add_shown_shas(log: &Path, shas: &mut HashSet<String>) -> io::Result<()> {
    const QUEUE: &[u8] = br#""event":{"type":"queueChanged""#;
    // Behind two numbers.
    const START: usize = 100;
    let Some(file) = open_if_there(log)? else { return Ok(()) };
    for line in BufReader::new(file).split(b'\n') {
        let line = line?;
        if !line[..line.len().min(START)].windows(QUEUE.len()).any(|part| part == QUEUE) {
            add_shas_in(&line, &mut String::new(), shas);
        }
    }
    Ok(())
}

fn open_if_there(path: &Path) -> io::Result<Option<File>> {
    match retry_transient(|| File::open(path)) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        file => file.map(Some),
    }
}

const SHA_LEN: usize = 64;

/// `run`: what the bytes before these ended with.
fn add_shas_in(bytes: &[u8], run: &mut String, shas: &mut HashSet<String>) {
    for byte in bytes {
        if matches!(byte, b'0'..=b'9' | b'a'..=b'f') {
            if run.len() <= SHA_LEN {
                run.push(char::from(*byte));
            }
        } else {
            if run.len() == SHA_LEN {
                shas.insert(run.clone());
            }
            run.clear();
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
        let free = (about.f_bavail as u64).saturating_mul(about.f_frsize as u64);
        #[cfg(target_os = "macos")]
        let free = free.max(freeable_on(folder).unwrap_or(0));
        Some(free)
    }
}

/// What macOS makes free for a file the user wants: `statvfs` leaves out what the system clears by itself, like old snapshots.
/// Not every kind of disk answers, some say 0.
#[cfg(target_os = "macos")]
fn freeable_on(folder: &Path) -> Option<u64> {
    use objc2_foundation::{NSArray, NSNumber, NSString, NSURL, NSURLVolumeAvailableCapacityForImportantUsageKey};
    objc2::rc::autoreleasepool(|_| {
        // SAFETY: a constant of the system.
        let key = unsafe { NSURLVolumeAvailableCapacityForImportantUsageKey };
        let url = NSURL::fileURLWithPath(&NSString::from_str(folder.to_str()?));
        let values = url.resourceValuesForKeys_error(&NSArray::from_slice(&[key])).ok()?;
        u64::try_from(values.objectForKey(key)?.downcast_ref::<NSNumber>()?.longLongValue()).ok()
    })
}

#[cfg(test)]
#[path = "sweep_tests.rs"]
mod tests;
