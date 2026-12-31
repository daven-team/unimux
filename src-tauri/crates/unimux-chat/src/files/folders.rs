//! The folders the user sorts the files into, and what they take off the list.
use std::collections::{BTreeMap, HashSet};

use super::book::{FileBook, media_ids, parts_of};
use super::{FileFolder, FilesFile, FolderEdit, MAX_FOLDERS, MAX_LEVELS, NAME_CHARS};
use crate::adapter::{ChatError, ChatErrorCode};
use crate::ids::ThreadId;

pub(crate) const NO_NAME: &str = "Wpisz nazwę folderu.";
pub(crate) const SAME_NAME: &str = "W tym miejscu jest już folder o tej nazwie.";
pub(crate) const TOO_MANY: &str = "Możesz mieć najwyżej 200 folderów.";
pub(crate) const TOO_DEEP: &str = "Foldery mogą leżeć najwyżej na trzech poziomach.";
pub(crate) const NO_FOLDER_THERE: &str = "Tego folderu już nie ma.";
pub(crate) const NOT_SAVED: &str = "Nie udało się tego zapisać. Spróbuj jeszcze raz.";
pub(crate) const WAITS: &str =
    "Ten plik czeka w kolejce z wiadomością. Najpierw usuń tę wiadomość albo poczekaj, aż dotrze do agenta.";
pub(crate) const NOT_DELETED: &str = "Nie udało się usunąć pliku. Może używa go inny program. Spróbuj jeszcze raz.";
pub(crate) const FILE_GONE: &str = "Tego pliku już nie ma.";

pub(crate) fn refused(message: &str, key: &str) -> ChatError {
    ChatError::new(ChatErrorCode::Refused, message).with_key(key)
}

impl FilesFile {
    /// The folder of a row with these ids.
    pub(super) fn folder_of<'a>(&self, thread: &ThreadId, mut ids: impl Iterator<Item = &'a String>) -> Option<&str> {
        if self.placed.is_empty() {
            return None;
        }
        let folder = ids.find_map(|id| self.placed.get(&format!("{thread}/{id}")))?;
        self.folders.iter().find(|known| known.id == *folder).map(|known| known.id.as_str())
    }

    pub(super) fn hides(&self, thread: &ThreadId, id: &str) -> bool {
        !self.hidden.is_empty() && self.hidden.contains(&format!("{thread}/{id}"))
    }

    /// The folder and those above it, itself first; stops at a circle, which only a damaged file has.
    fn way_up<'a>(&'a self, id: &'a str) -> Vec<&'a FileFolder> {
        let mut way: Vec<&FileFolder> = Vec::new();
        let mut next = Some(id);
        while let Some(folder) = next.and_then(|id| self.folders.iter().find(|f| f.id == id)) {
            if way.iter().any(|known| known.id == folder.id) {
                break;
            }
            way.push(folder);
            next = folder.parent_id.as_deref();
        }
        way
    }

    /// The folder and all in it.
    fn branch(&self, id: &str) -> HashSet<String> {
        self.folders.iter().filter(|f| self.way_up(&f.id).iter().any(|above| above.id == id)).map(|f| f.id.clone()).collect()
    }

    fn put(&mut self, edit: FolderEdit) -> Result<FileFolder, ChatError> {
        let name: String =
            edit.name.chars().filter(|c| !c.is_control()).collect::<String>().trim().chars().take(NAME_CHARS).collect();
        if name.is_empty() {
            return Err(refused("no name", NO_NAME));
        }
        let above = match &edit.parent_id {
            None => 0,
            Some(parent) if self.folders.iter().any(|f| f.id == *parent) => self.way_up(parent).len(),
            Some(_) => return Err(refused("no such folder", NO_FOLDER_THERE)),
        };
        let is_same = |f: &FileFolder| f.parent_id == edit.parent_id && f.name.to_lowercase() == name.to_lowercase();
        if self.folders.iter().any(|f| is_same(f) && Some(&f.id) != edit.id.as_ref()) {
            return Err(refused("the name is taken", SAME_NAME));
        }
        let Some(id) = edit.id else {
            if self.folders.len() >= MAX_FOLDERS {
                return Err(refused("too many folders", TOO_MANY));
            }
            if above >= MAX_LEVELS {
                return Err(refused("too deep", TOO_DEEP));
            }
            let folder = FileFolder { id: uuid::Uuid::new_v4().to_string(), name, parent_id: edit.parent_id };
            self.folders.push(folder.clone());
            return Ok(folder);
        };
        let branch = self.branch(&id);
        let own = self.way_up(&id).len();
        let height = branch.iter().map(|inner| self.way_up(inner).len() + 1 - own).max().unwrap_or(1);
        if above + height > MAX_LEVELS || edit.parent_id.as_ref().is_some_and(|parent| branch.contains(parent)) {
            return Err(refused("too deep", TOO_DEEP));
        }
        let folder = self.folders.iter_mut().find(|f| f.id == id).ok_or_else(|| refused("no such folder", NO_FOLDER_THERE))?;
        (folder.name, folder.parent_id) = (name, edit.parent_id);
        Ok(folder.clone())
    }
}

impl FileBook {
    pub(super) fn filed(&self) -> FilesFile {
        self.filed.lock().get_or_insert_with(|| FilesFile::load(&self.dirs)).clone()
    }

