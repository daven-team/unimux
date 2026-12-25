//! Who may use what, and who does right now. Pure: the clock comes from outside.
//!
//! Consents live here and nowhere else: nothing is written to the disk, so no file can allow anything. One belongs to one
//! chat and one program. It ends with the chat, with a stop, with five idle minutes, with a locked computer and with unimux.

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::model::{Actor, ControlError};

/// Without a step for this long the control ends.
pub const IDLE: Duration = Duration::from_secs(5 * 60);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    /// The agent waits for a consent.
    Asks,
    Acts,
    Ended,
}

/// Why a control ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Ended {
    /// The agent is done, or its turn is over.
    Done,
    /// The user stopped it.
    Stopped,
    Idle,
    Locked,
    /// Switched off in the settings.
    Off,
    /// The chat was closed.
    Closed,
}

/// What the pill and the chat show. No titles of windows and no texts from the screen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ControlState {
    pub phase: Phase,
    pub actor: String,
    pub actor_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<u32>,
    pub program: String,
    pub steps: u32,
    /// Milliseconds since 1970.
    pub started_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended: Option<Ended>,
}

struct Holder {
    actor: Actor,
    program: String,
    steps: u32,
    started: Instant,
    started_at: i64,
    last: Instant,
}

impl Holder {
    fn state(&self, phase: Phase, ended: Option<Ended>) -> ControlState {
        ControlState {
            phase,
            actor: self.actor.id.clone(),
            actor_name: self.actor.name.clone(),
            color: self.actor.color,
            program: self.program.clone(),
            steps: self.steps,
            started_at: self.started_at,
            ended,
        }
    }
}

/// What was true when a call began. A stop, a lock or a closed chat in between makes it void.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ticket {
    all: u64,
    own: u64,
}

#[derive(Default)]
pub struct Session {
    /// Chat and key of the program.
    consents: HashSet<(String, String)>,
    /// What was refused in this turn: not asked again before the next one.
    refused: HashSet<(String, String)>,
    /// Chats the user stopped in this turn.
    stopped: HashSet<String>,
    holder: Option<Holder>,
    /// Chats with an open question, and how many. The user may take the time an answer has: it is no idle time.
    questions: HashMap<String, u32>,
    /// How often everything of a chat ended, and why the last time.
    voided: HashMap<String, (u64, Ended)>,
    all_voided: Option<(u64, Ended)>,
}

impl Session {
    pub fn ticket(&self, actor: &str) -> Ticket {
        Ticket { all: self.all_voided.map_or(0, |(count, _)| count), own: self.voided.get(actor).map_or(0, |(count, _)| *count) }
    }

    /// Why nothing that began with `ticket` counts any more; None while it does.
    pub fn why_void(&self, actor: &str, ticket: Ticket) -> Option<Ended> {
        let now = self.ticket(actor);
        let own = self.voided.get(actor).filter(|_| now.own != ticket.own);
        own.or(self.all_voided.as_ref().filter(|_| now.all != ticket.all)).map(|(_, why)| *why)
    }

    pub fn is_stopped(&self, actor: &str) -> bool {
        self.stopped.contains(actor)
    }

    pub fn is_allowed(&self, actor: &str, key: &str) -> bool {
        self.consents.contains(&(actor.to_string(), key.to_string()))
    }

    pub fn is_refused(&self, actor: &str, key: &str) -> bool {
        self.refused.contains(&(actor.to_string(), key.to_string()))
    }

    /// The user allowed the program for this chat; false when something ended the control since the question began.
    pub fn allow(&mut self, actor: &str, key: &str, ticket: Ticket) -> bool {
        let is_valid = self.why_void(actor, ticket).is_none();
        if is_valid {
            self.consents.insert((actor.to_string(), key.to_string()));
        }
        is_valid
    }

    pub fn refuse(&mut self, actor: &str, key: &str) {
        self.refused.insert((actor.to_string(), key.to_string()));
    }

    /// Whether another agent is at it.
    pub fn check_free(&self, actor: &str, now: Instant) -> Result<(), ControlError> {
        match &self.holder {
            Some(holder) if holder.actor.id != actor => Err(ControlError::Busy {
                who: holder.actor.name.clone(),
                seconds: now.saturating_duration_since(holder.started).as_secs(),
            }),
            _ => Ok(()),
        }
    }

    /// `actor` uses `program` from now on.
    pub fn enter(&mut self, actor: &Actor, program: &str, now: Instant, at: i64) -> Result<ControlState, ControlError> {
        self.check_free(&actor.id, now)?;
        let holder = self.holder.get_or_insert_with(|| Holder {
            actor: actor.clone(),
            program: String::new(),
            steps: 0,
            started: now,
            started_at: at,
            last: now,
        });
        holder.program = program.to_string();
        holder.last = now;
        Ok(holder.state(Phase::Acts, None))
    }

    /// One action is done.
    pub fn step(&mut self, actor: &str, now: Instant) -> Option<ControlState> {
        let holder = self.holder.as_mut().filter(|holder| holder.actor.id == actor)?;
        holder.steps += 1;
        holder.last = now;
        Some(holder.state(Phase::Acts, None))
    }

