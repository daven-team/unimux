//! Whether an island is on its display: who has the top of that display ([`top`]), what that means for the island there
//! ([`rest`]), and how it comes and goes without a flicker ([`Calm`]). No call of the system and no clock of its own. Every
//! display is decided alone, so what happens on one never moves the island of another.

use super::place::{Place, Seen, covers, share, touches};

/// The widest pill, in the window of the island: `x, y, width, height` in DIP.
pub const WIDEST: [f64; 4] = [40.0, 8.0, 360.0, 32.0];
/// A window of another program over this part of the free area has the display.
const LARGE: f64 = 0.6;

/// A reason to go or to change holds so long before it counts.
const OUT_MS: i64 = 150;
/// The same for a reason to come, and with something new to tell.
const IN_MS: i64 = 1_000;
const NEWS_IN_MS: i64 = 500;

/// Who has the top of a display.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Top {
    /// Nobody, or small windows only.
    Free,
    Program,
    /// unimux itself, which shows more than an island could.
    Ours,
    /// A film, a game or a presentation.
    Full,
}

/// `place`: the island of this display; `windows`: from the highest to the lowest. A window of ours counts as soon as it
/// touches the place of the widest pill, which would lie on its title bar and tabs; one of others only when it is large.
pub fn top(place: &Place, windows: &[Seen]) -> Top {
    let decides = |seen: &&Seen| match seen.is_ours {
        true => touches(place, WIDEST, seen),
        false => share(place, seen) >= LARGE,
    };
    match windows.iter().find(decides) {
        None => Top::Free,
        Some(seen) if seen.is_ours => Top::Ours,
        Some(seen) if covers(place, seen) => Top::Full,
        Some(_) => Top::Program,
    }
}

/// How the island of a display stands there.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Rest {
    #[default]
    Away,
    /// A line at the edge: it sleeps behind a window.
    Handle,
    Pill,
}

/// What is true for all displays, and what this one has.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct State {
    /// Switched off, hidden by the user, locked, a presentation, or nothing to show at all.
    pub is_out: bool,
    /// An agent works, or there is something to tell.
    pub is_awake: bool,
    /// The pointer is on the island of this display.
    pub is_touched: bool,
    /// A chat is open in it.
    pub has_chat: bool,
    /// It says that an agent uses the computer.
    pub is_control: bool,
}

/// `is_covered`: a window lies on the place of the small pill.
pub fn rest(top: Top, is_covered: bool, state: State) -> Rest {
    match top {
        _ if state.is_out => Rest::Away,
        Top::Full => Rest::Away,
        _ if state.has_chat => Rest::Pill,
        _ if state.is_control => Rest::Pill,
        Top::Ours => Rest::Away,
        _ if state.is_awake || state.is_touched => Rest::Pill,
        Top::Program => Rest::Handle,
        Top::Free if is_covered => Rest::Handle,
        Top::Free => Rest::Pill,
    }
}

/// An island that comes and goes without a flicker: every change has to be wanted for a moment first, and asleep it becomes a
/// line at most once, whatever the windows do.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Calm {
    is: Rest,
    wants: Rest,
    since: i64,
}

impl Calm {
    pub fn is(&self) -> Rest {
        self.is
    }

    /// It is there from the beginning.
    pub fn out() -> Self {
        Self { is: Rest::Pill, wants: Rest::Pill, since: 0 }
    }

    /// One more look; the answer is when the next one is due. `is_news`: there is something new to tell. What the user or the
    /// control of the computer waits for comes at once.
    pub fn step(&mut self, now: i64, wants: Rest, state: State, is_news: bool) -> Option<i64> {
        let is_woken = state.is_awake || state.is_touched || state.has_chat || state.is_control;
        let wants = if self.is == Rest::Handle && wants == Rest::Pill && !is_woken { Rest::Handle } else { wants };
        // What it comes as may change on its way: it is on its way all the same.
        let is_same =
            if self.is == Rest::Away { (wants == Rest::Away) == (self.wants == Rest::Away) } else { wants == self.wants };
        if !is_same || now < self.since {
            self.since = now;
        }
        self.wants = wants;
        if wants == self.is {
            return None;
        }
        let takes = match self.is {
            _ if wants != Rest::Away && (state.has_chat || state.is_control) => 0,
            Rest::Away if is_news => NEWS_IN_MS,
            Rest::Away => IN_MS,
            _ => OUT_MS,
        };
        if now - self.since < takes {
            return Some(self.since + takes);
        }
        self.is = wants;
        None
    }

