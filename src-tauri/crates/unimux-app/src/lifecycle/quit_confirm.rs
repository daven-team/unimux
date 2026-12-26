//! Quitting while agents work (port of src/main/quitConfirm.ts): the window close or the quit is held while the renderer asks
//! the user (it knows the cells and their labels). The renderer tells beforehand whether there is anything to ask about (the
//! guard, `app:quitGuard`), so a quit with no working agent never waits for it. The question can never trap the user:
//! - a renderer that does not acknowledge within [`QUIT_ACK_MS`] does not keep the app open (every further Close asks again
//!   and re-arms it);
//! - an acknowledged question has an upper bound ([`QUIT_ANSWER_MS`]), after which the app quits as requested. The question
//!   that may keep unimux in the background ([`Question::Background`]) hides the window then: nothing is cut off;
//! - whatever is exempt (the OS session ending, an update hand-over, the app already winding down) is never held, and a session
//!   end that arrives while the question is open releases the quit at once ([`QuitConfirm::release`]).
//!
//! The TS version calls its dependencies (ask, quit, timers) directly. Here every call returns the [`Effect`]s to run, so the
//! caller runs them after it let go of the lock (a quit comes back here through the before-quit path). A timer is identified by
//! a number: clearing one only forgets the number, and a timer that fires with a number that is no longer current does nothing.

use super::closing::Question;

/// The answer of the renderer to `app:confirm-quit` (`isQuitAnswer`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QuitAnswer {
    Asking,
    Quit,
    /// Only to [`Question::Background`].
    Background,
    Cancel,
}

impl QuitAnswer {
    pub fn parse(value: &serde_json::Value) -> Option<Self> {
        match value.as_str()? {
            "asking" => Some(Self::Asking),
            "quit" => Some(Self::Quit),
            "background" => Some(Self::Background),
            "cancel" => Some(Self::Cancel),
            _ => None,
        }
    }
}

pub const QUIT_ACK_MS: u64 = 3000;
/// The longest an open, acknowledged quit question holds the quit; then the app quits as the user asked.
pub const QUIT_ANSWER_MS: u64 = 120_000;
/// How long after the OS announced a session end (shutdown, log-off) quits are never held; a cancelled shutdown re-enables the
/// question.
pub const SESSION_END_WINDOW_MS: u64 = 60_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Timer {
    /// The renderer must acknowledge the question ('asking') before this fires.
    Ack,
    /// The upper bound of an acknowledged question.
    Answer,
}

/// What the caller does after a call, in this order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Effect {
    /// Show the window and send `app:confirm-quit` to the renderer.
    Ask(Question),
    /// The answer of the user becomes the setting `background`.
    Remember(bool),
    /// The window goes to the background; the page may still show the question.
    Hide,
    /// Quit for real (the before-quit path; `hold` answers false from now on).
    Quit,
    /// Start a timer; when it fires, call [`QuitConfirm::fire`] with the same kind and id.
    Arm { timer: Timer, id: u64, ms: u64 },
}

#[derive(Debug)]
pub struct QuitConfirm {
    ack_ms: u64,
    answer_ms: u64,
    guard: bool,
    confirmed: bool,
    pending: Option<Question>,
    ack: Option<u64>,
    answer: Option<u64>,
    next_id: u64,
}

impl Default for QuitConfirm {
    fn default() -> Self {
        Self::new(QUIT_ACK_MS, QUIT_ANSWER_MS)
    }
}

impl QuitConfirm {
    pub fn new(ack_ms: u64, answer_ms: u64) -> Self {
        Self { ack_ms, answer_ms, guard: false, confirmed: false, pending: None, ack: None, answer: None, next_id: 0 }
    }

    fn arm(&mut self, timer: Timer, ms: u64, out: &mut Vec<Effect>) -> u64 {
        self.next_id += 1;
        out.push(Effect::Arm { timer, id: self.next_id, ms });
        self.next_id
    }

    fn stop_all(&mut self) {
        self.ack = None;
        self.answer = None;
    }

    fn go(&mut self, out: &mut Vec<Effect>) {
        self.pending = None;
        self.stop_all();
        self.confirmed = true;
        out.push(Effect::Quit);
    }

    fn stay(&mut self, out: &mut Vec<Effect>) {
        self.pending = None;
        self.stop_all();
        out.push(Effect::Hide);
    }

    /// Holds the close or the quit while the user is asked ([`super::closing::decide`] says when). Asked again on a repeated
    /// close; another question takes the place of an open one, with a time of its own.
    pub fn ask(&mut self, question: Question) -> Vec<Effect> {
        let mut out = vec![Effect::Ask(question)];
        if self.pending.replace(question) != Some(question) {
            self.answer = None;
        }
        self.ack = Some(self.arm(Timer::Ack, self.ack_ms, &mut out));
        out
    }

