//! What an agent gets of the pictures of a message. The chat keeps a copy of each ([`super::MediaStore`]): the adapter reads
//! that copy, so a screenshot the user deleted meanwhile is still sent. The path of a copy is told to no agent. Codex alone
//! gets it, as the field from which its app server reads the picture, never in a text.
use std::io::Read;
use std::path::{Path, PathBuf};

use base64::Engine;

use super::header::{Format, MAGIC_BYTES};
use super::{MediaOwner, MediaStore};
use crate::adapter::{Attachment, AttachmentKind, ChatError, ChatErrorCode, UserInput};
use crate::event::ChatMedia;
use crate::ids::ThreadId;

/// The largest picture the model APIs take. `src/renderer/src/agent/pictureCopy.ts` makes a smaller copy of a larger one.
pub const AGENT_PICTURE_BYTES: u64 = 5 * 1024 * 1024;

/// Keys of `src/shared/chatComposerMessages.ts`.
pub const PICTURE_GONE: &str = "Obrazu z tej wiadomości już nie ma. Usuń go i dodaj jeszcze raz.";
pub const PICTURE_TOO_LARGE: &str = "Obraz w tej wiadomości jest za duży dla agenta. Limit to 5 MB.";
pub const PICTURE_UNREADABLE: &str = "Agent nie może użyć tego obrazu. Działają PNG, JPG, GIF i WebP.";

/// Also what the queue says about a message with a pasted picture that the agent cannot see.
pub const NO_PICTURES: &str = "Ten agent nie widzi obrazów.";

/// A picture as an API takes it: the type is the one of its bytes.
pub(crate) struct AgentPicture {
    pub mime: &'static str,
    pub base64: String,
}

/// Fills in where the copies of the pictures of `input` lie, for the adapter. A picture without its copy goes out from its
/// original; without both the message is refused. Waits for the disk.
pub fn for_agent(store: &MediaStore, thread: &ThreadId, input: &mut UserInput) -> Result<(), ChatError> {
    let owner = MediaOwner::from(thread);
    for attachment in input.attachments.iter_mut().filter(|a| a.kind == AttachmentKind::Image) {
        let wanted: Option<&ChatMedia> = attachment.small.as_ref().or(attachment.media.as_ref());
        let Some(wanted) = wanted else { continue };
        attachment.copy = store.get(&owner, &wanted.id).and_then(|stored| stored.path);
        if attachment.copy.is_none() && attachment.needs_eyes() {
            return Err(refused(attachment, PICTURE_GONE, "it is no longer there"));
        }
    }
    Ok(())
}

/// `input` for an agent that sees no pictures, from somebody who cannot be asked: the path of a file is all it can use, and it
/// hears about what it does not see.
pub fn without_pictures(input: &mut UserInput) {
    let (unseen, kept) = std::mem::take(&mut input.attachments).into_iter().partition(Attachment::needs_eyes);
    input.attachments = kept;
    let unseen: Vec<Attachment> = unseen;
    if !unseen.is_empty() {
        let names: Vec<String> = unseen.iter().map(name_of).collect();
        let note = format!("(The user attached pictures that you cannot see: {}. Say so if you need them.)", names.join(", "));
        input.text = format!("{}\n\n{note}", input.text).trim_start().to_string();
    }
}

/// The content of an attached picture. `cwd`: where a relative path starts.
pub(crate) fn read_picture(attachment: &Attachment, cwd: &Path) -> Result<AgentPicture, ChatError> {
    let unread = |e: std::io::Error| refused(attachment, PICTURE_GONE, &e.to_string());
    let mut bytes = Vec::new();
    // One byte more than allowed, so a file that grows is caught too.
    let file = std::fs::File::open(place(attachment, cwd)).map_err(unread)?;
    file.take(AGENT_PICTURE_BYTES + 1).read_to_end(&mut bytes).map_err(unread)?;
    let mime = checked(attachment, bytes.len() as u64, &bytes)?.mime();
    Ok(AgentPicture { mime, base64: base64::engine::general_purpose::STANDARD.encode(&bytes) })
}

/// The path of an attached picture for the app server of Codex, which reads it itself; checked like [`read_picture`].
pub(crate) fn picture_path(attachment: &Attachment, cwd: &Path) -> Result<PathBuf, ChatError> {
    let unread = |e: std::io::Error| refused(attachment, PICTURE_GONE, &e.to_string());
    let path = place(attachment, cwd);
    let file = std::fs::File::open(&path).map_err(unread)?;
    let size = file.metadata().map_err(unread)?.len();
    let mut start = Vec::new();
    file.take(MAGIC_BYTES as u64).read_to_end(&mut start).map_err(unread)?;
    checked(attachment, size, &start)?;
    Ok(path)
}

fn place(attachment: &Attachment, cwd: &Path) -> PathBuf {
    attachment.copy.clone().unwrap_or_else(|| cwd.join(&attachment.path))
}

/// The APIs refuse a picture whose type is not what its bytes say.
fn checked(attachment: &Attachment, size: u64, start: &[u8]) -> Result<Format, ChatError> {
    if size > AGENT_PICTURE_BYTES {
        return Err(refused(attachment, PICTURE_TOO_LARGE, "it is larger than 5 MB"));
    }
    Format::of(start).ok_or_else(|| refused(attachment, PICTURE_UNREADABLE, "it is no PNG, JPEG, GIF or WebP picture"))
}

/// The name, never the path of a copy.
fn name_of(attachment: &Attachment) -> String {
    let of_path = || attachment.path.rsplit(['/', '\\']).next().unwrap_or_default().to_string();
    attachment.media.as_ref().map_or_else(of_path, |media| media.name.clone())
}

fn refused(attachment: &Attachment, key: &str, why: &str) -> ChatError {
    let name = name_of(attachment);
    let message = format!("the picture {name} cannot be sent: {why}");
    ChatError::new(ChatErrorCode::Refused, message).with_key(key)
}

#[cfg(test)]
#[path = "agent_tests.rs"]
mod tests;
