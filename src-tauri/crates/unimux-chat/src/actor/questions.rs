//! Questions of an agent that wait for the user without holding it: a request nobody answered in time (or whose session
//! ended), the questions Codex writes with a message, and those of `chat ask`. They are `question` items, open until the user
//! answers or writes something else, also over a restart. The answer is the next message of the user. They keep no session
//! busy, and an answer to one is never a consent to anything the agent wants to do.
use std::collections::BTreeMap;

use super::{Actor, OpenTurn, Reply};
use crate::adapter::{ChatError, ChatErrorCode, SendMode, UserInput};
use crate::event::{Answer, ApprovalQuestion, ApprovalRequest, ChatItem, ItemBody, QuestionState, ThreadEvent, TurnOrigin};
use crate::ids::{ItemId, RequestId};
use crate::notices;

pub(crate) type Answers = BTreeMap<String, Answer>;

/// The open question that the message on its way answers.
pub(super) struct Answering {
    item: ItemId,
    answers: Answers,
}

fn refused(message: &str) -> ChatError {
    ChatError::new(ChatErrorCode::Refused, message)
}

/// The message that answers `questions`: each one with its answer below it. Nothing for those without one.
fn message_of(questions: &[ApprovalQuestion], answers: &Answers) -> String {
    let one = |q: &ApprovalQuestion| {
        let answer = answers.get(&q.id)?.joined();
        // A quote, so no answer is taken for a command and the reader tells the two apart.
        let asked: Vec<String> = q.text.lines().map(|line| format!("> {line}")).collect();
        Some(format!("{}\n{answer}", asked.join("\n")))
    };
    questions.iter().filter_map(one).collect::<Vec<_>>().join("\n\n")
}

impl Actor {
    /// Remembers a question of the agent, to keep it when nobody answers in time. One with a secret has nothing to keep.
    pub(super) fn note_asked(&mut self, id: &RequestId, request: &ApprovalRequest) {
        if let Some(questions) = request.lasting_questions() {
            self.asked.insert(id.clone(), questions.to_vec());
        }
    }

    /// Shows `questions` as an open item of the turn that runs, or of the last one.
    pub(super) fn open_question(&mut self, questions: Vec<ApprovalQuestion>) {
        let Some(turn_id) = self.turn.as_ref().map(|turn| &turn.id).or(self.last_turn.as_ref()).cloned() else { return };
        let id = self.turn.as_mut().map_or_else(|| ItemId(uuid::Uuid::new_v4().to_string()), OpenTurn::next_id);
        let body = ItemBody::Question { questions, state: QuestionState::Open, answers: None };
        let item = ChatItem { id, turn_id, started_at: self.now(), ended_at: None, body };
        self.questions.push(item.clone());
        self.emit(ThreadEvent::ItemStarted { item });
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
        self.on_send(input, SendMode::Steer, TurnOrigin::User, reply).await;
        self.answering = None;
    }

    /// [`Self::on_answer`] while a session starts: the message waits for it.
    pub(super) fn answer_while_starting(&mut self, item: ItemId, answers: Option<Answers>, reply: Reply<Result<(), ChatError>>) {
        // The start may be for an answer itself.
        let earlier = self.answering.take();
        if let Some((input, reply)) = self.take_answer(item, answers, reply) {
            self.shared.touch(&self.thread);
            self.release_queue(TurnOrigin::User);
            self.settle_questions(TurnOrigin::User);
            self.enqueue(input, TurnOrigin::User);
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
        let on_its_way = self.answering.as_ref().is_some_and(|answering| answering.item == item);
        let known = self.questions.iter().find(|open| open.id == item && !on_its_way);
        let Some(ItemBody::Question { questions, .. }) = known.map(|open| &open.body) else {
            let _ = reply.send(Err(refused("the question is not open any more").with_key(notices::QUESTION_NOT_OPEN)));
            return None;
        };
        let Some(mut answers) = answers else {
            self.settle(&item, QuestionState::Closed, None);
            self.refresh_status();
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

    /// The thread has a message now: the open question it answers is answered, and an ordinary one of the user closes them all.
    pub(super) fn settle_questions(&mut self, origin: TurnOrigin) {
        match self.answering.take() {
            Some(Answering { item, answers }) => self.settle(&item, QuestionState::Answered, Some(answers)),
            None if origin == TurnOrigin::User => return self.close_questions(),
            None => return,
        }
        self.refresh_status();
    }

    /// Closes the open questions without an answer, except the one whose answer is on its way.
    pub(super) fn close_questions(&mut self) {
        let answering = self.answering.as_ref().map(|answering| &answering.item);
        let open: Vec<ItemId> = self.questions.iter().map(|q| &q.id).filter(|id| Some(*id) != answering).cloned().collect();
        for item in &open {
            self.settle(item, QuestionState::Closed, None);
        }
        if !open.is_empty() {
            self.refresh_status();
        }
    }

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
    }
}
