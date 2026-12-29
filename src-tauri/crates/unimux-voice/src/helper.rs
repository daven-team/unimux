//! The program that hears and speaks, without the models: what comes in on stdin and in which order it is done. One thread
//! hears and one speaks, so that a user who interrupts does not wait until a sentence is made. It ends by itself when the app
//! is gone (its stdin closes) and some minutes after the last session.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::Arc;
use std::sync::mpsc::{Receiver, Sender, TryRecvError, channel};
use std::time::{Duration, Instant};

use parking_lot::{Condvar, Mutex};

use crate::RATE;
use crate::pieces::chunks;
use crate::turn::Turn;
use crate::wire::{self, Answer, Ask, Asked, HearAt, Line, No, Told};

/// Knows speech from other sound; one for every session.
pub trait Detector {
    /// The next [`crate::turn::WINDOW`] samples.
    fn is_speech(&mut self, window: &[i16]) -> bool;
    fn reset(&mut self);
}

/// The half that hears. All of it runs on one thread.
pub trait Ear: Send {
    /// Takes the place of the model before. Nothing when it is that one.
    fn load(&mut self, hear: &HearAt) -> Result<(), No>;
    fn detector(&mut self) -> Result<Box<dyn Detector>, No>;
    /// The text of sound at [`RATE`].
    fn text(&mut self, sound: &[i16]) -> Result<String, No>;
}

/// The half that speaks.
pub trait Mouth: Send {
    fn load(&mut self, folder: &str) -> Result<(), No>;
    /// The rate and the samples.
    fn say(&mut self, line: &Line) -> Result<(u32, Vec<f32>), No>;
}

/// The silence between two pieces of a text, besides the one the model makes itself.
const BREATH: Duration = Duration::from_millis(120);

struct Out<W>(Mutex<W>);

impl<W: Write> Out<W> {
    fn tell(&self, id: u64, told: Told, samples: &[i16]) {
        if id != 0 {
            let mut out = self.0.lock();
            // The app is gone when this fails, and then stdin says so too.
            let _ = out.write_all(&wire::frame(&Answer { id, told }, samples)).and_then(|()| out.flush());
        }
    }
}

/// What both threads and the clock know.
struct Now {
    /// The sessions that are open: only the thread that hears knows whether one could be opened.
    open: usize,
    /// Requests that are not answered yet.
    busy: usize,
    last: Instant,
    is_over: bool,
}

struct Shared {
    now: Mutex<Now>,
    changed: Condvar,
    /// How often every session was hushed. A sample has a session too.
    hushed: Mutex<HashMap<u64, u64>>,
}

impl Shared {
    fn hushes(&self, session: u64) -> u64 {
        self.hushed.lock().get(&session).copied().unwrap_or_default()
    }

    fn done(&self) {
        let mut now = self.now.lock();
        now.busy -= 1;
        now.last = Instant::now();
    }
}

/// Does what comes in on `input` until it ends or until nothing was asked and no session was open for `idle`.
pub fn serve(
    input: impl Read + Send + 'static,
    out: impl Write + Send + 'static,
    ear: impl Ear + 'static,
    mouth: impl Mouth + 'static,
    idle: Duration,
) {
    let out = Arc::new(Out(Mutex::new(out)));
    let shared = Arc::new(Shared {
        now: Mutex::new(Now { open: 0, busy: 0, last: Instant::now(), is_over: false }),
        changed: Condvar::new(),
        hushed: Mutex::default(),
    });
    let (to_ear, for_ear) = channel();
    let (to_mouth, for_mouth) = channel();
    {
        let (out, shared) = (out.clone(), shared.clone());
        std::thread::spawn(move || hear_all(ear, &for_ear, &out, &shared));
    }
    {
        let (out, shared) = (out, shared.clone());
        std::thread::spawn(move || say_all(mouth, &for_mouth, &out, &shared));
    }
    {
        let shared = shared.clone();
        std::thread::spawn(move || {
            take_all(input, &to_ear, &to_mouth, &shared);
            shared.now.lock().is_over = true;
            shared.changed.notify_all();
        });
    }
    let mut now = shared.now.lock();
    while !now.is_over {
        let left = idle.saturating_sub(now.last.elapsed());
        let may_end = now.open == 0 && now.busy == 0;
        if may_end && left.is_zero() {
            return;
        }
        // Nobody wakes this when the work ends: it looks again after a while.
        shared.changed.wait_for(&mut now, if may_end { left } else { idle.min(Duration::from_secs(5)) });
    }
}

