//! What the store has of a thread, for the page Files ([`crate::files`]): the list, what keeps a copy from the sweep, and taking
//! single copies away.
use std::collections::{HashMap, HashSet};
use std::io::Read;

use serde_json::json;

use super::store::{INDEX, entry_of, ms_of, open_copy, original_of, save};
use super::sweep::{RemovedListener, files_in, sha_of};
use super::{MediaError, MediaOwner, MediaPlace, MediaStore, Removal, Resolved, StoredMedia, resolve_local};
use crate::event::ChatMedia;
use crate::ids::{MediaId, ThreadId};

/// A picture or a file of a thread as the page Files lists it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Listed {
    pub media: ChatMedia,
    /// When it came into the chat (ms); of an entry of 1.3.0 when its copy was shown last, and `None` when that is gone too.
    pub at: Option<i64>,
    pub is_there: bool,
    /// Why its copy is gone, when unimux took it away.
    pub removed: Option<Removal>,
}

/// What became of the file a copy was made of.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Original {
    /// It has the content the chat shows.
    Same,
    Changed,
    Gone,
}

impl MediaStore {
    /// Hears of every thread whose pictures and files are others now. It must not call the store back.
    pub(crate) fn on_changed(&self, listener: RemovedListener) {
        *self.on_changed.lock() = Some(listener);
    }

    pub(super) fn tell_changed(&self, owner: &MediaOwner) {
        let MediaOwner::Thread(thread) = owner else { return };
        let listener = self.on_changed.lock().clone();
        if let Some(listener) = listener {
            listener(thread);
        }
    }

    /// The threads that keep something here.
    pub(crate) fn threads_with_files(&self) -> Result<Vec<ThreadId>, MediaError> {
        Ok(self.thread_folders()?)
    }

    /// Everything of `thread`. A damaged index is made again from the log, so it costs this one thread its time and no other.
    pub(crate) fn listed(&self, thread: &ThreadId) -> Result<Vec<Listed>, MediaError> {
        let owner = MediaOwner::from(thread);
        let folder = self.folder(&owner)?;
        let lock = self.lock(&owner);
        let _held = lock.lock();
        // One look at the folder says more than a question for each file, and in a fraction of the time.
        let there: HashMap<String, (u64, i64)> =
            files_in(&folder)?.into_iter().map(|(file, size, at)| (file, (size, ms_of(at)))).collect();
        let mut index = self.load(&owner, &folder)?;
        if index.is_empty() && (!there.is_empty() || folder.join(INDEX).exists()) {
            self.find_lost(&owner, &folder, &mut index);
        }
        let listed = index.values().filter_map(entry_of).map(|entry| {
            let copy = there.get(&entry.file).filter(|(size, _)| *size == entry.media.size);
            let is_there = copy.is_some();
            Listed {
                at: entry.at.or(copy.map(|(_, at)| *at)),
                removed: entry.removed.filter(|_| !is_there),
                media: entry.media,
                is_there,
            }
        });
        Ok(listed.collect())
    }

    /// Keeps the copies `ids` of `thread` from being taken away to save space, or lets them go again.
    pub(crate) fn set_kept(&self, thread: &ThreadId, ids: &HashSet<MediaId>, is_kept: bool) -> Result<(), MediaError> {
        let owner = MediaOwner::from(thread);
        let folder = self.folder(&owner)?;
        let lock = self.lock(&owner);
        let _held = lock.lock();
        let mut index = self.load(&owner, &folder)?;
        let mut is_other = false;
        for id in ids {
            let Some(entry) = index.get_mut(&id.0).and_then(|entry| entry.as_object_mut()) else { continue };
            is_other |= match is_kept {
                true => entry.insert("isKept".into(), json!(true)) != Some(json!(true)),
                false => entry.remove("isKept").is_some(),
            };
        }
        if is_other { save(&folder, &index) } else { Ok(()) }
    }

    /// Deletes the copies `ids` of `thread` for the user. The chat says so in their place, wherever it shows the same content; the
    /// file each was made of is not touched. Answers those that stay, as a message that waits in the queue needs them.
    pub(crate) fn clear_some(&self, thread: &ThreadId, ids: &HashSet<MediaId>) -> Result<Vec<MediaId>, MediaError> {
        let owner = MediaOwner::from(thread);
        let folder = self.folder(&owner)?;
        let waiting = self.waiting(thread)?;
        let (mut files, mut waits, mut is_other) = (HashSet::new(), Vec::new(), false);
        {
            let lock = self.lock(&owner);
            let _held = lock.lock();
            let mut index = self.load(&owner, &folder)?;
            for id in ids {
                let Some(entry) = index.get(&id.0).and_then(entry_of) else { continue };
                if waiting.contains(sha_of(&entry.file)) {
                    waits.push(id.clone());
                    continue;
                }
                if !folder.join(&entry.file).exists() {
                    // Taken away for its space before: from now on it is the user who does not want it.
                    index[&id.0]["removed"] = json!(Removal::User);
                    is_other = true;
                }
                files.insert(entry.file);
            }
            if is_other {
                save(&folder, &index)?;
            }
        }
        let taken =
            self.take_away(thread, Removal::User, |held| held.into_iter().filter(|h| files.contains(&h.file)).collect())?;
        if is_other {
            self.tell_changed(&owner);
            self.tell_removed(thread);
        }
        taken.failed.map_or(Ok(waits), |e| Err(e.into()))
    }

    /// Everything the sweep may take of `thread`, as if there were no room at all.
    #[cfg(test)]
    pub(crate) fn drop_automatic_for_test(&self, thread: &ThreadId) {
        self.take_away(thread, Removal::Space, |held| held.into_iter().filter(|h| h.is_automatic).collect()).unwrap();
    }

    /// The start of a copy, at most `limit` bytes.
    pub(crate) fn read_start(&self, stored: &StoredMedia, limit: u64) -> Result<Vec<u8>, MediaError> {
        let mut start = Vec::new();
        open_copy(stored)?.take(limit).read_to_end(&mut start)?;
        Ok(start)
    }

    /// What became of the file `media` was made of; `None` when it never was a file of the user. Reads the whole file when it is as
    /// large as the copy. `place` leads to no other computer ([`super::Roots::on_this_computer`]).
    pub(crate) fn original(&self, media: &ChatMedia, place: &MediaPlace) -> Option<Original> {
        let source = media.source_path.as_deref()?;
        Some(match resolve_local(source, &place.base, &place.roots) {
            Resolved::Refused(_) => Original::Gone,
            _ if original_of(media, place).is_some() => Original::Same,
            _ => Original::Changed,
        })
    }
}

#[cfg(test)]
#[path = "listed_tests.rs"]
mod tests;
