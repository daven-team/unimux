//! Whether an island is on its display: always, except where a full screen has that display ([`is_full`]), where nobody or an
//! audience looks at it, and where the user switched it off ([`stands`]); and how it comes and goes without a flicker
//! ([`Calm`]). No call of the system and no clock of its own. Every display is decided alone, so what happens on one never
//! moves the island of another.

use super::place::{Place, Seen, covers, is_veil, share};

/// A window over this part of the free area has the display: a full screen behind it is no reason to go.
const LARGE: f64 = 0.6;

/// A reason to go holds so long before it counts.
const OUT_MS: i64 = 150;
/// The same for something that covers the whole display: many a window does so for a blink.
const WHOLE_MS: i64 = 500;
/// The same for a reason to come, and with something new to tell.
const IN_MS: i64 = 1_000;
const NEWS_IN_MS: i64 = 500;

/// A film, a game or a presentation has the display. `windows`: from the highest to the lowest. Only a large one decides, and
/// unimux in full screen is no film.
pub fn is_full(place: &Place, windows: &[Seen]) -> bool {
    let decides = |seen: &&Seen| share(place, seen) >= LARGE && !is_veil(place, seen);
    windows.iter().find(decides).is_some_and(|seen| !seen.is_ours && covers(place, seen))
}

/// Why an island or the dock stands as it does. The log has the words: what happened, and no name of any program.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Hash)]
pub enum Why {
    /// Switched off or hidden by the user, or nobody has anything to show yet.
    #[default]
    Off,
    Locked,
    Presentation,
    Full,
    /// Nothing keeps it away.
    Free,
    NoDisplay,
    Died,
    Woke,
}

impl Why {
    pub fn words(self) -> &'static str {
        match self {
            Why::Off => "switched off, hidden by the user or nothing to show",
            Why::Locked => "the computer is locked",
            Why::Presentation => "a presentation",
            Why::Full => "a full screen",
            Why::Free => "nothing keeps it away",
            Why::NoDisplay => "its display is gone",
            Why::Died => "its page ended",
            Why::Woke => "the computer woke up",
        }
    }
}

/// What is true for all displays, and what this one has.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct State {
    /// It is nowhere, whatever the windows do.
    pub out: Option<Why>,
    /// The user or an agent that uses the computer waits for it: a chat is open in it, or it says who uses a program.
    pub is_urgent: bool,
    /// The user called it with a key, over whatever program is in front: also a full screen is no reason to stay away.
    pub is_called: bool,
}

/// Whether it is there, and why.
pub fn stands(is_full: bool, state: State) -> (bool, Why) {
    match state.out {
        Some(why) => (false, why),
        None if is_full && !state.is_called => (false, Why::Full),
        None => (true, Why::Free),
    }
}

/// An island that comes and goes without a flicker: every change has to be wanted for a moment first.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Calm {
    is: bool,
    /// Why it is so.
    why: Why,
    wants: bool,
    since: i64,
}

impl Calm {
    pub fn is(&self) -> bool {
        self.is
    }

    pub fn why(&self) -> Why {
        self.why
    }

    /// Something wants to change it and has to hold. Only a new look at the windows can tell whether it does. One that nobody
    /// asked for longer than anything holds decides nothing any more.
    pub fn is_deciding(&self, now: i64) -> bool {
        self.wants != self.is && now - self.since <= 2 * IN_MS
    }

    /// It is there from the beginning.
    pub fn out() -> Self {
        Self { is: true, why: Why::Free, wants: true, since: 0 }
    }

    /// One more look; the answer is when the next one is due. `is_news`: there is something new to tell. What the user or the
    /// control of the computer waits for comes at once.
    pub fn step(&mut self, now: i64, (wants, why): (bool, Why), state: State, is_news: bool) -> Option<i64> {
        if wants != self.wants || now < self.since {
            self.since = now;
        }
        self.wants = wants;
        if wants == self.is {
            // It may stay away for another reason than it went for, as with a film that goes on behind the lock.
            self.why = why;
            return None;
        }
        let takes = match self.is {
            false if state.is_urgent => 0,
            // Nobody was there to see it go: it is where it was.
            false if self.why == Why::Locked => 0,
            false if is_news => NEWS_IN_MS,
            false => IN_MS,
            true if why == Why::Off => OUT_MS,
            true => WHOLE_MS,
        };
        if now - self.since < takes {
            return Some(self.since + takes);
        }
        (self.is, self.why) = (wants, why);
        None
    }

    /// It was wanted, and still is on its way: its window may be made meanwhile.
    pub fn comes(&self) -> bool {
        self.wants
    }

    /// Its window is gone, or the display is another one: it comes like the first time.
    pub fn end(&mut self) {
        *self = Self::default();
    }
}

#[cfg(test)]
mod tests {
    use unimux_platform::screen::{Monitor, Rect};

    use super::super::place;
    use super::*;

    const PLAIN: State = State { out: None, is_urgent: false, is_called: false };
    const URGENT: State = State { is_urgent: true, ..PLAIN };
    const HERE: (bool, Why) = (true, Why::Free);

