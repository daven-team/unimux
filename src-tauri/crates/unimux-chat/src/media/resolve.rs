//! The only way from a text to a file on this computer: [`resolve_local`]. The text comes from an agent, a tool or a cloned
//! project, so it is hostile until this module has looked at it.
//!
//! What must not happen: a file call that makes Windows or macOS contact a server (it would hand over the login of the user),
//! an answer "inside the project" for a file outside of it, and a wait on a pipe or a device. So
//!
//! 1. the text alone is checked, without a file call ([`parse`]): no other computer, no device, no stream;
//! 2. the path is walked part by part with a call that follows no link. Where a part is a link, its target goes through the
//!    same check before anything is asked about it;
//! 3. only then the system resolves the path, and the result is compared with the roots.
//!
//! What was resolved is opened with [`open_resolved`], which proves that the handle is the file that was resolved: a link that
//! somebody put in between is refused. From there on the handle is read, not the path.
//!
//! On Windows every file call gets the `\\?\` form, so the name that was checked is the name that is opened (Windows drops
//! nothing from its end and finds no devices in it), and a long path is no exception.
//!
//! Between the steps 2 and 3 a program on this computer can put a link in place, and the system then follows it. Such a program
//! can contact a server by itself, so that gives it nothing; what matters is that no other file is read, which the handle proves.
//!
//! A hard link cannot be told from the file itself. A program of the agent that can make one can read the file anyway.

use std::collections::VecDeque;
use std::fs::{File, Metadata};
use std::io::{self, Read, Seek};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};

/// More links than this in one path lead in a circle.
const MAX_LINKS: usize = 32;
/// No path of Windows is longer.
const MAX_TEXT: usize = 32 * 1024;

/// Where a text leads. The paths are the real ones, as `std::fs::canonicalize` writes them ([`shown_path`] for the user).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Resolved {
    /// A file in one of the roots.
    Inside(PathBuf),
    /// A file elsewhere on this computer: nothing reads it before the user agreed.
    Outside(PathBuf),
    Refused(RefuseReason),
}

/// Why a text leads to no file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RefuseReason {
    /// No path of a file: empty, another kind of address, a device or a stream of a file.
    BadPath,
    /// It leads to another computer.
    Network,
    NotFound,
    /// A folder, a pipe or a device.
    NotAFile,
    /// It lies among the data of unimux.
    Private,
    /// Its links lead in a circle.
    TooManyLinks,
    /// Another file took its place meanwhile.
    Changed,
    /// The system lets nobody read it.
    Unreadable,
}

/// Where a path starts.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Volume {
    /// The root of a Unix system.
    Root,
    /// A drive of Windows, in upper case.
    Drive(char),
    /// A share of another computer, in lower case.
    Share(String, String),
}

/// An absolute path in parts, without `.` and `..`.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Place {
    volume: Volume,
    parts: Vec<String>,
}

/// A path as a text writes it.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Written {
    /// `None`: it goes on from another path.
    volume: Option<Volume>,
    /// It starts at the root of its volume.
    is_rooted: bool,
    parts: Vec<String>,
}

/// The folders a file may come from without a question, and those it never comes from.
#[derive(Debug, Clone, Default)]
pub struct Roots {
    inside: Vec<Root>,
    never: Vec<PathBuf>,
}

#[derive(Debug, Clone)]
struct Root {
    /// As the project has it; its links are the user's own.
    given: Option<Place>,
    real: PathBuf,
}

impl Roots {
    /// The roots that exist. They are the user's choice (the folder of a project, a worktree, the working folder of a thread),
    /// never a text of an agent: their links are followed and they may lie on a share. Asks the file system, so not on an async
    /// worker.
    pub fn new(roots: impl IntoIterator<Item = PathBuf>) -> Roots {
        let root = |path: PathBuf| std::fs::canonicalize(&path).ok().map(|real| Root { given: Place::of(&path), real });
        Roots { inside: roots.into_iter().filter_map(root).collect(), never: Vec::new() }
    }

