//! Removing an agent or a chat with everything that belongs to it.
use crate::adapter::{ChatError, ChatErrorCode};
use crate::removal::{RemovalFacts, RemovalLeft, RemovalTarget};
use crate::service::ChatService;

impl ChatService {
    /// What would go. Changes nothing.
    pub async fn removal_facts(&self, _what: &RemovalTarget) -> Result<RemovalFacts, ChatError> {
        Err(ChatError::new(ChatErrorCode::Refused, "not available yet"))
    }

    /// Removes it and answers what is left.
    pub async fn remove_for_good(&self, _what: &RemovalTarget) -> Result<Vec<RemovalLeft>, ChatError> {
        Err(ChatError::new(ChatErrorCode::Refused, "not available yet"))
    }
}
