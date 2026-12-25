//! Questions of an agent that wait for the user without holding it: a request nobody answered in time (or whose session
//! ended), the questions Codex writes with a message, and those of `chat ask`. They are `question` items, open until the user
//! answers or writes something else, also over a restart. The answer is the next message of the user. They keep no session
//! busy, and an answer to one is never a consent to anything the agent wants to do.
use std::collections::BTreeMap;

use super::{Actor, OpenTurn, Reply};
use crate::adapter::{ChatError, ChatErrorCode, SendMode, UserInput};
use crate::event::{Answer, ApprovalQuestion, ChatItem, ItemBody, QuestionState, ThreadEvent, TurnOrigin};
use crate::ids::{ItemId, RequestId};
use crate::notices;
use crate::store::open_questions;

pub(crate) type Answers = BTreeMap<String, Answer>;

/// The open question that the message on its way answers.
pub(super) struct Answering {
    item: ItemId,
    answers: Answers,
}

fn refused(message: &str) -> ChatError {
    ChatError::new(ChatErrorCode::Refused, message)
}

fn not_open() -> ChatError {
    refused("the question is not open any more").with_key(notices::QUESTION_NOT_OPEN)
}

/// The message that answers `questions`: each one with its answer right below it, which tells it from a message with a quote
/// ([`crate::thread_rules::is_answer`]). Nothing for those without one.
fn message_of(questions: &[ApprovalQuestion], answers: &Answers) -> String {
    let one = |q: &ApprovalQuestion| {
        let answer = answers.get(&q.id)?.joined();
        let answer = answer.trim();
        // A quote, so no answer is taken for a command and the reader tells the two apart.
        let asked: Vec<String> = q.text.lines().map(|line| format!("> {line}")).collect();
        Some(format!("{}\n{answer}", asked.join("\n")))
    };
    questions.iter().filter_map(one).collect::<Vec<_>>().join("\n\n")
}

impl Actor {
    /// Reads the `count` open questions of the index from the log. Not under the lock of the actors: the log can be long.
    pub(super) async fn load_questions(&mut self, count: u32) {
        if count == 0 {
            return;
        }
        let (dirs, thread) = (self.shared.dirs.clone(), self.thread.clone());
        let read = tokio::task::spawn_blocking(move || open_questions(&dirs, &thread, count as usize));
        self.questions = read.await.unwrap_or_default();
    }

    /// The newest page has `open` open questions, another number than was known here: the index was saved without them, or
    /// by a build that knows none. The log is right, so a card on screen can always be answered and closed.
    pub(super) fn recount_questions(&mut self, open: usize) {
        self.flush();
        if open > self.questions.len() && !self.flush_failed {
            self.questions = open_questions(&self.shared.dirs, &self.thread, open);
        }
        if self.shared.index.get(&self.thread).is_some_and(|t| t.archived) {
            self.close_questions();
        }
        self.refresh_status();
    }

    /// Remembers the questions of a request, to keep them when nobody answers in time. The same ones from before are over:
    /// the user answers them here.
    pub(super) fn note_asked(&mut self, id: RequestId, questions: Vec<ApprovalQuestion>) {
        let before = self.asking_the_same(&questions);
        self.asked.insert(id, questions);
        self.settle_all(&before);
    }

    /// The open items with just these questions.
    fn asking_the_same(&self, asked: &[ApprovalQuestion]) -> Vec<ItemId> {
        let is_same = |item: &&ChatItem| match &item.body {
            ItemBody::Question { questions, .. } => questions.iter().map(|q| &q.text).eq(asked.iter().map(|q| &q.text)),
            _ => false,
        };
        self.questions.iter().filter(is_same).map(|item| item.id.clone()).collect()
    }

    /// Shows `questions` as an open item of the turn that runs, or of the last one, instead of an open one that asks the same.
    pub(super) fn open_question(&mut self, questions: Vec<ApprovalQuestion>) {
        if questions.is_empty() {
            return;
        }
        let before = self.asking_the_same(&questions);
        let Some(turn_id) = self.turn.as_ref().map(|turn| &turn.id).or(self.last_turn.as_ref()).cloned() else { return };
        let id = self.turn.as_mut().map_or_else(|| ItemId(uuid::Uuid::new_v4().to_string()), OpenTurn::next_id);
        let body = ItemBody::Question { questions, state: QuestionState::Open, answers: None };
        let item = ChatItem { id, turn_id, started_at: self.now(), ended_at: None, body };
        self.questions.push(item.clone());
        self.emit(ThreadEvent::ItemStarted { item });
        self.settle_all(&before);
        self.flush();
        self.refresh_status();
    }

    /// Keeps the questions of requests that end with the app: the log is closed before the broker reports them.
    pub(super) fn keep_asked(&mut self) {
        let asked: Vec<_> = self.approvals.iter().filter_map(|id| self.asked.remove(id)).collect();
        for questions in asked {
            self.open_question(questions);
        }
    }

    /// `chat ask`: the agent goes on without the answer, so only one set waits at a time.
    pub(super) fn ask_later(&mut self, questions: Vec<ApprovalQuestion>) -> Result<(), ChatError> {
        if self.turn.is_none() && self.last_turn.is_none() {
            return Err(refused("no answer is being written"));
        }
        if !self.questions.is_empty() || !self.asked.is_empty() {
            return Err(refused("a question of yours is still open: wait for its answer"));
        }
        if questions.is_empty() || questions.iter().any(|q| q.secret) {
            return Err(refused("only a question whose answer may be shown can stay open"));
        }
        self.open_question(questions);
        Ok(())
    }

