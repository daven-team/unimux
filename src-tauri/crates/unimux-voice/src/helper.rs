//! The program that hears and speaks, without the models: what comes in on stdin and in which order it is done. One thread
//! hears and one speaks, so that a user who interrupts does not wait until a sentence is made. It ends by itself when the app
//! is gone (its stdin closes) and some minutes after the last session.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::Arc;
use std::sync::mpsc::{Receiver, Sender, TryRecvError, channel};
use std::time::{Duration, Instant};

use parking_lot::{Condvar, Mutex};

use crate::pieces::chunks;
use crate::steer::{self, Said};
use crate::turn::Turn;
use crate::wire::{self, Answer, Ask, Asked, HearAt, Line, No, Told};
use crate::{RATE, Speech, sound};

/// Knows speech from other sound; one for every session.
pub trait Detector {
    /// The next [`crate::turn::WINDOW`] samples.
    fn is_speech(&mut self, window: &[i16]) -> bool;
    fn reset(&mut self);
}

/// The half that hears. All of it runs on one thread.
pub trait Ear: Send {
    /// Takes the place of the model before. Nothing when it is that one. `is_masked`: it writes no letter that no language of
    /// ours has.
    fn load(&mut self, hear: &HearAt, is_masked: bool) -> Result<(), No>;
    fn detector(&mut self) -> Result<Box<dyn Detector>, No>;
    /// What the model makes of sound at [`RATE`].
    fn listen(&mut self, sound: &[f32]) -> Result<Said, No>;
}

/// The model a session wants, for what its user speaks.
fn load(ear: &mut impl Ear, hear: &HearAt, speech: &Speech) -> Result<(), No> {
    ear.load(hear, steer::is_masked(speech))
}

/// The half that speaks.
pub trait Mouth: Send {
    fn load(&mut self, folder: &str) -> Result<(), No>;
    /// The rate and the samples.
    fn say(&mut self, line: &Line) -> Result<(u32, Vec<f32>), No>;
}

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

struct Session {
    hear: HearAt,
    speech: Speech,
    detector: Box<dyn Detector>,
    turn: Turn,
}

