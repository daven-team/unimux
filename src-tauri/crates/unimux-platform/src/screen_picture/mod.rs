//! The picture of every display as it is at this moment, without the windows of unimux (Windows). It stays in memory; nothing
//! here writes a file or a line of a log, and a failure only says which step it was.
//!
//! Our windows usually cover what the user asks about, so they are left out of the picture. There are two ways ([`Way`]), and
//! [`FIRST`] says which one is tried first. Whatever happens, they come back: [`Out`] puts them back when it is dropped (also by
//! a panic), a second thread does it when the picture takes longer than [`LIMIT`] (they may be in it then, so there is none),
//! and both ways are marks on the window itself, which end with it when the app does.

#[cfg(windows)]
mod win;

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{RecvTimeoutError, Sender, channel};
use std::time::Duration;

/// How the windows of unimux are kept out of the picture.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Way {
    /// `WDA_EXCLUDEFROMCAPTURE`: the user sees them all the time, only pictures do not. Made for this by Windows, from Windows 10
    /// 2004 on; an older one would paint them black, so it is not asked there. A program that is covered as a whole may have
    /// stopped drawing, and its place is empty then: that is noticed ([`has_hole`]) and the other way is taken.
    Exclude,
    /// `DWMWA_CLOAK`: they are gone from the screen for a moment (about [`CLOAK_SETTLES`]), and what lies behind them draws again.
    Cloak,
}

/// The way that is tried first; the other one is taken where it fails. This is the one line to change after a look at a real screen.
pub const FIRST: Way = Way::Exclude;

/// How long our windows may be left out: then they come back, whatever the picture does.
const LIMIT: Duration = Duration::from_secs(2);
/// How long a program behind a cloaked window gets to draw again.
#[cfg_attr(not(windows), allow(dead_code, reason = "Windows only"))]
const CLOAK_SETTLES: Duration = Duration::from_millis(200);
/// A window of ours smaller than this in one direction covers too little to say anything by one colour.
const COVERS: i32 = 400;

/// A place on the screen or in a picture, in real pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Place {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl Place {
    /// The part of it inside of `other`; `None`: they do not touch.
    fn within(&self, other: &Place) -> Option<Place> {
        let (x, y) = (self.x.max(other.x), self.y.max(other.y));
        let width = (self.x + self.width).min(other.x + other.width) - x;
        let height = (self.y + self.height).min(other.y + other.height) - y;
        (width > 0 && height > 0).then_some(Place { x, y, width, height })
    }

    /// The part of it on `display`, counted from the corner of that.
    fn on(&self, display: &Place) -> Option<Place> {
        self.within(display).map(|place| Place { x: place.x - display.x, y: place.y - display.y, ..place })
    }
}

/// One display: where it is, its pixels (RGBA, top row first) and the windows of other programs on it, the front one first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Shot {
    pub display: Place,
    pub rgba: Vec<u8>,
    pub windows: Vec<Place>,
}

/// The step that failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failure {
    NoDisplay,
    /// Our windows could not be left out, or the screen could not be read.
    NoPicture,
    /// It took so long that our windows came back meanwhile, so they may be in it.
    Late,
    /// There was nothing where our windows are, so the user would get an empty picture.
    Empty,
    /// Not on this system.
    NotHere,
}

/// What the picture asks of the system; the tests have one of their own.
trait Desktop: Send + Sync + 'static {
    /// The windows of unimux the user can see, with their places.
    fn own(&self) -> Vec<(isize, Place)>;
    /// The windows of the other programs, the front one first.
    fn others(&self) -> Vec<Place>;
    /// Leaves a window out of pictures. False: this window cannot be left out that way.
    fn put_out(&self, window: isize, way: Way) -> bool;
    /// Undoes it; also for a window that was not left out, or is gone.
    fn put_back(&self, window: isize, way: Way);
    /// Waits until the screen shows it.
    fn settle(&self, way: Way);
    /// The pixels of a place on the screen.
    fn copy(&self, place: &Place) -> Option<Vec<u8>>;
}

