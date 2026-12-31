//! What the user does with single messages: pins, reactions, marking them unread, deleting one, and the trace of a turn.
use crate::actor::Cmd;
use crate::adapter::{ChatError, ChatErrorCode};
use crate::event::ThreadEvent;
use crate::ids::{ItemId, ThreadId, TurnId};
use crate::marks::{self, ChatMarks, MAX_PINS, MarkPatch};
use crate::service::{ChatService, Shared, read_store, unknown_thread};
use crate::store::last_item;
use crate::store::messages::{events_of_turn, find_message};
use crate::thread::{LastMessage, PersistedEvent};
use crate::trace::{self, TurnTrace};
use crate::{notices, said};

fn gone() -> ChatError {
    ChatError::new(ChatErrorCode::Refused, "no such message").with_key(notices::MESSAGE_GONE)
}

/// The line of a message, as the lists have it.
fn line_of(message: &PersistedEvent, secrets: &[String]) -> Option<LastMessage> {
    match &message.event {
        ThreadEvent::UserMessage { text, attachments, .. } => said::of_user(text, attachments, secrets, message.at),
        ThreadEvent::ItemCompleted { item } => said::of_agent(&item.body, secrets, item.ended_at.unwrap_or(message.at)),
        _ => None,
    }
}

impl Shared {
    /// The values of the last session of `thread` that no line may show.
    fn secrets_of(&self, thread: &ThreadId) -> Vec<String> {
        let mut secrets = Vec::new();
        self.diag(thread, |d| secrets.clone_from(&d.secrets));
        secrets
    }
}

impl ChatService {
    pub async fn marks(&self, thread: &ThreadId) -> ChatMarks {
        let (shared, thread) = (self.shared().clone(), thread.clone());
        read_store(move || Ok(marks::load(&shared.dirs, &thread))).await.unwrap_or_default()
    }

    /// Changes the mark of a message and answers all marks of the thread. Refused for what is no message of the thread, and for
    /// one more pin than its head can show.
    pub async fn set_mark(&self, thread: &ThreadId, item: &ItemId, patch: MarkPatch) -> Result<ChatMarks, ChatError> {
        self.written(thread).await?;
        let (shared, thread, item) = (self.shared().clone(), thread.clone(), item.clone());
        let (now, secrets) = (shared.deps.now_ms(), shared.secrets_of(&thread));
        let change = move || {
            let _held = shared.marks.lock();
            let mut marks = marks::load(&shared.dirs, &thread);
            let mut mark = marks.items.get(&item).cloned().unwrap_or_default();
            if mark.pinned_at.is_none() && patch.pinned == Some(true) && marks.pins() >= MAX_PINS {
                let full = ChatError::new(ChatErrorCode::Refused, "too many pinned messages");
                return Ok(Err(full.with_key(notices::TOO_MANY_PINS)));
            }
            mark.change(patch, now);
            if mark.said.is_none() {
                let Some(message) = find_message(&shared.dirs, &thread, &item)? else { return Ok(Err(gone())) };
                mark.said = line_of(&message, &secrets);
            }
            marks.put(&item, mark);
            marks::save(&shared.dirs, &thread, &marks)?;
            Ok(Ok(marks))
        };
        read_store(change).await?
    }

    /// Takes a message out of the log for good. Refused while the thread works.
    pub async fn delete_message(&self, thread: &ThreadId, item: &ItemId) -> Result<(), ChatError> {
        self.ask(thread, |reply| Cmd::DeleteMessage { item: item.clone(), reply }).await?
    }

    /// Marks `thread` unread from `item` on, or from its last answer. That holds while the chat stays in front of the user, and
    /// ends once they open it again ([`ChatService::set_visible`]).
    pub fn mark_unread(&self, thread: &ThreadId, item: Option<ItemId>) -> Result<(), ChatError> {
        let shared = self.shared();
        let item = item.or_else(|| last_item(&shared.dirs, thread));
        let mark = |t: &mut crate::thread::ChatThread| (t.unread_from, t.unread) = (item, t.unread.max(1));
        shared.index.update(thread, mark).ok_or_else(|| unknown_thread(thread))?;
        shared.index.schedule_save();
        Ok(())
    }

    /// What `turn` did and how long each step took; of one that runs so far.
    pub async fn trace(&self, thread: &ThreadId, turn: &TurnId) -> Result<TurnTrace, ChatError> {
        self.written(thread).await?;
        let shared = self.shared();
        let (dirs, id, of, secrets) = (shared.dirs.clone(), thread.clone(), turn.clone(), shared.secrets_of(thread));
        let trace = read_store(move || Ok(trace::of_turn(&events_of_turn(&dirs, &id, &of)?, &of, &secrets))).await?;
        trace.ok_or_else(gone)
    }

    /// Waits until the log on disk has all that was said in `thread` by now.
    async fn written(&self, thread: &ThreadId) -> Result<(), ChatError> {
        let shared = self.shared();
        if shared.index.get(thread).is_none() {
            return Err(unknown_thread(thread));
        }
        if shared.actors.lock().contains_key(thread) {
            self.ask(thread, |reply| Cmd::Tail { reply }).await?;
        }
        Ok(())
    }
}
