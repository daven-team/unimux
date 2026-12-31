//! Threads whose first message waits until a session is free ([`WhenFull::Wait`](crate::thread::WhenFull)). The message stands in
//! the queue of the thread on disk, so it survives a restart; one task gives the free places out, the oldest thread first.
use std::sync::atomic::Ordering;
use std::sync::{Arc, Weak};
use std::time::Duration;

use super::{ChatService, Shared};
use crate::actor::Cmd;
use crate::adapter::{ChatError, ChatErrorCode, SendMode, UserInput};
use crate::ids::ThreadId;
use crate::store::queue::SavedQueue;
use crate::thread::ChatThread;

/// The user may have allowed more sessions meanwhile: nothing else tells of that.
const LOOK_AGAIN: Duration = Duration::from_secs(60);

impl ChatService {
    /// Sends the first message of `thread`, or lets it wait behind the threads that wait already.
    pub(super) async fn send_or_wait(&self, thread: &ThreadId, input: UserInput) -> Result<(), ChatError> {
        if self.shared.waiting().is_empty() && self.shared.is_full(thread).is_none() {
            let sent = self.send(thread, input.clone(), SendMode::Queue).await;
            // The last place went to another one meanwhile.
            if !sent.as_ref().is_err_and(|e| e.code == ChatErrorCode::CapReached) {
                return sent;
            }
        }
        self.wait_for_place(thread, input).await
    }

    pub(super) async fn wait_for_place(&self, thread: &ThreadId, input: UserInput) -> Result<(), ChatError> {
        self.user_wrote(thread);
        self.ask(thread, |reply| Cmd::HoldForPlace { input, reply }).await?;
        self.shared.look_for_places();
        Ok(())
    }

    /// Whether what the user writes to `thread` now waits behind its first message.
    pub(super) fn waits_with(&self, thread: &ThreadId) -> bool {
        self.shared.index.get(thread).is_some_and(|t| t.waits_for_place && !t.archived) && self.shared.is_full(thread).is_some()
    }
}

impl Shared {
    /// The threads that wait for a free session, in the order in which they get one.
    fn waiting(&self) -> Vec<ChatThread> {
        let mut waiting: Vec<_> = self.index.all().into_iter().filter(|t| t.waits_for_place && !t.archived).collect();
        waiting.sort_by(|a, b| a.created_at.cmp(&b.created_at).then_with(|| a.id.cmp(&b.id)));
        waiting
    }

    /// Notes that `thread` waits for a free session.
    pub(crate) fn wait_for_place(&self, thread: &ThreadId) {
        self.index.update(thread, |t| t.waits_for_place = true);
        self.index.schedule_save();
    }

    /// `thread` has a session, or nothing to say any more.
    pub(crate) fn has_place(&self, thread: &ThreadId) {
        if self.index.get(thread).is_some_and(|t| t.waits_for_place) {
            self.index.update(thread, |t| t.waits_for_place = false);
            self.index.schedule_save();
        }
    }

    /// Starts the task that gives free sessions to the threads that wait, unless it runs or none waits.
    pub(super) fn look_for_places(&self) {
        let mut looks = self.looks_for_places.lock();
        if !*looks && !self.waiting().is_empty() {
            *looks = true;
            tokio::spawn(give_places(self.me.clone()));
        }
    }

    /// Starts the threads that wait, as many as there are free sessions for.
    async fn give_free_places(self: &Arc<Self>) {
        let service = ChatService::over(self.clone());
        for ChatThread { id: thread, .. } in self.waiting() {
            if self.is_full(&thread).is_some() {
                return;
            }
            // What is being removed starts nothing, and may stay after all.
            if self.check_stays(&thread).is_err() {
                continue;
            }
            let first = SavedQueue::load(&self.dirs, &thread).and_then(|queue| queue.items.into_iter().next());
            let Some(first) = first else {
                self.has_place(&thread);
                continue;
            };
            let sent = service.ask(&thread, |reply| Cmd::SendQueued { id: first.message.id, before: None, reply }).await;
            let Err(error) = sent.and_then(|sent| sent) else { continue };
            if error.code == ChatErrorCode::CapReached || self.shutting_down.load(Ordering::SeqCst) {
                return;
            }
            // Nobody made this call: the thread itself has to say what kept it from starting.
            self.has_place(&thread);
            let _ = self.dispatch(&thread, Cmd::NotResumed { error });
        }
    }
}

async fn give_places(shared: Weak<Shared>) {
    loop {
        let changed = {
            let Some(shared) = shared.upgrade().filter(|shared| !shared.shutting_down.load(Ordering::SeqCst)) else { return };
            // Before the look: a place that gets free during it counts.
            let mut changed = Box::pin(shared.live_changed.clone().notified_owned());
            changed.as_mut().enable();
            shared.give_free_places().await;
            let mut looks = shared.looks_for_places.lock();
            if shared.waiting().is_empty() {
                *looks = false;
                return;
            }
            changed
        };
        let _ = tokio::time::timeout(LOOK_AGAIN, changed).await;
    }
}
