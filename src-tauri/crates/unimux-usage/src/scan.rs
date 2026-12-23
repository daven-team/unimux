//! Transcript scanners for the usage ledger: the list of Claude and Codex transcripts under the backfill roots and an
//! incremental read of one file from a byte offset. A scan reads whole lines only (a line still being written is left for
//! the next scan), skips lines longer than `MAX_LINE` and never panics on garbage or invalid UTF-8.

use std::cell::Cell;
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io;
use std::path::{Path, PathBuf};

use unimux_agents::context::usage::{ContextCli, TranscriptUsageState, usage_line};
use unimux_agents::conv::parse::{MAX_LINE, ReadAt, read_lines};
use unimux_core::usage::UsageObservation;

use crate::ledger::record_id;

/// What one scan of a transcript gave.
#[derive(Debug, Clone, Default)]
pub struct ScanResult {
    /// One observation per API call seen in the read lines (a call written on several lines counts once).
    pub observations: Vec<UsageObservation>,
    /// The offset after the last whole line read; the next scan of the grown file starts there.
    pub next_offset: u64,
    /// The record id of the last observation, for diagnostics only.
    pub last_record: Option<String>,
    /// The transcript state after the read lines (Codex: session, folder and model); saved with the checkpoint.
    pub state: TranscriptUsageState,
}

/// Reads a Claude transcript from byte `from` (a line start).
pub fn scan_claude(path: &Path, from: u64) -> ScanResult {
    scan(ContextCli::Claude, path, from, TranscriptUsageState::default())
}

/// Reads a Codex rollout from byte `from` (a line start), continuing from the state an earlier scan left at `from`.
pub fn scan_codex(path: &Path, from: u64, state: &TranscriptUsageState) -> ScanResult {
    scan(ContextCli::Codex, path, from, state.clone())
}

/// A file reader that notes when it reached the end, so the line callback can tell the trailing line without its newline
/// (`read_lines` hands it over only after the read that returned nothing).
struct EofReader<'a> {
    file: File,
    eof: &'a Cell<bool>,
}

impl ReadAt for EofReader<'_> {
    fn read_at(&mut self, buf: &mut [u8], pos: u64) -> io::Result<usize> {
        let n = self.file.read_at(buf, pos)?;
        if n == 0 {
            self.eof.set(true);
        }
        Ok(n)
    }
}

fn scan(cli: ContextCli, path: &Path, from: u64, mut state: TranscriptUsageState) -> ScanResult {
    let unchanged =
        |state: TranscriptUsageState| ScanResult { observations: Vec::new(), next_offset: from, last_record: None, state };
    let Ok(file) = File::open(path) else { return unchanged(state) };
    let size = file.metadata().ok().map(|m| m.len());
    let eof = Cell::new(false);
    let mut reader = EofReader { file, eof: &eof };
    // The state is only updated by whole lines, so a failed read can start over from the state it was given.
    let start_state = state.clone();
    let mut observations: Vec<UsageObservation> = Vec::new();
    let mut at: HashMap<String, usize> = HashMap::new();
    let mut on_line = |line: &[u8]| -> bool {
        if eof.get() {
            // The last line has no newline yet: it is still being written, the next scan reads it whole.
            return false;
        }
        let line = line.strip_suffix(b"\r").unwrap_or(line);
        let Some(o) = usage_line(cli, &mut state, line) else { return false };
        // Claude repeats the usage of one call on each content block: keep the largest output, the later line on ties.
        match at.get(&o.dedupe_key) {
            Some(&i) => {
                if o.tokens.output.unwrap_or(0) >= observations[i].tokens.output.unwrap_or(0) {
                    observations[i] = o;
                }
            }
            None => {
                at.insert(o.dedupe_key.clone(), observations.len());
                observations.push(o);
            }
        }
        false
    };
    match read_lines(&mut reader, from, &mut on_line, MAX_LINE, size) {
        Ok(next_offset) => {
            let last_record = observations.last().map(|o| record_id(&o.dedupe_key));
            ScanResult { observations, next_offset, last_record, state }
        }
        Err(_) => unchanged(start_state),
    }
}