fn hear_all(mut ear: impl Ear, asks: &Receiver<ForEar>, out: &Out<impl Write>, shared: &Shared) {
    let mut open: HashMap<u64, Session> = HashMap::new();
    loop {
        // While the user still speaks, what is complete is heard already.
        let next = match asks.try_recv() {
            Ok(next) => next,
            Err(TryRecvError::Disconnected) => return,
            Err(TryRecvError::Empty) => {
                let worked = open.values_mut().any(|Session { hear, speech, turn, .. }| {
                    turn.work(|sound| {
                        load(&mut ear, hear, speech)?;
                        steer::hear(|sound| ear.listen(sound), sound, speech)
                    })
                });
                if worked {
                    continue;
                }
                let Ok(next) = asks.recv() else { return };
                next
            }
        };
        let (Asked { mut id, ask }, samples) = next;
        let told = match ask {
            Ask::LoadHear { hear, speech } => load(&mut ear, &hear, &speech).map(|()| Told::Done),
            Ask::Open { session, hear, speech } => match open.contains_key(&session) {
                true => Ok(Told::Done),
                false => ear.detector().map(|detector| {
                    // The answer first: the microphone need not wait for the model.
                    out.tell(std::mem::take(&mut id), Told::Done, &[]);
                    // What is wrong with it is said when it has to hear.
                    let _ = load(&mut ear, &hear, &speech);
                    open.insert(session, Session { hear, speech, detector, turn: Turn::default() });
                    Told::Done
                }),
            },
            Ask::Feed { session } => open.get_mut(&session).ok_or(No::Gone).map(|of| {
                let heard = of.turn.take(&samples, |window| of.detector.is_speech(window));
                Told::Heard { speech: heard.speech_ms, silence: heard.silence_ms }
            }),
            Ask::Hear { session, speech } => open.get_mut(&session).ok_or(No::Gone).and_then(|of| {
                if of.speech != speech {
                    // Parts are heard while the user speaks, before the page tells that they chose another language. What has
                    // letters that one of the two does not have may be spoiled by the wrong one.
                    of.turn.hear_again(|heard| heard.is_doubtful || steer::is_doubtful(&heard.text, &speech));
                    of.speech = speech;
                }
                load(&mut ear, &of.hear, &of.speech)?;
                of.turn.text(|sound| steer::hear(|sound| ear.listen(sound), sound, &of.speech)).map(Told::Text)
            }),
            Ask::Forget { session } => {
                if let Some(of) = open.get_mut(&session) {
                    of.detector.reset();
                    of.turn = Turn::default();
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

/// Piece by piece, so that it can end between two of them. Every piece ends with its rest, the last one too: the page plays
/// one part right after the other.
fn make(mouth: &mut impl Mouth, folder: &str, line: &Line, is_hushed: impl Fn() -> bool) -> Result<(u32, Vec<i16>), No> {
    let (mut rate, mut all) = (RATE, Vec::new());
    for text in chunks(&line.text) {
        if is_hushed() {
            return Err(No::Cancelled);
        }
        mouth.load(folder)?;
        let line = Line { text, ..line.clone() };
        let (its_rate, made) = mouth.say(&line)?;
        rate = its_rate;
        let mut piece = sound::trim(&made, rate);
        if !piece.is_empty() {
            sound::level(&mut piece, rate);
            sound::rest(&mut piece, rate, &line.text);
            all.extend(piece.iter().map(|s| (s * f32::from(i16::MAX)) as i16));
        }
    }
    if is_hushed() { Err(No::Cancelled) } else { Ok((rate, all)) }
}

/// `f32` from -1 to 1, as the models take it.
pub fn floats(sound: &[i16]) -> Vec<f32> {
    sound.iter().map(|s| f32::from(*s) / 32_768.0).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::HeardText;
    use crate::steer::Token;

    /// An ear whose model and detector fail as often as they are told to.
    #[derive(Default)]
    struct Weak {
        loads: Arc<Mutex<usize>>,
        detectors: usize,
        /// How often it listened, and the word it hears besides the length.
        listens: Arc<Mutex<usize>>,
        word: &'static str,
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
        fn load(&mut self, _: &HearAt, _: bool) -> Result<(), No> {
            fails(&mut self.loads.lock())
        }
        fn detector(&mut self) -> Result<Box<dyn Detector>, No> {
            fails(&mut self.detectors).map(|()| Box::new(Loud) as Box<dyn Detector>)
        }
        fn listen(&mut self, sound: &[f32]) -> Result<Said, No> {
            *self.listens.lock() += 1;
            let text = format!("{}{}s", self.word, sound.len() / RATE as usize);
            Ok(Said { tokens: vec![Token { text: text.clone(), at: 0.0, sure: 0.0 }], text })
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
            self.open_for(session, Speech::auto())
        }

        fn open_for(&mut self, session: u64, speech: Speech) -> Told {
            let hear = HearAt { model: crate::HearModel::Ultra, folder: String::new() };
            self.ask(Ask::Open { session, hear, speech }, &[])
        }
    }

    #[test]
    fn a_model_that_does_not_load_while_somebody_speaks_leaves_no_hole_in_the_text() {
        let loads = Arc::new(Mutex::new(usize::MAX));
        let mut helper = Helper::new(Weak { loads: loads.clone(), ..Weak::default() }, 60_000);
        assert_eq!(helper.open(1), Told::Done);
        // Two parts are complete, and something comes after them.
        for _ in 0..45 {
            helper.ask(Ask::Feed { session: 1 }, &vec![5000; RATE as usize]);
        }
        assert_eq!(helper.ask(Ask::Hear { session: 1, speech: Speech::auto() }, &[]), Told::No(No::Failed));
        *loads.lock() = 0;
        let Told::Text(HeardText { text, .. }) = helper.ask(Ask::Hear { session: 1, speech: Speech::auto() }, &[]) else {
            panic!("no text")
        };
        let seconds: Vec<usize> = text.split(' ').map(|part| part.trim_end_matches('s').parse().unwrap()).collect();
        assert!(seconds.len() >= 3 && seconds.iter().sum::<usize>() >= 42, "{text}");
    }

    #[test]
    fn a_part_heard_in_advance_follows_the_language_that_was_chosen_since() {
        let speech = |language: &str| Speech { language: language.into(), system: vec!["pl".into()] };
        // What the first part takes in the language of before, and how often is listened in all.
        for (word, before, now, first, all) in
            [("Prüfung", "pl", "de", 2, 4), ("żółć", "de", "pl", 2, 4), ("test", "pl", "de", 1, 2)]
        {
            let listens = Arc::new(Mutex::new(0));
            let mut helper = Helper::new(Weak { listens: listens.clone(), word, ..Weak::default() }, 60_000);
            helper.open_for(1, speech(before));
            for _ in 0..26 {
                helper.ask(Ask::Feed { session: 1 }, &vec![5000; RATE as usize]);
            }
            let begun = Instant::now();
            while *listens.lock() < first {
                assert!(begun.elapsed() < Duration::from_secs(5), "nothing is heard in advance");
                std::thread::sleep(Duration::from_millis(5));
            }
            let Told::Text(heard) = helper.ask(Ask::Hear { session: 1, speech: speech(now) }, &[]) else { panic!("no text") };
            assert!(!heard.is_doubtful && heard.text.matches(word).count() == 2, "{heard:?}");
            assert_eq!(*listens.lock(), all, "{word}");
        }
    }

    #[test]
    fn a_session_that_could_not_be_opened_does_not_keep_it_running() {
        let mut helper = Helper::new(Weak { detectors: 1, ..Weak::default() }, 300);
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

    /// Speech with as much silence around it as the model makes, and a voice as loud as its text is long.
    struct Slow;

    impl Mouth for Slow {
        fn load(&mut self, _: &str) -> Result<(), No> {
            Ok(())
        }
        fn say(&mut self, line: &Line) -> Result<(u32, Vec<f32>), No> {
            let loud = line.text.len() as f32 / 1000.0;
            let speech = (0..1000).map(|i| if i % 2 == 0 { loud } else { -loud });
            Ok((1000, [0.0; 500].into_iter().chain(speech).chain([0.0; 500]).collect()))
        }
    }

    #[test]
    fn between_two_pieces_there_is_a_rest_and_no_hole_and_all_are_as_loud() {
        let first = "To jest pierwsze zdanie, które ktoś czyta na głos. ".repeat(2);
        let text = format!("{first}Czy to drugie jest krótsze i po nim jest cisza? {first}");
        let line = Line { text, language: "pl".into(), voice: 0, speed: 1.0, steps: 8 };
        let (rate, sound) = make(&mut Slow, "", &line, || false).unwrap();
        assert_eq!((rate, chunks(&line.text).len()), (1000, 2));
        let mut pauses = Vec::new();
        for part in sound.chunk_by(|a, b| (*a == 0) == (*b == 0)).filter(|part| part.len() > 2) {
            if part[0] == 0 { pauses.push(part.len()) } else { assert_eq!(part[500].unsigned_abs(), (0.12 * 32767.0) as u16) }
        }
        // The breath before, the rest after a question with the breaths around it, and that after a full stop.
        assert_eq!(pauses, [40, 60 + 300 + 40, 60 + 260]);
        assert_eq!(make(&mut Slow, "", &line, || true), Err(No::Cancelled));
    }
}