    /// A question of `actor` stands before the user, until [`Self::answered`].
    pub fn asked(&mut self, actor: &str) {
        *self.questions.entry(actor.to_string()).or_default() += 1;
    }

    /// One question of `actor` is over, answered or not.
    pub fn answered(&mut self, actor: &str, now: Instant) {
        if let Some(count) = self.questions.get_mut(actor) {
            *count -= 1;
            if *count == 0 {
                self.questions.remove(actor);
            }
        }
        if let Some(holder) = self.holder.as_mut().filter(|holder| holder.actor.id == actor) {
            holder.last = now;
        }
    }

    /// Whether somebody uses a program, or is about to as soon as the user says yes.
    pub fn is_busy(&self) -> bool {
        self.holder.is_some() || !self.questions.is_empty()
    }

    pub fn has_consents(&self) -> bool {
        !self.consents.is_empty()
    }

    /// The state while `actor` waits for an answer, also when it does not hold the control yet.
    pub fn asking(&self, actor: &Actor, program: &str, at: i64) -> ControlState {
        match &self.holder {
            Some(holder) if holder.actor.id == actor.id => {
                ControlState { program: program.to_string(), ..holder.state(Phase::Asks, None) }
            }
            _ => ControlState {
                phase: Phase::Asks,
                actor: actor.id.clone(),
                actor_name: actor.name.clone(),
                color: actor.color,
                program: program.to_string(),
                steps: 0,
                started_at: at,
                ended: None,
            },
        }
    }

    pub fn holder(&self) -> Option<&str> {
        self.holder.as_ref().map(|holder| holder.actor.id.as_str())
    }

    pub fn state(&self) -> Option<ControlState> {
        self.holder.as_ref().map(|holder| holder.state(Phase::Acts, None))
    }

    /// The control of `actor` ends; its consents stay for the rest of the chat.
    pub fn finish(&mut self, actor: &str) -> Option<ControlState> {
        self.holder.take_if(|holder| holder.actor.id == actor).map(|holder| holder.state(Phase::Ended, Some(Ended::Done)))
    }

    /// The turn of `actor` is over: what it still waits for is void, also a question that stands before the user. Its consents
    /// stay for the rest of the chat.
    pub fn end_turn(&mut self, actor: &str) -> Option<ControlState> {
        self.void(actor, Ended::Done);
        self.finish(actor)
    }

    /// The user stops `actor`: its consents go, and it gets nothing before its next turn.
    pub fn stop(&mut self, actor: &str) -> Option<ControlState> {
        self.stopped.insert(actor.to_string());
        self.forget(actor, Ended::Stopped)
    }

    /// The chat is closed.
    pub fn close(&mut self, actor: &str) -> Option<ControlState> {
        let state = self.forget(actor, Ended::Closed);
        self.new_turn(actor);
        state
    }

    /// A message of the user began a turn: what was refused or stopped may be asked for again.
    pub fn new_turn(&mut self, actor: &str) {
        self.stopped.remove(actor);
        self.refused.retain(|(who, _)| who != actor);
    }

    /// Everything ends for everybody (a locked computer, the switch in the settings).
    pub fn end_all(&mut self, why: Ended) -> Option<ControlState> {
        self.all_voided = Some((self.all_voided.map_or(1, |(count, _)| count + 1), why));
        self.consents.clear();
        self.holder.take().map(|holder| holder.state(Phase::Ended, Some(why)))
    }

    /// Ends a control without a step for `idle`; the consents of its chat go with it.
    pub fn end_idle(&mut self, now: Instant, idle: Duration) -> Option<ControlState> {
        let holder = self.holder.as_ref().filter(|holder| !self.questions.contains_key(&holder.actor.id))?;
        let holder = Some(holder).filter(|holder| now.saturating_duration_since(holder.last) >= idle)?;
        let actor = holder.actor.id.clone();
        self.forget(&actor, Ended::Idle)
    }

    fn void(&mut self, actor: &str, why: Ended) {
        let voided = self.voided.entry(actor.to_string()).or_insert((0, why));
        *voided = (voided.0 + 1, why);
    }