/// The kind of a listed transcript.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TranscriptKind {
    Claude,
    Codex,
}

/// One transcript file to scan.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Transcript {
    pub kind: TranscriptKind,
    pub path: PathBuf,
}

/// The CLI homes to backfill from: Claude config folders (holding `projects`) and Codex homes (holding `sessions`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BackfillRoots {
    pub claude: Vec<PathBuf>,
    pub codex: Vec<PathBuf>,
}

/// How deep `sessions` nests rollouts (`sessions/<year>/<month>/<day>/rollout-*.jsonl`).
const CODEX_SESSIONS_DEPTH: usize = 4;

/// Every transcript under the roots, each once: Claude `projects/<dir>/*.jsonl`, the subagents of a session
/// (`projects/<dir>/<session>/subagents/*.jsonl` and the workflow agents in `subagents/workflows/<run>/agent-*.jsonl`),
/// Codex `sessions/**/rollout-*.jsonl` and `archived_sessions/rollout-*.jsonl`. Unreadable folders are skipped.
pub fn list_transcripts(roots: &BackfillRoots) -> Vec<Transcript> {
    let mut out = Vec::new();
    let mut seen_roots: HashSet<PathBuf> = HashSet::new();
    let mut seen_files: HashSet<PathBuf> = HashSet::new();
    let mut push = |out: &mut Vec<Transcript>, kind: TranscriptKind, path: PathBuf| {
        if seen_files.insert(path.clone()) {
            out.push(Transcript { kind, path });
        }
    };
    for root in &roots.claude {
        if !seen_roots.insert(root_key(root)) {
            continue;
        }
        for project in dirs(&root.join("projects")) {
            for f in files(&project, |n| n.ends_with(".jsonl")) {
                push(&mut out, TranscriptKind::Claude, f);
            }
            for session in dirs(&project) {
                for f in subagent_transcripts(&session) {
                    push(&mut out, TranscriptKind::Claude, f);
                }
            }
        }
    }
    for root in &roots.codex {
        if !seen_roots.insert(root_key(root)) {
            continue;
        }
        let mut found = Vec::new();
        rollouts(&root.join("sessions"), CODEX_SESSIONS_DEPTH, &mut found);
        found.extend(files(&root.join("archived_sessions"), is_rollout));
        for f in found {
            push(&mut out, TranscriptKind::Codex, f);
        }
    }
    out
}

/// The transcripts of the subagents of a Claude session, from the session's folder (next to its `<session>.jsonl`).
pub fn subagent_transcripts(session: &Path) -> Vec<PathBuf> {
    let sub = session.join("subagents");
    let mut out = files(&sub, |n| n.ends_with(".jsonl"));
    for run in dirs(&sub.join("workflows")) {
        out.extend(files(&run, is_agent_transcript));
    }
    out
}

/// Whether `path` is one of `subagent_transcripts`.
pub fn is_subagent_transcript(path: &Path) -> bool {
    path.ancestors().skip(1).take(3).any(|dir| dir.file_name().is_some_and(|name| name == "subagents"))
}

/// The same folder named twice (or once through another spelling) is listed once.
fn root_key(root: &Path) -> PathBuf {
    std::fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf())
}

fn is_rollout(name: &str) -> bool {
    name.starts_with("rollout-") && name.ends_with(".jsonl")
}

fn is_agent_transcript(name: &str) -> bool {
    name.starts_with("agent-") && name.ends_with(".jsonl")
}

fn rollouts(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth == 0 {
        return;
    }
    out.extend(files(dir, is_rollout));
    for d in dirs(dir) {
        rollouts(&d, depth - 1, out);
    }
}

/// The entries of `dir` sorted by name (an unreadable folder is empty).
fn entries(dir: &Path) -> Vec<(PathBuf, std::fs::FileType)> {
    let Ok(rd) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut v: Vec<_> = rd.flatten().filter_map(|e| e.file_type().ok().map(|t| (e.path(), t))).collect();
    v.sort_by(|a, b| a.0.cmp(&b.0));
    v
}

