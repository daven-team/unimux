//! Pictures and files of a chat. An event holds a [`ChatMedia`]: a name, a type and an id, never the content. unimux keeps its
//! own copy of the content, so a picture stays in the chat when its original changes or goes.
//!
//! # From a path to an item
//!
//! ```text
//! let place = chat.media_place(&thread)?;                       // base and roots of the thread
//! match resolve_local(text, &place.base, &place.roots) {        // the ONLY way from a text to a file
//!     Resolved::Inside(real) => {
//!         let file = open_resolved(&real)?;                     // the handle, proven to be that file
//!         let media = chat.media().add_file(&MediaOwner::from(&thread), file, NewMedia::new(name, origin))?;
//!         // `media` goes into ItemBody::Media, into the `media` of a ToolCall, Command or AgentMessage,
//!         // or into Attachment.media
//!     }
//!     Resolved::Outside(real) => {}                             // ask the user, with shown_path(&real)
//!     Resolved::Refused(reason) => {}                           // tell why
//! }
//! ```
//!
//! Bytes that came in a result go in with [`MediaStore::add_bytes`]. Everything here waits for the disk: call it in
//! `spawn_blocking`. While a question to the user waits, keep the [`OpenedFile`] and ask [`OpenedFile::is_unchanged`] after it.
//!
//! # What an agent shows
//!
//! A file an agent names goes through [`find_file`] with the [`ShowPlace`] of its thread (`ChatService::show_place`): it says
//! whether the user is asked first. Pictures may come from more folders than other files, and a file that may hold a password is
//! never shown without a question, wherever it lies.
//!
//! # Sending a draft
//!
//! Pictures of a message that is not sent yet belong to a draft. Sending has two steps, as a message can be refused and a
//! pasted picture has no other original:
//!
//! ```text
//! let sent = chat.media().copy_draft(&draft, &ids, &thread)?;   // before the start or the send; the draft stays whole
//! chat.start(..) or chat.send(..)                               // with `sent` in Attachment.media
//! chat.media().remove_all(&MediaOwner::Draft(draft))?;          // only when that was Ok
//! ```
//!
//! After a refusal the user tries again with the same draft and the same ids, as often as it takes. A refused start removes the
//! copies of its thread by itself; after a refused send into a thread that goes on, [`MediaStore::remove`] takes each of `sent`
//! out of it.
//!
//! # Space
//!
//! The copies have limits ([`AUTOMATIC_BYTES`], [`CHATS_BYTES`], [`DISK_FREE_BYTES`]), and the user can delete them
//! ([`MediaStore::clear`]); `sweep.rs` has the rules. So a copy of an event may be gone: [`StoredMedia::removed`] and
//! [`MediaError::Removed`] say why, and the page asks `chat:media:removed`. Adding one may answer [`MediaError::NoRoom`] or
//! [`MediaError::DiskFull`]: a picture that came by itself is left out then, with a note in its step, and whoever chose a file
//! hears the reason.
//!
//! # Rules
//!
//! - No other code turns a text into a path of a file to show, to copy or to open. More roots (the temp folder, the pictures of
//!   Codex) come in through [`Roots::new`].
//! - The type is what the first bytes say ([`header`]). A picture too large to draw, an SVG and everything else is a file.
//! - A copy is found by its owner and its id ([`MediaStore::get`]). No agent and no page ever gets its path; how an agent
//!   gets the picture is in [`for_agent`].
//! - The page draws `unimux-media` addresses (`mediaUrl` of `src/shared/chatMedia.ts`, `unimux-app/src/media_scheme.rs`), which
//!   serve the pictures of threads only, and asks for everything else through the `chat:media:*` and `chat:link:resolve`
//!   channels (`unimux-app/src/commands/chat_media.rs`).
mod agent;
mod handover;
pub mod header;
mod listed;
mod mark;
mod resolve;
mod store;
mod sweep;

use std::path::PathBuf;

