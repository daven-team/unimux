//! A picture of the screen for a message (1.3.0, Windows). The screens are taken first ([`unimux_platform::screen_picture`]), then
//! a window over each of them ([`window`]) shows the frozen picture, where the user cuts and marks a part of it. What they add
//! goes to the chat that asked; nothing is on the disk before that, and the pixels are forgotten with the windows.
//!
//! A frozen picture over everything that answers nobody is the worst that can happen here. So a window shows only once its page
//! has drawn, and all of them go when the first page is not ready in [`READY_IN`], when a page dies, when the user goes to
//! another program, and when the displays change ([`over`]).

#[cfg(windows)]
mod window;

use std::sync::Arc;
use std::time::Duration;

use parking_lot::Mutex;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};
use unimux_core::dev_overrides::DevOverrides;
use unimux_core::features::FeatureId;
use unimux_ipc::guard::DESK_CHAT;
use unimux_platform::screen_picture::{Failure, Place, Shot, made_up, take as read_screen, take_painted};

use crate::context::AppContext;

/// How long the page of the first display may take, from its window on.
#[cfg_attr(not(windows), allow(dead_code, reason = "Windows only"))]
const READY_IN: Duration = Duration::from_secs(10);
/// How long a new picture waits for the windows of the one before: both waits of its end.
const GONE_IN: Duration = Duration::from_secs(10);
/// How long the screens may take. Our own windows are back before that, whatever happens.
const TAKEN_IN: Duration = Duration::from_secs(6);

/// How it ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Taken {
    Png(Vec<u8>),
    Cancelled,
    /// Another one is open.
    Busy,
    Failed,
}

struct Open {
    round: u64,
    /// The picture of each display until its page has it.
    shots: Vec<Option<Shot>>,
    places: Vec<Place>,
    /// Which of the windows can be seen.
    shown: Vec<bool>,
    /// The user is done with it; only its windows are still going.
    is_ending: bool,
    tell: UnboundedSender<Taken>,
}

/// The one picture that is open now.
#[derive(Default)]
struct Screens {
    open: Mutex<Option<Open>>,
    rounds: Mutex<u64>,
}

static SCREENS: Screens = Screens { open: Mutex::new(None), rounds: Mutex::new(0) };

/// Ends the round when it goes, however that happens.
struct Round<'a> {
    screens: &'a Screens,
    number: u64,
}

impl Drop for Round<'_> {
    fn drop(&mut self) {
        let mut open = self.screens.open.lock();
        if open.as_ref().is_some_and(|open| open.round == self.number) {
            *open = None;
        }
    }
}

impl Screens {
    /// `None`: one is open already.
    fn begin(&self) -> Option<(Round<'_>, UnboundedReceiver<Taken>)> {
        let mut open = self.open.lock();
        if open.is_some() {
            return None;
        }
        let mut number = self.rounds.lock();
        *number += 1;
        let (tell, told) = unbounded_channel();
        *open = Some(Open { round: *number, shots: Vec::new(), places: Vec::new(), shown: Vec::new(), is_ending: false, tell });
        Some((Round { screens: self, number: *number }, told))
    }

