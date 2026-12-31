//! The pins and reactions the user put on messages: `<data>/chat/marks/<threadId>.json` (`{ "version": 1, "items": { itemId:
//! MessageMark } }`), beside the log and never in it. The shapes are mirrored in `src/shared/chatMarks.ts`.
use std::collections::BTreeMap;
use std::io;
use std::path::Path;

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Value, json};
use unimux_core::json_file::{JsonRead, ensure_private_dir, read_json_file, write_private_file};

use crate::ids::{ItemId, ThreadId};
use crate::store::ChatDirs;

const FILE_VERSION: u64 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Reaction {
    Yes,
    No,
    Heart,
    Laugh,
    Look,
    Done,
}

/// What the user put on one message.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MessageMark {
    /// When (ms).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pinned_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reaction: Option<Reaction>,
    /// The agent heard of the reaction with a message of the user.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub reaction_told: bool,
}

/// The marks of a thread, as the windows get them.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ChatMarks {
    pub items: BTreeMap<ItemId, MessageMark>,
}

/// A change of one mark: what is absent stays, `reaction: null` takes the reaction back.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MarkPatch {
    pub pinned: Option<bool>,
    #[serde(deserialize_with = "given")]
    pub reaction: Option<Option<Reaction>>,
}

/// `null` is `Some(None)`, unlike a field that is not there.
fn given<'de, D: Deserializer<'de>>(from: D) -> Result<Option<Option<Reaction>>, D::Error> {
    Option::deserialize(from).map(Some)
}

/// The marks of `thread`. What this build does not understand of a mark is left out, the rest of it stays.
pub fn load(dirs: &ChatDirs, thread: &ThreadId) -> ChatMarks {
    let JsonRead::Value(file) = read_json_file(&dirs.marks(thread)) else { return ChatMarks::default() };
    let items = file["items"].as_object().into_iter().flatten();
    let marks = items.map(|(item, raw)| (ItemId(item.clone()), mark_of(raw)));
    ChatMarks { items: marks.filter(|(_, mark)| *mark != MessageMark::default()).collect() }
}

fn mark_of(raw: &Value) -> MessageMark {
    let reaction = Reaction::deserialize(&raw["reaction"]).ok();
    MessageMark {
        pinned_at: raw["pinnedAt"].as_i64(),
        reaction,
        reaction_told: reaction.is_some() && raw["reactionTold"] == Value::Bool(true),
    }
}

/// Writes the marks of `thread`; without any the file goes. Fails for a file that a newer unimux wrote or that cannot be read.
pub fn save(dirs: &ChatDirs, thread: &ThreadId, marks: &ChatMarks) -> io::Result<()> {
    let file = dirs.marks(thread);
    refuse_newer(&file, FILE_VERSION)?;
    if marks.items.is_empty() {
        return match std::fs::remove_file(&file) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        };
    }
    ensure_private_dir(file.parent().unwrap_or(Path::new("")))?;
    write_private_file(&file, &json!({ "version": FILE_VERSION, "items": marks.items }).to_string())
}

/// Fails when `file` must not be written: its version is newer than `known`, or it is there and cannot be read.
pub(crate) fn refuse_newer(file: &Path, known: u64) -> io::Result<()> {
    match read_json_file(file) {
        JsonRead::Value(raw) if raw["version"].as_f64().is_some_and(|version| version > known as f64) => {
            Err(io::Error::new(io::ErrorKind::PermissionDenied, "the file was written by a newer version"))
        }
        JsonRead::Failed if file.exists() => Err(io::Error::other("the file cannot be read")),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn place() -> (tempfile::TempDir, ChatDirs, ThreadId) {
        let dir = tempfile::tempdir().unwrap();
        let dirs = ChatDirs { root: dir.path().join("chat") };
        (dir, dirs, ThreadId("t".into()))
    }

    #[test]
    fn marks_come_back_as_they_were_written_and_no_marks_leave_no_file() {
        let (_dir, dirs, thread) = place();
        assert_eq!(load(&dirs, &thread), ChatMarks::default());
        let json = json!({ "items": {
            "t:1:1": { "pinnedAt": 5 }, "t:1:2": { "reaction": "heart", "reactionTold": true }, "t:2:1": { "pinnedAt": 7, "reaction": "yes" }
        } });
        let marks: ChatMarks = serde_json::from_value(json.clone()).unwrap();
        assert_eq!(serde_json::to_value(&marks).unwrap(), json);
        save(&dirs, &thread, &marks).unwrap();
        let written: Value = serde_json::from_slice(&std::fs::read(dirs.marks(&thread)).unwrap()).unwrap();
        assert_eq!(written, json!({ "version": 1, "items": json["items"] }));
        assert_eq!(load(&dirs, &thread), marks);
        save(&dirs, &thread, &ChatMarks::default()).unwrap();
        assert!(!dirs.marks(&thread).exists());
        save(&dirs, &thread, &ChatMarks::default()).unwrap();
    }

    #[test]
    fn a_newer_file_is_read_and_never_written() {
        let (_dir, dirs, thread) = place();
        let file = dirs.marks(&thread);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        let newer = r#"{"version":2,"more":1,"items":{"a":{"pinnedAt":3,"reaction":"star","color":"red"},"b":{"reaction":"star"},"c":5}}"#;
        std::fs::write(&file, newer).unwrap();
        let marks = load(&dirs, &thread);
        assert_eq!(serde_json::to_value(&marks).unwrap(), json!({ "items": { "a": { "pinnedAt": 3 } } }));
        assert!(save(&dirs, &thread, &marks).is_err() && save(&dirs, &thread, &ChatMarks::default()).is_err());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), newer);
    }

    #[test]
    fn a_patch_tells_nothing_from_taking_back() {
        let patch = |raw: Value| serde_json::from_value::<MarkPatch>(raw).unwrap();
        assert_eq!(patch(json!({})), MarkPatch::default());
        assert_eq!(patch(json!({ "pinned": false, "reaction": null })), MarkPatch { pinned: Some(false), reaction: Some(None) });
        assert_eq!(patch(json!({ "reaction": "done" })).reaction, Some(Some(Reaction::Done)));
        assert!(serde_json::from_value::<MarkPatch>(json!({ "reaction": "star" })).is_err());
    }
}