/// Our windows are out of the picture as long as this lives.
struct Out<D: Desktop> {
    desktop: Arc<D>,
    windows: Vec<isize>,
    way: Way,
    /// They are back although this still lives.
    is_late: Arc<AtomicBool>,
    /// Ends the thread that watches the time when it goes.
    _over: Sender<()>,
}

impl<D: Desktop> Out<D> {
    /// An error: one of them cannot be left out that way, or nobody could watch the time. Then all of them are back.
    fn new(desktop: &Arc<D>, windows: Vec<isize>, way: Way, limit: Duration) -> Result<Self, Failure> {
        let (over, is_over) = channel::<()>();
        let (watched, all) = (desktop.clone(), windows.clone());
        let is_late = Arc::new(AtomicBool::new(false));
        let late = is_late.clone();
        let watch = move || {
            // Again and again: a call that hung may go on and take out another one.
            while is_over.recv_timeout(limit) == Err(RecvTimeoutError::Timeout) {
                // Before the first one is back: a picture that does not see this mark has none of them.
                late.store(true, Ordering::SeqCst);
                all.iter().for_each(|window| watched.put_back(*window, way));
            }
        };
        std::thread::Builder::new().name("screen-picture".into()).spawn(watch).map_err(|_| Failure::NoPicture)?;
        let out = Self { desktop: desktop.clone(), windows, way, is_late, _over: over };
        let are_out = out.windows.iter().all(|window| desktop.put_out(*window, way));
        out.in_time()?;
        if are_out { Ok(out) } else { Err(Failure::NoPicture) }
    }

    fn in_time(&self) -> Result<(), Failure> {
        if self.is_late.load(Ordering::SeqCst) { Err(Failure::Late) } else { Ok(()) }
    }
}

impl<D: Desktop> Drop for Out<D> {
    fn drop(&mut self) {
        self.windows.iter().for_each(|window| self.desktop.put_back(*window, self.way));
    }
}

/// Whether a place in a picture has one colour all over.
fn is_plain(shot: &Shot, place: &Place) -> bool {
    let row = shot.display.width as usize * 4;
    let (left, right) = (place.x as usize * 4, (place.x + place.width) as usize * 4);
    let mut rows = (place.y as usize..(place.y + place.height) as usize).map(|y| &shot.rgba[y * row + left..y * row + right]);
    let Some(first) = rows.next() else { return true };
    let color = &first[..4];
    first.as_chunks::<4>().0.iter().all(|pixel| pixel == color) && rows.all(|row| row == first)
}

fn is_black(shot: &Shot) -> bool {
    shot.rgba.as_chunks::<4>().0.iter().all(|pixel| pixel[..3] == [0, 0, 0])
}

/// Whether the place of one of our windows, or of the first program behind it, is empty. A desktop of one colour looks the same;
/// the other way finds out.
fn has_hole(shots: &[Shot], own: &[Place]) -> bool {
    shots.iter().any(|shot| {
        let whole = Place { x: 0, y: 0, ..shot.display };
        own.iter().filter_map(|place| place.on(&shot.display)).filter(|p| p.width >= COVERS && p.height >= COVERS).any(|ours| {
            let behind = shot.windows.iter().find_map(|window| window.within(&ours)).and_then(|place| place.within(&whole));
            is_plain(shot, &ours) || behind.is_some_and(|place| is_plain(shot, &place))
        })
    })
}

