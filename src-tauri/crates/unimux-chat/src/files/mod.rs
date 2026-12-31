//! The page Files: every picture and file of the chats of the agents in one place. What the list is made of stays where it is;
//! only the folders the user sorts them into are saved ([`store`]). The shapes are mirrored in `src/shared/agentFiles.ts`.
use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::event::{MediaKind, MediaOrigin};
use crate::ids::ThreadId;

pub mod made;
pub mod store;

pub use store::FilesFile;

/// The files of one page of the list.
pub const PAGE_FILES: usize = 200;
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
    pub agent_ref: String,
    pub project_id: String,
    pub name: String,
    pub mime: String,
    pub size: u64,
    pub kind: MediaKind,
    pub from: FileFrom,
    /// When (ms).
    pub at: i64,
    /// Only of [`FileFrom::Project`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder_id: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub is_gone: bool,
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
    /// Also what tools read and looked at.
    pub all: bool,
    pub cursor: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct FilePage {
    pub files: Vec<AgentFile>,
    pub cursor: Option<String>,
    pub total: usize,
}

/// `counts`: the files of each folder, by its id.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct FolderList {
    pub folders: Vec<FileFolder>,
    pub counts: BTreeMap<String, usize>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_shapes_are_the_ones_of_the_window() {
        let file = json!({
            "id": "t/made/ab", "threadId": "t", "agentRef": "unimux:a", "projectId": "p", "name": "a.md", "mime": "text/markdown",
            "size": 3, "kind": "file", "from": "project", "at": 5, "path": "D:\\p\\a.md", "folderId": "f", "isGone": true
        });
        assert_eq!(serde_json::to_value(serde_json::from_value::<AgentFile>(file.clone()).unwrap()).unwrap(), file);
        assert_eq!(serde_json::to_value(FilePage::default()).unwrap(), json!({ "files": [], "cursor": null, "total": 0 }));
        assert_eq!(serde_json::to_value(FolderList::default()).unwrap(), json!({ "folders": [], "counts": {} }));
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
