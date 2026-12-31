use std::path::Path;
use std::time::Instant;

use super::*;
use crate::Shelf as _;
use crate::models::{ModelFile, PackFiles};
use crate::shelf::Source;
use crate::system::pair;
use sha2::{Digest as _, Sha256};

/// Every pack is one file with its own name in it.
fn tiny(pack: Pack) -> PackFiles {
    let name = format!("{pack:?}");
    let sha256 = Sha256::digest(&name).iter().map(|byte| format!("{byte:02x}")).collect();
    let file = ModelFile { name: "model".into(), path: "none".into(), bytes: name.len() as u64, sha256 };
    PackFiles { folder: name, files: vec![file], old: &[] }
}

impl Remote {
    /// Loads a model and waits for it, which the app never does.
    async fn warm(&self, hear: HearModel, speech: Speech) -> Result<(), Fault> {
        let (pack, hear) = (hear.pack(&speech), self.hear_at(hear, &speech)?);
        self.ask(Ask::LoadHear { hear, speech }, pack, LOADS_IN).await.map(|_| ())
    }
}

struct World {
    folder: tempfile::TempDir,
    shelf: Arc<DiskShelf>,
    engine: Arc<Remote>,
}

impl World {
    /// Both sides, with the program of the tests. `idle` in ms.
    async fn new(idle: u64) -> World {
        let folder = tempfile::tempdir().unwrap();
        for pack in Pack::ALL {
            let into = folder.path().join(format!("{pack:?}"));
            std::fs::create_dir_all(&into).unwrap();
            std::fs::write(into.join("model"), format!("{pack:?}")).unwrap();
        }
        let source = Source { files_of: tiny, ..Source::default() };
        let args = vec!["--idle-ms".into(), idle.to_string().into()];
        let (shelf, engine) = pair(DiskShelf::new(folder.path().into(), source), |shelf| {
            Remote::new(program(), args, shelf).with_patience(Duration::from_secs(5))
        });
        for pack in Pack::ALL {
            // Nothing is asked of the network: the file is there and only has to be checked.
            shelf.fetch(pack).await.unwrap();
        }
        World { folder, shelf, engine }
    }

    fn put(&self, pack: Pack, name: &str) {
        std::fs::write(self.folder.path().join(format!("{pack:?}")).join(name), "").unwrap();
    }

    fn take(&self, pack: Pack, name: &str) {
        std::fs::remove_file(self.folder.path().join(format!("{pack:?}")).join(name)).unwrap();
    }
}

/// `unimux-voice-fake`: cargo builds it because `tests/program.rs` needs it.
fn program() -> PathBuf {
    let tests = std::env::current_exe().unwrap();
    let beside =
        tests.parent().and_then(Path::parent).unwrap().join(format!("unimux-voice-fake{}", std::env::consts::EXE_SUFFIX));
    assert!(beside.exists(), "{} is not built: run the tests without --lib", beside.display());
    beside
}

fn loud(seconds: usize) -> Vec<i16> {
    vec![5000; seconds * RATE as usize]
}

const CRASH: [i16; 1024] = [7777; 1024];

fn say(session: u64, text: &str) -> Say {
    let speaker = crate::Speaker::F1;
    Say { session, text: text.into(), language: "pl".into(), speaker, speed: 1.0 }
}

/// Elsewhere a program that ended is listed until the next one starts or unimux ends.
fn is_only_a_record(pid: u32) -> bool {
    let state = || std::process::Command::new("ps").args(["-o", "stat=", "-p", &pid.to_string()]).output();
    cfg!(unix) && state().is_ok_and(|told| told.stdout.trim_ascii().starts_with(b"Z"))
}