    /// It was wanted, and still is on its way: its window may be made meanwhile.
    pub fn comes(&self) -> bool {
        self.wants != Rest::Away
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

    const AWAKE: State = State { is_out: false, is_awake: true, is_touched: false, has_chat: false, is_control: false };
    const ASLEEP: State = State { is_awake: false, ..AWAKE };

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
        Seen { rect: Rect::new(x, y, width, height), maximized: false, is_ours: false }
    }
    fn ours(rect: [f64; 4]) -> Seen {
        Seen { is_ours: true, ..window(rect) }
    }
    fn maximized() -> Seen {
        Seen { maximized: true, ..window([-8.0, -8.0, 1936.0, 1048.0]) }
    }
    fn whole() -> Seen {
        window([0.0, 0.0, 1920.0, 1080.0])
    }

    #[test]
    fn the_highest_window_that_counts_has_the_display() {
        let on = |windows: &[Seen]| top(&display(0.0, 1.0), windows);
        assert_eq!(on(&[]), Top::Free);
        assert_eq!(on(&[maximized()]), Top::Program);
        assert_eq!(on(&[whole()]), Top::Full);
        assert_eq!(on(&[Seen { is_ours: true, ..maximized() }]), Top::Ours);
        assert_eq!(on(&[Seen { is_ours: true, ..whole() }]), Top::Ours, "unimux in full screen is no film");
        let small = window([700.0, 0.0, 500.0, 300.0]);
        assert_eq!(on(&[small]), Top::Free, "a small window of another program does not count");
        assert_eq!(on(&[small, whole()]), Top::Full, "a small window over a film");
        assert_eq!(on(&[maximized(), whole()]), Top::Program, "the film lies behind");
        assert_eq!(on(&[maximized(), Seen { is_ours: true, ..maximized() }]), Top::Program, "unimux lies behind");
        assert_eq!(on(&[Seen { maximized: true, ..whole() }]), Top::Program, "maximized on a display without a taskbar");
    }

    #[test]
    fn ours_counts_by_touch_and_others_by_their_part_of_the_display() {
        let on = |windows: &[Seen]| top(&display(0.0, 1.0), windows);
        // The widest pill has 780 to 1140 of the width and 8 to 40 of the height.
        assert_eq!(on(&[ours([1139.0, 0.0, 400.0, 300.0])]), Top::Ours);
        assert_eq!(on(&[ours([1140.0, 0.0, 400.0, 300.0])]), Top::Free);
        assert_eq!(on(&[ours([700.0, 40.0, 500.0, 900.0])]), Top::Free, "it lies below");
        assert_eq!(on(&[ours([700.0, 39.0, 500.0, 300.0])]), Top::Ours, "neither maximized nor large");
        // 60 % of 1920 is 1152.
        assert_eq!(on(&[window([0.0, 0.0, 1151.0, 1032.0])]), Top::Free);
        assert_eq!(on(&[window([0.0, 0.0, 1152.0, 1032.0])]), Top::Program);
        let halves = [window([0.0, 0.0, 960.0, 1032.0]), window([960.0, 0.0, 960.0, 1032.0])];
        assert_eq!(on(&halves), Top::Free, "neither half has it, and the pill lies on both");
        assert_eq!(on(&[halves[0], Seen { is_ours: true, ..halves[1] }]), Top::Ours, "unimux in the other half");
    }

