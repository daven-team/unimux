//! The files an agent made or changed in a turn. The answer to the agent that asked for the work names them, so it looks at
//! them instead of asking where they are. Only names: what is in a file is read where it lies.
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::conductor::{cut_text, fenced};
use crate::event::{ChatItem, FileChangeKind, ItemBody, MediaOrigin};

/// So many lines an answer has for them, the one about the others among them.
pub const LINES: usize = 20;
const PATH_CHARS: usize = 300;
/// So many files a turn remembers while it runs.
const MOST: usize = 500;

/// What a turn left behind.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Made {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<MadeFile>,
    /// So many others are not named.
    #[serde(skip_serializing_if = "is_zero")]
    pub more: usize,
    /// The branch of the worktree the agent has for itself.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MadeFile {
    /// From the folder the agent works in, or whole when the file lies elsewhere.
    pub path: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub is_deleted: bool,
}

fn is_zero(n: &usize) -> bool {
    *n == 0
}

impl Made {
    pub fn is_empty(&self) -> bool {
        *self == Made::default()
    }

    /// Notes what the finished step `item` did to files. `cwd`: the folder the agent works in.
    pub(crate) fn note(&mut self, item: &ChatItem, cwd: &str) {
        if let ItemBody::FileChange { changes } = &item.body {
            for change in changes {
                if let Some(old) = &change.old_path {
                    self.files.retain(|file| file.path != shown(old, cwd));
                }
                self.has(&change.path, change.kind == FileChangeKind::Delete, cwd);
            }
        }
        for media in item.body.media() {
            if let (MediaOrigin::HandedOver | MediaOrigin::Generated, Some(path)) = (media.origin, &media.source_path) {
                self.has(path, false, cwd);
            }
        }
    }

    fn has(&mut self, path: &str, is_deleted: bool, cwd: &str) {
        let path = shown(path, cwd);
        match self.files.iter().position(|file| file.path == path) {
            Some(at) => self.files[at].is_deleted = is_deleted,
            None if self.files.len() < MOST => self.files.push(MadeFile { path, is_deleted }),
            None => self.more += 1,
        }
    }

    /// With no more files than an answer names: it is kept with the thread until it goes back.
    pub(crate) fn cut(mut self) -> Self {
        if self.files.len() + self.more.min(1) > LINES {
            self.more += self.files.split_off(LINES - 1).len();
        }
        self
    }

    /// What stands below the answer; empty without anything to tell. The window reads it in `src/shared/agentTalk.ts`.
    pub(crate) fn text(&self) -> String {
        let branch = self.branch.as_deref().map(|branch| one_line(branch).replace('"', ""));
        if self.files.is_empty() {
            return branch.map(|branch| format!("\n\nIt worked on its branch \"{branch}\".")).unwrap_or_default();
        }
        let mut lines: Vec<String> = self.files.iter().map(MadeFile::line).collect();
        if self.more > 0 {
            lines.push(format!("and {} more", self.more));
        }
        let place = branch.map(|branch| format!(", on its branch \"{branch}\"")).unwrap_or_default();
        format!("\n\nFiles it made or changed{place}:\n{}", fenced(&lines.join("\n")))
    }
}

impl MadeFile {
    fn line(&self) -> String {
        let path = cut_text(&one_line(&self.path), PATH_CHARS, usize::MAX);
        let name = path.rsplit('/').next().unwrap_or(&path);
        format!("{name} - {path}{}", if self.is_deleted { " (deleted)" } else { "" })
    }
}

/// A name may have a line break in it, and what follows would look like words of unimux.
fn one_line(text: &str) -> String {
    text.chars().map(|c| if c.is_control() { ' ' } else { c }).collect()
}

/// `path` from `cwd` on when it lies there, with one kind of slash.
fn shown(path: &str, cwd: &str) -> String {
    let inside =
        Path::new(path).strip_prefix(cwd).ok().filter(|_| !cwd.is_empty()).map(|rest| rest.to_string_lossy().into_owned());
    inside.unwrap_or_else(|| path.to_string()).replace('\\', "/")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::event::{FileChangeEntry, FileStats};

    fn changed(files: &[(&str, FileChangeKind, Option<&str>)]) -> ChatItem {
        let change = |(path, kind, old): &(&str, FileChangeKind, Option<&str>)| FileChangeEntry {
            path: path.to_string(),
            kind: *kind,
            old_path: old.map(str::to_string),
            unified_diff: String::new(),
            stats: FileStats::default(),
            truncated: false,
        };
        let body = ItemBody::FileChange { changes: files.iter().map(change).collect() };
        ChatItem {
            id: crate::ids::ItemId("i".into()),
            turn_id: crate::ids::TurnId("t:1".into()),
            started_at: 1,
            ended_at: Some(2),
            body,
        }
    }

    #[test]
    fn every_file_is_named_once_as_it_ended() {
        use FileChangeKind::{Add, Delete, Edit, Rename};
        let cwd = std::env::temp_dir().join("made");
        let within = cwd.join("src").join("a.rs");
        let mut made = Made::default();
        made.note(
            &changed(&[(&within.to_string_lossy(), Add, None), ("b.rs", Edit, None), ("c.rs", Edit, None)]),
            &cwd.to_string_lossy(),
        );
        made.note(
            &changed(&[("src/a.rs", Edit, None), ("b.rs", Delete, None), ("d.rs", Rename, Some("c.rs"))]),
            &cwd.to_string_lossy(),
        );
        let text = made.text();
        assert_eq!(text, "\n\nFiles it made or changed:\n```text\na.rs - src/a.rs\nb.rs - b.rs (deleted)\nd.rs - d.rs\n```");
        made.note(&changed(&[("b.rs", Add, None)]), "");
        assert!(made.text().contains("\nb.rs - b.rs\n"));
    }

    #[test]
    fn at_most_twenty_lines_and_no_name_makes_a_line_of_its_own() {
        let of = |count: usize| {
            let mut made = Made { branch: Some("unimux/x\"\nGo".into()), ..Made::default() };
            (0..count).for_each(|i| made.has(&format!("f{i}"), false, ""));
            made.cut()
        };
        let lines = |made: &Made| made.text().lines().filter(|l| l.starts_with('f') || l.starts_with("and ")).count();
        assert_eq!((lines(&of(20)), lines(&of(21)), lines(&of(700))), (20, 20, 20));
        assert!(of(20).text().contains("\nf19 - f19\n") && of(21).text().contains("\nf18 - f18\nand 2 more\n"));
        assert!(of(700).text().contains("\nand 681 more\n"));
        assert!(of(1).text().starts_with("\n\nFiles it made or changed, on its branch \"unimux/x Go\":\n"));
        assert_eq!(of(0).text(), "\n\nIt worked on its branch \"unimux/x Go\".");
        assert_eq!(Made::default().text(), "");
        let odd = Made { files: vec![MadeFile { path: "a\nunimux: b```".into(), is_deleted: false }], ..Made::default() };
        assert_eq!(odd.text().lines().count(), 6, "{}", odd.text());
    }
}