    /// Changes the file; what cannot be saved did not happen.
    pub(super) fn edit<T>(&self, change: impl FnOnce(&mut FilesFile) -> Result<T, ChatError>) -> Result<T, ChatError> {
        let mut held = self.filed.lock();
        let mut file = held.take().unwrap_or_else(|| FilesFile::load(&self.dirs));
        let before = file.clone();
        let done = change(&mut file).and_then(|done| match file == before {
            true => Ok(done),
            false => file.save(&self.dirs).map(|()| done).map_err(|e| refused(&e.to_string(), NOT_SAVED)),
        });
        *held = Some(if done.is_ok() { file } else { before });
        done
    }

    #[cfg(test)]
    pub(super) fn edit_for_test(&self, change: impl FnOnce(&mut FilesFile)) {
        self.edit(|file| {
            change(file);
            Ok(())
        })
        .unwrap();
    }

    pub fn save_folder(&self, edit: FolderEdit) -> Result<FileFolder, ChatError> {
        self.edit(|file| file.put(edit))
    }

    /// Removes a folder and those in it. Their files stay, in no folder.
    pub fn remove_folder(&self, id: &str) -> Result<(), ChatError> {
        let freed = self.edit(|file| {
            let branch = file.branch(id);
            if branch.is_empty() {
                return Err(refused("no such folder", NO_FOLDER_THERE));
            }
            file.folders.retain(|f| !branch.contains(&f.id));
            let freed: Vec<String> =
                file.placed.iter().filter(|(_, folder)| branch.contains(*folder)).map(|(id, _)| id.clone()).collect();
            file.placed.retain(|_, folder| !branch.contains(folder));
            Ok(freed)
        })?;
        self.keep(freed.iter().filter_map(|id| parts_of(id)).map(|(thread, rest)| (thread, vec![rest.to_string()])), false);
        Ok(())
    }

    /// Whether the store may take the copies of these files away. One that cannot be told is only less safe from the sweep.
    fn keep(&self, files: impl IntoIterator<Item = (ThreadId, Vec<String>)>, is_kept: bool) {
        let mut by_thread: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for (thread, ids) in files {
            by_thread.entry(thread.0).or_default().extend(ids);
        }
        for (thread, ids) in by_thread {
            let _ = self.media.set_kept(&ThreadId(thread), &media_ids(&ids), is_kept);
        }
    }

    /// The rows of `ids`, each with all its ids; those nothing knows are left out.
    fn rows_named(&self, ids: &[String]) -> Vec<(ThreadId, Vec<String>)> {
        let known = |id: &String| {
            let (thread, rest) = parts_of(id)?;
            let ids = self.ids_of(&thread, rest)?;
            Some((thread, ids))
        };
        ids.iter().filter_map(known).collect()
    }

    /// Puts files into a folder, or out of every one. `is_known`: whether a thread is still there; what is left of others goes.
    pub fn place(&self, ids: &[String], folder: Option<&str>, is_known: impl Fn(&ThreadId) -> bool) -> Result<(), ChatError> {
        let rows = self.rows_named(ids);
        if rows.is_empty() && !ids.is_empty() {
            return Err(refused("no such file", FILE_GONE));
        }
        if folder.is_some() {
            // First, so that a file in a folder is never one that the sweep may take.
            self.keep(rows.clone(), true);
        }
        self.edit(|file| {
            if folder.is_some_and(|folder| !file.folders.iter().any(|f| f.id == folder)) {
                return Err(refused("no such folder", NO_FOLDER_THERE));
            }
            file.placed.retain(|id, _| parts_of(id).is_some_and(|(thread, _)| is_known(&thread)));
            file.hidden.retain(|id| parts_of(id).is_some_and(|(thread, _)| is_known(&thread)));
            for (thread, ids) in &rows {
                for id in ids {
                    file.placed.remove(&format!("{thread}/{id}"));
                }
                if let Some(folder) = folder {
                    file.placed.insert(format!("{thread}/{}", ids[0]), folder.to_string());
                }
            }
            Ok(())
        })?;
        if folder.is_none() {
            self.keep(rows, false);
        }
        Ok(())
    }

    /// Takes files off the list. Of a picture or file of a chat the copy goes, which the chat says in its place. A file of a project
    /// is only hidden, and so is the copy the chat has of it: nothing is deleted then.
    pub fn forget(&self, ids: &[String]) -> Result<(), ChatError> {
        let rows = self.rows_named(ids);
        if rows.is_empty() && !ids.is_empty() {
            return Err(refused("no such file", FILE_GONE));
        }
        let (of_projects, of_chats): (Vec<_>, Vec<_>) = rows.into_iter().partition(|(_, ids)| ids[0].starts_with("made/"));
        let mut failure = None;
        for (thread, ids) in &of_chats {
            match self.media.clear_some(thread, &media_ids(ids)) {
                Ok(waits) if waits.is_empty() => {}
                Ok(_) => failure = Some(refused("it waits in the queue", WAITS)),
                Err(e) => failure = Some(refused(&e.to_string(), NOT_DELETED)),
            }
        }
        if !of_projects.is_empty() {
            let hidden = of_projects.iter().flat_map(|(thread, ids)| ids.iter().map(move |id| format!("{thread}/{id}")));
            let hidden: Vec<String> = hidden.collect();
            self.edit(|file| {
                for id in hidden {
                    file.placed.remove(&id);
                    if !file.hidden.contains(&id) {
                        file.hidden.push(id);
                    }
                }
                Ok(())
            })?;
        }
        failure.map_or(Ok(()), Err)
    }

    pub(super) fn show_again(&self, ids: &[String]) {
        if ids.is_empty() || self.filed().hidden.iter().all(|hidden| !ids.contains(hidden)) {
            return;
        }
        let _ = self.edit(|file| {
            file.hidden.retain(|hidden| !ids.contains(hidden));
            Ok(())
        });
    }
}
