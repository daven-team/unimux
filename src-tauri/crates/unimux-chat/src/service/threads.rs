//! The main chat of an agent and its threads.
use crate::adapter::{ChatError, ChatErrorCode};
use crate::ids::ThreadId;
use crate::service::ChatService;

impl ChatService {
    /// Hands the last answer of `thread` to the main chat of its agent in the project, and answers which one that is. Makes it
    /// when there is none.
    pub async fn pass_on(&self, _thread: &ThreadId) -> Result<ThreadId, ChatError> {
        Err(ChatError::new(ChatErrorCode::Refused, "not available yet"))
    }
}