/// The picture of `displays`, with our windows left out in the way that works.
fn take_from<D: Desktop>(desktop: &Arc<D>, displays: &[Place], first: Way, limit: Duration) -> Result<Vec<Shot>, Failure> {
    if displays.is_empty() {
        return Err(Failure::NoDisplay);
    }
    let (ours, places): (Vec<isize>, Vec<Place>) = desktop.own().into_iter().unzip();
    let others = desktop.others();
    let picture = |way: Way| -> Result<Vec<Shot>, Failure> {
        let out = Out::new(desktop, ours.clone(), way, limit)?;
        desktop.settle(way);
        let shot = |display: &Place| {
            let windows = others.iter().filter_map(|window| window.on(display)).collect();
            let rgba = desktop.copy(display).ok_or(Failure::NoPicture)?;
            // Asked after the pixels, not before.
            out.in_time()?;
            Ok(Shot { display: *display, rgba, windows })
        };
        displays.iter().map(shot).collect()
    };
    let mut failure = Failure::NoPicture;
    let second = if first == Way::Exclude { Way::Cloak } else { Way::Exclude };
    for way in [first, second] {
        let shots = match picture(way) {
            Ok(shots) => shots,
            // The other way takes longer still, and the user waits.
            Err(Failure::Late) => return Err(Failure::Late),
            Err(_) => continue,
        };
        // With our windows really gone, what is seen there is what is there.
        if !shots.iter().all(is_black) && (way == Way::Cloak || !has_hole(&shots, &places)) {
            return Ok(shots);
        }
        failure = Failure::Empty;
    }
    Err(failure)
}