type ForEar = (Asked, Vec<i16>);
/// With the count of hushes when it was asked.
type ForMouth = (Asked, u64);

fn take_all(mut input: impl Read, to_ear: &Sender<ForEar>, to_mouth: &Sender<ForMouth>, shared: &Shared) {
    while let Ok((asked, samples)) = wire::read::<Asked>(&mut input) {
        {
            let mut now = shared.now.lock();
            now.last = Instant::now();
            if !matches!(asked.ask, Ask::Hush { .. }) {
                now.busy += 1;
            }
        }
        // Here and not in its turn, or it would wait behind what it should end.
        if let Ask::Hush { session } | Ask::Close { session } = &asked.ask {
            *shared.hushed.lock().entry(*session).or_default() += 1;
        }
        let sent = match &asked.ask {
            Ask::Hush { .. } => true,
            Ask::LoadVoice { .. } => to_mouth.send((asked, 0)).is_ok(),
            Ask::Say { session, .. } => {
                let hushes = shared.hushes(*session);
                to_mouth.send((asked, hushes)).is_ok()
            }
            _ => to_ear.send((asked, samples)).is_ok(),
        };
        if !sent {
            return;
        }
    }
}

fn hear_all(mut ear: impl Ear, asks: &Receiver<ForEar>, out: &Out<impl Write>, shared: &Shared) {
    let mut open: HashMap<u64, (HearAt, Box<dyn Detector>, Turn)> = HashMap::new();
    loop {
        // While the user still speaks, what is complete is heard already.
        let next = match asks.try_recv() {
            Ok(next) => next,
            Err(TryRecvError::Disconnected) => return,
            Err(TryRecvError::Empty) => {
                let worked =
                    open.values_mut().any(|(hear, _, turn)| turn.work(|sound| ear.load(hear).and_then(|()| ear.text(sound))));
                if worked {
                    continue;
                }
                let Ok(next) = asks.recv() else { return };
                next
            }
        };
        let (Asked { mut id, ask }, samples) = next;
        let told = match ask {
            Ask::LoadHear { hear } => ear.load(&hear).map(|()| Told::Done),
            Ask::Open { session, hear, .. } => match open.contains_key(&session) {
                true => Ok(Told::Done),
                false => ear.detector().map(|detector| {
                    // The answer first: the microphone need not wait for the model.
                    out.tell(std::mem::take(&mut id), Told::Done, &[]);
                    // What is wrong with it is said when it has to hear.
                    let _ = ear.load(&hear);
                    open.insert(session, (hear, detector, Turn::default()));
                    Told::Done
                }),
            },
            Ask::Feed { session } => open.get_mut(&session).ok_or(No::Gone).map(|(_, detector, turn)| {
                let heard = turn.take(&samples, |window| detector.is_speech(window));
                Told::Heard { speech: heard.speech_ms, silence: heard.silence_ms }
            }),
            Ask::Hear { session, .. } => open.get_mut(&session).ok_or(No::Gone).and_then(|(hear, _, turn)| {
                ear.load(hear)?;
                turn.text(|sound| ear.text(sound)).map(Told::Text)
            }),
            Ask::Forget { session } => {
                if let Some((_, detector, turn)) = open.get_mut(&session) {
                    detector.reset();
                    *turn = Turn::default();
                }
                Ok(Told::Done)
            }
            Ask::Close { session } => {
                open.remove(&session);
                Ok(Told::Done)
            }
            Ask::LoadVoice { .. } | Ask::Say { .. } | Ask::Hush { .. } => Err(No::Failed),
        };
        shared.now.lock().open = open.len();
        out.tell(id, told.unwrap_or_else(Told::No), &[]);
        shared.done();
    }
}

