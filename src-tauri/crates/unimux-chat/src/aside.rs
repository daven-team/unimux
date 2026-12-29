//! What is asked of a chat outside of its log: the summary of a long one, and a side question, whose answers only the panel
//! shows and nothing keeps. Stub: everything is refused.

use crate::adapter::{ChatError, ChatErrorCode};
use crate::ids::ThreadId;
use crate::service::ChatService;

fn refused<T>() -> Result<T, ChatError> {
    Err(ChatError::new(ChatErrorCode::Refused, "not yet"))
}

impl ChatService {
    /// The agent sums the chat up, so that more fits in. `Busy` while a turn runs.
    pub async fn compact(&self, _thread: &ThreadId) -> Result<(), ChatError> {
        refused()
    }

    /// One at a time (`Busy`); at most 8000 characters. The log, the unread mark and the place in the list stay.
    pub async fn ask_aside(&self, _thread: &ThreadId, _question: String) -> Result<String, ChatError> {
        refused()
    }

    /// The question under way answers `Refused`.
    pub async fn stop_aside(&self, _thread: &ThreadId) -> Result<(), ChatError> {
        refused()
    }

    /// Stops, and forgets what was asked and answered.
    pub async fn close_aside(&self, _thread: &ThreadId) -> Result<(), ChatError> {
        Ok(())
    }
}