/// The displays now, the one with the pointer first.
pub fn displays() -> Vec<Place> {
    #[cfg(windows)]
    {
        win::displays()
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

/// The picture of every display, the one with the pointer first. Blocks for some hundred milliseconds; not on the UI thread.
pub fn take() -> Result<Vec<Shot>, Failure> {
    #[cfg(windows)]
    {
        take_from(&Arc::new(win::Screen), &win::displays(), FIRST, LIMIT)
    }
    #[cfg(not(windows))]
    {
        Err(Failure::NotHere)
    }
}

/// Like [`take`], with painted pixels: the displays, the windows and the marks on ours are the real ones, the screen is not read.
pub fn take_painted() -> Result<Vec<Shot>, Failure> {
    #[cfg(windows)]
    {
        take_from(&Arc::new(win::Painted), &win::displays(), FIRST, LIMIT)
    }
    #[cfg(not(windows))]
    {
        Err(Failure::NotHere)
    }
}

/// Two displays nobody has, for runs that must not look at the real ones: a desktop with a few windows in flat colours.
pub fn made_up() -> Vec<Shot> {
    let first = [Place { x: 90, y: 70, width: 760, height: 520 }, Place { x: 620, y: 240, width: 700, height: 560 }];
    let second = [Place { x: 200, y: 120, width: 800, height: 460 }];
    vec![
        paint(Place { x: 0, y: 0, width: 1400, height: 880 }, &first),
        paint(Place { x: 1400, y: 0, width: 1280, height: 720 }, &second),
    ]
}

fn paint(display: Place, windows: &[Place]) -> Shot {
    const DESKTOP: [u8; 4] = [74, 98, 122, 255];
    const LIGHT: [[u8; 4]; 3] = [[232, 234, 237, 255], [255, 255, 255, 255], [196, 201, 208, 255]];
    const DARK: [[u8; 4]; 3] = [[45, 47, 52, 255], [28, 29, 32, 255], [92, 97, 106, 255]];
    let mut rgba = DESKTOP.repeat(display.width as usize * display.height as usize);
    let mut fill = |place: Place, color: [u8; 4]| {
        for y in place.y..place.y + place.height {
            let start = (y * display.width + place.x) as usize * 4;
            rgba[start..start + place.width as usize * 4].copy_from_slice(&color.repeat(place.width as usize));
        }
    };
    for (i, window) in windows.iter().enumerate().rev() {
        let [head, page, text] = if i % 2 == 0 { LIGHT } else { DARK };
        fill(*window, page);
        fill(Place { height: 36, ..*window }, head);
        for line in 0..(window.height - 90) / 28 {
            let width = window.width * [70, 55, 82, 40][line as usize % 4] / 100;
            fill(Place { x: window.x + 32, y: window.y + 64 + line * 28, width: width - 32, height: 10 }, text);
        }
    }
    Shot { display, rgba, windows: windows.to_vec() }
}

#[cfg(test)]
mod tests {
    use super::*;
    use parking_lot::Mutex;

    const DISPLAY: Place = Place { x: -500, y: 0, width: 500, height: 450 };
    const OURS: Place = Place { x: -500, y: 0, width: 450, height: 420 };

    /// A desktop of one display: what is out of the picture, and what was done.
    #[derive(Default)]
    struct Made {
        refuses: Vec<Way>,
        /// A program behind ours that has stopped drawing.
        is_covered_empty: bool,
        is_black: bool,
        is_unreadable: bool,
        panics: bool,
        hangs: AtomicBool,
        out: Mutex<Vec<(isize, Way)>>,
        ways: Mutex<Vec<Way>>,
    }

    impl Desktop for Made {
        fn own(&self) -> Vec<(isize, Place)> {
            vec![(1, OURS), (2, Place { x: -90, y: 10, width: 40, height: 40 })]
        }
        fn others(&self) -> Vec<Place> {
            vec![Place { x: -520, y: 20, width: 460, height: 380 }, Place { x: 10, y: 10, width: 50, height: 50 }]
        }
        fn put_out(&self, window: isize, way: Way) -> bool {
            // The second window refuses: the first one is out by then.
            if window == 2 && self.refuses.contains(&way) {
                return false;
            }
            self.out.lock().push((window, way));
            true
        }
        fn put_back(&self, window: isize, way: Way) {
            self.out.lock().retain(|out| *out != (window, way));
        }
        fn settle(&self, way: Way) {
            self.ways.lock().push(way);
        }
        fn copy(&self, place: &Place) -> Option<Vec<u8>> {
            assert!(!self.panics, "the picture broke");
            while self.hangs.load(Ordering::SeqCst) {
                std::thread::sleep(Duration::from_millis(5));
            }
            assert_eq!(self.out.lock().len(), 2, "both windows are out while the screen is read");
            let is_plain = self.is_black || self.is_covered_empty && self.ways.lock().last() == Some(&Way::Exclude);
            let pixel = |i: i32| if is_plain { [0, 0, 0, 255] } else { [(i % 251) as u8, 1, 2, 255] };
            (!self.is_unreadable).then(|| (0..place.width * place.height).flat_map(pixel).collect())
        }
    }

    fn taken(made: Made, first: Way) -> (Result<Vec<Shot>, Failure>, Vec<Way>) {
        let desktop = Arc::new(made);
        let result = take_from(&desktop, &[DISPLAY], first, LIMIT);
        assert_eq!(*desktop.out.lock(), [], "every window is back");
        let ways = desktop.ways.lock().clone();
        (result, ways)
    }

    #[test]
    fn our_windows_are_out_of_the_picture_and_back_after_it() {
        let (shots, ways) = taken(Made::default(), Way::Exclude);
        let shots = shots.unwrap();
        assert_eq!((ways, shots.len(), shots[0].rgba.len()), (vec![Way::Exclude], 1, 500 * 450 * 4));
        assert_eq!(shots[0].windows, [Place { x: 0, y: 20, width: 440, height: 380 }], "cut to the display and counted from it");
        assert_eq!(taken(Made::default(), Way::Cloak).1, [Way::Cloak], "the constant decides which way is first");
    }

    #[test]
    fn a_window_that_cannot_be_left_out_one_way_is_left_out_the_other_way() {
        let (shots, ways) = taken(Made { refuses: vec![Way::Exclude], ..Default::default() }, Way::Exclude);
        assert!(shots.is_ok());
        assert_eq!(ways, [Way::Cloak]);
        let (shots, ways) = taken(Made { refuses: vec![Way::Exclude, Way::Cloak], ..Default::default() }, Way::Exclude);
        assert_eq!((shots, ways), (Err(Failure::NoPicture), vec![]));
    }

    #[test]
    fn an_empty_place_behind_our_window_is_looked_at_again_and_never_given() {
        let (shots, ways) = taken(Made { is_covered_empty: true, ..Default::default() }, Way::Exclude);
        assert!(!is_black(&shots.unwrap()[0]));
        assert_eq!(ways, [Way::Exclude, Way::Cloak]);
        let (shots, _) = taken(Made { is_covered_empty: true, refuses: vec![Way::Cloak], ..Default::default() }, Way::Exclude);
        assert_eq!(shots, Err(Failure::Empty), "no empty picture without a word");
        assert_eq!(taken(Made { is_black: true, ..Default::default() }, Way::Exclude).0, Err(Failure::Empty));
    }

    #[test]
    fn a_screen_that_cannot_be_read_gives_no_picture() {
        let (shots, ways) = taken(Made { is_unreadable: true, ..Default::default() }, Way::Exclude);
        assert_eq!((shots, ways.len()), (Err(Failure::NoPicture), 2));
        assert_eq!(take_from(&Arc::new(Made::default()), &[], Way::Exclude, LIMIT), Err(Failure::NoDisplay));
    }

    #[test]
    fn our_windows_are_back_after_a_panic() {
        let desktop = Arc::new(Made { panics: true, ..Default::default() });
        let shots =
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| take_from(&desktop, &[DISPLAY], Way::Exclude, LIMIT)));
        assert!(shots.is_err());
        assert_eq!(*desktop.out.lock(), []);
    }

    #[test]
    fn our_windows_are_back_in_time_when_the_picture_hangs() {
        let desktop = Arc::new(Made { hangs: AtomicBool::new(true), ..Default::default() });
        let hung = desktop.clone();
        let picture = std::thread::spawn(move || take_from(&hung, &[DISPLAY, DISPLAY], Way::Cloak, Duration::from_millis(60)));
        let end = std::time::Instant::now() + Duration::from_secs(10);
        while desktop.ways.lock().is_empty() || !desktop.out.lock().is_empty() {
            assert!(std::time::Instant::now() < end, "they stayed away");
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(!picture.is_finished(), "it hangs still");
        // The thread would wait forever.
        desktop.out.lock().extend([(1, Way::Cloak), (2, Way::Cloak)]);
        desktop.hangs.store(false, Ordering::SeqCst);
        assert_eq!(picture.join().unwrap(), Err(Failure::Late), "unimux may be in what was read after that");
        assert_eq!(*desktop.ways.lock(), [Way::Cloak], "and nobody waits for the other way too");
    }

    #[test]
    fn a_place_of_one_colour_is_told_from_one_with_something_in_it() {
        let shot = &made_up()[0];
        let at = |x, y, width, height| is_plain(shot, &Place { x, y, width, height });
        assert!(at(0, 0, 90, 880) && at(100, 75, 400, 20));
        assert!(!at(0, 0, 1400, 880) && !at(80, 60, 40, 40));
    }

    /// It paints the real displays, so the windows over them stand where they do for a user.
    #[cfg(windows)]
    #[test]
    fn a_painted_picture_has_the_displays_that_are_there_and_no_hole() {
        let place = Place { x: 7, y: 9, width: 640, height: 480 };
        let shot = Shot { display: place, rgba: win::Painted.copy(&place).unwrap(), windows: vec![] };
        assert_eq!(shot.rgba[..4], [0, 0, 128, 255], "painted, not read");
        assert!(!has_hole(std::slice::from_ref(&shot), &[place]) && !is_black(&shot));
        let shots = take_painted().map(|shots| shots.iter().map(|shot| shot.display).collect::<Vec<_>>());
        assert_eq!(shots, if displays().is_empty() { Err(Failure::NoDisplay) } else { Ok(displays()) });
    }

    #[test]
    fn the_made_up_picture_has_what_a_real_one_has() {
        for shot in made_up() {
            let Place { width, height, .. } = shot.display;
            assert_eq!(shot.rgba.len(), (width * height * 4) as usize);
            assert!(!shot.windows.is_empty() && shot.rgba.as_chunks::<4>().0.iter().all(|pixel| pixel[3] == 255));
        }
    }
}
