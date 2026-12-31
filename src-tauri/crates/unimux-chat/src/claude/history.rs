//! The history Claude Code keeps itself of the sessions of a chat: `<config>/projects/<project>/<session>.jsonl` and, beside it,
//! the folder `<session>` with what its helpers did. When a chat is removed for good, the files of a session go only when it is
//! certain that the chat began it and nobody went on with it elsewhere. A file is looked for by the id of the session alone, never
//! by a pattern, and never through a link or a junction. Everything else in the folder of Claude Code stays.
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader};
use std::path::Path;
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use unimux_core::time::iso_from_ms;

use crate::erase::Eraser;

/// What a process still writes after the chat heard of its end.
const LATE_MS: i64 = 2 * 60_000;
/// Lines at the start of a history, one of which says when it began.
const FIRST_LINES: usize = 50;

/// When the chat had the session. Outside of it somebody else wrote there.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Span {
    /// `None`: a branch, whose history begins with the one of its parent.
    pub since: Option<i64>,
    /// `None`: nobody knows, so nothing goes.
    pub until: Option<i64>,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Found {
    /// The name of its folder in `projects`.
    Own(String),
    Missing,
    /// It may be of somebody else, or cannot be read.
    Unsure,
}

/// Whether a session may be given to its provider by this name, and name a file.
pub(crate) fn is_session_id(id: &str) -> bool {
    uuid::Uuid::parse_str(id).is_ok_and(|uuid| uuid.to_string() == id)
}

/// The folder with the histories, as the user reads it. `home`: the config folder of Claude Code.
pub(crate) fn place(home: &Path) -> String {
    if home == unimux_core::home::claude_dir() {
        return "~/.claude/projects".into();
    }
    home.join("projects").to_string_lossy().into_owned()
}

/// Looks for the history of the session `id`. Reads names and the first lines of its file, and changes nothing.
pub(crate) fn find(home: &Path, id: &str, span: Span) -> Found {
    if !is_session_id(id) {
        return Found::Unsure;
    }
    search(home, id, span).unwrap_or(Found::Unsure)
}

fn search(home: &Path, id: &str, span: Span) -> io::Result<Found> {
    let projects = home.join("projects");
    for folder in [home, &projects] {
        match fs::symlink_metadata(folder) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Found::Missing),
            Err(e) => return Err(e),
            // `is_dir` is false for a link and for a junction.
            Ok(about) if !about.is_dir() => return Ok(Found::Unsure),
            Ok(_) => {}
        }
    }
    let log = format!("{id}.jsonl");
    let mut own = None;
    for entry in fs::read_dir(&projects)? {
        let entry = entry?;
        let (path, kind) = (entry.path(), entry.file_type()?);
        if kind.is_file() {
            continue;
        }
        let (has_log, has_folder) = (is_there(&path.join(&log))?, is_there(&path.join(id))?);
        if !has_log && !has_folder {
            continue;
        }
        // Two of them, one behind a link, or a folder without a history that says whose it is.
        let is_plain = kind.is_dir() && has_log && fs::symlink_metadata(path.join(&log))?.is_file();
        let Some(name) = entry.file_name().to_str().filter(|_| is_plain && own.is_none()).map(str::to_string) else {
            return Ok(Found::Unsure);
        };
        own = Some(name);
    }
    let Some(name) = own else { return Ok(Found::Missing) };
    let is_own = is_within(&projects.join(&name).join(&log), span)?;
    Ok(if is_own { Found::Own(name) } else { Found::Unsure })
}

fn is_there(path: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        found => found.map(|_| true),
    }
}

/// Whether the history began in the chat and nobody wrote in it later.
fn is_within(log: &Path, Span { since, until }: Span) -> io::Result<bool> {
    let changed = fs::metadata(log)?.modified()?.duration_since(UNIX_EPOCH).map_err(io::Error::other)?;
    let changed = i64::try_from(changed.as_millis()).unwrap_or(i64::MAX);
    if until.is_none_or(|until| changed > until.saturating_add(LATE_MS)) {
        return Ok(false);
    }
    let Some(since) = since else { return Ok(true) };
    let mut began = None;
    for line in BufReader::new(File::open(log)?).lines().take(FIRST_LINES) {
        let line: serde_json::Value = serde_json::from_str(&line?).unwrap_or_default();
        if let Some(at) = line["timestamp"].as_str() {
            began = Some(at.to_string());
            break;
        }
    }
    // Both are `YYYY-MM-DDTHH:MM:SS.mmmZ`, which sort as they follow each other.
    let since = iso_from_ms(since);
    Ok(began.is_some_and(|began| began.len() == since.len() && began.ends_with('Z') && began >= since))
}

