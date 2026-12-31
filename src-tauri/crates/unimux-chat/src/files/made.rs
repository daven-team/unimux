//! The files of the project that the agent of a chat made: `<data>/chat/media/<threadId>/made.json`, their paths and no copies.
//! `{ "version": 1, "files": [{ "path": string, "below"?: string, "at": number }] }`
//!
//! Only what lies in the project of the chat on this computer is noted, and [`locate`] looks at each path anew before anything is
//! read or opened: a link that somebody put in its way leads nowhere.
use std::collections::{BTreeMap, HashSet};
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use unimux_core::json_file::{JsonRead, ensure_private_dir, read_json_file, write_private_file};

use crate::event::{FileChangeEntry, FileChangeKind};
use crate::ids::ThreadId;
use crate::marks::refuse_newer;
use crate::media::{MediaPlace, Resolved, hex, resolve_local};
use crate::store::ChatDirs;

const FILE_VERSION: u64 = 1;
/// The newest ones of a chat that are kept.
const MAX_MADE: usize = 2000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Made {
    /// As the user reads it.
    pub path: String,
    /// The same from the folder of the chat or its project on: a file of a worktree lies there once the work is taken over.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub below: Option<String>,
    /// When the agent wrote it last (ms).
    pub at: i64,
}

/// What an agent did to one file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Change {
    pub path: String,
    pub old_path: Option<String>,
    pub kind: FileChangeKind,
    pub at: i64,
}

impl Change {
    pub fn of(entry: &FileChangeEntry, at: i64) -> Change {
        Change { path: entry.path.clone(), old_path: entry.old_path.clone(), kind: entry.kind, at }
    }
}

fn file_of(dirs: &ChatDirs, thread: &ThreadId) -> PathBuf {
    dirs.media_dir().join(&thread.0).join("made.json")
}

/// The part of the id of a file that stands for its path.
pub(crate) fn hash_of(path: &str) -> String {
    let path = if cfg!(target_os = "linux") { path.to_string() } else { path.to_lowercase() };
    hex(&Sha256::digest(path.as_bytes())[..16])
}

/// The files noted for `thread`; what cannot be read is left out.
pub(crate) fn load(dirs: &ChatDirs, thread: &ThreadId) -> Vec<Made> {
    let JsonRead::Value(file) = read_json_file(&file_of(dirs, thread)) else { return Vec::new() };
    let files = file["files"].as_array().into_iter().flatten();
    files.filter_map(|raw| Made::deserialize(raw).ok()).filter(|made| !made.path.is_empty()).collect()
}

/// Notes what a turn did and answers the files that are new in the list. One the agent deleted goes out of it, one it renamed goes
/// by its new name, and an older file of the project that it only changed stays out. Waits for the disk; one caller at a time for a
/// thread. `place` leads to no other computer.
pub(crate) fn note(dirs: &ChatDirs, thread: &ThreadId, place: &MediaPlace, changes: &[Change]) -> io::Result<Vec<Made>> {
    let known = load(dirs, thread);
    let mut files: BTreeMap<String, Made> = known.iter().map(|made| (hash_of(&made.path), made.clone())).collect();
    let mut new = Vec::new();
    // Made in this turn and not at that place any more: a rename that follows says where it went.
    let mut moved = HashSet::new();
    for change in changes {
        let mut was_known = false;
        if let Some(old) = change.old_path.as_deref().map(|old| hash_of(&written(place, old))) {
            was_known = files.remove(&old).is_some() | moved.remove(&old);
        }
        if change.kind == FileChangeKind::Delete {
            files.remove(&hash_of(&written(place, &change.path)));
            continue;
        }
        let Resolved::Inside(real) = resolve_local(&change.path, &place.base, &place.roots) else {
            if change.kind == FileChangeKind::Add || was_known {
                moved.insert(hash_of(&written(place, &change.path)));
            }
            continue;
        };
        let path = place.roots.path_for_user(&real);
        let hash = hash_of(&path);
        if change.kind != FileChangeKind::Add && !was_known && !files.contains_key(&hash) {
            continue;
        }
        let below = place.roots.root_of(&real).and_then(|root| real.strip_prefix(root).ok());
        let made = Made { path, below: below.map(|below| below.to_string_lossy().into_owned()), at: change.at };
        if change.kind == FileChangeKind::Add {
            new.push(made.clone());
        }
        files.insert(hash, made);
    }
    let mut files: Vec<Made> = files.into_values().collect();
    files.sort_by(|a, b| (b.at, &a.path).cmp(&(a.at, &b.path)));
    files.truncate(MAX_MADE);
    let mut before = known;
    before.sort_by(|a, b| (b.at, &a.path).cmp(&(a.at, &b.path)));
    if files != before {
        #[derive(Serialize)]
        struct File<'a> {
            version: u64,
            files: &'a [Made],
        }
        let path = file_of(dirs, thread);
        refuse_newer(&path, FILE_VERSION)?;
        ensure_private_dir(&dirs.media_dir())?;
        ensure_private_dir(path.parent().unwrap_or(Path::new("")))?;
        write_private_file(&path, &serde_json::to_string(&File { version: FILE_VERSION, files: &files })?)?;
    }
    Ok(new)
}

