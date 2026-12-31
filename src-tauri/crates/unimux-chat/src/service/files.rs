//! The page Files over the chats ([`crate::files`]).
use crate::adapter::{ChatError, ChatErrorCode};
use crate::files::{FileFolder, FilePage, FileQuery, FolderEdit, FolderList};
use crate::service::ChatService;

impl ChatService {
    pub async fn agent_files(&self, _query: FileQuery) -> FilePage {
        FilePage::default()
    }

    pub async fn file_folders(&self) -> FolderList {
        FolderList::default()
    }

    pub async fn save_file_folder(&self, _folder: FolderEdit) -> Result<FileFolder, ChatError> {
        Err(ChatError::new(ChatErrorCode::Refused, "not available yet"))
    }

    /// Its files stay, in no folder.
    pub async fn remove_file_folder(&self, _id: &str) -> Result<(), ChatError> {
        Err(ChatError::new(ChatErrorCode::Refused, "not available yet"))
    }

    /// `None`: out of every folder.
    pub async fn move_files(&self, _ids: &[String], _folder: Option<&str>) -> Result<(), ChatError> {
        Err(ChatError::new(ChatErrorCode::Refused, "not available yet"))
    }

    /// Takes them out of the list. Never touches a file of a project.
    pub async fn forget_files(&self, _ids: &[String]) -> Result<(), ChatError> {
        Err(ChatError::new(ChatErrorCode::Refused, "not available yet"))
    }
}
