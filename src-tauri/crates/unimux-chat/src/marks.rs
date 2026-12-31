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
use crate::thread::{LastMessage, Speaker};

const FILE_VERSION: u64 = 1;
/// So many messages of one chat can be pinned: its head shows them all.
pub const MAX_PINS: usize = 50;
/// So many reactions one message tells the agent of, the last ones, and so much of each message they stand on.
const TOLD: usize = 10;
const TOLD_CHARS: usize = 100;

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
    /// What the message says, in one line, and who wrote it: the list of pins has it without reading the log.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub said: Option<LastMessage>,
}

impl MessageMark {
    /// Nothing the user did is left in it.
    fn is_empty(&self) -> bool {
        self.pinned_at.is_none() && self.reaction.is_none()
    }

    /// Takes the change of the user in.
    pub(crate) fn change(&mut self, patch: MarkPatch, now: i64) {
        match patch.pinned {
            Some(true) => self.pinned_at = self.pinned_at.or(Some(now)),
            Some(false) => self.pinned_at = None,
            None => {}
        }
        if let Some(reaction) = patch.reaction.filter(|reaction| *reaction != self.reaction) {
            (self.reaction, self.reaction_told) = (reaction, false);
        }
    }
}

/// The marks of a thread, as the windows get them.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ChatMarks {
    pub items: BTreeMap<ItemId, MessageMark>,
}

impl ChatMarks {
    pub(crate) fn pins(&self) -> usize {
        self.items.values().filter(|mark| mark.pinned_at.is_some()).count()
    }

    /// Puts `mark` on `item`, or takes the last one away with it.
    pub(crate) fn put(&mut self, item: &ItemId, mark: MessageMark) {
        if mark.is_empty() {
            self.items.remove(item);
        } else {
            self.items.insert(item.clone(), mark);
        }
    }

    /// The reactions the agent has not heard of: the messages they stand on, and a word for it. `None` without any.
    pub(crate) fn untold(&self) -> Option<(Vec<ItemId>, String)> {
        let new: Vec<_> = self.items.iter().filter(|(_, mark)| mark.reaction.is_some() && !mark.reaction_told).collect();
        let line = |mark: &MessageMark| {
            let said = mark.said.as_ref();
            let whose = if said.is_some_and(|said| said.from == Speaker::User) { "their own" } else { "your" };
            let text = said.map(|said| said.text.as_str()).unwrap_or_default();
            let mut start: String = text.chars().take(TOLD_CHARS).collect();
            if start.len() < text.len() {
                start.push_str("...");
            }
            Some(format!("{} on {whose} message \"{start}\"", mark.reaction?.told_as()))
        };
        let lines: Vec<String> = new.iter().rev().take(TOLD).rev().filter_map(|(_, mark)| line(mark)).collect();
        let word = format!(
            "[unimux: since the last message the user put reactions on messages of this chat: {}. They need no answer of their own.]",
            lines.join("; ")
        );
        (!new.is_empty()).then(|| (new.into_iter().map(|(item, _)| item.clone()).collect(), word))
    }
}

impl Reaction {
    fn told_as(self) -> &'static str {
        match self {
            Reaction::Yes => "a thumbs up",
            Reaction::No => "a thumbs down",
            Reaction::Heart => "a heart",
            Reaction::Laugh => "a laugh",
            Reaction::Look => "\"I am looking at it\"",
            Reaction::Done => "\"done\"",
        }
    }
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
    ChatMarks { items: marks.filter(|(_, mark)| !mark.is_empty()).collect() }
}

fn mark_of(raw: &Value) -> MessageMark {
    let reaction = Reaction::deserialize(&raw["reaction"]).ok();
    MessageMark {
        pinned_at: raw["pinnedAt"].as_i64(),
        reaction,
        reaction_told: reaction.is_some() && raw["reactionTold"] == Value::Bool(true),
        said: LastMessage::deserialize(&raw["said"]).ok(),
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
            "t:1:1": { "pinnedAt": 5 }, "t:1:2": { "reaction": "heart", "reactionTold": true, "said": { "from": "agent", "text": "Done.", "at": 4 } }, "t:2:1": { "pinnedAt": 7, "reaction": "yes" }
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
    fn a_reaction_is_told_with_the_message_it_stands_on_until_it_is_another_one() {
        let said = |from, text: &str| Some(LastMessage { from, text: text.into(), at: 1, kind: None });
        let mut marks = ChatMarks::default();
        assert_eq!(marks.untold(), None);
        let mut mark = MessageMark { said: said(Speaker::Agent, "All tests pass."), ..MessageMark::default() };
        mark.change(MarkPatch { pinned: Some(true), reaction: None }, 5);
        marks.put(&ItemId("a".into()), mark.clone());
        assert_eq!(marks.untold(), None, "a pin is nothing to tell");
        let thumb = MarkPatch { pinned: None, reaction: Some(Some(Reaction::Yes)) };
        mark.change(thumb.clone(), 6);
        marks.put(&ItemId("a".into()), mark.clone());
        let mut own = MessageMark { said: said(Speaker::User, &"long ".repeat(40)), ..MessageMark::default() };
        own.change(MarkPatch { pinned: None, reaction: Some(Some(Reaction::Heart)) }, 7);
        marks.put(&ItemId("b".into()), own);
        let (items, word) = marks.untold().unwrap();
        assert_eq!(items.len(), 2);
        assert!(
            word.contains("a thumbs up on your message \"All tests pass.\"; a heart on their own message \"long long"),
            "{word}"
        );
        assert!(word.ends_with("...\". They need no answer of their own.]"), "{word}");
        mark.reaction_told = true;
        mark.change(thumb, 8);
        assert!(mark.reaction_told && mark.pinned_at == Some(5), "the same one again");
        mark.change(MarkPatch { pinned: None, reaction: Some(Some(Reaction::No)) }, 9);
        assert!(!mark.reaction_told);
        mark.change(MarkPatch { pinned: Some(false), reaction: Some(None) }, 9);
        marks.put(&ItemId("a".into()), mark);
        assert_eq!(marks.items.len(), 1);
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