    /// Like [`Self::begin`], but one that is already over is waited for: for the user it is gone.
    async fn begin_after(&self) -> Option<(Round<'_>, UnboundedReceiver<Taken>)> {
        let end = tokio::time::Instant::now() + GONE_IN;
        loop {
            let begun = self.begin();
            let is_ending = self.open.lock().as_ref().is_some_and(|open| open.is_ending);
            if begun.is_some() || !is_ending || tokio::time::Instant::now() >= end {
                return begun;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    /// Whether the windows of a round may be there: from its pictures to its end.
    #[cfg_attr(not(windows), allow(dead_code, reason = "Windows only"))]
    fn goes_on(&self, round: u64) -> bool {
        self.open.lock().as_ref().is_some_and(|open| open.round == round && !open.places.is_empty())
    }

    /// The end of a round whose windows are still going: nothing shows any more, the pixels are forgotten, and the next one has
    /// to wait until [`Round`] goes.
    #[cfg_attr(not(windows), allow(dead_code, reason = "Windows only"))]
    fn finish(&self) {
        self.give(Vec::new());
        if let Some(open) = self.open.lock().as_mut() {
            open.is_ending = true;
        }
    }

    fn give(&self, shots: Vec<Shot>) {
        if let Some(open) = self.open.lock().as_mut() {
            open.places = shots.iter().map(|shot| shot.display).collect();
            open.shown = vec![false; shots.len()];
            open.shots = shots.into_iter().map(Some).collect();
        }
    }

    /// The picture of a display, once.
    fn picture(&self, number: usize) -> Option<Shot> {
        self.open.lock().as_mut()?.shots.get_mut(number)?.take()
    }

    /// The page of a display has drawn: where its window belongs. `None`: it is over, or the window is there.
    fn ready(&self, number: usize) -> Option<Place> {
        let mut open = self.open.lock();
        let open = open.as_mut()?;
        let place = *open.places.get(number)?;
        (!std::mem::replace(&mut open.shown[number], true)).then_some(place)
    }

    fn tell(&self, taken: Taken) {
        if let Some(open) = self.open.lock().as_ref() {
            let _ = open.tell.send(taken);
        }
    }

    /// The page of a display cannot go on. One that nobody sees yet is only missing, but for the first. The end of a page may be
    /// told late: that of an earlier round says nothing about this one.
    fn gone(&self, round: u64, number: usize) {
        let counts = self
            .open
            .lock()
            .as_ref()
            .is_some_and(|open| open.round == round && (number == 0 || open.shown.get(number).copied().unwrap_or(false)));
        if counts {
            self.tell(Taken::Failed);
        }
    }

    fn done(&self, number: usize, bytes: Vec<u8>) {
        if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
            self.tell(Taken::Png(bytes));
        } else {
            let round = self.open.lock().as_ref().map(|open| open.round);
            if let Some(round) = round {
                self.gone(round, number);
            }
        }
    }

    #[cfg_attr(not(windows), allow(dead_code, reason = "Windows only"))]
    fn is_shown(&self) -> bool {
        self.open.lock().as_ref().is_some_and(|open| open.shown.contains(&true))
    }
}

/// The number of a window over a display.
fn number_of(label: &str) -> Option<usize> {
    label.strip_prefix(unimux_ipc::guard::SCREEN_PREFIX)?.parse().ok()
}

/// `screen:image`
pub fn picture(label: &str) -> Option<Shot> {
    SCREENS.picture(number_of(label)?)
}

/// `screen:ready`
pub fn ready(ctx: &Arc<AppContext>, label: &str) {
    let Some((number, place)) = number_of(label).and_then(|number| Some((number, SCREENS.ready(number)?))) else { return };
    #[cfg(windows)]
    window::show(ctx, number, place);
    #[cfg(not(windows))]
    let _ = (ctx, number, place);
}

/// `screen:done`; no picture means that the page could not make one.
pub fn done(label: &str, bytes: Vec<u8>) {
    if let Some(number) = number_of(label) {
        SCREENS.done(number, bytes);
    }
}

/// `screen:cancel`
pub fn cancel() {
    SCREENS.tell(Taken::Cancelled);
}

/// A run that is not on the screen never looks at it: what its scripts save would be a picture of the user's desktop. Nor does
/// one with `MC_FAKE_SCREEN`.
fn pictures(overrides: &DevOverrides, real: impl FnOnce() -> Result<Vec<Shot>, Failure>) -> Result<Vec<Shot>, Failure> {
    match (overrides.offscreen, overrides.fake_screen) {
        (true, _) => Ok(made_up()),
        (false, true) => take_painted(),
        (false, false) => real(),
    }
}

/// Who has the keyboard, as far as it matters here.
#[cfg_attr(not(windows), allow(dead_code, reason = "Windows only"))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Front {
    /// One of the windows with the picture.
    Picture,
    /// Another window of unimux, or nobody for a moment: it may be taken from there.
    Ours,
    /// Another program. It is never taken from that.
    Other,
}

/// What the watch over the windows sees.
#[cfg_attr(not(windows), allow(dead_code, reason = "Windows only"))]
#[derive(Debug, Clone, Copy)]
struct Look {
    waited: Duration,
    is_shown: bool,
    /// The displays are where they were, and the window that asked is still there.
    is_same: bool,
    /// How many looks in a row another window was in front; the first moment on the screen does not count.
    away: u32,
    /// One of them had the keyboard at some time.
    had_keys: bool,
}

/// Whether the windows go without a word of the user.
#[cfg_attr(not(windows), allow(dead_code, reason = "Windows only"))]
fn over(look: Look) -> Option<Taken> {
    if !look.is_shown {
        return (look.waited >= READY_IN).then_some(Taken::Failed);
    }
    if !look.is_same {
        return Some(Taken::Cancelled);
    }
    // One look may fall between two of our own windows. Whoever leaves knows why the picture went; when it never got the
    // keyboard, it only flashed up, and that has to be said.
    (look.away >= 2).then_some(if look.had_keys { Taken::Cancelled } else { Taken::Failed })
}

/// Takes the screens for `caller` and answers when the user is done.
pub async fn take(ctx: &Arc<AppContext>, caller: &str) -> Taken {
    if !ctx.features.on(FeatureId::ScreenPicture) {
        return Taken::Failed;
    }
    let Some((round, told)) = SCREENS.begin_after().await else { return Taken::Busy };
    // Its window loses the keyboard to ours, and stays.
    let _held = (caller == DESK_CHAT).then(|| Held::new(ctx));
    let overrides = ctx.overrides.clone();
    let work = tokio::task::spawn_blocking(move || pictures(&overrides, read_screen));
    let shots = match tokio::time::timeout(TAKEN_IN, work).await {
        Ok(Ok(Ok(shots))) => shots,
        // Only the step, nothing of what was on the screen.
        Ok(Ok(Err(step))) => {
            ctx.crash.warn(&format!("picture of the screen: {step:?}"));
            return Taken::Failed;
        }
        _ => {
            ctx.crash.warn("picture of the screen: no answer");
            return Taken::Failed;
        }
    };
    SCREENS.give(shots);
    #[cfg(windows)]
    {
        window::run(ctx, caller, round, told).await
    }
    #[cfg(not(windows))]
    {
        drop((round, told));
        Taken::Failed
    }
}

/// The small chat stays open as long as this lives.
struct Held(Arc<AppContext>);

impl Held {
    fn new(ctx: &Arc<AppContext>) -> Self {
        crate::desk::small_chat::hold(ctx, true);
        Self(ctx.clone())
    }
}

impl Drop for Held {
    fn drop(&mut self) {
        crate::desk::small_chat::hold(&self.0, false);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\nrest";

    #[test]
    fn a_run_off_the_screen_never_looks_at_it() {
        let run = |offscreen, fake_screen| DevOverrides { offscreen, fake_screen, ..Default::default() };
        let never = || panic!("it looked at the screen");
        assert_eq!(pictures(&run(true, false), never).unwrap(), made_up());
        assert_eq!(pictures(&run(true, true), never).unwrap(), made_up());
        let painted = pictures(&run(false, true), never);
        let painted = if cfg!(windows) { painted.unwrap() } else { painted.unwrap_or_default() };
        // Not their order: the display with the pointer comes first, and the user may move it.
        let displays = unimux_platform::screen_picture::displays();
        assert_eq!(painted.len(), displays.len());
        assert!(painted.iter().all(|shot| displays.contains(&shot.display)));
        assert_eq!(pictures(&run(false, false), || Err(Failure::NoPicture)), Err(Failure::NoPicture));
    }

    #[test]
    fn there_is_one_at_a_time_and_its_pixels_go_with_it() {
        let screens = Screens::default();
        let (round, _told) = screens.begin().unwrap();
        assert!(screens.begin().is_none(), "busy");
        screens.give(made_up());
        assert_eq!(screens.picture(1).unwrap().display, made_up()[1].display);
        assert!(screens.picture(1).is_none(), "each page gets its picture once");
        assert!(screens.picture(7).is_none());
        let number = round.number;
        assert!(screens.goes_on(number));
        screens.finish();
        assert!(!screens.goes_on(number) && screens.picture(0).is_none() && screens.ready(0).is_none());
        assert!(screens.begin().is_none(), "its windows are still there");
        drop(round);
        let (next, _told) = screens.begin().unwrap();
        assert!(next.number > number);
    }

    #[tokio::test]
    async fn the_next_one_waits_for_the_windows_of_one_that_is_over_and_for_nothing_else() {
        let screens = Screens::default();
        let (round, _told) = screens.begin().unwrap();
        assert!(screens.begin_after().await.is_none(), "one is being taken");
        screens.give(made_up());
        assert!(screens.begin_after().await.is_none(), "one is open");
        screens.finish();
        let gone = async {
            tokio::time::sleep(Duration::from_millis(60)).await;
            drop(round);
        };
        let (next, ()) = tokio::join!(screens.begin_after(), gone);
        assert!(next.is_some(), "the user closed it: it is not open any more");
    }

    #[test]
    fn a_window_shows_once_and_what_its_page_says_ends_all_of_them() {
        let screens = Screens::default();
        let (round, mut told) = screens.begin().unwrap();
        screens.give(made_up());
        // The second display is not there yet: the first one goes on without it.
        screens.done(1, Vec::new());
        assert!(told.try_recv().is_err() && !screens.is_shown());
        assert_eq!(screens.ready(1), Some(made_up()[1].display));
        assert_eq!(screens.ready(1), None);
        assert!(screens.is_shown());
        screens.gone(round.number - 1, 0);
        assert!(told.try_recv().is_err(), "a page of the picture before this one");
        screens.gone(round.number, 1);
        assert_eq!(told.try_recv(), Ok(Taken::Failed), "now it lies over the screen");
        screens.done(0, PNG.to_vec());
        assert_eq!(told.try_recv(), Ok(Taken::Png(PNG.to_vec())));
        screens.done(0, b"<html>".to_vec());
        assert_eq!(told.try_recv(), Ok(Taken::Failed), "no picture");
        screens.tell(Taken::Cancelled);
        assert_eq!(told.try_recv(), Ok(Taken::Cancelled));
    }

    #[test]
    fn the_windows_never_stay_when_nobody_can_use_them() {
        let good = Look { waited: Duration::from_secs(60), is_shown: true, is_same: true, away: 0, had_keys: true };
        assert_eq!(over(good), None, "the user may take their time");
        assert_eq!(over(Look { away: 1, ..good }), None);
        assert_eq!(over(Look { away: 2, ..good }), Some(Taken::Cancelled), "another program");
        assert_eq!(over(Look { away: 2, had_keys: false, ..good }), Some(Taken::Failed), "it never had the keyboard: a word");
        assert_eq!(over(Look { had_keys: false, ..good }), None, "it still comes up");
        assert_eq!(over(Look { is_same: false, had_keys: false, ..good }), Some(Taken::Cancelled), "a display went");
        let waits = |seconds| over(Look { waited: Duration::from_secs(seconds), is_shown: false, away: 9, ..good });
        assert_eq!((waits(9), waits(10)), (None, Some(Taken::Failed)));
    }

    #[test]
    fn only_the_windows_over_a_display_have_a_number() {
        assert_eq!(
            ["screen-0", "screen-12", "screen-", "screen-x", "main"].map(number_of),
            [Some(0), Some(12), None, None, None]
        );
    }
}
