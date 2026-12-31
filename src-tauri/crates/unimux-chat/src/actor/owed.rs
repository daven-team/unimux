//! The answers this thread owes to other agents ([`crate::talk`]): which turn took a message, how it ended and what became of
//! one that no turn took. Every end is noted once, so none is lost or sent twice.
use std::sync::atomic::Ordering;

use super::{Actor, OpenTurn, Parked, Phase, automation_origin};
use crate::adapter::PermissionLevel;
use crate::event::{NoticeLevel, TurnOrigin, TurnStatus};
use crate::made::Made;
use crate::notices::MESSAGE_DROPPED;
use crate::talk::{Ending, Owed, OwedState, Talk, TalkRoot, is_from_chat, message_id};

impl Actor {
    fn change_talk(&self, change: impl FnOnce(&mut Talk)) {
        self.shared.change_talk(&self.thread, change);
    }

    /// The turn begins with `text`. `is_alone`: unimux itself goes on. The ids of the messages it answers: the one that it
    /// begins with, else those of a turn that the end of unimux cut off and that goes on now.
    pub(super) fn owed_begins(&self, origin: TurnOrigin, text: &str, is_alone: bool) -> Vec<String> {
        let by_program = automation_origin(origin);
        if let Some(id) = by_program.and_then(|_| message_id(text)) {
            self.shared.agreed.lock().remove(id);
        }
        let mut ids = Vec::new();
        self.change_talk(|talk| {
            let taken = |o: &&mut Owed| match by_program {
                Some(_) => o.is_open() && o.is_in(text),
                None => o.state == OwedState::Working,
            };
            let is_answer = by_program.is_some() && is_from_chat(text) && message_id(text).is_none();
            // It works again, whoever wrote.
            talk.is_held &= is_answer;
            let (mut chain, mut root) = (None, None);
            for owed in talk.owed.iter_mut().filter(taken) {
                owed.state = OwedState::Working;
                chain = Some(owed.chain);
                root = root.or_else(|| owed.root.clone());
                ids.push(owed.id.clone());
            }
            talk.chain = match origin {
                // An answer: the message it is about and itself.
                TurnOrigin::Agent if is_from_chat(text) => chain.unwrap_or(talk.chain + 2),
                TurnOrigin::Agent => chain.unwrap_or(1),
                _ if by_program.is_some() || is_alone => talk.chain,
                _ => 0,
            };
            // An answer, and what goes on alone, belong to what led to them; every other turn is a beginning.
            let goes_on = is_answer || is_alone && by_program.is_none();
            talk.root = root.or_else(|| talk.root.take().filter(|_| goes_on));
        });
        ids
    }

    /// The user wrote into the turn that runs.
    pub(super) fn owed_heard_user(&self) {
        if let Some(turn) = &self.turn {
            let root = TalkRoot { thread_id: self.thread.clone(), turn_id: turn.id.clone() };
            self.shared.requests.lock().begins_again(&root);
        }
        self.change_talk(|talk| (talk.chain, talk.is_held, talk.root) = (0, false, None));
    }

    /// The user stopped the thread, or it goes on elsewhere: what it asked for starts nothing here until they write again. The
    /// answers that are in the queue already go with their next message.
    pub(super) fn hold_answers(&mut self) {
        self.change_talk(|talk| talk.is_held = true);
        let is_answer = |text: &str| is_from_chat(text) && message_id(text).is_none();
        let answers = self.queue.iter().filter(|m| self.queued_origins.contains_key(&m.id) && is_answer(&m.text));
        self.parked.extend(answers.map(|m| (m.id.clone(), Parked::EarlierRun)));
    }

    /// The level of the thread that the message of another agent in `text` was let through for.
    pub(super) fn agreed_for(&self, text: &str) -> Option<PermissionLevel> {
        self.shared.agreed.lock().get(message_id(text)?).copied()
    }

    /// Whether the thread may do more now than when a message of another agent was let through, or nobody knows what it might do
    /// then (the file of an earlier build). Nobody agreed to that, so it does not run: whoever sent it hears why, and the thread
    /// says so.
    pub(super) fn drops_unagreed(&mut self, origin: TurnOrigin, text: &str) -> bool {
        let Some(id) = message_id(text).filter(|_| origin == TurnOrigin::Agent) else { return false };
        let how = match (self.agreed_for(text), self.shared.index.get(&self.thread)) {
            (Some(agreed), thread) if thread.as_ref().is_none_or(|t| t.permission <= agreed) => return false,
            (Some(_), _) => Ending::Raised,
            (None, _) => Ending::Lost,
        };
        self.shared.agreed.lock().remove(id);
        self.change_talk(|talk| talk.owed.iter_mut().filter(|o| o.is_in(text)).for_each(|o| o.ends(how.clone())));
        self.notice(NoticeLevel::Info, MESSAGE_DROPPED);
        true
    }