    /// No file in `folder` is given out, except one in a root that lies deeper in `folder`. For the data folder of unimux.
    pub fn never(mut self, folder: &Path) -> Roots {
        self.never.extend(std::fs::canonicalize(folder));
        self
    }

    /// The same without the roots on another computer, so that nothing it finds asks a server.
    pub fn on_this_computer(mut self) -> Roots {
        let is_near = |place: &Place| {
            check_volume(&place.volume, &Roots::default()).is_ok()
                && !(place.volume == Volume::Root && is_automount(&place.parts))
        };
        self.inside
            .retain(|root| root.given.as_ref().is_none_or(is_near) && Place::of(&root.real).is_some_and(|real| is_near(&real)));
        self
    }

    /// Whether a root lies on `volume`: then the user works there already.
    fn use_volume(&self, volume: &Volume) -> bool {
        self.inside.iter().any(|root| {
            root.given.as_ref().is_some_and(|given| given.volume == *volume)
                || Place::of(&root.real).is_some_and(|real| real.volume == *volume)
        })
    }

    /// Whether `place` is a root or a folder above one, as the project writes it.
    fn lead_through(&self, place: &Place) -> bool {
        self.inside.iter().filter_map(|root| root.given.as_ref()).any(|given| given.is_in(place))
    }

    pub(super) fn hold(&self, real: &Path) -> bool {
        self.inside.iter().any(|root| real.starts_with(&root.real))
    }

    /// What of a real path lies below the deepest root that holds it: the way there is the user's own.
    pub fn below<'a>(&self, real: &'a Path) -> Option<&'a Path> {
        let below = self.inside.iter().filter_map(|root| real.strip_prefix(&root.real).ok());
        below.min_by_key(|rest| rest.components().count())
    }

    /// A real path as the user knows it: from the root as the project writes it, which may lead there by a link or by the letter
    /// of a share. The last root that holds it counts.
    pub fn path_for_user(&self, real: &Path) -> String {
        let from_root = |root: &Root| Some(root.given.as_ref()?.path().join(real.strip_prefix(&root.real).ok()?));
        shown_path(&self.inside.iter().rev().find_map(from_root).unwrap_or_else(|| real.to_path_buf()))
    }

    /// The deepest root that holds a real path.
    pub(crate) fn root_of(&self, real: &Path) -> Option<&Path> {
        let holds = self.inside.iter().map(|root| root.real.as_path()).filter(|root| real.starts_with(root));
        holds.max_by_key(|root| root.components().count())
    }

    /// Whether a path as [`shown_path`] writes it lies in a root: for a text about a file, not for a decision to read it.
    pub fn name_inside(&self, shown: &str) -> bool {
        self.inside.iter().any(|root| Path::new(shown).starts_with(shown_path(&root.real)))
    }

    fn are_private(&self, real: &Path) -> bool {
        let is_own =
            |root: &Root, never: &PathBuf| root.real != *never && root.real.starts_with(never) && real.starts_with(&root.real);
        self.never.iter().any(|never| real.starts_with(never) && !self.inside.iter().any(|root| is_own(root, never)))
    }
}

impl Place {
    /// `None` for a relative path and for one that is no text.
    fn of(path: &Path) -> Option<Place> {
        let Written { volume, parts, .. } = split(path.to_str()?, cfg!(windows)).ok()?;
        Some(Place { volume: volume?, parts: parts.into_iter().filter(|p| !p.is_empty() && p != ".").collect() })
    }