fn say_all(mut mouth: impl Mouth, asks: &Receiver<ForMouth>, out: &Out<impl Write>, shared: &Shared) {
    while let Ok((Asked { id, ask }, hushes)) = asks.recv() {
        let made = match ask {
            Ask::LoadVoice { folder } => mouth.load(&folder).map(|()| None),
            Ask::Say { session, folder, line } => {
                let is_hushed = || shared.hushes(session) != hushes;
                make(&mut mouth, &folder, &line, is_hushed).map(Some)
            }
            _ => Err(No::Failed),
        };
        match made {
            Ok(None) => out.tell(id, Told::Done, &[]),
            Ok(Some((rate, sound))) => out.tell(id, Told::Sound { rate }, &sound),
            Err(no) => out.tell(id, Told::No(no), &[]),
        }
        shared.done();
    }
}

/// Piece by piece, so that it can end between two of them.
fn make(mouth: &mut impl Mouth, folder: &str, line: &Line, is_hushed: impl Fn() -> bool) -> Result<(u32, Vec<i16>), No> {
    let (mut rate, mut sound) = (RATE, Vec::new());
    for text in chunks(&line.text) {
        if is_hushed() {
            return Err(No::Cancelled);
        }
        mouth.load(folder)?;
        let (its_rate, piece) = mouth.say(&Line { text, ..line.clone() })?;
        rate = its_rate;
        if !sound.is_empty() {
            sound.resize(sound.len() + (rate as f32 * BREATH.as_secs_f32()) as usize, 0.0);
        }
        sound.extend(piece);
    }
    if is_hushed() { Err(No::Cancelled) } else { Ok((rate, loud(&sound))) }
}

/// Some voices of the model are quiet: raised a little, never so far that it breaks up.
fn loud(sound: &[f32]) -> Vec<i16> {
    const PEAK: f32 = 0.8;
    const MOST: f32 = 1.6;
    let peak = sound.iter().fold(0f32, |peak, s| peak.max(s.abs()));
    let gain = if peak > 0.0 { (PEAK / peak).clamp(1.0, MOST).min((1.0 / peak).max(0.01)) } else { 1.0 };
    sound.iter().map(|s| (s * gain * f32::from(i16::MAX)) as i16).collect()
}