    /// The user answers the open question `item`, or says with no `answers` that it needs none. The answer goes into the
    /// running turn when the agent can take it, else it starts the next one. The question stays open when it cannot go out.
    pub(super) async fn on_answer(&mut self, item: ItemId, answers: Option<Answers>, reply: Reply<Result<(), ChatError>>) {
        let Some((input, reply)) = self.take_answer(item, answers, reply) else { return };
        self.on_send(input, SendMode::Steer, TurnOrigin::User, false, reply).await;
        self.answering = None;
    }

    /// [`Self::on_answer`] while a session starts or a turn stops: the message waits for it.
    pub(super) fn answer_while_starting(&mut self, item: ItemId, answers: Option<Answers>, reply: Reply<Result<(), ChatError>>) {
        // The start may be for an answer itself, which is no message yet: a second one to the same question is too late.
        if self.answering.as_ref().is_some_and(|answering| answering.item == item) {
            let _ = reply.send(Err(not_open()));
            return;
        }
        let earlier = self.answering.take();
        if let Some((input, reply)) = self.take_answer(item, answers, reply) {
            self.shared.touch(&self.thread);
            self.release_queue(TurnOrigin::User);
            self.settle_questions(TurnOrigin::User);
            self.enqueue_behind_turn(input, SendMode::Steer, TurnOrigin::User);
            let _ = reply.send(Ok(()));
        }
        self.answering = earlier;
    }

    /// The message with the answer, which `answering` names then. Nothing when `reply` has been told already.
    fn take_answer(
        &mut self,
        item: ItemId,
        answers: Option<Answers>,
        reply: Reply<Result<(), ChatError>>,
    ) -> Option<(UserInput, Reply<Result<(), ChatError>>)> {
        let known = self.questions.iter().find(|open| open.id == item);
        let Some(ItemBody::Question { questions, .. }) = known.map(|open| &open.body) else {
            let _ = reply.send(Err(not_open()));
            return None;
        };
        self.shared.forget_missed(&self.thread);
        let Some(mut answers) = answers else {
            self.settle_all(&[item]);
            let _ = reply.send(Ok(()));
            return None;
        };
        answers.retain(|id, answer| !answer.is_empty() && questions.iter().any(|q| &q.id == id));
        if answers.is_empty() || questions.iter().any(|q| q.secret) {
            let _ = reply.send(Err(refused("the question has no answer that can be sent")));
            return None;
        }
        let text = message_of(questions, &answers);
        self.answering = Some(Answering { item, answers });
        Some((UserInput { text, attachments: Vec::new() }, reply))
    }

    /// The thread has a message now: the open question it answers is answered, and an ordinary one of the user closes them all,
    /// also those of a request that still waits: they do not open when its time is up.
    pub(super) fn settle_questions(&mut self, origin: TurnOrigin) {
        match self.answering.take() {
            Some(Answering { item, answers }) => {
                self.settle(&item, QuestionState::Answered, Some(answers));
                self.flush();
                self.refresh_status();
            }
            None if origin == TurnOrigin::User => {
                self.asked.values_mut().for_each(Vec::clear);
                self.close_questions();
            }
            None => {}
        }
    }

    /// Closes the open questions without an answer, except the one whose answer is on its way.
    pub(super) fn close_questions(&mut self) {
        let answering = self.answering.as_ref().map(|answering| &answering.item);
        let open: Vec<ItemId> = self.questions.iter().map(|q| &q.id).filter(|id| Some(*id) != answering).cloned().collect();
        self.settle_all(&open);
    }

    /// Closes `items` without an answer.
    fn settle_all(&mut self, items: &[ItemId]) {
        if items.is_empty() {
            return;
        }
        for item in items {
            self.settle(item, QuestionState::Closed, None);
        }
        self.flush();
        self.refresh_status();
    }

    /// The log is written right after it: the window draws a card for every question that is open there.
    fn settle(&mut self, item: &ItemId, now_is: QuestionState, given: Option<Answers>) {
        let Some(at) = self.questions.iter().position(|open| &open.id == item) else { return };
        let mut item = self.questions.remove(at);
        item.ended_at = Some(self.now());
        if let ItemBody::Question { state, answers, .. } = &mut item.body {
            (*state, *answers) = (now_is, given);
        }
        self.emit(ThreadEvent::ItemCompleted { item });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_message_quotes_each_question_above_its_answer() {
        let questions = [("a", "Which\none?"), ("b", "Why?"), ("c", "/init?")].map(|(id, text)| ApprovalQuestion::new(id, text));
        let answers = BTreeMap::from([
            ("a".to_string(), Answer::Many(vec!["x".into(), "y, z".into()])),
            ("c".to_string(), Answer::from("/init")),
        ]);
        assert_eq!(message_of(&questions, &answers), "> Which\n> one?\nx, y, z\n\n> /init?\n/init");
        // An answer that names a member of a channel is still one.
        let answers = BTreeMap::from([("b".to_string(), Answer::from("\n@reviewer\n"))]);
        let message = message_of(&questions, &answers);
        assert_eq!(message, "> Why?\n@reviewer");
        assert!(crate::thread_rules::is_answer(&message));
    }
}
