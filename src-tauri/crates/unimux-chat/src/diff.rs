//! Unified diffs of file changes for the `fileChange` items, capped so one generated file cannot fill a thread's log.
use std::time::Duration;

use similar::{ChangeTag, TextDiff};

use crate::event::{FileChangeEntry, FileChangeKind, FileStats};

/// The longest `unified_diff` of an entry; a longer one is cut at a line boundary and marked `truncated`.
pub const DIFF_CAP: usize = 200 * 1024;
/// Past this the diff gets coarser instead of slower.
const DIFF_TIMEOUT: Duration = Duration::from_millis(500);

/// The change of `path` from `old` to `new`: kind `add` for an empty `old`, else `edit` (a caller that knows better sets
/// the kind itself).
pub fn unified_diff(path: &str, old: &str, new: &str) -> FileChangeEntry {
    let mut config = TextDiff::configure();
    config.timeout(DIFF_TIMEOUT);
    let diff = config.diff_lines(old, new);
    let mut stats = FileStats::default();
    for change in diff.iter_all_changes() {
        match change.tag() {
            ChangeTag::Insert => stats.added += 1,
            ChangeTag::Delete => stats.removed += 1,
            ChangeTag::Equal => {}
        }
    }
    let mut text = diff.unified_diff().context_radius(3).header(&format!("a/{path}"), &format!("b/{path}")).to_string();
    let truncated = text.len() > DIFF_CAP;
    if truncated {
        let cut = text.as_bytes()[..DIFF_CAP].iter().rposition(|&b| b == b'\n').map_or(0, |i| i + 1);
        text.truncate(cut);
    }
    let kind = if old.is_empty() { FileChangeKind::Add } else { FileChangeKind::Edit };
    FileChangeEntry { path: path.to_string(), kind, old_path: None, unified_diff: text, stats, truncated }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_change_has_its_stats_and_context() {
        let e = unified_diff("a.txt", "one\ntwo\nthree\n", "one\n2\nthree\n");
        assert_eq!((e.kind, e.stats, e.truncated), (FileChangeKind::Edit, FileStats { added: 1, removed: 1 }, false));
        assert_eq!(e.unified_diff, "--- a/a.txt\n+++ b/a.txt\n@@ -1,3 +1,3 @@\n one\n-two\n+2\n three\n");
        assert_eq!(unified_diff("n.txt", "", "x\n").kind, FileChangeKind::Add);
        assert_eq!(unified_diff("s.txt", "x\n", "x\n").unified_diff, "");
    }

    #[test]
    fn a_long_diff_is_cut_at_a_line() {
        let e = unified_diff("big.txt", "", &"zażółć gęślą jaźń\n".repeat(20_000));
        assert!(e.truncated && e.unified_diff.len() <= DIFF_CAP && e.unified_diff.ends_with('\n'));
        assert_eq!(e.stats.added, 20_000);
    }
}