    /// The form every file call gets.
    fn path(&self) -> PathBuf {
        let (start, separator) = match &self.volume {
            Volume::Root => ("/".to_string(), "/"),
            Volume::Drive(letter) => (format!(r"\\?\{letter}:\"), r"\"),
            Volume::Share(server, share) => (format!(r"\\?\UNC\{server}\{share}\"), r"\"),
        };
        PathBuf::from(start + &self.parts.join(separator))
    }

    /// Whether it is `folder` or lies in it, by the names alone.
    fn is_in(&self, folder: &Place) -> bool {
        // The file systems of Windows and macOS do not tell apart upper and lower case.
        let is_same =
            |(a, b): (&String, &String)| a == b || (cfg!(not(target_os = "linux")) && a.to_lowercase() == b.to_lowercase());
        self.volume == folder.volume
            && self.parts.len() >= folder.parts.len()
            && self.parts.iter().zip(&folder.parts).all(is_same)
    }
}

/// Finds the file `text` names: a path or a `file:` address; a relative one goes on from `base`, the folder the agent works
/// in. Asks the file system, so not on an async worker.
pub fn resolve_local(text: &str, base: &Path, roots: &Roots) -> Resolved {
    match find(text, base, roots) {
        Ok(real) if roots.hold(&real) => Resolved::Inside(real),
        Ok(real) => Resolved::Outside(real),
        Err(reason) => Resolved::Refused(reason),
    }
}

/// The place in the text of a link: `src/a.rs:12`, `src/a.rs:12:5`, `src/a.rs#L12`, and a range from there, `src/a.rs:12-20`.
fn split_line(text: &str) -> Option<(&str, u32)> {
    let number = |digits: &str| Some(digits).filter(|d| d.bytes().all(|b| b.is_ascii_digit())).and_then(|d| d.parse().ok());
    if let Some((path, line)) = text.rsplit_once("#L") {
        let digits = line.split(['-', 'C', ':']).next().unwrap_or_default();
        return number(digits).map(|line| (path, line));
    }
    let place = |text| {
        let (start, last) = str::rsplit_once(text, ':').and_then(|(start, last)| Some((start, number(last)?)))?;
        Some(start.rsplit_once(':').and_then(|(path, line)| Some((path, number(line)?))).unwrap_or((start, last)))
    };
    // The end of a range is a line, or a line and a column. In `day-2:12` the hyphen belongs to the name.
    let is_end = |end: &str| end.split(':').count() <= 2 && end.split(':').all(|part| number(part).is_some());
    text.rsplit_once('-').filter(|(_, end)| is_end(end)).and_then(|(start, _)| place(start)).or_else(|| place(text))
}

/// [`resolve_local`] for the text of a link in a message, which may name a line or a heading and may be escaped as an address.
/// The file with exactly that name wins.
pub fn resolve_link(text: &str, base: &Path, roots: &Roots) -> (Resolved, Option<u32>) {
    let whole = resolve_local(text, base, roots);
    let is_missing = |found: &Resolved| matches!(found, Resolved::Refused(RefuseReason::NotFound | RefuseReason::BadPath));
    let (path, line) = split_line(text).map_or((text, None), |(path, line)| (path, Some(line)));
    if !is_missing(&whole) {
        // The end of a `file:` address belongs to no name.
        let is_address = text.get(..5).is_some_and(|start| start.eq_ignore_ascii_case("file:"));
        return (whole, line.filter(|_| is_address));
    }
    // `README.md#setup`, `a.rs?plain=1`.
    let file = &path[..path.find(['?', '#']).unwrap_or(path.len())];
    let as_address = |text: &str| [Some(text.to_string()), unescape(text).ok()].into_iter().flatten().collect::<Vec<_>>();
    let mut candidates = [as_address(path), as_address(file)].concat();
    candidates.dedup();
    // The path of an address without its `file:`.
    candidates.iter_mut().for_each(|path| *path = without_slash(path, cfg!(windows)).to_string());
    let mut found: Vec<Resolved> = candidates.iter().map(|text| resolve_local(text, base, roots)).collect();
    let at = found.iter().position(|found| !is_missing(found));
    (found.swap_remove(at.unwrap_or(0)), line.filter(|_| at.is_some()))
}

fn find(text: &str, base: &Path, roots: &Roots) -> Result<PathBuf, RefuseReason> {
    let place = walk(parse(text, cfg!(windows))?, base, roots)?;
    let real = std::fs::canonicalize(place.path()).map_err(refused)?;
    // The system may know the volume by another name.
    check_volume(&Place::of(&real).ok_or(RefuseReason::BadPath)?.volume, roots)?;
    if roots.are_private(&real) {
        return Err(RefuseReason::Private);
    }
    // Not opened to find out: a pipe would wait.
    if !std::fs::symlink_metadata(&real).map_err(refused)?.is_file() {
        return Err(RefuseReason::NotAFile);
    }
    Ok(real)
}

/// Follows `asked` without letting the system follow a link by itself. The result has no link in it but those of the roots.
fn walk(asked: Written, base: &Path, roots: &Roots) -> Result<Place, RefuseReason> {
    let mut place = match asked.volume {
        Some(volume) => Place { volume, parts: Vec::new() },
        None => Place::of(base).ok_or(RefuseReason::BadPath)?,
    };
    if asked.is_rooted {
        place.parts.clear();
    }
    check_volume(&place.volume, roots)?;
    let mut rest = VecDeque::from(asked.parts);
    let mut links = 0;
    while let Some(part) = rest.pop_front() {
        match part.as_str() {
            "" | "." => continue,
            ".." => {
                place.parts.pop();
                continue;
            }
            _ => place.parts.push(part),
        }
        if place.volume == Volume::Root && is_automount(&place.parts) {
            return Err(RefuseReason::Network);
        }
        let path = place.path();
        if !std::fs::symlink_metadata(&path).map_err(refused)?.is_symlink() {
            continue;
        }
        if roots.lead_through(&place) {
            // The way to the project, which the user took as well.
            place = std::fs::canonicalize(&path).ok().and_then(|real| Place::of(&real)).ok_or(RefuseReason::Unreadable)?;
            check_volume(&place.volume, roots)?;
            continue;
        }
        links += 1;
        if links > MAX_LINKS {
            return Err(RefuseReason::TooManyLinks);
        }
        // An error is a kind of link only the system itself could follow.
        let target = std::fs::read_link(&path).map_err(|_| RefuseReason::BadPath)?;
        let target = parse_path(target.to_str().ok_or(RefuseReason::BadPath)?, cfg!(windows))?;
        match target.volume {
            Some(volume) => place = Place { volume, parts: Vec::new() },
            None if target.is_rooted => place.parts.clear(),
            None => drop(place.parts.pop()),
        }
        check_volume(&place.volume, roots)?;
        for part in target.parts.into_iter().rev() {
            rest.push_front(part);
        }
    }
    Ok(place)
}

fn refused(e: io::Error) -> RefuseReason {
    match e.kind() {
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory | io::ErrorKind::InvalidFilename => RefuseReason::NotFound,
        _ => RefuseReason::Unreadable,
    }
}

/// Whether files of `volume` may be asked for. No call here leaves this computer.
fn check_volume(volume: &Volume, roots: &Roots) -> Result<(), RefuseReason> {
    if roots.use_volume(volume) {
        return Ok(());
    }
    match volume {
        Volume::Root => Ok(()),
        Volume::Share(..) => Err(RefuseReason::Network),
        Volume::Drive(letter) => check_drive(*letter),
    }
}

#[cfg(windows)]
fn check_drive(letter: char) -> Result<(), RefuseReason> {
    use windows::Win32::Storage::FileSystem::GetDriveTypeW;
    use windows::core::HSTRING;
    // Of winbase.h.
    const DRIVE_UNKNOWN: u32 = 0;
    const DRIVE_NO_ROOT_DIR: u32 = 1;
    const DRIVE_REMOTE: u32 = 4;
    // SAFETY: a valid string for the time of the call.
    match unsafe { GetDriveTypeW(&HSTRING::from(format!(r"{letter}:\"))) } {
        DRIVE_REMOTE => Err(RefuseReason::Network),
        DRIVE_UNKNOWN | DRIVE_NO_ROOT_DIR => Err(RefuseReason::NotFound),
        _ => Ok(()),
    }
}

#[cfg(not(windows))]
fn check_drive(_letter: char) -> Result<(), RefuseReason> {
    Err(RefuseReason::BadPath)
}

/// Whether the system would ask a server for a folder there, for `/net/<server>` of macOS and Linux.
fn is_automount(parts: &[String]) -> bool {
    let is = |i: usize, name: &str| parts.get(i).is_some_and(|p| p.eq_ignore_ascii_case(name));
    let is_net = |i: usize| is(i, "net") || is(i, "network");
    is_net(0) || (is(0, "System") && is(1, "Volumes") && is(2, "Data") && is_net(3))
}

// ---- the text ----

/// Reads a path or a `file:` address and refuses what leads out of this computer or to no file. No file call.
fn parse(text: &str, windows: bool) -> Result<Written, RefuseReason> {
    if text.len() > MAX_TEXT {
        return Err(RefuseReason::BadPath);
    }
    match file_address(text, windows)? {
        Some(path) => parse_path(&path, windows),
        None if has_scheme(text) => Err(RefuseReason::BadPath),
        None => parse_path(text, windows),
    }
}

/// `http://` and the like. A drive has one letter and no two slashes.
fn has_scheme(text: &str) -> bool {
    text.split_once("://").is_some_and(|(scheme, _)| {
        scheme.len() > 1 && scheme.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'.' | b'-'))
    })
}

/// The path of a `file:` address, its escapes read once; `None` for any other text.
fn file_address(text: &str, windows: bool) -> Result<Option<String>, RefuseReason> {
    let Some(rest) = text.get(..5).filter(|s| s.eq_ignore_ascii_case("file:")).map(|_| &text[5..]) else { return Ok(None) };
    let rest = &rest[..rest.find(['?', '#']).unwrap_or(rest.len())];
    let path = match rest.strip_prefix("//") {
        Some(after) => {
            let (host, path) = after.split_at(after.find(['/', '\\']).unwrap_or(after.len()));
            if host.is_empty() || host.eq_ignore_ascii_case("localhost") {
                path
            } else if windows && drive_of(host).is_some() {
                // `file://C:/a` is wrong but common.
                after
            } else {
                return Err(RefuseReason::Network);
            }
        }
        None => rest,
    };
    Ok(Some(without_slash(&unescape(path)?, windows).to_string()))
}

/// `C:/a` of `/C:/a`, as an address writes a drive.
fn without_slash(path: &str, windows: bool) -> &str {
    path.strip_prefix(['/', '\\']).filter(|rest| windows && drive_of(rest).is_some()).unwrap_or(path)
}

/// `%41` becomes `A`; a percent sign without two digits stays.
fn unescape(text: &str) -> Result<String, RefuseReason> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while let Some(&byte) = bytes.get(i) {
        let digit = |at: usize| bytes.get(at).and_then(|b| char::from(*b).to_digit(16)).and_then(|d| u8::try_from(d).ok());
        match (byte, digit(i + 1), digit(i + 2)) {
            (b'%', Some(high), Some(low)) => {
                out.push(high << 4 | low);
                i += 3;
            }
            _ => {
                out.push(byte);
                i += 1;
            }
        }
    }
    String::from_utf8(out).map_err(|_| RefuseReason::BadPath)
}

/// Checks a path, one of a text or the target of a link.
fn parse_path(text: &str, windows: bool) -> Result<Written, RefuseReason> {
    let written = split(text, windows)?;
    let is_name = |part: &String| if windows { is_windows_name(part) } else { !part.contains('\0') };
    let goes_nowhere = written.volume.is_none() && !written.is_rooted && written.parts.iter().all(String::is_empty);
    if goes_nowhere || !written.parts.iter().all(is_name) {
        return Err(RefuseReason::BadPath);
    }
    Ok(written)
}

/// Takes a path apart. Only what starts it is checked.
fn split(text: &str, windows: bool) -> Result<Written, RefuseReason> {
    let is_separator = |c: char| c == '/' || (windows && c == '\\');
    let parts = |text: &str| text.split(is_separator).map(str::to_string).collect::<Vec<_>>();
    let on_drive = |text: &str| match (drive_of(text), text.get(2..)) {
        (Some(letter), Some(rest)) if rest.starts_with(is_separator) => {
            Ok(Written { volume: Some(Volume::Drive(letter)), is_rooted: true, parts: parts(rest) })
        }
        // `C:a` goes on from wherever the drive stands.
        _ => Err(RefuseReason::BadPath),
    };
    if windows && let Some(rest) = text.strip_prefix(r"\\?\") {
        return match rest.get(..4).filter(|start| start.eq_ignore_ascii_case(r"UNC\")) {
            Some(_) => on_share(&parts(&rest[4..])),
            None => on_drive(rest),
        };
    }
    // Two of either kind start the name of another computer, on every system: also macOS gets such texts.
    if text.chars().take(2).filter(|c| matches!(c, '/' | '\\')).count() == 2 {
        return if windows { on_share(&parts(&text[2..])) } else { Err(RefuseReason::Network) };
    }
    if windows && drive_of(text).is_some() {
        return on_drive(text);
    }
    let is_rooted = text.starts_with(is_separator);
    Ok(Written { volume: (is_rooted && !windows).then_some(Volume::Root), is_rooted, parts: parts(text) })
}

fn on_share(parts: &[String]) -> Result<Written, RefuseReason> {
    let [server, share, rest @ ..] = parts else { return Err(RefuseReason::Network) };
    // `\\.\` and `\\?\` lead to devices.
    if matches!(server.as_str(), "." | "?") {
        return Err(RefuseReason::BadPath);
    }
    if server.is_empty() || share.is_empty() || !is_windows_name(server) || !is_windows_name(share) || share == ".." {
        return Err(RefuseReason::Network);
    }
    let volume = Some(Volume::Share(server.to_lowercase(), share.to_lowercase()));
    Ok(Written { volume, is_rooted: true, parts: rest.to_vec() })
}

/// The letter of a text that starts with a drive.
fn drive_of(text: &str) -> Option<char> {
    let mut chars = text.chars();
    let letter = chars.next().filter(char::is_ascii_alphabetic)?;
    (chars.next() == Some(':')).then(|| letter.to_ascii_uppercase())
}

/// Whether a part of a path is the name of a file or a folder: no stream (`a.txt:b`), no device (`nul.txt`), no mark of the
/// system (`\??\`) and nothing Windows would silently change.
fn is_windows_name(part: &str) -> bool {
    if matches!(part, "" | "." | "..") {
        return true;
    }
    !part.chars().any(|c| c < ' ' || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
        && !part.ends_with(['.', ' '])
        && !is_device_name(part)
}

/// The names Windows keeps for devices, with any extension.
pub(super) fn is_device_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or_default().trim_end().to_ascii_uppercase();
    if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$") {
        return true;
    }
    let number = stem.strip_prefix("COM").or_else(|| stem.strip_prefix("LPT"));
    number.is_some_and(|n| {
        n.chars().count() == 1 && n.chars().all(|c| c.is_ascii_digit() || matches!(c, '\u{b9}' | '\u{b2}' | '\u{b3}'))
    })
}

/// `real` as the user reads and copies it: without the `\\?\` of Windows.
pub fn shown_path(real: &Path) -> String {
    let text = real.to_string_lossy();
    match text.strip_prefix(r"\\?\") {
        Some(rest) if cfg!(windows) => rest.strip_prefix(r"UNC\").map_or_else(|| rest.to_string(), |share| format!(r"\\{share}")),
        _ => text.into_owned(),
    }
}

// ---- the handle ----

/// A file that [`resolve_local`] found, open. What is known about it comes from the handle.
#[derive(Debug)]
pub struct OpenedFile {
    file: File,
    path: PathBuf,
    size: u64,
    modified: Option<SystemTime>,
}

/// Opens the file a [`Resolved`] names. The file that is open is the one that was resolved, or it is refused.
pub fn open_resolved(real: &Path) -> Result<OpenedFile, RefuseReason> {
    let file = open_no_wait(real).map_err(refused)?;
    let about = file.metadata().map_err(refused)?;
    if !about.is_file() {
        return Err(RefuseReason::NotAFile);
    }
    let opened = OpenedFile { size: about.len(), modified: about.modified().ok(), path: real.to_path_buf(), file };
    if opened.is_in_place() { Ok(opened) } else { Err(RefuseReason::Changed) }
}

impl OpenedFile {
    /// The real path (`shown_path` for the user).
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// The size when it was opened.
    pub fn size(&self) -> u64 {
        self.size
    }

    /// Whether the file is still what it was when it was opened: for one the user was asked about in the meantime.
    pub fn is_unchanged(&self) -> bool {
        let same = |about: Metadata| about.len() == self.size && about.modified().ok() == self.modified;
        self.file.metadata().is_ok_and(same) && self.is_in_place()
    }

    /// The first bytes, at most `limit`. Who reads it next begins at the start again.
    pub(super) fn peek(&mut self, limit: u64) -> io::Result<Vec<u8>> {
        let mut start = Vec::new();
        self.file.rewind()?;
        self.file.by_ref().take(limit).read_to_end(&mut start)?;
        self.file.rewind()?;
        Ok(start)
    }

    /// Whether its path still leads to the open file.
    pub(super) fn is_in_place(&self) -> bool {
        is_at(&self.file, &self.path)
    }

    /// The size it has now.
    pub(super) fn size_now(&self) -> io::Result<u64> {
        Ok(self.file.metadata()?.len())
    }
}

impl Read for OpenedFile {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.file.read(buf)
    }
}

#[cfg(unix)]
pub(super) fn open_no_wait(path: &Path) -> io::Result<File> {
    use std::os::unix::fs::OpenOptionsExt;
    // Without O_NONBLOCK the open of a pipe waits for its other end.
    std::fs::OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(path)
}

/// Follows a link, on purpose: a file that OneDrive keeps online would else open without its content. `is_at` finds the link.
#[cfg(windows)]
pub(super) fn open_no_wait(path: &Path) -> io::Result<File> {
    File::open(path)
}

#[cfg(unix)]
fn is_at(file: &File, path: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    let same = |a: &Metadata, b: &Metadata| (a.dev(), a.ino()) == (b.dev(), b.ino());
    // O_NOFOLLOW says nothing about the folders above.
    std::fs::canonicalize(path).is_ok_and(|now| now == path)
        && matches!((file.metadata(), std::fs::symlink_metadata(path)), (Ok(a), Ok(b)) if same(&a, &b))
}

#[cfg(windows)]
fn is_at(file: &File, path: &Path) -> bool {
    final_path(file).is_ok_and(|now| now == path)
}

/// Where the open file lies, in the form `std::fs::canonicalize` gives.
#[cfg(windows)]
fn final_path(file: &File) -> io::Result<PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Storage::FileSystem::{FILE_NAME_NORMALIZED, GetFinalPathNameByHandleW};
    let mut buffer = vec![0u16; 512];
    loop {
        // SAFETY: the handle is open for the time of the call, and the buffer is as long as it says.
        let len = unsafe { GetFinalPathNameByHandleW(HANDLE(file.as_raw_handle()), &mut buffer, FILE_NAME_NORMALIZED) } as usize;
        match len {
            0 => return Err(io::Error::last_os_error()),
            // It did not fit: the length it needs.
            _ if len >= buffer.len() => buffer.resize(len + 1, 0),
            _ => return Ok(std::ffi::OsString::from_wide(&buffer[..len]).into()),
        }
    }
}

#[cfg(test)]
#[path = "resolve_tests.rs"]
mod tests;