    fn display(x: f64, scale: f64) -> Place {
        let monitor = Monitor {
            name: "A".into(),
            bounds: Rect::new(x, 0.0, 1920.0, 1080.0),
            work_area: Rect::new(x, 0.0, 1920.0, 1032.0),
            scale,
            primary: true,
        };
        place::island(&monitor, (440.0, 576.0))
    }
    fn window([x, y, width, height]: [f64; 4]) -> Seen {
        Seen { rect: Rect::new(x, y, width, height), maximized: false, is_ours: false, is_glass: false }
    }
    fn maximized() -> Seen {
        Seen { maximized: true, ..window([-8.0, -8.0, 1936.0, 1048.0]) }
    }
    fn whole() -> Seen {
        window([0.0, 0.0, 1920.0, 1080.0])
    }

    /// The remark on 1.3.0: it came and went all the time. Only a full screen of another program is a reason to go.
    #[test]
    fn no_window_but_a_full_screen_takes_the_display() {
        let on = |windows: &[Seen]| is_full(&display(0.0, 1.0), windows);
        let ours = |seen: Seen| Seen { is_ours: true, ..seen };
        let small = window([700.0, 0.0, 500.0, 300.0]);
        for stays in [
            vec![],
            vec![maximized()],
            vec![small],
            vec![ours(maximized())],
            vec![ours(whole())],
            vec![ours(small), maximized()],
            vec![maximized(), whole()],
            vec![ours(maximized()), whole()],
            // Maximized on a display without a taskbar.
            vec![Seen { maximized: true, ..whole() }],
        ] {
            assert!(!on(&stays), "{stays:?}");
        }
        assert!(on(&[whole()]));
        assert!(on(&[small, whole()]), "a small window over a film");
        assert!(on(&[ours(small), whole()]), "the same of unimux");
    }

    #[test]
    fn whoever_is_below_a_veil_has_the_display() {
        let place = display(0.0, 1.0);
        let veil = Seen { is_glass: true, ..whole() };
        assert_eq!([maximized(), whole()].map(|below| is_full(&place, &[veil, below])), [false, true]);
        assert!(!is_full(&place, &[veil]));
    }

    #[test]
    fn a_film_has_only_its_own_display_at_every_scale() {
        let (left, right) = (display(0.0, 1.5), display(1920.0, 1.0));
        let film = window([1920.0, 0.0, 1920.0, 1080.0]);
        assert_eq!([is_full(&left, &[film]), is_full(&right, &[film])], [false, true]);
    }

    #[test]
    fn it_stands_everywhere_but_where_nobody_wants_it() {
        for state in [PLAIN, URGENT] {
            assert_eq!([stands(false, state), stands(true, state)], [HERE, (false, Why::Full)]);
            for why in [Why::Off, Why::Locked, Why::Presentation] {
                assert_eq!(stands(false, State { out: Some(why), ..state }), (false, why));
            }
        }
    }

    #[test]
    fn who_was_called_stands_over_a_full_screen_but_not_over_the_lock() {
        let called = State { is_called: true, ..URGENT };
        assert_eq!(stands(true, called), HERE);
        assert_eq!(stands(true, State { out: Some(Why::Locked), ..called }), (false, Why::Locked));
    }

    #[test]
    fn a_reason_has_to_hold_for_a_moment() {
        let mut calm = Calm::default();
        let film = (false, Why::Full);
        assert_eq!(calm.step(0, HERE, PLAIN, false), Some(1_000));
        assert!(calm.comes() && !calm.is());
        // Something in its way for a blink: it begins anew.
        calm.step(900, film, PLAIN, false);
        assert_eq!(calm.step(950, HERE, PLAIN, false), Some(1_950));
        calm.step(1_950, HERE, PLAIN, false);
        assert!(calm.is());
        // A window that covers the display for a blink changes nothing.
        assert_eq!(calm.step(3_000, film, PLAIN, false), Some(3_500));
        assert_eq!(calm.step(3_400, HERE, PLAIN, false), None);
        assert_eq!(calm.step(3_600, film, PLAIN, false), Some(4_100));
        calm.step(4_100, film, PLAIN, false);
        assert!(!calm.is());
        assert_eq!(calm.step(5_000, HERE, PLAIN, true), Some(5_500), "with news it comes sooner");
        assert_eq!(calm.step(5_100, HERE, PLAIN, false), Some(6_000));
    }

    /// Behind the lock nobody saw it go. But a film that goes on there is a reason of its own.
    #[test]
    fn after_the_lock_it_is_back_at_once_unless_something_else_keeps_it_away() {
        let mut calm = Calm::out();
        let (locked, film) = ((false, Why::Locked), (false, Why::Full));
        assert_eq!(calm.step(2_000, locked, PLAIN, false), Some(2_500));
        assert!(calm.is_deciding(2_400) && !calm.is_deciding(60_000));
        calm.step(2_500, locked, PLAIN, false);
        calm.step(9_000, HERE, PLAIN, false);
        assert_eq!((calm.is(), calm.why()), HERE);
        calm.step(10_000, locked, PLAIN, false);
        calm.step(10_500, locked, PLAIN, false);
        calm.step(11_000, film, PLAIN, false);
        assert_eq!(calm.step(20_000, HERE, PLAIN, false), Some(21_000));
        assert!(!calm.is());
    }

    #[test]
    fn a_chat_and_the_control_wait_for_nothing() {
        let mut calm = Calm::default();
        assert_eq!(calm.step(0, HERE, URGENT, false), None);
        assert!(calm.is());
    }
}
