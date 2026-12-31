//! A voice for the checks (`MC_FAKE_VOICE`): packs of 2 MB that load in 2 seconds, loudness as speech, always the same text
//! heard, and a quiet tone in place of words. A text with letters of another language than the spoken one is doubtful, as from
//! the real one. No file, no network, no program.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use futures::future::BoxFuture;
use parking_lot::Mutex;
use tokio::time::sleep;

use crate::{
    Engine, Fault, HearModel, Heard, HeardText, KEPT_BEFORE_MS, MAX_SPEECH_MS, Pack, PackState, PackStatus, RATE, SAMPLE, Say,
    Shelf, Sound, Speech, Voice, VoiceStatus, steer,
};

const PACK: u64 = 2 * 1024 * 1024;
/// 2 seconds of loading, told 5 times a second.
const STEPS: u64 = 10;
const STEP: Duration = Duration::from_millis(200);
const HEARS_IN: Duration = Duration::from_millis(300);
const SAYS_IN: Duration = Duration::from_millis(100);
/// The loudness (RMS) from which a hundredth of a second counts as speech.
const LOUD: f64 = 500.0;
const TONE_RATE: u32 = 24_000;
/// How long the tone lasts for a character.
const TONE_MS: u32 = 60;
/// A dictation tells one word more after so much speech.
const WORD_MS: usize = 300;
const PART: usize = RATE as usize / 100;
const PER_MS: usize = RATE as usize / 1000;

/// `hears`: the text of every speech.
pub fn fake(hears: &str) -> Voice {
    let shelf = FakeShelf { packs: Mutex::new(Pack::ALL.map(absent).to_vec()), runs: Mutex::default(), tell: Mutex::default() };
    (Arc::new(shelf), Arc::new(FakeEngine { hears: hears.to_string(), open: Mutex::default(), hushed: Mutex::default() }))
}

fn absent(id: Pack) -> PackStatus {
    PackStatus { id, bytes: PACK, done: 0, state: PackState::Absent, fault: None }
}

type Tell = Arc<dyn Fn(VoiceStatus) + Send + Sync>;

struct FakeShelf {
    packs: Mutex<Vec<PackStatus>>,
    /// How often each pack was cancelled: a download of before never goes on in a new one.
    runs: Mutex<HashMap<Pack, u64>>,
    tell: Mutex<Option<Tell>>,
}

impl FakeShelf {
    fn of(&self, pack: Pack) -> PackStatus {
        self.packs.lock().iter().find(|p| p.id == pack).expect("every pack is there").clone()
    }

    fn run_of(&self, pack: Pack) -> u64 {
        self.runs.lock().get(&pack).copied().unwrap_or_default()
    }

    fn change(&self, pack: Pack, change: impl FnOnce(&mut PackStatus)) {
        change(self.packs.lock().iter_mut().find(|p| p.id == pack).expect("every pack is there"));
        let tell = self.tell.lock().clone();
        if let Some(tell) = tell {
            tell(self.status());
        }
    }
}

impl Shelf for FakeShelf {
    fn status(&self) -> VoiceStatus {
        VoiceStatus { packs: self.packs.lock().clone(), is_there: true, languages: Vec::new() }
    }

    fn watch(&self, tell: Tell) {
        *self.tell.lock() = Some(tell);
    }

