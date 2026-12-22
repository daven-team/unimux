//! The file changes of a `fileChange` item (`FileUpdateChange`) as chat entries with a unified diff.

use serde_json::Value;

use crate::event::{FileChangeEntry, FileChangeKind, FileStats};

/// The longest diff kept per file; a longer one is cut at a line end.
const DIFF_CAP: usize = 200 * 1024;

/// Every readable change of a `changes` list.
pub(super) fn entries(changes: &Value) -> Vec<FileChangeEntry> {
    changes.as_array().into_iter().flatten().filter_map(entry).collect()
}

fn entry(change: &Value) -> Option<FileChangeEntry> {
    let path = change["path"].as_str()?;
    let diff = change["diff"].as_str().unwrap_or("");
    let moved_to = change["kind"]["move_path"].as_str().filter(|to| *to != path);
    let (kind, path, old_path) = match (change["kind"]["type"].as_str(), moved_to) {
        (Some("add"), _) => (FileChangeKind::Add, path, None),
        (Some("delete"), _) => (FileChangeKind::Delete, path, None),
        (_, Some(to)) => (FileChangeKind::Rename, to, Some(path.to_string())),
        _ => (FileChangeKind::Edit, path, None),
    };
    // An added or deleted file comes with its content, an updated one with its hunks.
    let whole_file = matches!(kind, FileChangeKind::Add | FileChangeKind::Delete) && !is_diff(diff);
    let (unified_diff, stats, truncated) =
        if whole_file { from_content(path, kind, diff) } else { from_hunks(path, old_path.as_deref(), diff) };
    Some(FileChangeEntry { path: path.to_string(), kind, old_path, unified_diff, stats, truncated })
}

fn is_diff(text: &str) -> bool {
    text.starts_with("@@ -") || text.starts_with("diff --git ") || (text.starts_with("--- ") && text.contains("\n@@ -"))
}

fn from_content(path: &str, kind: FileChangeKind, content: &str) -> (String, FileStats, bool) {
    let count = u32::try_from(content.split_inclusive('\n').count()).unwrap_or(u32::MAX);
    if count == 0 {
        return (String::new(), FileStats::default(), false);
    }
    let (sign, mut out, stats) = if kind == FileChangeKind::Add {
        let head = format!("--- /dev/null\n+++ b/{path}\n@@ -0,0 +1,{count} @@\n");
        ('+', head, FileStats { added: count, removed: 0 })
    } else {
        let head = format!("--- a/{path}\n+++ /dev/null\n@@ -1,{count} +0,0 @@\n");
        ('-', head, FileStats { added: 0, removed: count })
    };
    for line in content.split_inclusive('\n') {
        if out.len() + line.len() + 1 > DIFF_CAP {
            return (out, stats, true);
        }
        out.push(sign);
        out.push_str(line);
    }
    if !content.ends_with('\n') {
        out.push_str("\n\\ No newline at end of file\n");
    }
    (out, stats, false)
}

/// The headers and the hunks of `diff` as one capped diff, with its line counts.
pub(crate) fn from_hunks(path: &str, old_path: Option<&str>, diff: &str) -> (String, FileStats, bool) {
    // A renamed file may name its new path once more after the hunks.
    let diff = diff.strip_suffix(path).and_then(|d| d.strip_suffix("\n\nMoved to: ")).unwrap_or(diff);
    let mut stats = FileStats::default();
    for line in diff.lines().skip_while(|l| !l.starts_with("@@")) {
        match line.as_bytes().first() {
            Some(b'+') => stats.added += 1,
            Some(b'-') => stats.removed += 1,
            _ => {}
        }
    }
    let mut out = String::new();
    if diff.starts_with("@@") {
        out = format!("--- a/{}\n+++ b/{path}\n", old_path.unwrap_or(path));
    }
    let room = DIFF_CAP.saturating_sub(out.len());
    if diff.len() <= room {
        out.push_str(diff);
        return (out, stats, false);
    }
    let end = diff.as_bytes()[..room].iter().rposition(|b| *b == b'\n').map_or(0, |i| i + 1);
    out.push_str(&diff[..end]);
    (out, stats, true)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn one(kind: Value, diff: &str) -> FileChangeEntry {
        entries(&json!([{ "path": "/p/a.txt", "kind": kind, "diff": diff }, { "kind": {} }])).remove(0)
    }

    #[test]
    fn added_and_deleted_files_get_a_diff_from_their_content() {
        let added = one(json!({ "type": "add" }), "one\ntwo");
        let diff = "--- /dev/null\n+++ b//p/a.txt\n@@ -0,0 +1,2 @@\n+one\n+two\n\\ No newline at end of file\n";
        assert_eq!((added.kind, added.unified_diff.as_str()), (FileChangeKind::Add, diff));
        assert_eq!(added.stats, FileStats { added: 2, removed: 0 });
        let deleted = one(json!({ "type": "delete" }), "one\n");
        assert_eq!(deleted.unified_diff, "--- a//p/a.txt\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-one\n");
        assert_eq!(one(json!({ "type": "add" }), "").unified_diff, "");
        assert_eq!(one(json!({ "type": "add" }), "@@ -0,0 +1 @@\n+x\n").stats.added, 1);
    }

    #[test]
    fn updates_keep_their_hunks_and_a_moved_file_both_paths() {
        let edit = one(json!({ "type": "update", "move_path": null }), "@@ -1,2 +1,2 @@\n--- old\n+++ new\n same\n");
        assert_eq!((edit.kind, edit.stats), (FileChangeKind::Edit, FileStats { added: 1, removed: 1 }));
        assert!(edit.unified_diff.starts_with("--- a//p/a.txt\n+++ b//p/a.txt\n@@ -1,2"));
        let moved = one(json!({ "type": "update", "move_path": "/p/b.txt" }), "@@ -1 +1 @@\n-a\n+b\n\n\nMoved to: /p/b.txt");
        assert_eq!((moved.path.as_str(), moved.old_path.as_deref()), ("/p/b.txt", Some("/p/a.txt")));
        assert_eq!(moved.kind, FileChangeKind::Rename);
        assert_eq!(moved.unified_diff, "--- a//p/a.txt\n+++ b//p/b.txt\n@@ -1 +1 @@\n-a\n+b\n");
    }

    #[test]
    fn long_diffs_are_cut_at_a_line_but_counted_in_full() {
        let content = "zażółć\n".repeat(50_000);
        let hunks = format!("@@ -0,0 +1,50000 @@\n{}", "+zażółć\n".repeat(50_000));
        for change in [one(json!({ "type": "add" }), &content), one(json!({ "type": "update" }), &hunks)] {
            assert!(change.truncated && change.unified_diff.len() <= DIFF_CAP);
            assert!(change.unified_diff.ends_with("+zażółć\n"));
            assert_eq!(change.stats.added, 50_000);
        }
    }
}
