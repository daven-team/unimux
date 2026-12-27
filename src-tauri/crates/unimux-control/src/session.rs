//! Who may use what, and who does right now. Pure: the clock comes from outside.
//!
//! Consents live here and nowhere else: nothing is written to the disk, so no file can allow anything. One belongs to one
//! chat and one program. It ends with the turn that got it, with a stop, with five idle minutes, with a locked computer and with
//! unimux.

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::model::{Actor, ControlError};

/// Without a step for this long the control ends, and so do the consents of a chat, also when it has no control any more.
pub const IDLE: Duration = Duration::from_secs(5 * 60);
/// So many refused acts in one turn, and every other final one in it is refused without a question.
pub const MAX_REFUSED: usize = 3;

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

/// What a consent is for, each with everything before it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Use {
    Look,
    /// To start it, and then to look: of a program that is only looked at.
    Start,
    /// Everything, also its start.
    All,
}

/// What was true when a call began. A stop, a lock or a closed chat in between makes it void.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ticket {
    all: u64,
    own: u64,
}

/// What the user said no to.
#[derive(Debug, Clone, PartialEq, Eq)]
enum What {
    /// The use of any program.
    Everything,
    /// The program with this key.
    Program(String),
    /// One act: the key of the program, and the name of the element.
    Act(String, String),
}

/// A no or a stop. It is about the work and not about one of the agents that do it: whoever works for one of `who` has it too,
/// so neither a helper nor its maker asks for the same once more.
struct No {
    /// The agent it was said to, and the last of the ones it works for: the one the user talks to.
    who: Vec<String>,
    what: What,
    /// Which one of all that the user said it was ([`Session::nos`]).
    at: u64,
}

#[derive(Default)]
pub struct Session {
    /// Chat and key of the program, and what the user was asked about.
    consents: HashMap<(String, String), Use>,
    /// When each chat with a consent did something last.
    used: HashMap<String, Instant>,
    /// What was refused or stopped: not asked again before the user writes.
    refused: Vec<No>,
    /// Each agent that works for others, itself first, up to the one the user talks to.
    chains: HashMap<String, Vec<String>>,
    /// How often the user stopped or refused something, whomever. What they wrote before one of them takes nothing of it back.
    nos: u64,
    holder: Option<Holder>,
    /// The open questions, the oldest first; of one chat they come one by one. The user may take the time an answer has: it is no
    /// idle time.
    questions: Vec<ControlState>,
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

    /// `actor` works for the others of `chain`, which begins with it and ends with the one the user talks to.
    pub fn stands_on(&mut self, actor: &str, chain: Vec<String>) {
        self.chains.insert(actor.to_string(), chain);
    }

    fn chain(&self, actor: &str) -> Vec<String> {
        self.chains.get(actor).filter(|chain| !chain.is_empty()).cloned().unwrap_or_else(|| vec![actor.to_string()])
    }

    /// What the user said no to for `actor`.
    fn nos_of(&self, actor: &str) -> impl Iterator<Item = &What> {
        let chain = self.chain(actor);
        self.refused.iter().filter(move |no| no.who.iter().any(|who| chain.contains(who))).map(|no| &no.what)
    }

    /// Writes a no down, for `actor` and for the one the user talks to.
    fn say_no(&mut self, actor: &str, what: What) {
        let mut who = self.chain(actor);
        who.drain(1..who.len().saturating_sub(1).max(1));
        self.say_no_to(who, what);
    }

    fn say_no_to(&mut self, who: Vec<String>, what: What) {
        self.nos += 1;
        self.refused.push(No { who, what, at: self.nos });
    }

    pub fn is_stopped(&self, actor: &str) -> bool {
        self.nos_of(actor).any(|what| *what == What::Everything)
    }

    pub fn is_allowed(&self, actor: &str, key: &str) -> bool {
        self.consents.contains_key(&(actor.to_string(), key.to_string()))
    }

