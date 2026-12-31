//! What the user does with single messages: pins, reactions, deleting one, and the trace of a turn.
use crate::adapter::{ChatError, ChatErrorCode};
use crate::ids::{ItemId, ThreadId, TurnId};
use crate::marks::{ChatMarks, MarkPatch};
use crate::service::ChatService;
use crate::trace::TurnTrace;

impl ChatService {
    pub async fn marks(&self, _thread: &ThreadId) -> ChatMarks {
        ChatMarks::default()
    }

    /// Changes the mark of a message and answers all marks of the thread.
    pub async fn set_mark(&self, _thread: &ThreadId, _item: &ItemId, _patch: MarkPatch) -> Result<ChatMarks, ChatError> {
        Err(ChatError::new(ChatErrorCode::Refused, "not available yet"))
    }

    /// Takes a message out of the log for good. Refused while the thread works.
    pub async fn delete_message(&self, _thread: &ThreadId, _item: &ItemId) -> Result<(), ChatError> {
        Err(ChatError::new(ChatErrorCode::Refused, "not available yet"))
    }

    pub async fn trace(&self, _thread: &ThreadId, _turn: &TurnId) -> Result<TurnTrace, ChatError> {
        Err(ChatError::new(ChatErrorCode::Refused, "not available yet"))
    }
}