    /// The end or the background was decided another way: an open question is over, whatever its page still shows.
    pub fn drop_question(&mut self) {
        self.pending = None;
        self.stop_all();
    }

    pub fn set_guard(&mut self, value: bool) {
        self.guard = value;
    }

    pub fn guard(&self) -> bool {
        self.guard
    }

    /// The user said yes to the end already: nothing asks any more.
    pub fn is_confirmed(&self) -> bool {
        self.confirmed
    }

    pub fn answer(&mut self, answer: QuitAnswer) -> Vec<Effect> {
        let mut out = Vec::new();
        let Some(question) = self.pending else { return out };
        match answer {
            QuitAnswer::Asking => {
                self.ack = None;
                // The bound is set by the first acknowledgement and never extended.
                if self.answer.is_none() {
                    let id = self.arm(Timer::Answer, self.answer_ms, &mut out);
                    self.answer = Some(id);
                }
            }
            QuitAnswer::Quit | QuitAnswer::Background => {
                let stays = answer == QuitAnswer::Background;
                match question {
                    Question::Quit if stays => return out,
                    Question::Background { remember: true } => out.push(Effect::Remember(stays)),
                    _ => {}
                }
                if stays { self.stay(&mut out) } else { self.go(&mut out) }
            }
            QuitAnswer::Cancel => self.drop_question(),
        }
        out
    }

    /// A timer fired. Stale timers (cleared, or replaced by a newer one) do nothing.
    pub fn fire(&mut self, timer: Timer, id: u64) -> Vec<Effect> {
        let mut out = Vec::new();
        let slot = match timer {
            Timer::Ack => &mut self.ack,
            Timer::Answer => &mut self.answer,
        };
        if *slot != Some(id) {
            return out;
        }
        *slot = None;
        match (timer, self.pending) {
            // Nobody was there: the work goes on, and the next close asks again. A page that does not even say that it asks
            // could never be closed.
            (Timer::Answer, Some(Question::Background { .. })) => self.stay(&mut out),
            (_, Some(_)) => self.go(&mut out),
            (_, None) => {}
        }
        out
    }

    /// A quit already decided elsewhere (the user chose to quit in a crash dialog): never asked again.
    pub fn confirm(&mut self) {
        self.confirmed = true;
    }

    /// The OS session ends while the question may be open: a held quit goes on now; later ones are exempt by the caller.
    pub fn release(&mut self) -> Vec<Effect> {
        let mut out = Vec::new();
        if self.pending.is_some() {
            self.go(&mut out);
        }
        out
    }

    /// The renderer reloaded or died: its guard and an open question are gone with it.
    pub fn renderer_gone(&mut self) {
        self.guard = false;
        self.drop_question();
    }

    /// The question that is open (a close or a quit is held).
    pub fn pending(&self) -> Option<Question> {
        self.pending
    }

    /// Timers that are still current (a cleared one is not counted even if it has not fired yet).
    #[cfg(test)]
    pub fn armed_timers(&self) -> usize {
        usize::from(self.ack.is_some()) + usize::from(self.answer.is_some())
    }
}

/// True for about a minute after the OS announced a session end (`sessionEndingNow`).
pub fn session_ending_now(ending_at: Option<u64>, now: u64, window_ms: u64) -> bool {
    ending_at.is_some_and(|at| now >= at && now - at < window_ms)
}

#[cfg(test)]
mod tests {
    //! Cases of test/agent-work.test.ts "quit confirmation" (PORTING rows), with a fake clock that runs the effects.
    use super::super::closing::{Alive, Facts, Source, Verdict, decide};
    use super::*;

    /// The fake clock of the TS tests: armed timers fire when the time passes them; effects are counted.
    struct Setup {
        confirm: QuitConfirm,
        now: u64,
        timers: Vec<(u64, Timer, u64)>,
        asks: usize,
        quits: usize,
        hides: usize,
        remembered: Vec<bool>,
        exempt: bool,
        works: bool,
    }

