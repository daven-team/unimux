//! When the window of the small chat comes, moves and goes: always with the window of the dock or the island it lies in.
//! Pure, with the clock of the caller; [`super::service`] runs the steps.
//!
//! It stays for the moment the shape around it takes to go back, though its page is empty by then: hidden at once it would
//! come back the next time with a picture of what it showed before.

use super::life::Kind;

/// As long as the shape takes to go back (`--dur-base` of the pages).
const GOES_MS: i64 = 160;
/// Before it goes into another window its page is empty for so long: what it shows comes when the shape there has grown.
const EMPTY_MS: i64 = 50;

/// What is true now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Wish {
    /// A chat is open, also while its host is out of sight.
    pub is_open: bool,
    /// Grows whenever somebody asks for a chat.
    pub asked: u64,
    /// Its window is built.
    pub is_built: bool,
    /// Where its host has it, `x, y, width, height` in pixels.
    pub place: Option<(Kind, [i32; 4])>,
    /// The window of its host died and is built again: whoever writes in the chat goes on.
    pub is_alone: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    /// Puts it there in front of its host and tells its page what to show.
    Show(Kind, [i32; 4]),
    /// Only another place.
    Move([i32; 4]),
    /// Its page shows nothing, and the window stays where it is.
    Empty,
    Hide,
}

#[derive(Default)]
pub struct Lay {
    shown: Option<(Kind, [i32; 4], u64)>,
    goes_at: Option<i64>,
    /// It goes into another window then.
    moves_at: Option<i64>,
}

impl Lay {
    pub fn round(&mut self, now: i64, wish: Wish) -> Option<Step> {
        if !wish.is_built {
            *self = Lay::default();
            return None;
        }
        if let Some((kind, rect)) = wish.place.filter(|_| wish.is_open) {
            if self.shown.is_some_and(|(host, ..)| host != kind) {
                let is_first = self.moves_at.is_none();
                if now < *self.moves_at.get_or_insert(now + EMPTY_MS) {
                    return is_first.then_some(Step::Empty);
                }
            }
            // Its page was told to show nothing: it hears again what to show.
            let is_going = self.goes_at.take().is_some() | self.moves_at.take().is_some();
            let before = self.shown.replace((kind, rect, wish.asked));
            return match before {
                Some((k, old, asked)) if k == kind && asked == wish.asked && !is_going => {
                    (old != rect).then_some(Step::Move(rect))
                }
                _ => Some(Step::Show(kind, rect)),
            };
        }
        self.moves_at = None;
        self.shown?;
        if wish.is_open && wish.is_alone {
            return None;
        }
        // Only out of sight: it comes back with its host, and nobody is to see it without one.
        let at = if wish.is_open { now } else { *self.goes_at.get_or_insert(now + GOES_MS) };
        if now < at {
            return None;
        }
        (self.shown, self.goes_at) = (None, None);
        Some(Step::Hide)
    }

    /// When it wants to be asked again though nothing happens.
    pub fn due(&self) -> Option<i64> {
        self.goes_at.into_iter().chain(self.moves_at).min()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HERE: [i32; 4] = [1486, 262, 368, 548];
    const THERE: [i32; 4] = [1486, 300, 368, 548];

    fn open(asked: u64, place: Option<[i32; 4]>) -> Wish {
        Wish { is_open: true, asked, is_built: true, place: place.map(|rect| (Kind::Dock, rect)), is_alone: false }
    }
    fn closed() -> Wish {
        Wish { is_open: false, ..open(1, None) }
    }

    #[test]
    fn it_comes_with_its_place_and_goes_when_the_shape_is_back() {
        let mut lay = Lay::default();
        assert_eq!(lay.round(0, Wish { is_built: false, ..open(1, Some(HERE)) }), None, "still being built");
        assert_eq!(lay.round(10, open(1, Some(HERE))), Some(Step::Show(Kind::Dock, HERE)));
        assert_eq!(lay.round(20, open(1, Some(HERE))), None);
        assert_eq!(lay.round(1_000, closed()), None);
        assert_eq!(lay.due(), Some(1_160));
        assert_eq!(lay.round(1_159, closed()), None);
        assert_eq!(lay.round(1_160, closed()), Some(Step::Hide));
        assert_eq!((lay.round(2_000, closed()), lay.due()), (None, None));
    }

    #[test]
    fn opened_again_on_its_way_out_it_stays() {
        let mut lay = Lay::default();
        lay.round(0, open(1, Some(HERE)));
        lay.round(1_000, closed());
        assert_eq!(lay.round(1_100, open(2, Some(HERE))), Some(Step::Show(Kind::Dock, HERE)));
        assert_eq!((lay.due(), lay.round(1_200, open(2, Some(HERE)))), (None, None));
    }

    #[test]
    fn it_follows_a_dock_that_is_pulled_and_hears_of_another_face() {
        let mut lay = Lay::default();
        lay.round(0, open(1, Some(HERE)));
        assert_eq!(lay.round(16, open(1, Some(THERE))), Some(Step::Move(THERE)));
        assert_eq!(lay.round(32, open(2, Some(THERE))), Some(Step::Show(Kind::Dock, THERE)));
    }

    /// What it shows would stand at the new place before the shape there has grown around it.
    #[test]
    fn it_goes_into_another_window_with_an_empty_page() {
        let mut lay = Lay::default();
        lay.round(0, open(1, Some(HERE)));
        let island = Wish { place: Some((Kind::Island(0), THERE)), ..open(2, None) };
        assert_eq!((lay.round(1_000, island), lay.due()), (Some(Step::Empty), Some(1_050)));
        assert_eq!(lay.round(1_020, island), None);
        assert_eq!((lay.round(1_050, island), lay.due()), (Some(Step::Show(Kind::Island(0), THERE)), None));
        assert_eq!(lay.round(1_100, island), None);
        // Changed their mind on the way.
        lay.round(2_000, open(3, Some(HERE)));
        assert_eq!((lay.round(2_010, island), lay.due()), (Some(Step::Show(Kind::Island(0), THERE)), None));
    }

    /// Hidden, it would give the keyboard to another program in the middle of a word.
    #[test]
    fn it_stays_while_the_window_of_its_host_is_built_again() {
        let mut lay = Lay::default();
        lay.round(0, open(1, Some(HERE)));
        let alone = Wish { is_alone: true, ..open(1, None) };
        assert_eq!((lay.round(500, alone), lay.due()), (None, None));
        assert_eq!(lay.round(900, open(1, Some(HERE))), None, "its host is back around it");
        assert_eq!((lay.round(1_000, Wish { is_open: false, ..alone }), lay.due()), (None, Some(1_160)), "closed as ever");
    }

    /// A film, or the locked computer.
    #[test]
    fn with_its_host_it_goes_at_once_and_comes_back() {
        let mut lay = Lay::default();
        lay.round(0, open(1, Some(HERE)));
        assert_eq!(lay.round(500, open(1, None)), Some(Step::Hide));
        assert_eq!(lay.round(9_000, open(1, None)), None);
        assert_eq!(lay.round(9_500, open(1, Some(HERE))), Some(Step::Show(Kind::Dock, HERE)));
    }
}