    /// Whether the consent is enough: the one that was only about looking starts and presses nothing.
    pub fn is_enough(&self, actor: &str, key: &str, wanted: Use) -> bool {
        self.consents.get(&(actor.to_string(), key.to_string())).is_some_and(|given| *given >= wanted)
    }

    pub fn is_refused(&self, actor: &str, key: &str) -> bool {
        self.nos_of(actor).any(|what| matches!(what, What::Program(refused) if refused == key))
    }

    /// The user allowed the program for this chat; false when something ended the control since the question began.
    /// `asked` is what the question said.
    pub fn allow(&mut self, actor: &str, key: &str, asked: Use, ticket: Ticket, now: Instant) -> bool {
        let is_valid = self.why_void(actor, ticket).is_none();
        if is_valid {
            let given = self.consents.entry((actor.to_string(), key.to_string())).or_insert(asked);
            *given = asked.max(*given);
            self.used.insert(actor.to_string(), now);
        }
        is_valid
    }

    /// The stops and the refusals of the user so far, for [`Self::new_turn`]. One count for all: which of them are for an agent is
    /// known only by the one it works for.
    pub fn nos(&self) -> u64 {
        self.nos
    }

    pub fn refuse(&mut self, actor: &str, key: &str) {
        self.say_no(actor, What::Program(key.to_string()));
    }

    /// The user said no to one act: the same one is refused for the rest of the turn, and after some of them every final one.
    pub fn refuse_act(&mut self, actor: &str, key: &str, element: &str) {
        self.say_no(actor, What::Act(key.to_string(), element.to_string()));
    }

    pub fn is_act_refused(&self, actor: &str, key: &str, element: &str) -> bool {
        let acts =
            || self.nos_of(actor).filter_map(|what| if let What::Act(key, element) = what { Some((key, element)) } else { None });
        acts().any(|act| act == (&key.to_string(), &element.to_string())) || acts().count() >= MAX_REFUSED
    }

    fn touch(&mut self, actor: &str, now: Instant) {
        if let Some(used) = self.used.get_mut(actor) {
            *used = now;
        }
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
        self.touch(&actor.id, now);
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
        self.touch(actor, now);
        let holder = self.holder.as_mut().filter(|holder| holder.actor.id == actor)?;
        holder.steps += 1;
        holder.last = now;
        Some(holder.state(Phase::Acts, None))
    }

    /// A question of `actor` about `program` stands before the user, until [`Self::answered`]. What is shown then.
    pub fn asked(&mut self, actor: &Actor, program: &str, at: i64) -> ControlState {
        let state = self.asking(actor, program, at);
        self.questions.push(state.clone());
        state
    }

    fn is_asking(&self, actor: &str) -> bool {
        self.questions.iter().any(|asked| asked.actor == actor)
    }

    /// The open questions, the oldest first.
    pub fn questions(&self) -> &[ControlState] {
        &self.questions
    }

