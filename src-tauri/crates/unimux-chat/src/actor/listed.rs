//! What the thread writes about itself for the lists: its last message, what it asks, whether the user wrote in it, how many
//! answers they have not read and what nobody answered in time.
use super::{Actor, OpenTurn, Reply, automation_origin};
use crate::adapter::Attachment;
use crate::approvals::{WaitingRequest, app_request};
use crate::event::{ItemBody, TurnOrigin};
use crate::policy::CONTINUE_TEXT;
use crate::said;
use crate::thread::{AppAsk, MissedAsk, ThreadAsk};

impl Actor {
    /// The values of the session that no line may show.
    pub(super) fn secrets(&self) -> Vec<String> {
        let mut secrets = Vec::new();
        self.shared.diag(&self.thread, |d| secrets.clone_from(&d.secrets));
        secrets
    }

    /// A message went into the thread. One of a program or of another agent is no word of the user, and "continue" is a button.
    pub(super) fn note_user_message(&self, text: &str, attachments: &[Attachment], origin: TurnOrigin) {
        if automation_origin(origin).is_some() {
            return;
        }
        let is_button = attachments.is_empty() && text.trim() == CONTINUE_TEXT;
        let said = said::of_user(text, attachments, &self.secrets(), self.now()).filter(|_| !is_button);
        if let Some(said) = said {
            self.update_thread(|t| {
                t.last_message = Some(said);
                t.user_wrote = true;
            });
        }
    }

    /// The agent finished a message or gave the user a picture or a file. Not told for every part of a text.
    pub(super) fn note_agent_message(&self, body: &ItemBody, now: i64) {
        let Some(said) = said::of_agent(body, &self.secrets(), now) else { return };
        // Its words say more than what it shows beside them.
        let is_beside = said.kind.is_some() && self.turn.as_ref().is_none_or(|turn| turn.last_text.is_some());
        let is_new_answer = self.is_counted && !self.shared.is_watched(&self.thread);
        if is_beside && !is_new_answer {
            return;
        }
        self.update_thread(|t| {
            if !is_beside {
                t.last_message = Some(said);
            }
            if is_new_answer {
                t.unread = t.unread.max(1);
            }
        });
    }

    /// One turn is one answer, however many remarks it had.
    pub(super) fn count_answer(&mut self, turn: &OpenTurn) {
        self.is_counted = true;
        let has_answer = turn.has_handed_over || turn.last_text.as_ref().is_some_and(|text| !text.trim().is_empty());
        // An answer that goes back to another agent is no letter to the user, unless they wrote into its turn. In a chat that
        // agents have to themselves it counts: the lists show no number there, only that something is new (`isUnseen`).
        let is_letter = || self.shared.index.get(&self.thread).is_some_and(|t| t.is_the_users());
        let is_for_agent = !turn.owes.is_empty() && !turn.has_user && is_letter();
        // It asked others and ended its turn for that: its answer comes after theirs.
        let is_to_go_on = self.shared.is_owed(&self.thread, &turn.id);
        if has_answer && !is_for_agent && !is_to_go_on && !self.shared.is_watched(&self.thread) {
            self.update_thread(|t| t.unread += 1);
        }
    }

    /// What the thread waits for the user with: the first open request, else the first question that waits without one.
    pub(super) fn asks_now(&self) -> Option<ThreadAsk> {
        match self.asks.first() {
            Some(_) => self.asks.iter().find_map(|(_, ask)| ask.clone()),
            None => self.questions.first().and_then(|question| said::of_question(question, &self.secrets())),
        }
    }

    /// A request ended because nobody answered. The text is empty when its answer was a secret or nobody knows what it was about.
    pub(super) fn note_missed(&self, ask: Option<ThreadAsk>) {
        let missed = MissedAsk { text: ask.map(|ask| ask.text).unwrap_or_default(), at: self.now() };
        self.update_thread(|t| t.missed = Some(missed));
    }

    /// Unimux itself asks, for a tool of the agent that waits meanwhile. No answer for the session and no permission of the
    /// thread covers it.
    pub(super) fn on_app_ask(&mut self, ask: AppAsk, reply: Reply<WaitingRequest>) {
        if self.adapter.is_none() {
            return;
        }
        let deps = self.shared.deps.clone();
        let (id, decided) = self.ask_user(app_request(ask, |key, params| deps.tr(key, params)));
        // Nobody waits any more: it closes with the request that nobody takes.
        let _ = reply.send(WaitingRequest::new(self.shared.broker.clone(), id, decided));
    }
}
