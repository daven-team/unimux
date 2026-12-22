//! Unified diffs of file changes, capped so one rewritten file never floods the log or the wire.
use std::borrow::Cow;
use std::time::Duration;

use similar::{DiffOp, TextDiff};

use crate::event::{FileChangeEntry, FileChangeKind, FileStats};

/// The longest diff kept per file; a longer one is cut at a line end and marked `truncated`.
pub const DIFF_CAP: usize = 200 * 1024;

/// How long the search for a small diff may take: after it the rest counts as replaced (still a correct diff).
const TIMEOUT: Duration = Duration::from_millis(250);

/// One hunk of a diff somebody else made; `lines` start with ` `, `-`, `+` or `\`.
pub struct Hunk<'a> {
    pub old_start: u64,
    pub old_lines: u64,
    pub new_start: u64,
    pub new_lines: u64,
    pub lines: Vec<&'a str>,
}

/// The change of `path` from `old` to `new` with 3 lines of context. Line endings do not count: CRLF reads as LF. The kind is
/// `add` when `old` is empty; a caller that knows an empty file was there sets `edit`.
pub fn unified_diff(path: &str, old: &str, new: &str) -> FileChangeEntry {
    let kind = if old.is_empty() { FileChangeKind::Add } else { FileChangeKind::Edit };
    let (old, new) = (lf(old), lf(new));
    let diff = TextDiff::configure().timeout(TIMEOUT).diff_lines(old.as_ref(), new.as_ref());
    let mut stats = FileStats::default();
    for op in diff.ops() {
        if !matches!(op, DiffOp::Equal { .. }) {
            stats.removed += count(op.old_range().len());
            stats.added += count(op.new_range().len());
        }
    }
    let (from, to) = headers(path);
    let text = diff.unified_diff().context_radius(3).header(&from, &to).to_string();
    entry(path, kind, stats, text)
}

/// The change of `path` from ready hunks.
pub fn from_hunks(path: &str, hunks: &[Hunk]) -> FileChangeEntry {
    let (from, to) = headers(path);
    let mut text = format!("--- {from}\n+++ {to}\n");
    let mut stats = FileStats::default();
    for h in hunks {
        text.push_str(&format!("@@ -{},{} +{},{} @@\n", h.old_start, h.old_lines, h.new_start, h.new_lines));
        for line in &h.lines {
            stats.added += u32::from(line.starts_with('+'));
            stats.removed += u32::from(line.starts_with('-'));
            text.push_str(line.trim_end_matches('\r'));
            text.push('\n');
        }
    }
    entry(path, FileChangeKind::Edit, stats, text)
}

fn headers(path: &str) -> (String, String) {
    (format!("a/{path}"), format!("b/{path}"))
}

fn lf(text: &str) -> Cow<'_, str> {
    if text.contains("\r\n") { Cow::Owned(text.replace("\r\n", "\n")) } else { Cow::Borrowed(text) }
}

fn count(n: usize) -> u32 {
    u32::try_from(n).unwrap_or(u32::MAX)
}

fn entry(path: &str, kind: FileChangeKind, stats: FileStats, mut text: String) -> FileChangeEntry {
    let truncated = text.len() > DIFF_CAP;
    if truncated {
        let end = text.as_bytes()[..DIFF_CAP].iter().rposition(|b| *b == b'\n').map_or(0, |i| i + 1);
        text.truncate(end);
        text.shrink_to_fit();
    }
    FileChangeEntry { path: path.to_string(), kind, old_path: None, unified_diff: text, stats, truncated }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unified_diff_is_capped_at_200_kb() {
        let old = "a\n".repeat(150_000);
        let new = "b\n".repeat(150_000);
        let entry = crate::diff::unified_diff("big.txt", &old, &new);
        assert!(entry.truncated && entry.unified_diff.len() <= 200 * 1024);
        assert!(entry.unified_diff.ends_with('\n'));
        assert_eq!((entry.stats.added, entry.stats.removed), (150_000, 150_000));
    }

    #[test]
    fn a_long_line_is_dropped_whole() {
        let entry = unified_diff("min.js", "", &"ż".repeat(DIFF_CAP));
        assert_eq!(entry.unified_diff, "--- a/min.js\n+++ b/min.js\n@@ -0,0 +1 @@\n");
        assert!(entry.truncated);
        assert_eq!(entry.stats, FileStats { added: 1, removed: 0 });
    }

    #[test]
    fn a_diff_has_headers_and_three_lines_of_context() {
        let entry = unified_diff("x.txt", "1\r\n2\r\n3\r\n4\r\n5\r\n", "1\n2\n3\n4\nfive\n");
        assert_eq!(entry.unified_diff, "--- a/x.txt\n+++ b/x.txt\n@@ -2,4 +2,4 @@\n 2\n 3\n 4\n-5\n+five\n");
        assert_eq!((entry.kind, entry.stats, entry.truncated), (FileChangeKind::Edit, FileStats { added: 1, removed: 1 }, false));
    }

    #[test]
    fn a_new_file_is_added_and_the_same_text_has_no_diff() {
        assert_eq!(unified_diff("n", "", "x\n").kind, FileChangeKind::Add);
        let same = unified_diff("n", "x\n", "x\n");
        assert_eq!((same.unified_diff.as_str(), same.stats), ("", FileStats::default()));
    }
}
