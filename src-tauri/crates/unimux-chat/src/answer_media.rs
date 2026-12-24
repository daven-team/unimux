//! Pictures and files that the text of an answer names. An agent without tools of unimux shows a picture by writing it into its
//! answer (`![chart](out/chart.png)`), and a report it made often stands there only as a name in code.
//!
//! The text is read as it was written, by the same rules as `markdownMedia.ts` of the window, which draws the result: both are
//! tested with `test/fixtures/chat-markdown-media.json`. Everything here waits for the disk, except the reading of the text.
use std::collections::HashSet;
use std::path::Path;
use std::time::{Duration, SystemTime};

use tokio::sync::mpsc::UnboundedSender;

use crate::event::{ChatMedia, MediaOrigin};
use crate::media::{MediaOwner, MediaPlace, MediaStore, NewMedia, Resolved, Roots, open_resolved, resolve_link, shown_path};

/// How many pictures of one answer are kept.
const PICTURES_PER_ANSWER: usize = 10;
/// How many files a turn shows that the agent only named.
const FILES_PER_TURN: usize = 3;
/// How many names of one answer are looked for.
const NAMES_LOOKED_FOR: usize = 40;
/// A longer span is no picture and no link (`SPAN_CHARS` of the window). Without an end to look for, a line full of open
/// brackets would take seconds.
const SPAN_BYTES: usize = 4096;
/// Some disks count the time of a file in steps of two seconds.
const CLOCK_STEP: Duration = Duration::from_secs(2);
/// What people open, no source of a program: those are in the list of changes.
const OPENED_BY_PEOPLE: &[&str] =
    &["png", "jpg", "jpeg", "gif", "webp", "svg", "pdf", "docx", "xlsx", "pptx", "csv", "zip", "mp4"];
/// Folders that hold keys and sessions of the user.
const PRIVATE_FOLDERS: &[&str] = &[".ssh", ".aws", ".gnupg", ".claude", ".codex", "gcloud"];

/// A picture as the text writes it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PictureSpan {
    /// The whole span, by which the window finds the picture again ([`ChatMedia::src`]).
    pub raw: String,
    pub address: String,
}

#[derive(Debug, PartialEq, Eq)]
enum Found<'a> {
    Picture { raw: &'a str, address: &'a str },
    Link(&'a str),
    Code(&'a str),
}

/// The pictures of a Markdown text, outside of code, each spelling once.
pub(crate) fn picture_spans(text: &str) -> Vec<PictureSpan> {
    let mut seen = HashSet::new();
    let pictures = scan(text).into_iter().filter_map(|found| match found {
        Found::Picture { raw, address } => Some((raw, address)),
        _ => None,
    });
    let spans = pictures.filter(|(_, address)| !is_web(address)).filter(|(raw, _)| seen.insert(*raw));
    spans.take(PICTURES_PER_ANSWER).map(|(raw, address)| PictureSpan { raw: raw.into(), address: address.into() }).collect()
}

/// The files that a Markdown text names in code or in a link, by names people open.
pub(crate) fn named_files(text: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let names = scan(text).into_iter().filter_map(|found| match found {
        Found::Link(name) | Found::Code(name) => Some(name.trim()),
        Found::Picture { .. } => None,
    });
    let names = names.filter(|name| !is_web(name) && is_opened_by_people(name)).filter(|name| seen.insert(*name));
    names.take(NAMES_LOOKED_FOR).map(str::to_string).collect()
}

fn is_web(address: &str) -> bool {
    let is = |scheme: &str| address.get(..scheme.len()).is_some_and(|start| start.eq_ignore_ascii_case(scheme));
    is("http:") || is("https:") || is("data:")
}

fn is_opened_by_people(name: &str) -> bool {
    let extension = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    OPENED_BY_PEOPLE.contains(&extension.as_str())
}

// ---- the text ----

fn scan(text: &str) -> Vec<Found<'_>> {
    let mut found = Vec::new();
    let mut fence: Option<&str> = None;
    for line in text.lines() {
        let start = without_markers(line);
        let mark = &start[..start.len() - start.trim_start_matches(if start.starts_with('~') { '~' } else { '`' }).len()];
        match fence {
            Some(open) => {
                if mark.starts_with(open) && start[mark.len()..].trim().is_empty() {
                    fence = None;
                }
            }
            None if mark.len() >= 3 && !(mark.starts_with('`') && start[mark.len()..].contains('`')) => fence = Some(mark),
            None => scan_line(line, &mut found),
        }
    }
    found
}

/// The rest of a line after the signs of the lists and quotes it stands in: a fence can stand there too.
fn without_markers(line: &str) -> &str {
    let mut rest = line.trim_start_matches([' ', '\t', '>']);
    loop {
        let number = rest.trim_start_matches(|c: char| c.is_ascii_digit());
        let after = if number.len() < rest.len() { number.strip_prefix(['.', ')']) } else { rest.strip_prefix(['-', '*', '+']) };
        match after.filter(|after| after.starts_with([' ', '\t'])) {
            Some(after) => rest = after.trim_start_matches([' ', '\t', '>']),
            None => return rest,
        }
    }
}

