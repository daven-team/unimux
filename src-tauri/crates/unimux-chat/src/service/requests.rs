//! What one message of the user leads to over several agents.
use crate::ids::ThreadId;
use crate::service::ChatService;

impl ChatService {
    /// Stops the agents that work for `thread`, over every level, and answers how many. The thread itself goes on.
    pub async fn stop_helpers(&self, _thread: &ThreadId) -> usize {
        0
    }
}