pub use agent::{AGENT_PICTURE_BYTES, NO_PICTURES, for_agent, without_pictures};
pub(crate) use agent::{picture_path, read_picture};
pub use handover::{Consent, FoundFile, ShowFolders, ShowPlace, find_file};
pub(crate) use listed::Listed;
pub use listed::Original;
pub use resolve::{OpenedFile, RefuseReason, Resolved, Roots, open_resolved, resolve_link, resolve_local, shown_path};
#[cfg(test)]
pub(crate) use store::now_ms;
pub use store::{MediaOwner, MediaStore, NewMedia, OpenTarget, Removal, StoredMedia};
pub(crate) use store::{hex, is_drawable};
pub use sweep::MediaUsage;

const MIB: u64 = 1024 * 1024;

/// The largest picture. `src/shared/chatMedia.ts` has the limits the page needs too; a test compares them.
pub const PICTURE_BYTES: u64 = 20 * MIB;
/// The largest file.
pub const FILE_BYTES: u64 = 100 * MIB;
/// What the pictures of one message that is not sent yet take together.
pub const DRAFT_BYTES: u64 = 200 * MIB;
/// What the pictures that came by themselves (a tool result, a look at a file, an answer) take in one chat. Above it the oldest
/// ones go; what somebody chose to put into the chat never does.
pub const AUTOMATIC_BYTES: u64 = 500 * MIB;
/// What all chats take together, and what stays free on the disk.
pub const CHATS_BYTES: u64 = 5 * 1024 * MIB;
pub const DISK_FREE_BYTES: u64 = 2 * 1024 * MIB;
/// How many files an agent hands over in one call.
pub const FILES_PER_CALL: usize = 10;
/// How many pictures of one tool result are kept.
pub const PICTURES_PER_RESULT: usize = 8;
/// A picture with more pixels, or a longer side, is drawn only after a click.
pub const DRAWN_PIXELS: u64 = 16_000_000;
pub const DRAWN_SIDE: u32 = 8192;
/// A picture with more pixels is a file.
pub const PICTURE_PIXELS: u64 = 50_000_000;
/// The same for all frames of a moving picture together.
pub const MOVING_PIXELS: u64 = 500_000_000;
/// Where counting the frames stops.
pub const FRAMES_COUNTED: u32 = 1000;

/// The longest name a file is shown and saved under, in characters.
const NAME_CHARS: usize = 120;

/// Where the files of a thread come from: its working folder, and the folders that need no question.
#[derive(Debug, Clone)]
pub struct MediaPlace {
    pub base: PathBuf,
    pub roots: Roots,
}