    fn fetch(&self, pack: Pack) -> BoxFuture<'_, Result<(), Fault>> {
        Box::pin(async move {
            let run = self.run_of(pack);
            // Two at once are one download: the second one waits for what comes of it.
            let is_first = {
                let mut packs = self.packs.lock();
                let pack = packs.iter_mut().find(|p| p.id == pack).expect("every pack is there");
                let is_first = pack.state == PackState::Absent;
                if is_first {
                    (pack.state, pack.fault) = (PackState::Waiting, None);
                }
                is_first
            };
            loop {
                if self.run_of(pack) != run {
                    return Err(Fault::Cancelled);
                }
                let now = self.of(pack);
                match now.state {
                    PackState::Ready => return Ok(()),
                    PackState::Absent => return Err(now.fault.unwrap_or(Fault::Cancelled)),
                    _ => {}
                }
                sleep(STEP).await;
                if !is_first || self.run_of(pack) != run {
                    continue;
                }
                self.change(pack, |p| match p.state {
                    PackState::Checking => p.state = PackState::Ready,
                    PackState::Waiting | PackState::Loading => {
                        p.done = (p.done + PACK / STEPS).min(PACK);
                        p.state = if p.done + STEPS > PACK { PackState::Checking } else { PackState::Loading };
                        if p.state == PackState::Checking {
                            p.done = PACK;
                        }
                    }
                    PackState::Absent | PackState::Ready => {}
                });
            }
        })
    }

    fn cancel(&self, pack: Pack) {
        *self.runs.lock().entry(pack).or_default() += 1;
        self.change(pack, |p| {
            if !matches!(p.state, PackState::Absent | PackState::Ready) {
                (p.state, p.fault) = (PackState::Absent, None);
            }
        });
    }

    fn remove(&self, pack: Pack) -> Result<(), Fault> {
        if !matches!(self.of(pack).state, PackState::Absent | PackState::Ready) {
            return Err(Fault::Busy);
        }
        self.change(pack, |p| *p = absent(pack));
        Ok(())
    }
}

/// The sound of a turn.
#[derive(Default)]
struct Turn {
    /// Samples since the first loud part, and those after the last one.
    speech: usize,
    silence: usize,
    /// Samples that are kept.
    kept: usize,
    /// What is no whole part yet.
    rest: Vec<i16>,
    talks: bool,
}

impl Turn {
    fn take(&mut self, pcm: Vec<i16>) -> Heard {
        self.rest.extend(pcm);
        let whole = self.rest.len() / PART * PART;
        for part in self.rest.drain(..whole).collect::<Vec<_>>().chunks(PART) {
            let power = part.iter().map(|s| f64::from(*s).powi(2)).sum::<f64>() / PART as f64;
            if power.sqrt() >= LOUD {
                self.speech += self.silence + PART;
                self.silence = 0;
            } else if self.speech > 0 {
                self.silence += PART;
            }
            let most = if self.speech > 0 { MAX_SPEECH_MS } else { KEPT_BEFORE_MS };
            self.kept = (self.kept + PART).min(most as usize * PER_MS);
        }
        let ms = |samples: usize| u32::try_from(samples / PER_MS).unwrap_or(u32::MAX);
        Heard { speech_ms: ms(self.speech).min(MAX_SPEECH_MS), silence_ms: ms(self.silence), live: None }
    }
}

struct FakeEngine {
    hears: String,
    open: Mutex<HashMap<u64, Turn>>,
    /// How often each session was hushed.
    hushed: Mutex<HashMap<u64, u64>>,
}