/// `text` as [`Made::path`] writes it, for a file that is gone and cannot be asked.
fn written(place: &MediaPlace, text: &str) -> String {
    let path = place.base.join(text);
    let path = if cfg!(windows) { path.to_string_lossy().replace('/', "\\") } else { path.to_string_lossy().into_owned() };
    path.trim_start_matches(r"\\?\").to_string()
}

/// Where a noted file lies now: at its place, or at the same place in the project when the worktree of the chat is gone. `None`:
/// it was moved, renamed or deleted. Reads the file system.
pub(crate) fn locate(made: &Made, place: &MediaPlace, project: Option<&Path>) -> Option<PathBuf> {
    let inside = |path: &str| match resolve_local(path, &place.base, &place.roots) {
        Resolved::Inside(real) => Some(real),
        _ => None,
    };
    let in_project = || inside(&project?.join(made.below.as_ref()?).to_string_lossy());
    inside(&made.path).or_else(in_project)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::media::Roots;
    use crate::store::test_support::scratch;

    fn place(base: &Path, more: &[&Path]) -> MediaPlace {
        let roots = std::iter::once(base).chain(more.iter().copied()).map(Path::to_path_buf);
        MediaPlace { base: base.to_path_buf(), roots: Roots::new(roots).on_this_computer() }
    }

    fn change(kind: FileChangeKind, path: &str, old: Option<&str>, at: i64) -> Change {
        Change { path: path.into(), old_path: old.map(str::to_string), kind, at }
    }

    #[test]
    fn what_an_agent_makes_is_noted_and_follows_what_it_does_to_it() {
        use FileChangeKind::{Add, Delete, Edit, Rename};
        let dir = tempfile::tempdir().unwrap();
        let (dirs, thread) = scratch();
        let project = std::fs::canonicalize(dir.path()).unwrap();
        let place = place(&project, &[]);
        std::fs::create_dir(project.join("docs")).unwrap();
        for name in ["docs/raport.md", "old.md", "temp.txt", "b.md"] {
            std::fs::write(project.join(name), "x").unwrap();
        }
        let names = |thread: &ThreadId| -> Vec<(String, i64)> {
            load(&dirs, thread).iter().map(|made| (made.below.clone().unwrap().replace('\\', "/"), made.at)).collect()
        };
        let changes = [change(Add, "docs/raport.md", None, 1), change(Edit, "old.md", None, 2), change(Add, "temp.txt", None, 3)];
        assert_eq!(note(&dirs, &thread, &place, &changes).unwrap().len(), 2, "one it only changed is no file it made");
        assert_eq!(names(&thread), [("temp.txt".into(), 3), ("docs/raport.md".into(), 1)]);

        std::fs::remove_file(project.join("temp.txt")).unwrap();
        std::fs::rename(project.join("docs/raport.md"), project.join("docs/wynik.md")).unwrap();
        let old = project.join("docs/raport.md");
        let changes = [
            change(Delete, "temp.txt", None, 4),
            change(Rename, "docs/wynik.md", Some(&old.to_string_lossy()), 5),
            change(Rename, "b.md", Some("a.md"), 6),
        ];
        assert_eq!(note(&dirs, &thread, &place, &changes).unwrap(), []);
        assert_eq!(names(&thread), [("docs/wynik.md".into(), 5)]);
        // Made and renamed in one turn.
        let changes = [change(Add, "first.md", None, 7), change(Rename, "b.md", Some("first.md"), 8)];
        note(&dirs, &thread, &place, &changes).unwrap();
        assert_eq!(names(&thread), [("b.md".into(), 8), ("docs/wynik.md".into(), 5)]);
        note(&dirs, &thread, &place, &[change(Delete, "b.md", None, 8)]).unwrap();
        // It writes it once more.
        note(&dirs, &thread, &place, &[change(Edit, "docs/wynik.md", None, 9)]).unwrap();
        assert_eq!(names(&thread), [("docs/wynik.md".into(), 9)]);
    }

    #[test]
    fn nothing_outside_the_project_is_noted_and_no_other_computer_is_asked() {
        let dir = tempfile::tempdir().unwrap();
        let (dirs, thread) = scratch();
        let project = dir.path().join("project");
        std::fs::create_dir(&project).unwrap();
        std::fs::write(dir.path().join("secret.txt"), "x").unwrap();
        let place = place(&project, &[]);
        let outside = dir.path().join("secret.txt").to_string_lossy().into_owned();
        let changes: Vec<Change> =
            [r"\\server\share\a.txt", "//server/share/a.txt", "../secret.txt", &outside, "nul", "missing.txt"]
                .map(|path| change(FileChangeKind::Add, path, None, 1))
                .into();
        assert_eq!(note(&dirs, &thread, &place, &changes).unwrap(), []);
        assert!(!dirs.media_dir().join(&thread.0).exists());
        // The note itself is no way out either.
        for path in [r"\\server\share\a.txt", &outside] {
            assert_eq!(locate(&Made { path: path.into(), below: None, at: 1 }, &place, None), None);
        }
        let climbs = Made { path: "gone".into(), below: Some("../secret.txt".into()), at: 1 };
        assert_eq!(locate(&climbs, &place, Some(&project)), None);
    }

    #[test]
    fn a_file_of_a_worktree_is_found_in_the_project_once_the_worktree_is_gone() {
        let dir = tempfile::tempdir().unwrap();
        let (dirs, thread) = scratch();
        let root = std::fs::canonicalize(dir.path()).unwrap();
        let [project, tree] = ["project", "tree"].map(|name| root.join(name));
        for folder in [&project, &tree] {
            std::fs::create_dir(folder).unwrap();
            std::fs::write(folder.join("plan.md"), "x").unwrap();
        }
        let both = place(&tree, &[&project]);
        note(&dirs, &thread, &both, &[change(FileChangeKind::Add, "plan.md", None, 1)]).unwrap();
        let [made] = &load(&dirs, &thread)[..] else { panic!() };
        assert_eq!(locate(made, &both, Some(&project)), Some(tree.join("plan.md")));
        std::fs::remove_dir_all(&tree).unwrap();
        let left = place(&tree, &[&project]);
        assert_eq!(locate(made, &left, Some(&project)), Some(project.join("plan.md")));
        std::fs::remove_file(project.join("plan.md")).unwrap();
        assert_eq!(locate(made, &left, Some(&project)), None);
    }

    #[test]
    fn a_newer_or_damaged_note_is_not_written_over() {
        let dir = tempfile::tempdir().unwrap();
        let (dirs, thread) = scratch();
        std::fs::write(dir.path().join("a.md"), "x").unwrap();
        let file = file_of(&dirs, &thread);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, r#"{"version":2,"files":[{"path":"C:\\x.md","at":1,"more":1},{"at":2}]}"#).unwrap();
        assert_eq!(load(&dirs, &thread).len(), 1);
        assert!(note(&dirs, &thread, &place(dir.path(), &[]), &[change(FileChangeKind::Add, "a.md", None, 1)]).is_err());
    }
}