    /// The question of `actor` is over, answered or not.
    pub fn answered(&mut self, actor: &str, now: Instant) {
        if let Some(at) = self.questions.iter().position(|asked| asked.actor == actor) {
            self.questions.remove(at);
        }
        self.touch(actor, now);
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

    /// The control of `actor` ends; its consents stay for the rest of the turn.
    pub fn finish(&mut self, actor: &str) -> Option<ControlState> {
        self.holder.take_if(|holder| holder.actor.id == actor).map(|holder| holder.state(Phase::Ended, Some(Ended::Done)))
    }

    /// The user stops what `actor` does with programs: it, the one the user talks to and all that work for that one lose their
    /// consents, and they get nothing before the user writes to them.
    pub fn stop(&mut self, actor: &str) -> Option<ControlState> {
        self.say_no(actor, What::Everything);
        self.forget_stopped()
    }

    /// Only the chat of `actor` is stopped, maybe by the agent that made it: that one goes on.
    pub fn stop_chat(&mut self, actor: &str) -> Option<ControlState> {
        self.say_no_to(vec![actor.to_string()], What::Everything);
        self.forget_stopped()
    }

    /// Nothing that a stopped agent has or waits for counts any more. The state of the control that ended with it.
    fn forget_stopped(&mut self) -> Option<ControlState> {
        let mut all: HashSet<String> = self.chains.keys().cloned().chain(self.at_it()).collect();
        all.extend(self.refused.iter().filter(|no| no.what == What::Everything).flat_map(|no| no.who.clone()));
        all.retain(|actor| self.is_stopped(actor));
        all.iter().fold(None, |ended, actor| self.forget(actor, Ended::Stopped).or(ended))
    }

    /// Everybody who has a consent, the control or an open question.
    fn at_it(&self) -> HashSet<String> {
        let holder = self.holder.iter().map(|holder| &holder.actor.id);
        let asking = self.questions.iter().map(|asked| &asked.actor);
        self.consents.keys().map(|(actor, _)| actor).chain(asking).chain(holder).cloned().collect()
    }

    /// The user stops whoever uses a program: who that is may change until the key arrives, so everybody who has a consent, the
    /// control or an open question is stopped, and nothing that runs counts any more. Whether there was anybody.
    pub fn stop_all(&mut self) -> (bool, Option<ControlState>) {
        let all = self.at_it();
        all.iter().for_each(|actor| self.say_no(actor, What::Everything));
        (!all.is_empty(), self.end_all(Ended::Stopped))
    }

    /// The turn of `actor` is over, or nobody is at it any more: its consents and its control go, and what it still waits for is
    /// void, also a question that stands before the user. What was refused or stopped stays so.
    pub fn withdraw(&mut self, actor: &str) -> Option<ControlState> {
        self.forget(actor, Ended::Done)
    }

    /// The chat is closed.
    pub fn close(&mut self, actor: &str) -> Option<ControlState> {
        let state = self.forget(actor, Ended::Closed);
        self.new_turn(actor, self.nos);
        self.chains.remove(actor);
        state
    }

    /// A message of the user began a turn: what was refused or stopped may be asked for again. `written_at`: [`Self::nos`] when
    /// they wrote it: what they said after that stays, also what they said to the ones `actor` works for. To write to a helper
    /// lifts it for this one alone, and to write to the one it works for lifts it for all.
    pub fn new_turn(&mut self, actor: &str, written_at: u64) {
        let chain = self.chain(actor);
        // It has the turn of the user itself now.
        self.chains.remove(actor);
        self.refused.retain_mut(|no| {
            if no.at > written_at {
                // From here on nothing else says that it is for this one too.
                if no.who.iter().any(|who| chain.contains(who)) && !no.who.iter().any(|who| who == actor) {
                    no.who.insert(0, actor.to_string());
                }
                return true;
            }
            let is_whole = no.who.last().is_none_or(|root| root == actor);
            no.who.retain(|who| who != actor);
            !is_whole && !no.who.is_empty()
        });
    }

    /// Everything ends for everybody (a locked computer, the switch in the settings).
    pub fn end_all(&mut self, why: Ended) -> Option<ControlState> {
        self.all_voided = Some((self.all_voided.map_or(1, |(count, _)| count + 1), why));
        self.consents.clear();
        self.used.clear();
        self.questions.clear();
        self.holder.take().map(|holder| holder.state(Phase::Ended, Some(why)))
    }

    /// Takes the consents of every chat that did nothing for `idle`, whether it has the control or not: after `done` nobody
    /// has it, and a yes of the morning is none for the evening. The time a question takes is not idle.
    pub fn drop_idle(&mut self, now: Instant, idle: Duration) {
        let questions = &self.questions;
        let is_used = |actor: &String, last: &Instant| {
            questions.iter().any(|asked| asked.actor == *actor) || now.saturating_duration_since(*last) < idle
        };
        self.used.retain(|actor, last| is_used(actor, last));
        let used = &self.used;
        self.consents.retain(|(actor, _), _| used.contains_key(actor));
    }

    /// Ends a control without a step for `idle`; the consents of its chat go with it.
    pub fn end_idle(&mut self, now: Instant, idle: Duration) -> Option<ControlState> {
        let holder = self.holder.as_ref().filter(|holder| !self.is_asking(&holder.actor.id))?;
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
        self.questions.retain(|asked| asked.actor != actor);
        self.consents.retain(|(who, _), _| who != actor);
        self.used.remove(actor);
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
        assert!(session.allow(actor, key, Use::All, ticket, Instant::now()));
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
        assert!(!s.allow("a", "x", Use::All, ticket, now) && !s.is_allowed("a", "x"));
        s.new_turn("a", s.nos());
        assert!(!s.is_stopped("a") && !s.is_allowed("a", "x"));
    }

    #[test]
    fn a_refusal_holds_for_the_turn() {
        let mut s = Session::default();
        s.refuse("a", "x");
        assert!(s.is_refused("a", "x") && !s.is_refused("a", "y") && !s.is_refused("b", "x"));
        s.new_turn("a", s.nos());
        assert!(!s.is_refused("a", "x"));
    }

    #[test]
    fn what_was_written_before_a_no_does_not_take_it_back() {
        let mut s = Session::default();
        let ways: [fn(&mut Session); 4] = [
            |s| _ = s.stop("a"),
            |s| {
                s.asked(&actor("a"), "X", 0);
                _ = s.stop_all();
            },
            |s| s.refuse("a", "x"),
            |s| s.refuse_act("a", "x", "Usuń"),
        ];
        for (nth, no) in ways.into_iter().enumerate() {
            let written = s.nos();
            no(&mut s);
            let holds = |s: &Session| s.is_stopped("a") || s.is_refused("a", "x") || s.is_act_refused("a", "x", "Usuń");
            s.new_turn("a", written);
            assert!(holds(&s), "{nth}");
            s.new_turn("a", s.nos());
            assert!(!holds(&s), "{nth}");
        }
    }

    #[test]
    fn a_refused_act_is_not_asked_again_in_the_turn() {
        let mut s = Session::default();
        s.refuse_act("a", "x", "Usuń");
        assert!(s.is_act_refused("a", "x", "Usuń") && !s.is_act_refused("a", "x", "Wyślij"));
        assert!(!s.is_act_refused("a", "y", "Usuń") && !s.is_act_refused("b", "x", "Usuń") && !s.is_refused("a", "x"));
        for name in ["Zapłać", "Wyślij"] {
            s.refuse_act("a", "x", name);
        }
        assert!(s.is_act_refused("a", "y", "Kup") && !s.is_act_refused("b", "y", "Kup"));
        s.new_turn("a", s.nos());
        assert!(!s.is_act_refused("a", "x", "Usuń"));
    }

    /// "m" is the one the user talks to, "h" and "g" work for it, "d" for "h", and "o" for nobody.
    fn family() -> Session {
        let mut s = Session::default();
        for chain in [&["m"][..], &["h", "m"], &["g", "m"], &["d", "h", "m"], &["o"]] {
            s.stands_on(chain[0], chain.iter().map(|who| who.to_string()).collect());
        }
        s
    }

    #[test]
    fn a_no_is_for_all_who_work_for_the_one_the_user_talks_to() {
        type Way = (fn(&mut Session, &str), fn(&Session, &str) -> bool);
        let ways: [Way; 3] = [
            (|s, who| s.refuse(who, "x"), |s, who| s.is_refused(who, "x")),
            (|s, who| s.refuse_act(who, "x", "Usuń"), |s, who| s.is_act_refused(who, "x", "Usuń")),
            (|s, who| _ = s.stop(who), |s, who| s.is_stopped(who)),
        ];
        for (nth, (no, holds)) in ways.into_iter().enumerate() {
            for said_to in ["m", "h", "d"] {
                let mut s = family();
                no(&mut s, said_to);
                let refused = |s: &Session| ["m", "h", "g", "d", "o"].map(|who| holds(s, who));
                assert_eq!(refused(&s), [true, true, true, true, false], "{nth} {said_to}");
                // Written to a helper, it is taken back for that one alone.
                s.new_turn("g", s.nos());
                assert_eq!(refused(&s), [true, true, false, true, false], "{nth} {said_to}");
                s.new_turn("m", s.nos());
                assert_eq!(refused(&s), [false; 5], "{nth} {said_to}");
            }
        }
        // Three acts refused to two helpers are three.
        let mut s = family();
        for (who, name) in [("h", "Usuń"), ("g", "Wyślij"), ("d", "Kup")] {
            assert!(!s.is_act_refused("m", "x", "Zapłać"));
            s.refuse_act(who, "x", name);
        }
        assert!(["m", "h", "g", "d"].iter().all(|who| s.is_act_refused(who, "y", "Zapłać")) && !s.is_act_refused("o", "y", "x"));
    }

    /// What waited for a helper while the user stopped the others lifts nothing, whether the helper did something before or not.
    #[test]
    fn a_no_to_the_family_is_later_than_what_the_user_wrote_to_one_of_it() {
        for said_to in ["m", "h", "d"] {
            let mut s = family();
            let written = s.nos();
            s.stop(said_to);
            s.new_turn("g", written);
            assert_eq!(["m", "h", "g", "d", "o"].map(|who| s.is_stopped(who)), [true, true, true, true, false], "{said_to}");
            // A no before it is lifted, the one after it is not.
            let mut s = family();
            s.refuse("m", "x");
            let written = s.nos();
            s.refuse("m", "y");
            s.new_turn("g", written);
            assert_eq!((s.is_refused("g", "x"), s.is_refused("g", "y")), (false, true), "{said_to}");
            s.new_turn("m", s.nos());
            assert!(!s.is_refused("g", "y") && !s.is_refused("m", "y"));
        }
    }

    #[test]
    fn a_stop_of_a_helper_takes_the_consent_of_its_maker_and_the_stop_of_its_chat_does_not() {
        let now = Instant::now();
        for is_chat in [false, true] {
            let mut s = family();
            ["m", "h", "d", "o"].iter().for_each(|who| allowed(&mut s, who, "x"));
            s.enter(&actor("m"), "X", now, 0).unwrap();
            let ticket = s.ticket("m");
            let ended = if is_chat { s.stop_chat("h") } else { s.stop("h") };
            assert_eq!(ended.map(|state| state.actor), (!is_chat).then(|| "m".to_string()));
            assert_eq!(["m", "h", "d", "o"].map(|who| s.is_allowed(who, "x")), [is_chat, false, false, true]);
            assert_eq!((s.is_stopped("m"), s.why_void("m", ticket).is_none()), (!is_chat, is_chat));
        }
    }

    #[test]
    fn a_consent_to_look_is_none_to_use() {
        let (mut s, now) = (Session::default(), Instant::now());
        let ticket = s.ticket("a");
        assert!(s.allow("a", "x", Use::Look, ticket, now));
        assert!(s.is_enough("a", "x", Use::Look) && !s.is_enough("a", "x", Use::Start) && !s.is_enough("a", "x", Use::All));
        assert!(s.allow("a", "x", Use::Start, ticket, now));
        assert!(s.is_enough("a", "x", Use::Look) && s.is_enough("a", "x", Use::Start) && !s.is_enough("a", "x", Use::All));
        assert!(s.allow("a", "x", Use::All, ticket, now) && s.is_enough("a", "x", Use::All));
        // A later question that is only about looking takes nothing away.
        assert!(s.allow("a", "x", Use::Look, ticket, now) && s.is_enough("a", "x", Use::All));
    }

    #[test]
    fn a_stop_is_for_everybody_who_may_use_something() {
        let (mut s, now) = (Session::default(), Instant::now());
        allowed(&mut s, "a", "x");
        allowed(&mut s, "b", "x");
        s.enter(&actor("a"), "X", now, 0).unwrap();
        s.asked(&actor("c"), "X", 0);
        let tickets = ["a", "b", "c", "d"].map(|who| (who, s.ticket(who)));
        assert_eq!(s.stop_all().1.unwrap().ended, Some(Ended::Stopped));
        assert!(!s.stop_all().0, "nobody is left");
        for (who, ticket) in tickets {
            assert_eq!(s.why_void(who, ticket), Some(Ended::Stopped), "{who}");
            assert_eq!((s.is_allowed(who, "x"), s.is_stopped(who)), (false, who != "d"), "{who}");
        }
        assert!(s.state().is_none());
    }

    #[test]
    fn a_withdrawn_consent_lifts_no_stop() {
        let (mut s, now) = (Session::default(), Instant::now());
        s.stop("a");
        s.refuse("b", "y");
        allowed(&mut s, "b", "x");
        s.enter(&actor("b"), "X", now, 0).unwrap();
        let ticket = s.ticket("b");
        assert_eq!(s.withdraw("a"), None);
        assert_eq!(s.withdraw("b").unwrap().ended, Some(Ended::Done));
        assert!(s.is_stopped("a") && s.is_refused("b", "y") && !s.is_allowed("b", "x") && s.why_void("b", ticket).is_some());
    }

    #[test]
    fn an_idle_chat_loses_its_consents_also_without_the_control() {
        let (mut s, now) = (Session::default(), Instant::now());
        for who in ["a", "b", "c"] {
            let ticket = s.ticket(who);
            assert!(s.allow(who, "x", Use::All, ticket, now));
        }
        s.enter(&actor("a"), "X", now, 0).unwrap();
        s.finish("a");
        s.asked(&actor("b"), "X", 0);
        let half = now + IDLE / 2;
        s.enter(&actor("c"), "X", half, 0).unwrap();
        s.drop_idle(now + IDLE, IDLE);
        assert!(!s.is_allowed("a", "x"), "nobody has the control, and five minutes went by");
        assert!(s.is_allowed("b", "x") && s.is_allowed("c", "x"), "one waits for an answer, one was at it");
        s.answered("b", now + IDLE);
        s.drop_idle(now + IDLE + IDLE / 2, IDLE);
        assert!(s.is_allowed("b", "x") && !s.is_allowed("c", "x"));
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
        s.asked(&actor("a"), "X", 0);
        let answered = now + IDLE * 5;
        assert_eq!(s.end_idle(answered, IDLE), None);
        s.answered("a", answered);
        assert_eq!(s.end_idle(answered + IDLE / 2, IDLE), None);
        assert_eq!(s.end_idle(answered + IDLE, IDLE).unwrap().ended, Some(Ended::Idle));
        // The question of somebody else holds nobody.
        s.enter(&actor("a"), "X", now, 0).unwrap();
        s.asked(&actor("b"), "X", 0);
        assert!(s.is_busy() && s.end_idle(now + IDLE, IDLE).is_some() && s.is_busy());
        s.answered("b", now);
        assert!(!s.is_busy());
    }

    #[test]
    fn the_end_of_a_turn_voids_its_open_question_and_takes_its_consents() {
        let (mut s, now) = (Session::default(), Instant::now());
        allowed(&mut s, "a", "x");
        let (a, b) = (s.ticket("a"), s.ticket("b"));
        assert_eq!(s.withdraw("a"), None);
        assert!(!s.allow("a", "y", Use::All, a, now) && s.why_void("b", b).is_none());
        assert!(!s.is_allowed("a", "x") && !s.has_consents());
        s.enter(&actor("a"), "X", now, 0).unwrap();
        assert_eq!(s.withdraw("a").unwrap().ended, Some(Ended::Done));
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