impl Engine for FakeEngine {
    fn warm(&self, _: HearModel, _: Speech) -> BoxFuture<'_, Result<(), Fault>> {
        Box::pin(async {
            sleep(HEARS_IN).await;
            Ok(())
        })
    }

    fn open(&self, session: u64, _: HearModel, _: Speech, talks: bool) -> BoxFuture<'_, Result<(), Fault>> {
        self.open.lock().insert(session, Turn { talks, ..Turn::default() });
        Box::pin(std::future::ready(Ok(())))
    }

    fn feed(&self, session: u64, pcm: Vec<i16>) -> BoxFuture<'_, Result<Heard, Fault>> {
        let heard = self.open.lock().get_mut(&session).ok_or(Fault::Gone).map(|turn| {
            let heard = turn.take(pcm);
            let words = self.hears.split_inclusive(' ').take(turn.speech / PER_MS / WORD_MS);
            Heard { live: (!turn.talks).then(|| words.collect::<String>().trim_end().into()), ..heard }
        });
        Box::pin(std::future::ready(heard))
    }

    fn hear(&self, session: u64, speech: Speech) -> BoxFuture<'_, Result<HeardText, Fault>> {
        Box::pin(async move {
            sleep(HEARS_IN).await;
            let open = self.open.lock();
            let turn = open.get(&session).ok_or(Fault::Gone)?;
            let text = if turn.speech > 0 { self.hears.clone() } else { String::new() };
            Ok(HeardText { is_doubtful: steer::is_doubtful(&text, &speech), text })
        })
    }

    fn forget(&self, session: u64) {
        if let Some(turn) = self.open.lock().get_mut(&session) {
            *turn = Turn { talks: turn.talks, ..Turn::default() };
        }
    }

    fn say(&self, say: Say) -> BoxFuture<'_, Result<Sound, Fault>> {
        let hushed = move || self.hushed.lock().get(&say.session).copied().unwrap_or_default();
        let before = hushed();
        Box::pin(async move {
            let is_open = || say.session == SAMPLE || self.open.lock().contains_key(&say.session);
            if !is_open() {
                return Err(Fault::Gone);
            }
            sleep(SAYS_IN).await;
            if hushed() != before || !is_open() {
                return Err(Fault::Cancelled);
            }
            let ms = f64::from(TONE_MS) * say.text.chars().count() as f64 / f64::from(say.speed.clamp(0.5, 3.0));
            let samples = (ms * f64::from(TONE_RATE) / 1000.0) as u32;
            let tone = |i: u32| (f64::from(i) * 330.0 * std::f64::consts::TAU / f64::from(TONE_RATE)).sin() * 600.0;
            Ok(Sound { rate: TONE_RATE, pcm: (0..samples).map(|i| tone(i) as i16).collect() })
        })
    }

    fn hush(&self, session: u64) {
        *self.hushed.lock().entry(session).or_default() += 1;
    }

    fn close(&self, session: u64) {
        self.open.lock().remove(&session);
        self.hushed.lock().remove(&session);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `ms` of sound, loud or not.
    fn sound(ms: usize, is_loud: bool) -> Vec<i16> {
        vec![if is_loud { 4000 } else { 20 }; ms * PER_MS]
    }

    fn say(session: u64, text: &str, speed: f32) -> Say {
        Say { session, text: text.into(), language: "pl".into(), speaker: Speaker::F1, speed }
    }
    use crate::Speaker;

    #[tokio::test(start_paused = true)]
    async fn a_pack_loads_in_two_seconds_and_goes_on_where_it_was_broken_off() {
        let (shelf, _) = fake("");
        let told = Arc::new(Mutex::new(Vec::new()));
        let into = told.clone();
        shelf.watch(Arc::new(move |status: VoiceStatus| into.lock().push(status.packs[0].clone())));
        let begun = tokio::time::Instant::now();
        let (first, second) = tokio::join!(shelf.fetch(Pack::Ultra), shelf.fetch(Pack::Ultra));
        assert_eq!((first, second), (Ok(()), Ok(())));
        assert!((2000..3000).contains(&begun.elapsed().as_millis()), "{:?}", begun.elapsed());
        let states: Vec<PackState> = told.lock().iter().map(|p| p.state).collect();
        assert_eq!((states.first(), states.last()), (Some(&PackState::Loading), Some(&PackState::Ready)));
        assert!(states.contains(&PackState::Checking));

        let fetch = shelf.fetch(Pack::Redux);
        let cancel = async {
            sleep(Duration::from_millis(900)).await;
            assert_eq!(shelf.remove(Pack::Redux), Err(Fault::Busy));
            shelf.cancel(Pack::Redux);
        };
        assert_eq!(tokio::join!(fetch, cancel).0, Err(Fault::Cancelled));
        let kept = shelf.status().packs[1].clone();
        assert!(kept.state == PackState::Absent && kept.done > 0 && kept.done < kept.bytes, "{kept:?}");
        // Broken off and begun again at once: the first call ends, and nothing counts twice.
        let begun = tokio::time::Instant::now();
        let first = shelf.fetch(Pack::Redux);
        let second = async {
            sleep(Duration::from_millis(100)).await;
            shelf.cancel(Pack::Redux);
            shelf.fetch(Pack::Redux).await
        };
        assert_eq!(tokio::join!(first, second), (Err(Fault::Cancelled), Ok(())));
        assert!(begun.elapsed() > STEP * 5, "{:?}", begun.elapsed());
        shelf.remove(Pack::Redux).unwrap();
        assert_eq!(shelf.status().packs[1], absent(Pack::Redux));
    }

    #[tokio::test(start_paused = true)]
    async fn loudness_is_speech_and_the_text_is_always_the_same() {
        let (_, engine) = fake("Popraw testy");
        assert_eq!(engine.feed(7, sound(10, true)).await, Err(Fault::Gone));
        engine.open(7, HearModel::Ultra, Speech::auto(), true).await.unwrap();
        assert_eq!(engine.feed(7, sound(900, false)).await, Ok(Heard::default()));
        assert_eq!(engine.hear(7, Speech::auto()).await, Ok(HeardText::default()));
        assert_eq!(engine.feed(7, sound(400, true)).await, Ok(Heard { speech_ms: 400, silence_ms: 0, live: None }));
        assert_eq!(engine.feed(7, sound(300, false)).await, Ok(Heard { speech_ms: 400, silence_ms: 300, live: None }));
        // A short pause belongs to the speech once it goes on.
        assert_eq!(engine.feed(7, sound(100, true)).await, Ok(Heard { speech_ms: 800, silence_ms: 0, live: None }));
        assert_eq!(engine.hear(7, Speech::auto()).await, Ok("Popraw testy".into()));
        let polish = Speech { language: "pl".into(), system: Vec::new() };
        assert_eq!(engine.hear(7, polish.clone()).await, Ok("Popraw testy".into()));
        engine.forget(7);
        assert_eq!(engine.feed(7, sound(5, false)).await, Ok(Heard::default()));
        engine.close(7);
        assert_eq!(engine.hear(7, Speech::auto()).await, Err(Fault::Gone));
        engine.open(9, HearModel::Ultra, Speech::auto(), false).await.unwrap();
        assert_eq!(engine.feed(9, sound(200, true)).await.unwrap().live.as_deref(), Some(""));
        assert_eq!(engine.feed(9, sound(200, true)).await.unwrap().live.as_deref(), Some("Popraw"));
        let (_, engine) = fake("Ха купса клей.");
        engine.open(8, HearModel::Ultra, polish.clone(), true).await.unwrap();
        engine.feed(8, sound(400, true)).await.unwrap();
        assert!(engine.hear(8, polish).await.unwrap().is_doubtful && !engine.hear(8, Speech::auto()).await.unwrap().is_doubtful);
    }

    #[tokio::test(start_paused = true)]
    async fn it_speaks_a_tone_until_it_is_hushed() {
        let (_, engine) = fake("");
        engine.open(3, HearModel::Ultra, Speech::auto(), true).await.unwrap();
        let sound = engine.say(say(3, "0123456789", 1.0)).await.unwrap();
        assert_eq!((sound.rate, sound.pcm.len()), (TONE_RATE, TONE_RATE as usize * 600 / 1000));
        assert!(sound.pcm.iter().all(|s| s.abs() <= 600) && sound.pcm.iter().any(|s| *s != 0));
        assert_eq!(engine.say(say(3, "0123456789", 2.0)).await.unwrap().pcm.len(), sound.pcm.len() / 2);
        let hushed = tokio::join!(engine.say(say(3, "abc", 1.0)), async { engine.hush(3) }).0;
        assert_eq!(hushed, Err(Fault::Cancelled));
        assert!(engine.say(say(3, "abc", 1.0)).await.is_ok());
        assert!(engine.say(say(SAMPLE, "abc", 1.0)).await.is_ok(), "a sample needs no session");
        assert_eq!(engine.say(say(4, "abc", 1.0)).await, Err(Fault::Gone));
    }
}