    /// At rest: nothing lets the queue go on but the user or the next message, so whoever waits for an answer hears why now.
    pub(super) fn give_up_owed(&mut self) {
        let is_starting = matches!(self.phase, Phase::Searching { .. } | Phase::Starting { .. });
        if self.pump || self.turn.is_some() || is_starting || self.shared.shutting_down.load(Ordering::SeqCst) {
            return;
        }
        let Some(thread) = self.shared.index.get(&self.thread) else { return };
        let is_owed = |text: &str| thread.talk.owed.iter().any(|o| o.is_open() && o.is_in(text));
        let (gone, rest): (Vec<_>, Vec<_>) = self.queue.iter().cloned().partition(|m| is_owed(&m.text));
        if gone.is_empty() {
            return;
        }
        let how = match &self.halted {
            _ if self.last_turn_limited => Ending::Limit,
            Some(why) => Ending::failed(why),
            None => Ending::Stopped,
        };
        self.change_talk(|talk| {
            let waited = talk.owed.iter_mut().filter(|o| gone.iter().any(|m| o.is_in(&m.text)));
            waited.for_each(|o| o.ends(how.clone()));
        });
        self.set_queue(rest);
    }

    /// "Stop all agents" in a chat of the user: the messages of other agents that wait here go, and whether the turn that runs
    /// works for one of them. The user's own work goes on.
    pub(super) fn drops_messages(&mut self) -> (bool, bool) {
        self.change_talk(|talk| talk.owed.clear());
        let is_message =
            |id: &String, text: &str| self.queued_origins.get(id) == Some(&TurnOrigin::Agent) && message_id(text).is_some();
        let (gone, rest): (Vec<_>, Vec<_>) = self.queue.iter().cloned().partition(|m| is_message(&m.id, &m.text));
        if !gone.is_empty() {
            self.set_queue(rest);
        }
        (!gone.is_empty(), self.turn.as_ref().is_some_and(|turn| turn.is_for_agent && !turn.has_user))
    }

    /// The same for the messages `ids` alone: a chat that sent them wants no more of them.
    pub(super) fn drops_some(&mut self, ids: &[String]) -> (bool, bool) {
        let is_it = |text: &str| message_id(text).is_some_and(|id| ids.iter().any(|known| known == id));
        let (gone, rest): (Vec<_>, Vec<_>) = self.queue.iter().cloned().partition(|m| is_it(&m.text));
        if !gone.is_empty() {
            self.set_queue(rest);
        }
        let is_for_them = |turn: &OpenTurn| {
            turn.is_for_agent && !turn.has_user && !turn.owes.is_empty() && turn.owes.iter().all(|id| ids.contains(id))
        };
        (!gone.is_empty(), self.turn.as_ref().is_some_and(is_for_them))
    }

    /// The turn ended. One that the end of unimux cuts off owes its answer until it goes on or the thread is closed.
    pub(super) fn owed_ends(&self, turn: &OpenTurn, status: &TurnStatus) {
        let is_cut_off = *status != TurnStatus::Completed && self.shared.shutting_down.load(Ordering::SeqCst);
        if turn.owes.is_empty() || is_cut_off {
            return;
        }
        let asks_on = self.shared.is_owed(&self.thread, &turn.id);
        let worktree = |thread| self.shared.index.get(thread).and_then(|t| t.worktree);
        let (made, own) = (turn.made.clone().cut(), worktree(&self.thread));
        let owed = self.shared.index.get(&self.thread).map(|t| t.talk.owed).unwrap_or_default();
        for owed in owed.iter().filter(|o| turn.owes.contains(&o.id)) {
            // Whoever works in the same folder has the files there.
            let branch = own.as_ref().filter(|own| worktree(&owed.to).is_none_or(|other| other.path != own.path));
            let made = Made { branch: branch.map(|own| own.branch.clone()), ..made.clone() };
            let how = Ending::of_turn(status, turn.last_text.as_deref(), asks_on, &made);
            self.change_talk(|talk| talk.owed.iter_mut().filter(|o| o.id == owed.id).for_each(|o| o.ends(how.clone())));
        }
    }

    /// The queue changed: a message that waited and is gone without a turn was taken out.
    pub(super) fn owed_queue(&self) {
        self.change_talk(|talk| {
            for owed in talk.owed.iter_mut().filter(|o| o.state == OwedState::Waiting) {
                if !self.has_message(owed) {
                    owed.ends(Ending::Removed);
                }
            }
        });
    }

    /// The thread took the message `id`. It may be gone already, when a stop came right after it.
    pub(super) fn owed_sent(&self, id: &str) {
        self.change_talk(|talk| {
            for owed in talk.owed.iter_mut().filter(|o| o.id == id && o.state == OwedState::Sending) {
                owed.state = OwedState::Waiting;
                if !self.has_message(owed) {
                    owed.ends(Ending::Removed);
                }
            }
        });
    }

    /// The thread was closed: nothing of it goes on by itself.
    pub(super) fn owed_closed(&mut self) {
        self.hold_answers();
        self.change_talk(|talk| talk.owed.iter_mut().for_each(|o| o.ends(Ending::Stopped)));
    }

    /// Whether the message waits here for its turn.
    fn has_message(&self, owed: &Owed) -> bool {
        let going = self.kept.iter().chain(&self.held).map(|m| &m.message.text);
        self.queue.iter().map(|m| &m.text).chain(going).any(|text| owed.is_in(text))
    }
}