    #[test]
    fn every_display_has_its_own_top_at_every_scale() {
        // The left half of a window that reaches over from the other display is not here.
        let (left, right) = (display(0.0, 1.5), display(1920.0, 1.0));
        let film = window([1920.0, 0.0, 1920.0, 1080.0]);
        assert_eq!([top(&left, &[film]), top(&right, &[film])], [Top::Free, Top::Full]);
        // At 150 % the pill has 690 to 1230 of the width and 12 to 60 of the height.
        let below = ours([0.0, 59.0, 700.0, 300.0]);
        assert_eq!(top(&left, &[below]), Top::Ours);
        assert_eq!(top(&display(0.0, 1.0), &[below]), Top::Free);
    }

    #[test]
    fn the_table() {
        let cells = [
            (Top::Ours, Rest::Away, Rest::Away),
            (Top::Full, Rest::Away, Rest::Away),
            (Top::Program, Rest::Pill, Rest::Handle),
            (Top::Free, Rest::Pill, Rest::Pill),
        ];
        for (top, awake, asleep) in cells {
            assert_eq!([rest(top, false, AWAKE), rest(top, false, ASLEEP)], [awake, asleep], "{top:?}");
        }
        assert_eq!(rest(Top::Free, true, AWAKE), Rest::Pill, "small windows never hide who works");
        assert_eq!(rest(Top::Free, true, ASLEEP), Rest::Handle);
        assert_eq!(rest(Top::Program, true, State { is_touched: true, ..ASLEEP }), Rest::Pill, "the pointer brings it back");
    }

    #[test]
    fn what_counts_before_the_table() {
        for top in [Top::Free, Top::Program, Top::Ours, Top::Full] {
            let all = State { is_out: true, has_chat: true, is_control: true, is_touched: true, is_awake: true };
            assert_eq!(rest(top, false, all), Rest::Away, "{top:?}");
            let not_over_a_film = if top == Top::Full { Rest::Away } else { Rest::Pill };
            let chat = rest(top, true, State { has_chat: true, ..ASLEEP });
            assert_eq!(chat, not_over_a_film, "an open chat keeps it: {top:?}");
            let control = rest(top, true, State { is_control: true, ..ASLEEP });
            assert_eq!(control, not_over_a_film, "the control: {top:?}");
        }
    }

    #[test]
    fn a_reason_has_to_hold_for_a_moment() {
        let mut calm = Calm::default();
        assert_eq!(calm.step(0, Rest::Pill, AWAKE, false), Some(1_000));
        assert!(calm.comes() && calm.is() == Rest::Away);
        // Something in its way for a blink: it begins anew.
        calm.step(900, Rest::Away, AWAKE, false);
        assert_eq!(calm.step(950, Rest::Pill, AWAKE, false), Some(1_950));
        calm.step(1_950, Rest::Pill, AWAKE, false);
        assert_eq!(calm.is(), Rest::Pill);
        // 100 ms of a reason change nothing.
        assert_eq!(calm.step(3_000, Rest::Away, AWAKE, false), Some(3_150));
        assert_eq!(calm.step(3_100, Rest::Pill, AWAKE, false), None);
        assert_eq!(calm.step(3_200, Rest::Away, AWAKE, false), Some(3_350));
        calm.step(3_350, Rest::Away, AWAKE, false);
        assert_eq!(calm.is(), Rest::Away);
        assert_eq!(calm.step(4_000, Rest::Pill, AWAKE, true), Some(4_500), "with news it comes sooner");
        // What it comes as may change on the way.
        assert_eq!(calm.step(4_300, Rest::Handle, ASLEEP, false), Some(5_000));
        calm.step(5_000, Rest::Handle, ASLEEP, false);
        assert_eq!(calm.is(), Rest::Handle);
    }

    #[test]
    fn a_chat_and_the_control_wait_for_nothing() {
        for state in [State { has_chat: true, ..ASLEEP }, State { is_control: true, ..ASLEEP }] {
            let mut calm = Calm::default();
            assert_eq!(calm.step(0, Rest::Pill, state, false), None);
            assert_eq!(calm.is(), Rest::Pill);
        }
    }

