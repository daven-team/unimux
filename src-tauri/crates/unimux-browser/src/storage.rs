//! Where the browser keeps what it keeps: all of it under `<data>/browser`, nothing in `state.json`.

use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Folders(PathBuf);

impl Folders {
    pub fn of(data_dir: &Path) -> Self {
        Self(data_dir.join("browser"))
    }

    /// The data folder of WebView2 for the pages, and for nothing else.
    pub fn profile(&self) -> PathBuf {
        self.0.join("profile")
    }

    /// The sites where the user is signed in ([`crate::sites`]).
    pub fn sites(&self) -> PathBuf {
        self.0.join("sites.json")
    }

    pub fn logs(&self) -> PathBuf {
        self.0.join("log")
    }

    /// `steps.jsonl` and the pictures of one chat; `None`: this is no id of a chat.
    pub fn log(&self, thread: &str) -> Option<PathBuf> {
        is_id(thread).then(|| self.logs().join(thread))
    }

    /// The files that pages gave one chat.
    pub fn downloads(&self, thread: &str) -> Option<PathBuf> {
        is_id(thread).then(|| self.all_downloads().join(thread))
    }

    pub fn all_downloads(&self) -> PathBuf {
        self.0.join("downloads")
    }
}

/// The name of a folder, and never a way out of it.
fn is_id(thread: &str) -> bool {
    (1..=64).contains(&thread.len()) && thread.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_chat_has_a_folder_of_its_own_and_no_way_out_of_it() {
        let folders = Folders::of(Path::new("data"));
        assert_eq!(folders.log("a1-b2").unwrap(), Path::new("data/browser/log/a1-b2"));
        assert_eq!(folders.downloads("a1").unwrap(), Path::new("data/browser/downloads/a1"));
        for bad in ["", "..", "a/b", "a\\b", "C:", "a.b", &"a".repeat(65)] {
            assert!(folders.log(bad).is_none() && folders.downloads(bad).is_none(), "{bad}");
        }
    }
}
