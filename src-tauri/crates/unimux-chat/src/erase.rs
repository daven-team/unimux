//! Deleting for good, and the only place that does it when an agent or a chat is removed. Everything lies under one folder; what is
//! reached through a link or a junction, on the way or at the end, is not touched and is told as left.
use std::io;
use std::path::{Component, Path, PathBuf};

use crate::store::retry_transient;

/// Folders of unimux are at most this deep; a deeper one is none of them.
const MAX_DEPTH: usize = 8;

/// Deletes under one folder and notes what stayed.
pub struct Eraser {
    root: PathBuf,
    left: Vec<PathBuf>,
}

impl Eraser {
    /// `root`: the data folder of unimux. It may itself be reached through a link: the user may have moved it.
    pub fn under(root: &Path) -> io::Result<Eraser> {
        Ok(Eraser { root: std::fs::canonicalize(root)?, left: Vec::new() })
    }

    /// Deletes a file, or a folder with what is in it. `inside`: relative to the root, only plain names.
    pub fn erase(&mut self, inside: &Path) {
        let Some(path) = self.checked(inside) else { return self.left.push(self.root.join(inside)) };
        let Some(path) = path else { return };
        self.erase_entry(&path, 0);
    }

    /// What was not deleted, though it is there.
    pub fn into_left(self) -> Vec<PathBuf> {
        self.left
    }

    /// `None`: not a place to delete at. `Some(None)`: nothing is there.
    fn checked(&self, inside: &Path) -> Option<Option<PathBuf>> {
        let names: Vec<_> = inside.components().collect();
        let is_plain = |c: &Component| matches!(c, Component::Normal(name) if !name.to_string_lossy().contains(':'));
        if names.is_empty() || !names.iter().all(is_plain) {
            return None;
        }
        let mut path = self.root.clone();
        for (at, name) in names.iter().enumerate() {
            path.push(name);
            match std::fs::symlink_metadata(&path) {
                Err(e) if e.kind() == io::ErrorKind::NotFound => return Some(None),
                Err(_) => return None,
                // `is_dir` is false for a link and for a junction.
                Ok(about) if at + 1 < names.len() && !about.is_dir() => return None,
                Ok(_) => {}
            }
        }
        Some(Some(path))
    }

    fn erase_entry(&mut self, path: &Path, depth: usize) {
        let kind = match std::fs::symlink_metadata(path) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return,
            Err(_) => return self.left.push(path.to_path_buf()),
            Ok(about) => about.file_type(),
        };
        if kind.is_file() {
            return self.note(path, |path| std::fs::remove_file(path));
        }
        if !kind.is_dir() || depth >= MAX_DEPTH {
            return self.left.push(path.to_path_buf());
        }
        let Ok(entries) = std::fs::read_dir(path) else { return self.left.push(path.to_path_buf()) };
        let before = self.left.len();
        for entry in entries.flatten() {
            self.erase_entry(&entry.path(), depth + 1);
        }
        // What stayed in it is named itself.
        if self.left.len() == before {
            self.note(path, |path| std::fs::remove_dir(path));
        }
    }

    fn note(&mut self, path: &Path, remove: fn(&Path) -> io::Result<()>) {
        match retry_transient(|| remove(path)) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => self.left.push(path.to_path_buf()),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn put(path: &Path) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, "x").unwrap();
    }

    #[cfg(windows)]
    fn link(to: &Path, at: &Path) {
        // A junction needs no rights, unlike a symlink.
        junction::create(to, at).unwrap();
    }

    #[cfg(unix)]
    fn link(to: &Path, at: &Path) {
        std::os::unix::fs::symlink(to, at).unwrap();
    }

    fn erase(root: &Path, inside: &str) -> Vec<PathBuf> {
        let mut eraser = Eraser::under(root).unwrap();
        eraser.erase(Path::new(inside));
        eraser.into_left()
    }

    #[test]
    fn a_file_and_a_folder_go_and_their_neighbours_stay() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("data");
        for file in ["chat/a.json", "chat/b.json", "media/a/1.png", "media/a/sub/2.png", "media/b/1.png"] {
            put(&root.join(file));
        }
        assert!(
            erase(&root, "chat/a.json").is_empty() && erase(&root, "media/a").is_empty() && erase(&root, "media/none").is_empty()
        );
        assert!(!root.join("chat/a.json").exists() && !root.join("media/a").exists());
        assert!(root.join("chat/b.json").exists() && root.join("media/b/1.png").exists());
    }

    #[test]
    fn nothing_outside_the_root_is_reached() {
        let dir = tempfile::tempdir().unwrap();
        let (root, outside) = (dir.path().join("data"), dir.path().join("mine.txt"));
        put(&root.join("chat/a.json"));
        put(&outside);
        for bad in ["", "../mine.txt", "chat/../../mine.txt", ".", outside.to_str().unwrap(), "chat/a.json:stream"] {
            assert_eq!(erase(&root, bad).len(), 1, "{bad}");
        }
        assert!(outside.exists() && root.join("chat/a.json").exists());
    }

    #[test]
    fn a_link_is_never_followed_on_the_way_nor_at_the_end_nor_inside() {
        let dir = tempfile::tempdir().unwrap();
        let (root, project) = (dir.path().join("data"), dir.path().join("project"));
        put(&project.join("work.txt"));
        put(&root.join("media/a/1.png"));
        link(&project, &root.join("linked"));
        link(&project, &root.join("media/a/inner"));
        let root = fs::canonicalize(&root).unwrap();
        assert_eq!(erase(&root, "linked/work.txt"), [root.join("linked/work.txt")]);
        assert_eq!(erase(&root, "linked"), [root.join("linked")]);
        assert_eq!(erase(&root, "media/a"), [root.join("media/a").join("inner")]);
        assert!(project.join("work.txt").exists(), "the project stays");
        assert!(!root.join("media/a/1.png").exists(), "the rest went");
    }

    #[cfg(windows)]
    #[test]
    fn a_file_another_program_holds_is_told() {
        use std::os::windows::fs::OpenOptionsExt as _;
        let dir = tempfile::tempdir().unwrap();
        put(&dir.path().join("media/a/1.png"));
        let held = fs::OpenOptions::new().read(true).share_mode(1).open(dir.path().join("media/a/1.png")).unwrap();
        assert_eq!(erase(dir.path(), "media/a").len(), 1);
        drop(held);
        assert!(erase(dir.path(), "media/a").is_empty());
        assert!(!dir.path().join("media/a").exists());
    }
}