    impl Setup {
        fn new(exempt: bool) -> Self {
            Self {
                confirm: QuitConfirm::new(3000, 120_000),
                now: 0,
                timers: vec![],
                asks: 0,
                quits: 0,
                hides: 0,
                remembered: vec![],
                exempt,
                works: false,
            }
        }
        fn run(&mut self, effects: Vec<Effect>) {
            for e in effects {
                match e {
                    Effect::Ask(_) => self.asks += 1,
                    Effect::Quit => self.quits += 1,
                    Effect::Hide => self.hides += 1,
                    Effect::Remember(stays) => self.remembered.push(stays),
                    Effect::Arm { timer, id, ms } => self.timers.push((self.now + ms, timer, id)),
                }
            }
        }
        /// A quit; the answer says whether it is held.
        fn hold(&mut self) -> bool {
            let verdict = decide(&Facts {
                source: Source::Quit,
                is_ending: self.exempt || self.confirm.is_confirmed(),
                is_page_dead: false,
                background: None,
                alive: Alive { works: self.works, ..Alive::default() },
                asks_when_working: true,
                guard: self.confirm.guard(),
                open: self.confirm.pending(),
            });
            let Verdict::Ask(question) = verdict else { return false };
            self.ask(question);
            true
        }
        fn ask(&mut self, question: Question) {
            let effects = self.confirm.ask(question);
            self.run(effects);
        }
        fn answer(&mut self, a: QuitAnswer) {
            let effects = self.confirm.answer(a);
            self.run(effects);
        }
        fn advance(&mut self, ms: u64) {
            let end = self.now + ms;
            loop {
                self.timers.sort_by_key(|t| t.0);
                let Some(pos) = self.timers.iter().position(|t| t.0 <= end) else { break };
                let (at, timer, id) = self.timers.remove(pos);
                self.now = at;
                let effects = self.confirm.fire(timer, id);
                self.run(effects);
            }
            self.now = end;
        }
    }

    #[test]
    fn does_not_hold_a_quit_when_no_agent_works() {
        let mut s = Setup::new(false);
        assert!(!s.hold());
        assert_eq!(s.asks, 0);
    }

    /// 1.3.0: the threads of Agent mode and the runs, which the guard of the renderer does not know.
    #[test]
    fn holds_a_quit_while_only_agents_outside_the_cells_work() {
        let mut s = Setup::new(false);
        s.works = true;
        assert!(s.hold());
        assert_eq!(s.asks, 1);
        s.answer(QuitAnswer::Asking);
        s.answer(QuitAnswer::Quit);
        assert_eq!(s.quits, 1);
        assert!(!s.hold(), "asked once");
        let mut exempt = Setup::new(true);
        exempt.works = true;
        assert!(!exempt.hold());
    }

    #[test]
    fn quits_or_stays_as_the_user_chose() {
        let mut s = Setup::new(false);
        s.confirm.set_guard(true);
        assert!(s.hold());
        assert_eq!(s.asks, 1);
        s.answer(QuitAnswer::Asking);
        s.advance(60_000);
        assert_eq!(s.quits, 0);
        s.answer(QuitAnswer::Cancel);
        s.advance(200_000);
        assert_eq!(s.quits, 0);
        assert!(s.hold());
        s.answer(QuitAnswer::Asking);
        s.answer(QuitAnswer::Quit);
        assert_eq!(s.quits, 1);
        assert!(!s.hold());
        assert_eq!(s.confirm.armed_timers(), 0);
    }

    #[test]
    fn a_second_close_while_asking_asks_again_and_quits_when_the_renderer_stays_silent() {
        let mut s = Setup::new(false);
        s.confirm.set_guard(true);
        s.hold();
        s.answer(QuitAnswer::Asking);
        s.advance(10_000);
        // The dialog got lost: the renderer no longer acknowledges the repeated question.
        assert!(s.hold());
        assert_eq!(s.asks, 2);
        s.advance(2999);
        assert_eq!(s.quits, 0);
        s.advance(1);
        assert_eq!(s.quits, 1);
    }

    #[test]
    fn a_repeated_close_that_is_acknowledged_keeps_waiting_for_the_answer() {
        let mut s = Setup::new(false);
        s.confirm.set_guard(true);
        s.hold();
        s.answer(QuitAnswer::Asking);
        s.hold();
        s.answer(QuitAnswer::Asking);
        s.advance(5000);
        assert_eq!(s.quits, 0);
        s.answer(QuitAnswer::Cancel);
        assert_eq!(s.quits, 0);
    }

    #[test]
    fn an_acknowledged_question_holds_the_quit_at_most_two_minutes() {
        let mut s = Setup::new(false);
        s.confirm.set_guard(true);
        s.hold();
        s.answer(QuitAnswer::Asking);
        s.advance(60_000);
        s.hold();
        s.answer(QuitAnswer::Asking);
        // The bound is not extended by the repeated question.
        s.advance(59_999);
        assert_eq!(s.quits, 0);
        s.advance(1);
        assert_eq!(s.quits, 1);
    }

    const STAY: Question = Question::Background { remember: true };
    const STAY_ONCE: Question = Question::Background { remember: false };

    #[test]
    fn the_answer_to_the_first_close_becomes_the_setting() {
        for (answer, stays) in [(QuitAnswer::Background, true), (QuitAnswer::Quit, false)] {
            let mut s = Setup::new(false);
            s.ask(STAY);
            s.answer(QuitAnswer::Asking);
            s.answer(answer);
            assert_eq!((s.hides, s.quits), (usize::from(stays), usize::from(!stays)));
            assert_eq!(s.remembered, [stays]);
            assert_eq!((s.confirm.pending(), s.confirm.armed_timers()), (None, 0));
            s.advance(200_000);
            assert_eq!(s.hides + s.quits, 1);
        }
    }

