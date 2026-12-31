//! The page Files: every picture and file of the chats of the agents in one place. What the list is made of stays where it is;
//! only the folders the user sorts them into are saved ([`store`]). The shapes are mirrored in `src/shared/agentFiles.ts`.
use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::event::{MediaKind, MediaOrigin};
use crate::ids::ThreadId;

pub(crate) mod book;
pub(crate) mod folders;
pub(crate) mod made;
pub mod preview;
pub mod store;

pub use preview::{FilePreview, PreviewKind};
pub use store::FilesFile;

/// The files of one page of the list.
pub const PAGE_FILES: usize = 200;
/// What [`FileQuery::folder_id`] says for the files in no folder.
pub const NO_FOLDER: &str = "none";
pub const MAX_FOLDERS: usize = 200;
/// A folder in a folder in a folder.
pub const MAX_LEVELS: usize = 3;
pub const NAME_CHARS: usize = 80;

/// Who a file comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FileFrom {
    User,
    Agent,
    Tool,
    /// A file of the project that an agent made or changed.
    Project,
}

impl From<MediaOrigin> for FileFrom {
    fn from(origin: MediaOrigin) -> FileFrom {
        match origin {
            MediaOrigin::User => FileFrom::User,
            MediaOrigin::HandedOver | MediaOrigin::Generated | MediaOrigin::Answer => FileFrom::Agent,
            MediaOrigin::ToolResult | MediaOrigin::Viewed => FileFrom::Tool,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentFile {
    /// `<threadId>/<mediaId>` or `<threadId>/made/<hash of the path>`.
    pub id: String,
    pub thread_id: ThreadId,
    pub thread_title: String,
    pub agent_ref: String,
    pub project_id: String,
    pub name: String,
    pub mime: String,
    pub size: u64,
    pub kind: MediaKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    pub from: FileFrom,
    /// When (ms).
    pub at: i64,
    /// Where it lies in the project, or where the file lay that the chat has a copy of; to read, no call takes it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder_id: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub is_gone: bool,
    /// unimux took its copy away to save space.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub was_swept: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileFolder {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
}

/// A folder as the window saves it: a new one has no id.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderEdit {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub parent_id: Option<String>,
}

/// What `agentFiles:list` asks for.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FileQuery {
    pub agent_ref: Option<String>,
    /// `none`: the files in no folder.
    pub folder_id: Option<String>,
    pub from: Option<Vec<FileFrom>>,
    pub text: Option<String>,
    pub since: Option<i64>,
    /// Also code, and what tools read and looked at.
    pub all: bool,
    /// By the name and not by the time.
    pub by_name: bool,
    pub cursor: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct FilePage {
    pub files: Vec<AgentFile>,
    pub cursor: Option<String>,
    pub total: usize,
    /// What `all` would add.
    pub hidden: usize,
}

/// `counts`: the files of each folder, by its id; `agents`: those of each agent; `loose`: those in no folder.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct FolderList {
    pub folders: Vec<FileFolder>,
    pub counts: BTreeMap<String, usize>,
    pub agents: BTreeMap<String, usize>,
    pub loose: usize,
    pub total: usize,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_shapes_are_the_ones_of_the_window() {
        let file = json!({
            "id": "t/made/ab", "threadId": "t", "threadTitle": "T", "agentRef": "unimux:a", "projectId": "p", "name": "a.md", "mime": "text/markdown",
            "size": 3, "kind": "file", "from": "project", "at": 5, "path": "D:\\p\\a.md", "folderId": "f", "isGone": true,
            "width": 3, "height": 4, "wasSwept": true
        });
        assert_eq!(serde_json::to_value(serde_json::from_value::<AgentFile>(file.clone()).unwrap()).unwrap(), file);
        assert_eq!(
            serde_json::to_value(FilePage::default()).unwrap(),
            json!({ "files": [], "cursor": null, "total": 0, "hidden": 0 })
        );
        assert_eq!(
            serde_json::to_value(FolderList::default()).unwrap(),
            json!({ "folders": [], "counts": {}, "agents": {}, "loose": 0, "total": 0 })
        );
        let query: FileQuery =
            serde_json::from_value(json!({ "folderId": "none", "from": ["user", "tool"], "since": 4 })).unwrap();
        assert_eq!((query.from, query.all), (Some(vec![FileFrom::User, FileFrom::Tool]), false));
    }

    #[test]
    fn who_a_file_comes_from() {
        use MediaOrigin::{Answer, Generated, HandedOver, ToolResult, User, Viewed};
        assert_eq!(FileFrom::from(User), FileFrom::User);
        assert!([HandedOver, Generated, Answer].into_iter().all(|origin| FileFrom::from(origin) == FileFrom::Agent));
        assert!([ToolResult, Viewed].into_iter().all(|origin| FileFrom::from(origin) == FileFrom::Tool));
    }
}