async fn is_gone(pid: u32) -> bool {
    for _ in 0..100 {
        if !unimux_exec::process_alive(pid) || is_only_a_record(pid) {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    false
}

#[tokio::test]
async fn a_turn_is_heard_and_an_answer_spoken() {
    let w = World::new(60_000).await;
    let engine = &w.engine;
    assert!(engine.pid().is_none(), "nothing runs before it is needed");
    engine.warm(HearModel::Ultra, Speech::auto()).await.unwrap();
    assert_eq!(engine.feed(1, loud(1)).await, Err(Fault::Gone));
    engine.open(1, HearModel::Ultra, Speech::auto(), false).await.unwrap();
    assert_eq!(engine.feed(1, vec![0; 16_000]).await, Ok(Heard { live: Some("16000 samples".into()), ..Heard::default() }));
    assert_eq!(engine.hear(1, Speech::auto()).await, Ok(HeardText::default()));
    let heard = engine.feed(1, loud(2)).await.unwrap();
    assert!((1950..2050).contains(&heard.speech_ms) && heard.silence_ms == 0, "{heard:?}");
    assert_eq!(engine.hear(1, Speech::auto()).await, Ok("2s".into()), "with a little of the silence before");
    engine.forget(1);
    assert_eq!(engine.feed(1, vec![0; 512]).await.map(|heard| heard.speech_ms), Ok(0));
    assert_eq!(engine.hear(1, Speech::auto()).await, Ok(HeardText::default()));

    let sound = engine.say(say(1, "0123456789")).await.unwrap();
    // With the rest after it.
    const REST: usize = 200;
    assert_eq!((sound.rate, sound.pcm.len()), (1000, 10 + REST));
    // Read as somebody would say it; nothing but signs is silence.
    assert_eq!(engine.say(say(1, "1.3.0")).await.unwrap().pcm.len(), "jeden kropka trzy kropka zero".len() + REST);
    assert!(engine.say(say(1, "***")).await.unwrap().pcm.is_empty());
    assert!(engine.say(say(SAMPLE, "abc")).await.is_ok(), "a sample needs no session");
    assert_eq!(engine.say(say(9, "abc")).await, Err(Fault::Gone));
    engine.close(1);
    assert_eq!(engine.hear(1, Speech::auto()).await, Err(Fault::Gone));
}

#[tokio::test]
async fn a_text_in_another_language_than_the_spoken_one_is_doubtful() {
    let w = World::new(60_000).await;
    let polish = Speech { language: "pl".into(), system: Vec::new() };
    w.engine.open(1, HearModel::Ultra, polish.clone(), false).await.unwrap();
    w.engine.feed(1, vec![6666; 2 * RATE as usize]).await.unwrap();
    assert_eq!(w.engine.hear(1, polish).await, Ok(HeardText { text: "так".into(), is_doubtful: true }));
    // The language of now counts, from the next sentence on.
    w.engine.forget(1);
    w.engine.feed(1, vec![6666; 2 * RATE as usize]).await.unwrap();
    assert_eq!(w.engine.hear(1, Speech::auto()).await, Ok("так".into()));
}

#[tokio::test]
async fn the_program_has_nothing_of_our_environment() {
    // SAFETY: no other thread of this test reads it at the same time in a way that matters: only its name is looked for.
    unsafe { std::env::set_var("UNIMUX_TEST_TOKEN", "secret") };
    let w = World::new(60_000).await;
    assert!(w.engine.say(say(SAMPLE, "secret")).await.unwrap().pcm.is_empty());
}

#[tokio::test]
async fn hushed_it_ends_at_once_and_goes_on_with_the_next() {
    let w = World::new(60_000).await;
    w.engine.open(1, HearModel::Ultra, Speech::auto(), false).await.unwrap();
    // Some 40 pieces of 40 ms each.
    let long = "To jest zdanie numer jeden. ".repeat(230);
    let begun = Instant::now();
    let hushed = tokio::join!(w.engine.say(say(1, &long)), async {
        tokio::time::sleep(Duration::from_millis(100)).await;
        w.engine.hush(1);
    });
    assert_eq!(hushed.0, Err(Fault::Cancelled));
    assert!(begun.elapsed() < Duration::from_millis(600), "{:?}", begun.elapsed());
    let begun = Instant::now();
    assert!(w.engine.say(say(1, "dalej")).await.is_ok());
    assert!(begun.elapsed() < Duration::from_millis(600), "the rest of the old one was made: {:?}", begun.elapsed());
    // The end of a session ends its voice too, and leaves that of others alone.
    let ended = tokio::join!(w.engine.say(say(1, &long)), w.engine.say(say(SAMPLE, "abc")), async {
        tokio::time::sleep(Duration::from_millis(60)).await;
        w.engine.close(1);
    });
    assert_eq!(ended.0, Err(Fault::Cancelled));
    assert!(ended.1.is_ok());
}

#[tokio::test]
async fn after_a_crash_the_session_goes_on_in_a_new_program() {
    let w = World::new(60_000).await;
    let engine = &w.engine;
    engine.open(1, HearModel::Ultra, Speech::auto(), false).await.unwrap();
    let before = engine.pid().unwrap();
    engine.feed(1, loud(2)).await.unwrap();
    // The speech is lost: this is said at once, and by `hear` once more, as what follows is only half of it.
    assert_eq!(engine.feed(1, CRASH.to_vec()).await, Err(Fault::Engine));
    assert!(engine.feed(1, loud(1)).await.is_ok());
    assert_ne!(engine.pid().unwrap(), before);
    assert_eq!(engine.hear(1, Speech::auto()).await, Err(Fault::Engine));
    assert_eq!(engine.hear(1, Speech::auto()).await, Ok("1s".into()));
    // Forgotten sound cannot be lost.
    engine.forget(1);
    engine.state.lock().link.as_ref().unwrap().kill();
    assert_eq!(engine.feed(1, loud(3)).await.unwrap().silence_ms, 0);
    assert_eq!(engine.hear(1, Speech::auto()).await, Ok("3s".into()));
    // It died while nobody asked it anything.
    engine.state.lock().link.as_ref().unwrap().kill();
    assert_eq!(engine.hear(1, Speech::auto()).await, Err(Fault::Engine));
    assert_eq!(engine.hear(1, Speech::auto()).await, Ok(HeardText::default()));
    // Two in a row.
    assert_eq!(engine.feed(1, CRASH.to_vec()).await, Err(Fault::Engine));
    assert_eq!(engine.say(say(1, "crash")).await, Err(Fault::Engine));
    assert!(engine.say(say(1, "abc")).await.is_ok());
}

#[tokio::test]
async fn a_crash_while_it_loads_is_tried_once_more() {
    let w = World::new(60_000).await;
    w.put(Pack::Ultra, "crash-once");
    assert_eq!(w.engine.warm(HearModel::Ultra, Speech::auto()).await, Ok(()));
    w.put(Pack::Supertonic, "crash");
    assert_eq!(w.engine.say(say(SAMPLE, "abc")).await, Err(Fault::Engine));
    w.take(Pack::Supertonic, "crash");
    assert!(w.engine.say(say(SAMPLE, "abc")).await.is_ok());
}

#[tokio::test]
async fn a_model_that_gives_nothing_is_looked_at_again() {
    let w = World::new(60_000).await;
    w.put(Pack::Ultra, "broken");
    // Its files are what they should be.
    assert_eq!(w.engine.warm(HearModel::Ultra, Speech::auto()).await, Err(Fault::Engine));
    // The same size and time, another content.
    let model = w.folder.path().join("Ultra").join("model");
    let time = std::fs::metadata(&model).unwrap().modified().unwrap();
    std::fs::write(&model, "Ultrb").unwrap();
    std::fs::File::options().write(true).open(&model).unwrap().set_modified(time).unwrap();
    assert!(w.shelf.ready(Pack::Ultra).is_some());
    assert_eq!(w.engine.warm(HearModel::Ultra, Speech::auto()).await, Err(Fault::Damaged));
    assert!(!model.exists());
    assert_eq!(w.engine.warm(HearModel::Ultra, Speech::auto()).await, Err(Fault::Missing));
    assert_eq!(w.engine.open(1, HearModel::Ultra, Speech::auto(), false).await, Err(Fault::Missing));
}

#[tokio::test]
async fn one_that_hangs_is_ended() {
    let mut w = World::new(60_000).await;
    let shelf = w.shelf.clone();
    w.engine = Arc::new(Remote::new(program(), Vec::new(), shelf).with_patience(Duration::from_millis(1500)));
    w.engine.open(1, HearModel::Ultra, Speech::auto(), false).await.unwrap();
    let pid = w.engine.pid().unwrap();
    assert_eq!(w.engine.say(say(1, "hang")).await, Err(Fault::Engine));
    assert!(is_gone(pid).await);
    assert!(w.engine.say(say(1, "abc")).await.is_ok());
}

#[tokio::test]
async fn it_ends_when_idle_but_never_in_a_session() {
    let w = World::new(400).await;
    let engine = &w.engine;
    engine.open(1, HearModel::Ultra, Speech::auto(), false).await.unwrap();
    let pid = engine.pid().unwrap();
    tokio::time::sleep(Duration::from_millis(1200)).await;
    assert!(unimux_exec::process_alive(pid), "a session is open");
    engine.close(1);
    assert!(is_gone(pid).await);
    // The next one starts it again.
    assert_eq!(engine.warm(HearModel::Ultra, Speech::auto()).await, Ok(()));
    assert_ne!(engine.pid(), None);
}

#[tokio::test]
async fn it_ends_with_unimux_and_does_not_come_back() {
    let w = World::new(60_000).await;
    w.engine.open(1, HearModel::Ultra, Speech::auto(), false).await.unwrap();
    let pid = w.engine.pid().unwrap();
    w.engine.end();
    assert!(is_gone(pid).await);
    assert_eq!(w.engine.feed(1, loud(1)).await, Err(Fault::Gone));
    assert_eq!(w.engine.warm(HearModel::Ultra, Speech::auto()).await, Err(Fault::Engine));
    assert_eq!(w.engine.pid(), None);
}

#[tokio::test]
async fn files_in_use_stay_and_others_are_let_go() {
    let w = World::new(60_000).await;
    w.engine.open(1, HearModel::Ultra, Speech::auto(), true).await.unwrap();
    assert_eq!(w.shelf.remove(Pack::Ultra), Err(Fault::Busy));
    assert_eq!(w.shelf.remove(Pack::Supertonic), Err(Fault::Busy));
    assert_eq!(w.shelf.remove(Pack::Redux), Ok(()));
    w.engine.close(1);
    let pid = w.engine.pid().unwrap();
    assert_eq!(w.shelf.remove(Pack::Ultra), Ok(()));
    assert!(is_gone(pid).await, "it may have them open");
    // Dictation does not need the voice.
    w.engine.warm(HearModel::Redux, Speech::auto()).await.unwrap_err();
}

#[tokio::test]
async fn a_dictation_tells_its_words_while_they_are_said_and_a_conversation_does_not() {
    let w = World::new(60_000).await;
    w.engine.open(1, HearModel::Ultra, Speech::auto(), false).await.unwrap();
    assert_eq!(w.engine.feed(1, loud(1)).await.unwrap().live.as_deref(), Some("16000 samples"));
    assert_eq!(w.engine.feed(1, loud(1)).await.unwrap().live.as_deref(), Some("32000 samples"));
    assert_eq!(w.shelf.remove(Pack::QuickEn), Err(Fault::Busy));
    w.engine.close(1);
    w.engine.open(2, HearModel::Ultra, Speech::auto(), true).await.unwrap();
    assert_eq!(w.engine.feed(2, loud(1)).await.unwrap().live, None);
    w.engine.close(2);
    // Without the small model a dictation has its words at the end.
    assert_eq!(w.shelf.remove(Pack::QuickEn), Ok(()));
    w.engine.open(3, HearModel::Ultra, Speech::auto(), false).await.unwrap();
    assert_eq!(w.engine.feed(3, loud(1)).await.unwrap().live, None);
    assert_eq!(w.engine.hear(3, Speech::auto()).await, Ok("1s".into()));
}

#[tokio::test]
async fn bad_files_are_told_with_the_first_sound_and_not_at_the_end() {
    let w = World::new(60_000).await;
    w.put(Pack::Ultra, "broken");
    let model = w.folder.path().join("Ultra").join("model");
    w.engine.open(1, HearModel::Ultra, Speech::auto(), false).await.unwrap();
    std::fs::write(&model, "Ultrb").unwrap();
    assert_eq!(w.engine.feed(1, loud(1)).await, Err(Fault::Damaged));
}

#[tokio::test]
async fn the_small_model_goes_with_the_language_and_what_it_cannot_hear_is_doubtful() {
    let w = World::new(60_000).await;
    let of = |language: &str| Speech { language: language.into(), system: Vec::new() };
    w.engine.open(1, HearModel::Quick, of("pl"), true).await.unwrap();
    w.engine.feed(1, loud(2)).await.unwrap();
    assert_eq!(w.engine.hear(1, of("pl")).await, Ok("2s".into()));
    assert_eq!(w.engine.hear(1, of("de")).await, Ok("2s".into()));
    assert_eq!(w.shelf.remove(Pack::QuickEsPt), Ok(()));
    assert_eq!(w.engine.hear(1, of("es")).await, Ok(HeardText { text: "2s".into(), is_doubtful: true }));
}