    fn forget(&mut self, actor: &str, why: Ended) -> Option<ControlState> {
        self.void(actor, why);
        self.consents.retain(|(who, _)| who != actor);
        self.holder.take_if(|holder| holder.actor.id == actor).map(|holder| holder.state(Phase::Ended, Some(why)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn actor(id: &str) -> Actor {
        Actor { id: id.into(), name: format!("Agent {id}"), color: Some(0x3366ff), attended: true }
    }

    fn allowed(session: &mut Session, actor: &str, key: &str) {
        let ticket = session.ticket(actor);
        assert!(session.allow(actor, key, ticket));
    }

    #[test]
    fn a_consent_is_for_one_chat_and_one_program() {
        let mut s = Session::default();
        allowed(&mut s, "a", "notepad");
        assert!(s.is_allowed("a", "notepad"));
        assert!(!s.is_allowed("b", "notepad"));
        assert!(!s.is_allowed("a", "mail"));
    }

    #[test]
    fn one_control_at_a_time() {
        let (mut s, now) = (Session::default(), Instant::now());
        s.enter(&actor("a"), "Notatnik", now, 5).unwrap();
        let later = now + Duration::from_secs(12);
        assert_eq!(
            s.enter(&actor("b"), "Poczta", later, 6).unwrap_err(),
            ControlError::Busy { who: "Agent a".into(), seconds: 12 }
        );
        let state = s.enter(&actor("a"), "Poczta", later, 6).unwrap();
        assert_eq!((state.program.as_str(), state.started_at, state.phase), ("Poczta", 5, Phase::Acts));
        assert_eq!(s.finish("b"), None);
        assert_eq!(s.finish("a").unwrap().ended, Some(Ended::Done));
        assert!(s.enter(&actor("b"), "Poczta", later, 6).is_ok());
    }

    #[test]
    fn a_stop_withdraws_the_consents_until_the_next_turn() {
        let (mut s, now) = (Session::default(), Instant::now());
        allowed(&mut s, "a", "x");
        allowed(&mut s, "b", "x");
        s.enter(&actor("a"), "X", now, 0).unwrap();
        let ticket = s.ticket("a");
        assert_eq!(s.stop("a").unwrap().ended, Some(Ended::Stopped));
        assert!(!s.is_allowed("a", "x") && s.is_stopped("a") && s.is_allowed("b", "x"));
        // A question that was open during the stop allows nothing any more.
        assert!(!s.allow("a", "x", ticket) && !s.is_allowed("a", "x"));
        s.new_turn("a");
        assert!(!s.is_stopped("a") && !s.is_allowed("a", "x"));
    }

    #[test]
    fn a_refusal_holds_for_the_turn() {
        let mut s = Session::default();
        s.refuse("a", "x");
        assert!(s.is_refused("a", "x") && !s.is_refused("a", "y") && !s.is_refused("b", "x"));
        s.new_turn("a");
        assert!(!s.is_refused("a", "x"));
    }

    #[test]
    fn five_idle_minutes_end_it() {
        let (mut s, now) = (Session::default(), Instant::now());
        allowed(&mut s, "a", "x");
        s.enter(&actor("a"), "X", now, 0).unwrap();
        s.step("a", now + Duration::from_secs(60)).unwrap();
        assert_eq!(s.end_idle(now + IDLE, IDLE), None);
        let state = s.end_idle(now + IDLE + Duration::from_secs(60), IDLE).unwrap();
        assert_eq!((state.ended, state.steps), (Some(Ended::Idle), 1));
        assert!(!s.is_allowed("a", "x") && s.state().is_none());
    }

    #[test]
    fn the_time_of_a_question_is_not_idle() {
        let (mut s, now) = (Session::default(), Instant::now());
        s.enter(&actor("a"), "X", now, 0).unwrap();
        s.asked("a");
        let answered = now + IDLE * 5;
        assert_eq!(s.end_idle(answered, IDLE), None);
        s.answered("a", answered);
        assert_eq!(s.end_idle(answered + IDLE / 2, IDLE), None);
        assert_eq!(s.end_idle(answered + IDLE, IDLE).unwrap().ended, Some(Ended::Idle));
        // The question of somebody else holds nobody.
        s.enter(&actor("a"), "X", now, 0).unwrap();
        s.asked("b");
        assert!(s.is_busy() && s.end_idle(now + IDLE, IDLE).is_some() && s.is_busy());
        s.answered("b", now);
        assert!(!s.is_busy());
    }

    #[test]
    fn the_end_of_a_turn_voids_its_open_question_and_keeps_its_consents() {
        let (mut s, now) = (Session::default(), Instant::now());
        allowed(&mut s, "a", "x");
        let (a, b) = (s.ticket("a"), s.ticket("b"));
        assert_eq!(s.end_turn("a"), None);
        assert!(!s.allow("a", "y", a) && s.why_void("b", b).is_none());
        assert!(s.is_allowed("a", "x") && s.has_consents());
        s.enter(&actor("a"), "X", now, 0).unwrap();
        assert_eq!(s.end_turn("a").unwrap().ended, Some(Ended::Done));
    }

    #[test]
    fn a_locked_computer_ends_everything() {
        let (mut s, now) = (Session::default(), Instant::now());
        allowed(&mut s, "a", "x");
        allowed(&mut s, "b", "x");
        s.enter(&actor("a"), "X", now, 0).unwrap();
        let ticket = s.ticket("b");
        assert_eq!(s.end_all(Ended::Locked).unwrap().ended, Some(Ended::Locked));
        assert!(!s.is_allowed("a", "x") && !s.is_allowed("b", "x"));
        assert_eq!(s.why_void("b", ticket), Some(Ended::Locked));
        assert_eq!(s.why_void("b", s.ticket("b")), None);
    }

    #[test]
    fn a_closed_chat_leaves_nothing() {
        let (mut s, now) = (Session::default(), Instant::now());
        allowed(&mut s, "a", "x");
        s.enter(&actor("a"), "X", now, 0).unwrap();
        assert_eq!(s.close("a").unwrap().ended, Some(Ended::Closed));
        assert!(!s.is_allowed("a", "x"));
    }
}