/// Why something did not become a [`crate::event::ChatMedia`].
#[derive(Debug, thiserror::Error)]
pub enum MediaError {
    /// The id of a thread or a draft that is no uuid.
    #[error("no such chat")]
    UnknownOwner,
    #[error("the file cannot be used: {0:?}")]
    Refused(RefuseReason),
    #[error("the picture is larger than {} MB", PICTURE_BYTES / MIB)]
    PictureTooLarge,
    #[error("the file is larger than {} MB", FILE_BYTES / MIB)]
    FileTooLarge,
    #[error("the pictures of the message are larger than {} MB together", DRAFT_BYTES / MIB)]
    DraftFull,
    #[error("the file is no picture the chat can show")]
    NotAPicture,
    /// Nothing has the id, or its copy and its original are gone.
    #[error("the file is no longer there")]
    Gone,
    /// unimux took the copy away, and there is no original to open.
    #[error("{}", match .0 { Removal::Space => "the file was removed to save space", Removal::User => "the user deleted the file" })]
    Removed(Removal),
    /// The copies of all chats take what they may, and none of them may go for a new one.
    #[error("the files of the chats take {} GB, which is all they may; the user can delete them in the settings of unimux", CHATS_BYTES / (1024 * MIB))]
    NoRoom,
    #[error("less than {} GB of the disk is free", DISK_FREE_BYTES / (1024 * MIB))]
    DiskFull,
    #[error("the copy of the file failed: {0}")]
    Io(#[from] std::io::Error),
}

impl From<RefuseReason> for MediaError {
    fn from(reason: RefuseReason) -> Self {
        MediaError::Refused(reason)
    }
}

/// `name` as a name every system takes and that shows what it is: no folders, no characters that turn the text around and hide
/// the extension, no device of Windows. At most 120 characters, the extension stays.
pub fn safe_file_name(name: &str) -> String {
    let name = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let hides = |c: char| {
        c.is_control()
            || matches!(c, '\u{61c}' | '\u{200b}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}')
    };
    let clean: String = name
        .chars()
        .filter(|c| !hides(*c))
        .map(|c| if matches!(c, ':' | '<' | '>' | '"' | '|' | '?' | '*') { '_' } else { c })
        .collect();
    let clean = clean.trim_start().trim_end_matches(|c: char| c == '.' || c.is_whitespace());
    let clean = if clean.chars().count() > NAME_CHARS { shortened(clean) } else { clean.to_string() };
    if clean.is_empty() {
        "file".to_string()
    } else if resolve::is_device_name(&clean) {
        format!("_{clean}")
    } else {
        clean
    }
}

/// The start of a long name and its extension.
fn shortened(name: &str) -> String {
    let extension = name.rfind('.').map(|dot| &name[dot..]).filter(|e| e.chars().count() <= 20).unwrap_or_default();
    let stem: String = name.chars().take(NAME_CHARS - extension.chars().count()).collect();
    stem.trim_end_matches(['.', ' ']).to_string() + extension
}

/// The type of a file by its name, for the card only: what the chat draws goes by the bytes.
pub(crate) fn mime_of_name(name: &str) -> &'static str {
    let extension = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    match extension.as_str() {
        "pdf" => "application/pdf",
        "txt" | "log" => "text/plain",
        "md" => "text/markdown",
        "csv" => "text/csv",
        "html" | "htm" => "text/html",
        "json" => "application/json",
        "xml" => "application/xml",
        "zip" => "application/zip",
        "svg" => "image/svg+xml",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "mp4" => "video/mp4",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        _ => "application/octet-stream",
    }
}

/// Makes a file or a folder look as if nothing had changed there for `days`.
#[cfg(test)]
pub(crate) fn set_age(path: &std::path::Path, days: u64) {
    let mut options = std::fs::OpenOptions::new();
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_WRITE_ATTRIBUTES, and FILE_FLAG_BACKUP_SEMANTICS for a folder.
        options.access_mode(0x100).custom_flags(0x0200_0000);
    }
    #[cfg(unix)]
    options.read(true);
    let at = std::time::SystemTime::now() - std::time::Duration::from_secs(days * 24 * 60 * 60);
    options.open(path).unwrap().set_modified(at).unwrap();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_is_safe_and_shows_its_extension() {
        for (name, safe) in [
            ("report.pdf", "report.pdf"),
            ("C:\\a\\b.png", "b.png"),
            ("../../etc/passwd", "passwd"),
            ("a.txt:evil.exe", "a.txt_evil.exe"),
            ("invoice\u{202e}fdp.exe", "invoicefdp.exe"),
            ("run.bat. . ", "run.bat"),
            ("a\nb\0.txt", "ab.txt"),
            ("nul.txt", "_nul.txt"),
            ("COM1", "_COM1"),
            ("", "file"),
            ("..", "file"),
            (".env", ".env"),
            ("zażółć 1.png", "zażółć 1.png"),
        ] {
            assert_eq!(safe_file_name(name), safe, "{name}");
        }
        let long = safe_file_name(&format!("{}.docx", "ż".repeat(300)));
        assert_eq!((long.chars().count(), long.ends_with("ż.docx")), (120, true));
        assert_eq!(safe_file_name(&format!("a.{}", "x".repeat(300))).chars().count(), 120);
    }
}