    #[test]
    fn a_close_with_the_background_off_is_answered_for_this_once() {
        for answer in [QuitAnswer::Background, QuitAnswer::Quit] {
            let mut s = Setup::new(false);
            s.ask(STAY_ONCE);
            s.answer(answer);
            assert_eq!((s.hides + s.quits, s.remembered.len()), (1, 0));
        }
    }

    #[test]
    fn an_answer_that_never_comes_hides_the_window_and_is_no_setting() {
        let mut s = Setup::new(false);
        s.ask(STAY);
        s.answer(QuitAnswer::Asking);
        s.advance(119_999);
        assert_eq!((s.hides, s.quits), (0, 0));
        s.advance(1);
        assert_eq!((s.hides, s.quits, s.remembered.len()), (1, 0, 0));
        // The page still has its dialog: what is clicked there now comes too late.
        s.answer(QuitAnswer::Quit);
        assert_eq!(s.quits, 0);
        s.ask(STAY);
        s.answer(QuitAnswer::Asking);
        s.answer(QuitAnswer::Cancel);
        s.advance(200_000);
        assert_eq!((s.hides, s.quits, s.remembered.len()), (1, 0, 0), "the window stays open");
    }

    #[test]
    fn a_stuck_page_can_be_closed_after_three_seconds() {
        let mut s = Setup::new(false);
        s.ask(STAY);
        s.advance(2999);
        assert_eq!(s.quits, 0);
        s.advance(1);
        assert_eq!((s.hides, s.quits, s.remembered.len()), (0, 1, 0));
    }

    #[test]
    fn a_quit_takes_the_place_of_the_question_about_the_background() {
        let mut s = Setup::new(false);
        s.ask(STAY);
        s.answer(QuitAnswer::Asking);
        s.advance(100_000);
        s.ask(Question::Quit);
        s.answer(QuitAnswer::Asking);
        // An answer of the old dialog does not fit the new question.
        s.answer(QuitAnswer::Background);
        assert_eq!(s.confirm.pending(), Some(Question::Quit));
        s.advance(119_999);
        assert_eq!((s.hides, s.quits), (0, 0), "it has its own two minutes");
        s.advance(1);
        assert_eq!((s.hides, s.quits), (0, 1));
    }

    #[test]
    fn a_session_end_releases_a_held_quit_at_once() {
        let mut s = Setup::new(false);
        s.confirm.set_guard(true);
        s.hold();
        s.answer(QuitAnswer::Asking);
        let effects = s.confirm.release();
        s.run(effects);
        assert_eq!(s.quits, 1);
        let mut idle = Setup::new(false);
        let effects = idle.confirm.release();
        idle.run(effects);
        assert_eq!(idle.quits, 0);
    }

    #[test]
    fn treats_a_session_end_as_exempt_for_about_a_minute_only() {
        let w = SESSION_END_WINDOW_MS;
        assert!(!session_ending_now(None, 1000, w));
        assert!(session_ending_now(Some(1000), 1000, w));
        assert!(session_ending_now(Some(1000), 60_999, w));
        assert!(!session_ending_now(Some(1000), 61_000, w));
        // A clock that went back never counts as "now".
        assert!(!session_ending_now(Some(1000), 999, w));
    }

    #[test]
    fn never_holds_a_session_end_or_update_and_does_not_wait_for_a_silent_renderer() {
        let mut exempt = Setup::new(true);
        exempt.confirm.set_guard(true);
        assert!(!exempt.hold());
        let mut silent = Setup::new(false);
        silent.confirm.set_guard(true);
        assert!(silent.hold());
        silent.advance(3000);
        assert_eq!(silent.quits, 1);
        let mut reloaded = Setup::new(false);
        reloaded.confirm.set_guard(true);
        reloaded.confirm.renderer_gone();
        assert!(!reloaded.hold());
    }

    #[test]
    fn a_confirmed_quit_is_never_asked_again_and_answers_need_a_question() {
        let mut s = Setup::new(false);
        s.confirm.set_guard(true);
        // No question open: answers change nothing.
        s.answer(QuitAnswer::Quit);
        assert_eq!(s.quits, 0);
        s.confirm.confirm();
        assert!(!s.hold());
        assert_eq!(s.asks, 0);
        assert_eq!(QuitAnswer::parse(&serde_json::json!("asking")), Some(QuitAnswer::Asking));
        assert_eq!(QuitAnswer::parse(&serde_json::json!("background")), Some(QuitAnswer::Background));
        assert_eq!(QuitAnswer::parse(&serde_json::json!("later")), None);
        assert_eq!(QuitAnswer::parse(&serde_json::json!(true)), None);
    }
}