/// `f32` from -1 to 1, as the models take it.
pub fn floats(sound: &[i16]) -> Vec<f32> {
    sound.iter().map(|s| f32::from(*s) / 32_768.0).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::AUTO;

    /// An ear whose model and detector fail as often as they are told to.
    struct Weak {
        loads: Arc<Mutex<usize>>,
        detectors: usize,
    }

    struct Loud;

    impl Detector for Loud {
        fn is_speech(&mut self, window: &[i16]) -> bool {
            window[0] > 1000
        }
        fn reset(&mut self) {}
    }

    fn fails(times: &mut usize) -> Result<(), No> {
        let is_failing = *times > 0;
        *times = times.saturating_sub(1);
        if is_failing { Err(No::Failed) } else { Ok(()) }
    }

    impl Ear for Weak {
        fn load(&mut self, _: &HearAt) -> Result<(), No> {
            fails(&mut self.loads.lock())
        }
        fn detector(&mut self) -> Result<Box<dyn Detector>, No> {
            fails(&mut self.detectors).map(|()| Box::new(Loud) as Box<dyn Detector>)
        }
        fn text(&mut self, sound: &[i16]) -> Result<String, No> {
            Ok(format!("{}s", sound.len() / RATE as usize))
        }
    }

    struct Mute;

    impl Mouth for Mute {
        fn load(&mut self, _: &str) -> Result<(), No> {
            Ok(())
        }
        fn say(&mut self, _: &Line) -> Result<(u32, Vec<f32>), No> {
            Err(No::Failed)
        }
    }

    struct Helper {
        input: std::io::PipeWriter,
        output: std::io::PipeReader,
        runs: std::thread::JoinHandle<()>,
    }

    impl Helper {
        fn new(ear: Weak, idle: u64) -> Helper {
            let ((from, input), (output, to)) = (std::io::pipe().unwrap(), std::io::pipe().unwrap());
            Helper { input, output, runs: std::thread::spawn(move || serve(from, to, ear, Mute, Duration::from_millis(idle))) }
        }

        fn ask(&mut self, ask: Ask, samples: &[i16]) -> Told {
            self.input.write_all(&wire::frame(&Asked { id: 1, ask }, samples)).unwrap();
            wire::read::<Answer>(&mut self.output).unwrap().0.told
        }

        fn open(&mut self, session: u64) -> Told {
            self.ask(
                Ask::Open {
                    session,
                    hear: HearAt { model: crate::HearModel::Ultra, folder: String::new() },
                    language: AUTO.into(),
                },
                &[],
            )
        }
    }

    #[test]
    fn a_model_that_does_not_load_while_somebody_speaks_leaves_no_hole_in_the_text() {
        let loads = Arc::new(Mutex::new(usize::MAX));
        let mut helper = Helper::new(Weak { loads: loads.clone(), detectors: 0 }, 60_000);
        assert_eq!(helper.open(1), Told::Done);
        // Two parts are complete, and something comes after them.
        for _ in 0..45 {
            helper.ask(Ask::Feed { session: 1 }, &vec![5000; RATE as usize]);
        }
        assert_eq!(helper.ask(Ask::Hear { session: 1, language: AUTO.into() }, &[]), Told::No(No::Failed));
        *loads.lock() = 0;
        let Told::Text(text) = helper.ask(Ask::Hear { session: 1, language: AUTO.into() }, &[]) else { panic!("no text") };
        let seconds: Vec<usize> = text.split(' ').map(|part| part.trim_end_matches('s').parse().unwrap()).collect();
        assert!(seconds.len() >= 3 && seconds.iter().sum::<usize>() >= 42, "{text}");
    }

    #[test]
    fn a_session_that_could_not_be_opened_does_not_keep_it_running() {
        let mut helper = Helper::new(Weak { loads: Arc::default(), detectors: 1 }, 300);
        assert_eq!(helper.open(1), Told::No(No::Failed));
        // One that is open does.
        assert_eq!(helper.open(2), Told::Done);
        std::thread::sleep(Duration::from_millis(900));
        assert!(!helper.runs.is_finished());
        assert_eq!(helper.ask(Ask::Close { session: 2 }, &[]), Told::Done);
        let begun = Instant::now();
        while !helper.runs.is_finished() {
            assert!(begun.elapsed() < Duration::from_secs(5), "it runs on without a session");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn a_quiet_voice_is_raised_a_little_and_a_loud_one_never_breaks_up() {
        let peak = |sound: &[f32]| loud(sound).iter().map(|s| s.unsigned_abs()).max().unwrap();
        assert!(peak(&[0.1, -0.05]).abs_diff((0.16 * 32767.0) as u16) <= 1);
        assert!(peak(&[0.6]).abs_diff((0.8 * 32767.0) as u16) <= 1);
        assert!(peak(&[0.95]).abs_diff((0.95 * 32767.0) as u16) <= 1);
        assert!(peak(&[-1.7]).abs_diff(32767) <= 1);
        assert!(loud(&[]).is_empty() && loud(&[0.0]) == [0]);
    }
}