fn scan_line<'a>(line: &'a str, found: &mut Vec<Found<'a>>) {
    let bytes = line.as_bytes();
    let mut at = 0;
    while let Some(&byte) = bytes.get(at) {
        match byte {
            // `\!` and `\[` are only signs.
            b'\\' if bytes.get(at + 1).is_some_and(u8::is_ascii_punctuation) => at += 2,
            b'`' => {
                let run = bytes[at..].iter().take_while(|b| **b == b'`').count();
                let start = at + run;
                match end_of_code(&bytes[start..], run) {
                    Some(len) => {
                        found.push(Found::Code(&line[start..start + len]));
                        at = start + len + run;
                    }
                    None => at = start,
                }
            }
            b'!' if bytes.get(at + 1) == Some(&b'[') => match span(&line[at + 1..]) {
                Some((len, address)) => {
                    found.push(Found::Picture { raw: &line[at..at + 1 + len], address });
                    at += 1 + len;
                }
                None => at += 1,
            },
            b'[' => {
                if let Some((_, address)) = span(&line[at..]) {
                    found.push(Found::Link(address));
                }
                // Its text may hold a picture.
                at += 1;
            }
            _ => at += 1,
        }
    }
}

/// How long a code span is that `run` backticks opened.
fn end_of_code(bytes: &[u8], run: usize) -> Option<usize> {
    let mut at = 0;
    while at < bytes.len() {
        let ticks = bytes[at..].iter().take_while(|b| **b == b'`').count();
        if ticks == run {
            return Some(at);
        }
        at += ticks.max(1);
    }
    None
}

/// `[label](address "title")` at the start of a line's rest: its length and the address. Unlike Markdown it takes spaces and
/// backslashes in the address, as agents write paths.
fn span(rest: &str) -> Option<(usize, &str)> {
    let rest = &rest[..rest.floor_char_boundary(SPAN_BYTES)];
    let bytes = rest.as_bytes();
    let label = end_of_brackets(bytes, 1, b'[', b']', true)?;
    if bytes.get(label + 1) != Some(&b'(') {
        return None;
    }
    let start = label + 2;
    let inner = rest[start..].trim_start_matches([' ', '\t']);
    if let Some(pointed) = inner.strip_prefix('<') {
        let (address, after) = pointed.split_once('>')?;
        let end = rest.len() - after.len() + after.find(')')?;
        let title = rest[rest.len() - after.len()..end].trim();
        let is_title = title.is_empty() || (title.len() > 1 && title.starts_with(['"', '\'']) && title.ends_with(['"', '\'']));
        return (is_title && !address.is_empty()).then_some((end + 1, address));
    }
    let end = end_of_brackets(bytes, start, b'(', b')', false)?;
    let address = without_title(rest[start..end].trim_matches([' ', '\t']));
    (!address.is_empty()).then_some((end + 1, address))
}

/// Where the bracket ends that is open at `at`.
fn end_of_brackets(bytes: &[u8], mut at: usize, open: u8, close: u8, has_escapes: bool) -> Option<usize> {
    // Asked first, as it takes no time: a line may have thousands of open brackets.
    if !bytes.get(at..)?.contains(&close) {
        return None;
    }
    let mut depth = 0;
    while let Some(&byte) = bytes.get(at) {
        match byte {
            b'\\' if has_escapes => at += 1,
            _ if byte == open => depth += 1,
            _ if byte == close && depth == 0 => return Some(at),
            _ if byte == close => depth -= 1,
            _ => {}
        }
        at += 1;
    }
    None
}

/// `a b.png` of `a b.png "A title"`.
fn without_title(text: &str) -> &str {
    let Some(quote) = text.chars().last().filter(|c| matches!(c, '"' | '\'')) else { return text };
    let Some(start) = text[..text.len() - 1].rfind(quote) else { return text };
    let address = text[..start].trim_end_matches([' ', '\t']);
    if address.len() < start { address } else { text }
}

// ---- the files ----

/// Whether a file lies where keys and sessions of the user are. Nobody asks here, so such a file is left alone. The folders
/// above the one the user works in do not count, nor does the way to a worktree of Claude Code (`.claude/worktrees/<name>`).
fn is_private(real: &Path, roots: &Roots) -> bool {
    let below = roots.below(real).unwrap_or(real);
    let parts: Vec<_> = below.components().map(|c| c.as_os_str().to_string_lossy().to_lowercase()).collect();
    let mut rest = parts.iter().map(String::as_str).collect::<Vec<_>>();
    while let Some(at) = rest.iter().position(|part| PRIVATE_FOLDERS.contains(part)) {
        match rest[at..] {
            [".claude", "worktrees", _, _, ..] => drop(rest.drain(..at + 3)),
            _ => return true,
        }
    }
    rest.last().is_some_and(|name| name.starts_with("credentials"))
}

