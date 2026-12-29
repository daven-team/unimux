//! The service's side of agents that write to each other ([`crate::talk`]): a message with what is owed for it, the answers
//! that may go back, and what a restart makes of the rest. Nothing goes back from here by itself: the app takes what is due.
use std::collections::BTreeMap;
use std::sync::Arc;

use tokio::sync::Notify;

use crate::actor::Cmd;
use crate::adapter::{ChatError, SendMode, UserInput};
use crate::event::{ThreadEvent, TurnOrigin};
use crate::ids::{ThreadId, TurnId};
use crate::service::{ChatService, PAGE_EVENTS, Shared};
use crate::store::queue::SavedQueue;
use crate::store::{ChatDirs, ThreadIndex, read_page};
use crate::talk::{Ending, Owed, OwedState, Talk};
use crate::thread::{ChatThread, Standstill};

/// The answers to what a chat asked in one turn: they go back together.
#[derive(Debug, Clone, PartialEq)]
pub struct AnswersDue {
    pub to: ThreadId,
    pub batch: String,
    /// Who answers and what became of the message with this id, in the order they were asked.
    pub answers: Vec<(ChatThread, String, Ending)>,
}

impl Shared {
    pub fn change_talk(&self, thread: &ThreadId, change: impl FnOnce(&mut Talk)) {
        if self.index.change_talk(thread, change) {
            self.index.schedule_save();
            self.answers_changed.notify_one();
        }
    }

    /// Whether an answer to what `thread` asked in `turn` is still to come.
    pub fn is_owed(&self, thread: &ThreadId, turn: &TurnId) -> bool {
        let is_open = |o: &Owed| o.to == *thread && o.batch == turn.0 && o.is_open();
        self.index.owing().iter().any(|t| t.talk.owed.iter().any(is_open))
    }
}

impl ChatService {
    /// The turn that runs in `thread`.
    pub fn running_turn(&self, thread: &ThreadId) -> Option<TurnId> {
        self.shared().turns.lock().get(thread).cloned()
    }

    /// Sends a message of another agent, in a turn of its own. `owed`: the answer to it goes back.
    pub async fn send_from_agent(&self, thread: &ThreadId, text: String, owed: Option<Owed>) -> Result<(), ChatError> {
        // Noted before: the turn may begin before the send is done.
        if let Some(owed) = owed.clone() {
            self.shared().change_talk(thread, |talk| talk.owed.push(owed));
        }
        let input = UserInput { text, attachments: Vec::new() };
        let sent = self.send_as(thread, input, SendMode::Queue, TurnOrigin::Agent).await;
        if let Some(Owed { id, .. }) = owed {
            match sent {
                Ok(()) => drop(self.shared().dispatch(thread, Cmd::OwedSent { id })),
                Err(_) => self.shared().change_talk(thread, |talk| talk.owed.retain(|o| o.id != id)),
            }
        }
        sent
    }

    /// Tells one listener that [`ChatService::answers_due`] may have something new.
    pub fn answers_changed(&self) -> Arc<Notify> {
        self.shared().answers_changed.clone()
    }

    /// What may go back now: every message of the turn has its end, and that turn is over.
    pub fn answers_due(&self) -> Vec<AnswersDue> {
        /// Who owes what, by the chat that asked and the turn it asked in.
        type Turns = BTreeMap<(ThreadId, String), Vec<(ChatThread, Owed)>>;
        let mut turns = Turns::new();
        for thread in self.shared().index.owing() {
            for owed in thread.talk.owed.clone() {
                turns.entry((owed.to.clone(), owed.batch.clone())).or_default().push((thread.clone(), owed));
            }
        }
        let running = self.shared().turns.lock().clone();
        let is_over = |to: &ThreadId, batch: &str| running.get(to).is_none_or(|turn| turn.0 != batch);
        let due = turns.into_iter().filter(|((to, batch), all)| all.iter().all(|(_, o)| !o.is_open()) && is_over(to, batch));
        due.map(|((to, batch), mut all)| {
            all.sort_by_key(|(_, owed)| owed.at);
            let answers = all.into_iter().filter_map(|(thread, owed)| match owed.state {
                OwedState::Ended { how } => Some((thread, owed.id, how)),
                _ => None,
            });
            AnswersDue { answers: answers.collect(), to, batch }
        })
        .collect()
    }

    /// The answers went back, or nobody is there for them. Written at once: a crash must not send them again.
    pub async fn answers_told(&self, due: &AnswersDue) {
        for (thread, id, _) in &due.answers {
            self.shared().change_talk(&thread.id, |talk| talk.owed.retain(|o| o.id != *id));
        }
        let index = self.shared().index.clone();
        let _ = tokio::task::spawn_blocking(move || index.flush()).await;
    }

    /// `to` stopped `thread` itself, so it needs no word about that.
    pub fn forget_owed(&self, thread: &ThreadId, to: &ThreadId) {
        self.shared().change_talk(thread, |talk| talk.owed.retain(|o| o.to != *to));
    }

    /// Whether `thread` has a message that begins with `start`, waiting or on its newest page. Reads files.
    pub fn has_message(&self, thread: &ThreadId, start: &str) -> bool {
        let dirs = &self.shared().dirs;
        let waits = SavedQueue::load(dirs, thread).unwrap_or_default().items.iter().any(|m| m.message.text.starts_with(start));
        let is_it = |event: &ThreadEvent| matches!(event, ThreadEvent::UserMessage { text, .. } if text.starts_with(start));
        waits || read_page(dirs, thread, None, PAGE_EVENTS).is_ok_and(|page| page.events.iter().any(|e| is_it(&e.event)))
    }
}

/// What the end of the last run made of the messages that are still owed an answer, once the queues are back: one that waits
/// still waits, one whose turn was cut off is owed until that goes on, nothing comes of the others.
pub(crate) fn recover(dirs: &ChatDirs, index: &ThreadIndex) {
    for thread in index.owing() {
        let queue = SavedQueue::load(dirs, &thread.id).unwrap_or_default().items;
        let mut talk = thread.talk.clone();
        for owed in talk.owed.iter_mut().filter(|o| o.is_open()) {
            let waits = queue.iter().any(|m| owed.is_in(m.origin, &m.message.text));
            let was_taken = owed.state != OwedState::Sending;
            owed.state = match () {
                () if waits => OwedState::Waiting,
                () if was_taken && thread.standstill == Some(Standstill::CutOff) => OwedState::Working,
                () => OwedState::Ended { how: Ending::Lost },
            };
        }
        if talk != thread.talk {
            index.update(&thread.id, |t| t.talk = talk);
            index.schedule_save();
        }
    }
}

#[cfg(test)]
#[path = "owing_tests.rs"]
mod tests;
