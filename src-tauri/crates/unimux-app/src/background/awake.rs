//! When unimux keeps the computer awake: a pure rule. The clock and the battery are asked by [`super`].

use crate::desk::store::KeepAwake;

const MINUTE: i64 = 60_000;
/// A task or a chat that goes on by itself within this time holds the computer already.
const AHEAD: i64 = 30 * MINUTE;
/// How long it stays held after the last thing that asked for it, so that a chain of turns does not flicker. What was due and
/// did not start holds no longer than that either.
const LINGER: i64 = 2 * MINUTE;
/// How often the battery is asked about while something wants the computer awake.
pub const POWER_CHECK: i64 = MINUTE;

/// What the rule reads. Times are epoch ms.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Need {
    pub mode: KeepAwake,
    /// A turn, a run or a cell works. Whoever only waits, for the user or for a limit, does not.
    pub works: bool,
    /// The next scheduled task or chat that goes on by itself.
    pub due: Option<i64>,
    pub on_mains: bool,
}

/// The first of `dues` that may still hold the computer.
pub fn next(dues: impl Iterator<Item = i64>, now: i64) -> Option<i64> {
    dues.filter(|due| now < due + LINGER).min()
}

#[derive(Debug, Default)]
pub struct Awake {
    /// When something asked for it last.
    wanted: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Step {
    pub holds: bool,
    /// When to look again although nothing changed; `None`: not before something does.
    pub next: Option<i64>,
}

impl Awake {
    pub fn step(&mut self, now: i64, need: &Need) -> Step {
        let wants = match need.mode {
            KeepAwake::Never => false,
            KeepAwake::Always => true,
            KeepAwake::Working => {
                let is_near = need.due.is_some_and(|due| due - AHEAD <= now && now < due + LINGER);
                if need.works || is_near {
                    self.wanted = Some(now);
                }
                // A clock that was set back must not hold the computer for ever.
                self.wanted = self.wanted.filter(|at| (0..LINGER).contains(&(now - at)));
                self.wanted.is_some()
            }
        };
        if need.mode != KeepAwake::Working {
            self.wanted = None;
        }
        let ends = self.wanted.filter(|_| !need.works).map(|at| at + LINGER);
        let begins = need.due.filter(|_| need.mode == KeepAwake::Working).map(|due| due - AHEAD).filter(|at| *at > now);
        let next = wants.then_some(now + POWER_CHECK).into_iter().chain(ends).chain(begins).min();
        Step { holds: wants && need.on_mains, next }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const REST: Need = Need { mode: KeepAwake::Working, works: false, due: None, on_mains: true };
    const WORKS: Need = Need { works: true, ..REST };

    fn at(awake: &mut Awake, minutes: f64, need: Need) -> bool {
        awake.step((minutes * MINUTE as f64) as i64, &need).holds
    }

    #[test]
    fn it_holds_while_somebody_works_and_two_minutes_longer() {
        let mut awake = Awake::default();
        assert!(!at(&mut awake, 0.0, REST));
        assert_eq!(awake.step(0, &REST).next, None, "nothing to look at while nothing happens");
        assert!(at(&mut awake, 10.0, WORKS));
        // The next turn of a chain begins a minute later.
        assert!(at(&mut awake, 11.0, REST) && at(&mut awake, 11.5, WORKS));
        assert!(at(&mut awake, 13.0, REST));
        assert!(!at(&mut awake, 13.5, REST));
    }

    #[test]
    fn it_wakes_up_to_let_go() {
        let mut awake = Awake::default();
        awake.step(0, &WORKS);
        let mut now = 1;
        let mut looks = 0;
        while awake.step(now, &REST).holds {
            now = awake.step(now, &REST).next.unwrap();
            looks += 1;
            assert!(looks < 5);
        }
        assert_eq!(now, LINGER);
        assert_eq!(awake.step(now, &REST).next, None);
    }

    #[test]
    fn a_task_holds_it_from_half_an_hour_before() {
        let mut awake = Awake::default();
        let task = Need { due: Some(180 * MINUTE), ..REST };
        let step = awake.step(100 * MINUTE, &task);
        assert_eq!(step, Step { holds: false, next: Some(150 * MINUTE) });
        assert!(at(&mut awake, 150.0, task) && at(&mut awake, 180.0, task));
        // A time that passed and started nothing.
        assert!(!at(&mut awake, 200.0, task));
        assert!(!at(&mut Awake::default(), 182.0, task));
    }

    /// A chat whose time passed keeps it until the chat goes on.
    #[test]
    fn a_time_that_passed_does_not_hide_the_next_task() {
        let now = 100 * MINUTE;
        let dues = [now - 10 * MINUTE, now + 20 * MINUTE, now + 90 * MINUTE];
        let due = next(dues.into_iter(), now);
        assert_eq!(due, Some(now + 20 * MINUTE));
        assert!(Awake::default().step(now, &Need { due, ..REST }).holds);
        assert_eq!(next([now - MINUTE, now + MINUTE].into_iter(), now), Some(now - MINUTE), "it may be starting just now");
        assert_eq!(next([now - 3 * MINUTE].into_iter(), now), None);
    }

    #[test]
    fn it_never_holds_on_battery_and_notices_the_cable() {
        for mode in [KeepAwake::Working, KeepAwake::Always] {
            let mut awake = Awake::default();
            let battery = Need { mode, on_mains: false, ..WORKS };
            let step = awake.step(0, &battery);
            assert_eq!(step, Step { holds: false, next: Some(POWER_CHECK) });
            assert!(awake.step(POWER_CHECK, &Need { mode, ..WORKS }).holds);
            assert!(!awake.step(2 * POWER_CHECK, &battery).holds);
        }
    }

    #[test]
    fn always_and_never_say_what_they_do() {
        let mut awake = Awake::default();
        assert!(at(&mut awake, 0.0, Need { mode: KeepAwake::Always, ..REST }));
        assert!(!at(&mut awake, 0.0, Need { mode: KeepAwake::Never, ..WORKS }));
        // Back to the default with nobody at work: it lets go at once.
        assert!(at(&mut awake, 1.0, Need { mode: KeepAwake::Always, ..WORKS }));
        assert!(!at(&mut awake, 1.0, REST));
        assert_eq!(awake.step(MINUTE, &Need { mode: KeepAwake::Never, due: Some(100 * MINUTE), ..WORKS }).next, None);
    }

    #[test]
    fn a_clock_set_back_does_not_hold_for_ever() {
        let mut awake = Awake::default();
        assert!(at(&mut awake, 1000.0, WORKS));
        assert!(!at(&mut awake, 10.0, REST));
    }
}