/// Deletes the history of the session `id`; whether nothing of it is left. Looks again first: what is not certainly of the chat now
/// stays.
pub(crate) fn erase(home: &Path, id: &str, span: Span) -> bool {
    let folder = match find(home, id, span) {
        Found::Own(folder) => folder,
        Found::Missing => return true,
        Found::Unsure => return false,
    };
    // The history itself goes last: without it nobody could say whose the rest is.
    [id.to_string(), format!("{id}.jsonl")].iter().all(|name| {
        Eraser::under(&home.join("projects")).is_ok_and(|mut eraser| {
            eraser.erase(&Path::new(&folder).join(name));
            eraser.into_left().is_empty()
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::{Duration, SystemTime};

    const ID: &str = "0c0c0c0c-0000-4000-8000-000000000001";
    const OTHER: &str = "0c0c0c0c-0000-4000-8000-000000000002";
    const SPAN: Span = Span { since: Some(1_000_000), until: Some(9_000_000) };

    fn put(path: &Path, text: &str, changed: i64) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
        let at = SystemTime::UNIX_EPOCH + Duration::from_millis(changed.unsigned_abs());
        File::options().write(true).open(path).unwrap().set_modified(at).unwrap();
    }

    fn line(at: i64) -> String {
        format!("{{\"type\":\"mode\"}}\n{{\"type\":\"user\",\"timestamp\":\"{}\"}}\n", iso_from_ms(at))
    }

    /// A made-up config folder with one session in the time of the chat.
    fn made_up() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("config");
        let project = home.join("projects").join("C--work");
        put(&project.join(format!("{ID}.jsonl")), &line(2_000_000), 3_000_000);
        put(&project.join(ID).join("subagents").join("agent-1.jsonl"), "x", 3_000_000);
        put(&project.join(format!("{OTHER}.jsonl")), &line(2_000_000), 3_000_000);
        put(&project.join("memory").join("MEMORY.md"), "x", 3_000_000);
        put(&home.join("settings.json"), "{}", 3_000_000);
        (dir, home, project)
    }

    fn link(to: &Path, at: &Path) {
        #[cfg(windows)]
        junction::create(to, at).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(to, at).unwrap();
    }

    #[test]
    fn only_the_history_of_that_session_goes() {
        let (_dir, home, project) = made_up();
        assert_eq!(find(&home, ID, SPAN), Found::Own("C--work".into()));
        assert!(project.join(format!("{ID}.jsonl")).exists(), "a look deletes nothing");
        assert!(erase(&home, ID, SPAN));
        assert!(!project.join(format!("{ID}.jsonl")).exists() && !project.join(ID).exists());
        assert!(project.join(format!("{OTHER}.jsonl")).exists() && project.join("memory/MEMORY.md").exists());
        assert!(home.join("settings.json").exists());
        assert_eq!(find(&home, ID, SPAN), Found::Missing);
        assert!(erase(&home, ID, SPAN), "a second time does no harm");
    }

    #[test]
    fn one_that_somebody_had_before_or_after_the_chat_stays() {
        let (_dir, home, project) = made_up();
        let log = project.join(format!("{ID}.jsonl"));
        for (span, why) in [
            (Span { since: Some(2_000_001), ..SPAN }, "it began before the chat"),
            (Span { until: Some(3_000_000 - LATE_MS - 1), ..SPAN }, "it went on after the chat"),
            (Span { until: None, ..SPAN }, "nobody knows when the chat had it"),
        ] {
            assert_eq!(find(&home, ID, span), Found::Unsure, "{why}");
            assert!(!erase(&home, ID, span) && log.exists() && project.join(ID).exists(), "{why}");
        }
        let copied = Span { since: None, ..SPAN };
        assert_eq!(find(&home, ID, copied), Found::Own("C--work".into()), "a branch begins with what was said before it");
        put(&log, "{\"type\":\"mode\"}\n", 3_000_000);
        assert_eq!(find(&home, ID, SPAN), Found::Unsure, "it does not say when it began");
    }

    #[test]
    fn an_id_that_is_none_reaches_no_file() {
        let (_dir, home, project) = made_up();
        put(&project.join("notes.jsonl"), &line(2_000_000), 3_000_000);
        for bad in ["", "notes", "*", "../C--work/notes", "..", &ID.to_uppercase(), &ID.replace('-', ""), &format!("{ID}*")] {
            assert_eq!(find(&home, bad, SPAN), Found::Unsure, "{bad}");
            assert!(!erase(&home, bad, SPAN), "{bad}");
        }
        assert!(project.join("notes.jsonl").exists() && project.join(format!("{ID}.jsonl")).exists());
    }

    #[test]
    fn nothing_is_reached_through_a_link() {
        let (dir, home, project) = made_up();
        let log = project.join(format!("{ID}.jsonl"));
        // The config folder, `projects` and the folder of a project, each behind a link.
        let linked = dir.path().join("linked");
        link(&home, &linked);
        let other = dir.path().join("other");
        fs::create_dir_all(&other).unwrap();
        link(&home.join("projects"), &other.join("projects"));
        let third = dir.path().join("third");
        fs::create_dir_all(third.join("projects")).unwrap();
        link(&project, &third.join("projects").join("C--work"));
        for config in [&linked, &other, &third] {
            assert_eq!(find(config, ID, SPAN), Found::Unsure, "{config:?}");
            assert!(!erase(config, ID, SPAN) && log.exists());
        }
        // A link in what the helpers did: what it leads to stays, and so does the history that says whose it is.
        let mine = dir.path().join("mine");
        put(&mine.join("thesis.txt"), "years", 3_000_000);
        link(&mine, &project.join(ID).join("tool-results"));
        assert!(!erase(&home, ID, SPAN));
        assert!(mine.join("thesis.txt").exists() && log.exists());
    }

    #[test]
    fn one_that_is_there_twice_stays() {
        let (_dir, home, project) = made_up();
        let copy = home.join("projects").join("D--copy").join(format!("{ID}.jsonl"));
        put(&copy, &line(2_000_000), 3_000_000);
        assert!(!erase(&home, ID, SPAN));
        assert!(copy.exists() && project.join(format!("{ID}.jsonl")).exists());
    }

    #[test]
    fn another_config_folder_has_none_of_it() {
        let (dir, home, _) = made_up();
        let other = dir.path().join("account-2");
        fs::create_dir_all(other.join("projects")).unwrap();
        assert_eq!(find(&other, ID, SPAN), Found::Missing);
        assert!(erase(&other, ID, SPAN));
        assert_eq!(find(&home, ID, SPAN), Found::Own("C--work".into()));
        assert_eq!(place(&other), other.join("projects").to_string_lossy());
        assert_eq!(place(&unimux_core::home::claude_dir()), "~/.claude/projects");
    }
}