fn dirs(dir: &Path) -> Vec<PathBuf> {
    entries(dir).into_iter().filter(|(_, t)| t.is_dir()).map(|(p, _)| p).collect()
}

fn files(dir: &Path, wanted: impl Fn(&str) -> bool) -> Vec<PathBuf> {
    entries(dir)
        .into_iter()
        .filter(|(p, t)| t.is_file() && p.file_name().and_then(|n| n.to_str()).is_some_and(&wanted))
        .map(|(p, _)| p)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    const A1: &str = r#"{"type":"assistant","isSidechain":false,"requestId":"r1","sessionId":"s1","cwd":"D:\\p","timestamp":"2026-12-10T10:00:00Z","message":{"id":"m1","model":"claude-opus-5-5","usage":{"input_tokens":5,"cache_read_input_tokens":100,"output_tokens":7}}}"#;
    const A2: &str = r#"{"type":"assistant","isSidechain":false,"requestId":"r2","sessionId":"s1","cwd":"D:\\p","timestamp":"2026-12-10T10:01:00Z","message":{"id":"m2","model":"claude-opus-5-5","usage":{"input_tokens":6,"output_tokens":8}}}"#;

    fn write_in(dir: &tempfile::TempDir, rel: &str, text: &str) -> PathBuf {
        let p = dir.path().join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(&p, text).unwrap();
        p
    }

    fn write_tmp(text: &str) -> PathBuf {
        // The folder lives as long as the test process; each call gets its own.
        let dir = Box::leak(Box::new(tempfile::tempdir().unwrap()));
        write_in(dir, "t.jsonl", text)
    }

    fn append(path: &Path, text: &str) {
        let mut f = std::fs::OpenOptions::new().append(true).open(path).unwrap();
        f.write_all(text.as_bytes()).unwrap();
    }

    #[test]
    fn stops_before_a_half_written_line() {
        let f = write_tmp(&format!("{A1}\n{}", &A2[..40]));
        let r = scan_claude(&f, 0);
        assert_eq!((r.observations.len(), r.next_offset), (1, A1.len() as u64 + 1));
        append(&f, &format!("{}\n", &A2[40..]));
        let r2 = scan_claude(&f, r.next_offset);
        assert_eq!(r2.observations.iter().map(|o| o.dedupe_key.as_str()).collect::<Vec<_>>(), ["claude:m2:r2"]);
    }

    #[test]
    fn a_whole_last_line_without_its_newline_waits_for_it() {
        let f = write_tmp(&format!("{A1}\n{A2}"));
        let r = scan_claude(&f, 0);
        assert_eq!((r.observations.len(), r.next_offset), (1, A1.len() as u64 + 1));
        assert_eq!(r.last_record.as_deref(), Some(record_id("claude:m1:r1").as_str()));
    }

    #[test]
    fn skips_an_oversized_line_and_goes_on() {
        let big = format!("{{\"type\":\"user\",\"x\":\"{}\"}}", "a".repeat(unimux_agents::conv::parse::MAX_LINE + 10));
        let f = write_tmp(&format!("{big}\n{A1}\n"));
        assert_eq!(scan_claude(&f, 0).observations.len(), 1);
    }

    #[test]
    fn invalid_utf8_and_garbage_never_panic() {
        let f = write_tmp("");
        append(&f, "{\"type\":\"assistant\",\"usage\":\"\u{0}\"\n");
        std::fs::OpenOptions::new().append(true).open(&f).unwrap().write_all(b"\xff\xfe\"usage\" \xc3\n").unwrap();
        append(&f, &format!("{A1}\r\n"));
        let r = scan_claude(&f, 0);
        assert_eq!(r.observations.len(), 1);
        assert_eq!(r.next_offset, std::fs::metadata(&f).unwrap().len());
    }

    #[test]
    fn a_missing_file_gives_nothing_and_keeps_the_offset() {
        let dir = tempfile::tempdir().unwrap();
        let r = scan_claude(&dir.path().join("gone.jsonl"), 42);
        assert_eq!((r.observations.len(), r.next_offset), (0, 42));
    }

    #[test]
    fn one_call_on_several_lines_counts_once() {
        let first = A1.replace("\"output_tokens\":7", "\"output_tokens\":1");
        let f = write_tmp(&format!("{first}\n{A1}\n"));
        let r = scan_claude(&f, 0);
        assert_eq!(r.observations.len(), 1);
        assert_eq!(r.observations[0].tokens.output, Some(7));
    }

    #[test]
    fn codex_state_carries_across_scans() {
        let head = r#"{"timestamp":"2026-12-10T10:00:00Z","type":"session_meta","payload":{"id":"cx1","cwd":"D:\\p"}}
{"timestamp":"2026-12-10T10:00:01Z","type":"turn_context","payload":{"cwd":"D:\\p","model":"gpt-6.1-sol"}}
"#;
        let f = write_tmp(head);
        let r = scan_codex(&f, 0, &TranscriptUsageState::default());
        assert_eq!(r.state.model.as_deref(), Some("gpt-6.1-sol"));
        append(
            &f,
            &format!(
                "{}\n",
                r#"{"timestamp":"2026-12-10T10:00:09Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":50,"cached_input_tokens":20,"output_tokens":9,"reasoning_output_tokens":2,"total_tokens":59},"last_token_usage":{"input_tokens":50,"cached_input_tokens":20,"output_tokens":9,"reasoning_output_tokens":2,"total_tokens":59}}}}"#
            ),
        );
        let r2 = scan_codex(&f, r.next_offset, &r.state);
        assert_eq!(r2.observations[0].dedupe_key, "codex:cx1:59:9");
    }

    #[test]
    fn a_resumed_copy_of_a_conversation_counts_once() {
        let dir = tempfile::tempdir().unwrap();
        let a = write_in(&dir, "a.jsonl", &format!("{A1}\n"));
        let b = write_in(&dir, "b.jsonl", &format!("{A1}\n{A2}\n"));
        let keys: std::collections::BTreeSet<_> =
            [scan_claude(&a, 0), scan_claude(&b, 0)].into_iter().flat_map(|r| r.observations).map(|o| o.dedupe_key).collect();
        assert_eq!(keys.len(), 2);
    }

    #[test]
    fn lists_main_subagent_and_codex_transcripts_once() {
        let dir = tempfile::tempdir().unwrap();
        for p in [
            "claude/projects/p/s1.jsonl",
            "claude/projects/p/s1/subagents/agent-1.jsonl",
            "claude/projects/p/s1/subagents/workflows/wf_1/agent-2.jsonl",
            "claude/projects/p/s1/subagents/workflows/wf_1/journal.jsonl",
            "claude/projects/p/s1/subagents/model-calls/calls.jsonl.record",
            "claude/projects/p/notes.txt",
            "codex/sessions/2026/12/10/rollout-x.jsonl",
            "codex/archived_sessions/rollout-y.jsonl",
            "codex/sessions/2026/12/10/other.jsonl",
        ] {
            write_in(&dir, p, "");
        }
        let roots = BackfillRoots {
            claude: vec![dir.path().join("claude"), dir.path().join("claude")],
            codex: vec![dir.path().join("codex")],
        };
        let listed = list_transcripts(&roots);
        assert_eq!(listed.iter().filter(|t| is_subagent_transcript(&t.path)).count(), 2);
        let mut names: Vec<_> = listed.iter().map(|t| t.path.file_name().unwrap().to_string_lossy().to_string()).collect();
        names.sort();
        assert_eq!(names, ["agent-1.jsonl", "agent-2.jsonl", "rollout-x.jsonl", "rollout-y.jsonl", "s1.jsonl"]);
        assert!(listed.iter().all(|t| (t.kind == TranscriptKind::Codex) == t.path.starts_with(dir.path().join("codex"))));
    }

    #[test]
    fn missing_roots_list_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let roots = BackfillRoots { claude: vec![dir.path().join("nope")], codex: vec![dir.path().join("none")] };
        assert!(list_transcripts(&roots).is_empty());
    }
}
