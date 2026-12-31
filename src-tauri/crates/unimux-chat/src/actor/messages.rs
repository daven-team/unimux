//! What the user does with single messages, as far as the thread itself has to do it: taking one out of its log, and telling the
//! agent of their reactions.
use super::{Actor, Phase, automation_origin};
use crate::adapter::{ChatError, ChatErrorCode};
use crate::event::{ThreadEvent, TurnOrigin};
use crate::ids::ItemId;
use crate::store::messages::Removal;
use crate::thread_rules::is_command;
use crate::{marks, notices, said};

/// The thread works, so its log is not to be touched.
pub(super) fn later() -> ChatError {
    ChatError::new(ChatErrorCode::Busy, "the agent still works in this chat").with_key(notices::DELETE_LATER)
}

impl Actor {
    /// Whether something may still be written into the log by itself, or a message is on its way.
    fn is_at_work(&self) -> bool {
        matches!(self.phase, Phase::Searching { .. } | Phase::Starting { .. })
            || self.turn.is_some()
            || self.held.is_some()
            || !self.kept.is_empty()
            || !self.approvals.is_empty()
            || self.has_aside
            || self.late_media > 0
    }

    /// Takes the message `item` out of the log for good, with its mark, the files only it had and its line in the lists. The
    /// provider keeps what its session has. The actor hears nothing else meanwhile, so nobody writes into the log.
    pub(super) async fn delete_message(&mut self, item: ItemId) -> Result<(), ChatError> {
        // A message that went out stays in `kept` until the log on disk has it.
        self.flush();
        if self.is_at_work() || self.open.lock().catch_up().iter().any(|event| is_about(event, &item)) {
            return Err(later());
        }
        let failed = |e: String| ChatError::new(ChatErrorCode::Failed, e);
        if self.flush_failed {
            return Err(failed("the chat log cannot be written".into()));
        }
        let (shared, thread, id) = (self.shared.clone(), self.thread.clone(), item.clone());
        let waiting = self.queue.iter().map(|message| message.id.clone()).collect();
        let is_theirs =
            shared.index.get(&thread).is_some_and(|t| t.spawn.is_none() && t.automation.is_none() && t.channel_id.is_none());
        let work = move || -> std::io::Result<_> {
            let Some(plan) = Removal::plan(&shared.dirs, &thread, &id, &waiting)? else { return Ok(None) };
            // First the mark, which has a line of the text: without the message nobody would find it again.
            {
                let _held = shared.marks.lock();
                let mut marks = marks::load(&shared.dirs, &thread);
                if marks.items.remove(&id).is_some() {
                    marks::save(&shared.dirs, &thread, &marks)?;
                }
            }
            plan.carry_out()?;
            // What is left of the pictures goes with the daily sweep.
            let _ = shared.media.drop_unsent(&thread, &plan.media);
            let last = plan.is_last_said.then(|| said::tail_of(&shared.dirs, &thread, is_theirs).unwrap_or_default().last);
            Ok(Some((plan, last)))
        };
        let done = tokio::task::spawn_blocking(work).await.map_err(|e| failed(e.to_string()))?;
        let Some((plan, last)) = done.map_err(|e| failed(e.to_string()))? else {
            return Err(ChatError::new(ChatErrorCode::Refused, "no such message").with_key(notices::MESSAGE_GONE));
        };
        if plan.is_last_event {
            // Else the next actor would give the number of the lost event again, and the windows know it.
            let items = self.queue.iter().cloned().collect();
            self.log.append(self.now(), &ThreadEvent::QueueChanged { items });
            self.flush();
        }
        self.mark_thread(|t| {
            if let Some(last) = last {
                t.last_message = last;
            }
            if t.unread_from.as_ref() == Some(&item) {
                (t.unread_from, t.unread) = (None, 0);
            }
        });
        self.move_branches(&item, plan.before.as_ref());
        Ok(())
    }

    /// The branches that leave this thread at `item` leave it at what was said `before`: they read on from there.
    fn move_branches(&self, item: &ItemId, before: Option<&ItemId>) {
        let Some(before) = before else { return };
        let index = &self.shared.index;
        let leaves_here = |t: &crate::thread::ChatThread| {
            t.parent_thread_id.as_ref() == Some(&self.thread.0) && t.branch_from_item_id.as_ref() == Some(&item.0)
        };
        for branch in index.all().into_iter().filter(leaves_here) {
            index.update(&branch.id, |t| t.branch_from_item_id = Some(before.0.clone()));
            index.schedule_save();
        }
    }

    /// The reactions the agent did not hear of yet, with the word that goes before `message`. Only a message of the user
    /// tells them, and not a command: nothing may stand before one.
    pub(super) fn new_reactions(&self, origin: TurnOrigin, is_alone: bool, message: &str) -> Option<(Vec<ItemId>, String)> {
        if automation_origin(origin).is_some() || is_alone || is_command(message) {
            return None;
        }
        let _held = self.shared.marks.lock();
        marks::load(&self.shared.dirs, &self.thread).untold()
    }

    /// The agent has them. One that cannot be noted is told once more.
    pub(super) fn reactions_told(&self, items: &[ItemId]) {
        let _held = self.shared.marks.lock();
        let mut marks = marks::load(&self.shared.dirs, &self.thread);
        for item in items {
            if let Some(mark) = marks.items.get_mut(item) {
                mark.reaction_told = true;
            }
        }
        let _ = marks::save(&self.shared.dirs, &self.thread, &marks);
    }
}

fn is_about(event: &ThreadEvent, item: &ItemId) -> bool {
    match event {
        ThreadEvent::ItemStarted { item: open } => &open.id == item,
        ThreadEvent::TextDelta { item_id, .. } => item_id == item,
        _ => false,
    }
}