    #[test]
    fn asleep_it_becomes_a_line_once_whatever_the_windows_do() {
        let mut calm = Calm::default();
        let (mut last, mut changes) = (Rest::Away, 0);
        for now in (0..600_000).step_by(50) {
            let is_covered = (now / 3_000) % 2 == 1;
            calm.step(now, rest(Top::Free, is_covered, ASLEEP), ASLEEP, false);
            changes += u32::from(calm.is() != last);
            last = calm.is();
        }
        assert_eq!((last, changes), (Rest::Handle, 2), "it came, and became a line");
        calm.step(600_000, Rest::Pill, AWAKE, false);
        calm.step(600_150, Rest::Pill, AWAKE, false);
        assert_eq!(calm.is(), Rest::Pill, "work wakes it");
        let touched = State { is_touched: true, ..ASLEEP };
        for (now, state, is) in [(601_000, ASLEEP, Rest::Handle), (602_000, touched, Rest::Pill)] {
            calm.step(now, rest(Top::Program, true, state), state, false);
            calm.step(now + 150, rest(Top::Program, true, state), state, false);
            assert_eq!(calm.is(), is);
        }
    }

    /// Fifteen minutes of two displays, made up from a fixed seed: the user swaps unimux and a browser on the first one, half of
    /// the visits short; windows cross the second one; agents work all the time and finish now and then.
    #[test]
    fn a_quarter_of_an_hour_has_no_change_of_its_own() {
        let mut seed = 7_i64;
        let mut random = || {
            seed = seed * 16_807 % 2_147_483_647;
            seed as f64 / 2_147_483_647.0
        };
        let (first, second) = (display(0.0, 1.0), display(1_920.0, 1.25));
        let browser = maximized();
        let unimux = Seen { is_ours: true, ..browser };
        let other = window([2_300.0, 0.0, 1_000.0, 900.0]);
        let (mut one, mut two) = (vec![unimux, browser], Vec::new());
        let (mut calm_one, mut calm_two) = (Calm::default(), Calm::default());
        let (mut swap, mut cross, mut news, mut told) = (0.0, 0.0, 20_000.0, 0.0);
        let (mut swaps, mut changes_one, mut changes_two, mut by_itself, mut swapped) = (0, 0, 0, 0, 0_i64);
        for now in (0..900_000_i64).step_by(50) {
            let at = now as f64;
            if at >= swap {
                swap = at + if random() < 0.5 { 1_000.0 + random() * 5_000.0 } else { 10_000.0 + random() * 40_000.0 };
                one.reverse();
                (swaps, swapped) = (swaps + 1, now);
            }
            if at >= cross {
                cross = at + 4_000.0 + random() * 20_000.0;
                two = if random() < 0.6 { vec![other] } else { Vec::new() };
            }
            if at >= news {
                (told, news) = (at + 8_000.0, at + 30_000.0 + random() * 60_000.0);
            }
            let all: Vec<Seen> = one.iter().chain(&two).copied().collect();
            let before = (calm_one.is(), calm_two.is());
            for (place, calm) in [(&first, &mut calm_one), (&second, &mut calm_two)] {
                let is_covered = all.iter().any(|seen| touches(place, WIDEST, seen));
                calm.step(now, rest(top(place, &all), is_covered, AWAKE), AWAKE, at < told);
            }
            if calm_one.is() != before.0 {
                changes_one += 1;
                by_itself += u32::from(now - swapped > 1_100);
            }
            changes_two += u32::from(calm_two.is() != before.1);
        }
        assert_eq!(changes_two, 1, "the second display: it came");
        assert_eq!(by_itself, 0, "of {changes_one} on the first one each answers a swap");
        assert!(swaps > 30 && changes_one <= swaps, "{changes_one} of {swaps}");
    }
}