fn keep(store: &MediaStore, owner: &MediaOwner, real: &Path, new: NewMedia) -> Option<ChatMedia> {
    let name = real.file_name()?.to_string_lossy().into_owned();
    store.add_file(owner, open_resolved(real).ok()?, NewMedia { name, ..new }).ok()
}

/// Copies the pictures of `spans` that lie in the folders of the thread, in their order, and those elsewhere for which
/// `is_open` says that the agent could hand them over without a question. A vector picture is a file, only in the folders of
/// the thread; what is no picture at all is left out, whatever its name says. A picture the agent handed over or its provider
/// made stands in the turn already: the message only gets the entry of that one, and the window draws its name.
pub(crate) fn copy_pictures(
    store: &MediaStore,
    owner: &MediaOwner,
    place: &MediaPlace,
    is_open: &dyn Fn(&Path) -> bool,
    spans: &[PictureSpan],
    shown: &[ChatMedia],
    found: &UnboundedSender<ChatMedia>,
) {
    let earlier = |is_it: &dyn Fn(&ChatMedia) -> bool, raw: &String| {
        let earlier = shown.iter().filter(|media| matches!(media.origin, MediaOrigin::HandedOver | MediaOrigin::Generated));
        earlier.rev().find(|media| is_it(media)).map(|media| ChatMedia { src: Some(raw.clone()), ..media.clone() })
    };
    for PictureSpan { raw, address } in spans {
        let (real, is_inside) = match resolve_link(address, &place.base, &place.roots).0 {
            Resolved::Inside(real) => (real, true),
            Resolved::Outside(real) => (real, false),
            Resolved::Refused(_) => continue,
        };
        let may_copy = if is_inside { !is_private(&real, &place.roots) } else { is_open(&real) };
        if !may_copy {
            // The user agreed to it.
            let path = shown_path(&real);
            if let Some(media) = earlier(&|media| media.source_path.as_ref() == Some(&path), raw) {
                let _ = found.send(media);
            }
            continue;
        }
        let only_pictures = !is_inside || !real.extension().is_some_and(|e| e.eq_ignore_ascii_case("svg"));
        let new = NewMedia { src: Some(raw.clone()), only_pictures, ..NewMedia::new("", MediaOrigin::Answer) };
        let Some(media) = keep(store, owner, &real, new) else { continue };
        let shown = earlier(&|shown| shown.sha256 == media.sha256, raw);
        if shown.is_some() {
            let _ = store.remove(owner, &media.id);
        }
        let _ = found.send(shown.unwrap_or(media));
    }
}

/// What a turn shows already.
#[derive(Debug, Default, Clone)]
pub(crate) struct Shown {
    /// The originals of its pictures and files.
    pub files: HashSet<String>,
    /// The addresses of the pictures whose copies are still on their way.
    pub coming: Vec<String>,
    /// What it shows large: handed over, made by the provider or in the text.
    pub media: Vec<ChatMedia>,
}

/// Copies the files of `names` that lie in the folders of the thread and were made or changed since the turn began, except
/// those that are `shown` already.
pub(crate) fn copy_new_files(
    store: &MediaStore,
    owner: &MediaOwner,
    place: &MediaPlace,
    names: &[String],
    since: SystemTime,
    shown: Shown,
    found: &UnboundedSender<ChatMedia>,
) {
    let since = since.checked_sub(CLOCK_STEP).unwrap_or(since);
    let Shown { files: mut shown, coming, .. } = shown;
    for address in coming {
        if let Resolved::Inside(real) = resolve_link(&address, &place.base, &place.roots).0 {
            shown.insert(shown_path(&real));
        }
    }
    let mut left = FILES_PER_TURN;
    for name in names {
        let Resolved::Inside(real) = resolve_link(name, &place.base, &place.roots).0 else { continue };
        // The name may be a link to another kind of file.
        if left == 0
            || is_private(&real, &place.roots)
            || !is_opened_by_people(&real.to_string_lossy())
            || !shown.insert(shown_path(&real))
        {
            continue;
        }
        let Ok(about) = std::fs::symlink_metadata(&real) else { continue };
        // A copied or unpacked file keeps the time of its last change.
        if ![about.modified(), about.created()].into_iter().flatten().any(|at| at >= since) {
            continue;
        }
        if let Some(media) = keep(store, owner, &real, NewMedia::new("", MediaOrigin::Answer)) {
            left -= 1;
            let _ = found.send(media);
        }
    }
}

#[cfg(test)]
#[path = "answer_media_tests.rs"]
mod tests;
