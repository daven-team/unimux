//! The channels of the voice over the fake of `unimux-voice`.

use std::time::Instant;

use unimux_core::crash_log::RollingLog;
use unimux_core::dev_overrides::DevOverrides;
use unimux_core::startup_timing::{StartupLog, StartupTimer};
use unimux_ipc::guard::DESK_CHAT;
use unimux_ipc::{Caller, Contract, Router, WindowGuard};

use super::*;
use crate::context::app_origins;
use crate::voice::session::{Ended, page_gone, window_gone};

struct App {
    ctx: Arc<AppContext>,
    router: Router,
    told: Arc<parking_lot::Mutex<Vec<String>>>,
    _dir: tempfile::TempDir,
}

fn app(voice: Value) -> App {
    app_that_hears("Popraw testy", voice)
}

fn app_that_hears(text: &str, voice: Value) -> App {
    let dir = tempfile::tempdir().unwrap();
    let ctx = AppContext::new(
        dir.path().to_path_buf(),
        DevOverrides { fake_voice: Some(text.into()), offscreen: true, ..DevOverrides::default() },
        Arc::new(RollingLog::crash_log(dir.path())),
        Arc::new(StartupTimer::new(Instant::now())),
        Arc::new(StartupLog::new(dir.path().join("startup.log"), "")),
        json!({ "version": 1, "projects": [], "settings": { "language": "pl", "voice": voice } }),
    );
    let told = Arc::new(parking_lot::Mutex::new(Vec::new()));
    let into = told.clone();
    ctx.events.on_event(move |name| into.lock().push(name.to_string()));
    let mut builder = RouterBuilder::new(Contract::embedded());
    register(&mut builder, &ctx);
    assert!(builder.errors().is_empty(), "{:?}", builder.errors());
    let router = builder.build(Arc::new(WindowGuard::new(app_origins())));
    App { ctx, router, told, _dir: dir }
}

impl App {
    async fn call(&self, label: &str, channel: &str, args: Vec<Value>, body: Option<Vec<u8>>) -> Result<Reply, IpcError> {
        let page = if label == DESK_CHAT { "http://tauri.localhost/desk/desk-chat.html" } else { "http://tauri.localhost/" };
        let mut call = Call::new(&format!("voice:{channel}"), Caller::new(label, page), args);
        call.body = body;
        self.router.invoke(call).await
    }

    async fn ask(&self, label: &str, channel: &str, args: Vec<Value>) -> Value {
        match self.call(label, channel, args, None).await {
            Ok(Reply::Json(value)) => value,
            Ok(Reply::Binary { value, .. }) => value,
            other => panic!("{channel}: {other:?}"),
        }
    }

    async fn feed(&self, session: &Value, ms: usize) -> Value {
        let pcm = vec![4000i16; ms * 16].iter().flat_map(|s| s.to_le_bytes()).collect();
        match self.call(MAIN, "feed", vec![session.clone(), Value::Null], Some(pcm)).await {
            Ok(Reply::Json(value)) => value,
            other => panic!("{other:?}"),
        }
    }

    async fn open(&self, label: &str, what: &str) -> Value {
        self.ask(label, "prepare", vec![json!("dictation")]).await;
        self.ask(label, "open", vec![json!(what)]).await
    }
}

fn is_refused(answer: Result<Reply, IpcError>) -> bool {
    matches!(answer, Err(IpcError::Refused { .. }))
}

fn fault(name: &str) -> Value {
    json!({ "ok": false, "fault": name })
}

#[test]
fn a_refusal_says_how_much_the_disk_lacks() {
    assert_eq!(refused(Fault::Disk { missing: 7 }), json!({ "ok": false, "fault": "disk", "missingBytes": 7 }));
    assert_eq!(refused(Fault::NoEngine), json!({ "ok": false, "fault": "noEngine" }));
}

#[tokio::test(start_paused = true)]
async fn dictation_from_the_first_click_to_the_text() {
    let app = app(json!({ "hearModel": "parakeet-redux" }));
    assert_eq!(app.ask(MAIN, "open", vec![json!("dictation")]).await, fault("missing"));
    assert_eq!(app.ask(MAIN, "prepare", vec![json!("dictation")]).await, json!({ "ok": true }));
    let status = app.ask(MAIN, "status", vec![]).await;
    let states: Vec<&str> = status["packs"].as_array().unwrap().iter().map(|p| p["state"].as_str().unwrap()).collect();
    assert_eq!(states[..3], ["absent", "ready", "absent"], "only the chosen model");
    assert!(!states[3..].contains(&"ready"), "nobody waits for the words while they are said: {states:?}");
    let opened = app.ask(MAIN, "open", vec![json!("dictation")]).await;
    assert_eq!((&opened["ok"], &opened["key"]), (&json!(true), &Value::Null));
    let session = &opened["session"];
    assert_eq!(app.feed(session, 400).await, json!({ "ok": true, "speechMs": 400, "silenceMs": 0, "live": "Popraw" }));
    assert_eq!(app.ask(MAIN, "hear", vec![session.clone()]).await, json!({ "ok": true, "text": "Popraw testy" }));
    // Its model may not go, the other one may.
    assert_eq!(app.ask(MAIN, "remove", vec![json!("parakeet-redux")]).await, fault("busy"));
    assert_eq!(app.ask(MAIN, "remove", vec![json!("supertonic-3")]).await, json!({ "ok": true }));
    // It never speaks.
    let part = json!({ "text": "a", "language": "pl" });
    assert_eq!(app.ask(MAIN, "say", vec![session.clone(), part]).await, fault("gone"));
    app.ask(MAIN, "close", vec![session.clone()]).await;
    assert_eq!(app.feed(session, 10).await, fault("gone"));
    assert_eq!(app.ask(MAIN, "remove", vec![json!("parakeet-redux")]).await, json!({ "ok": true }));
    assert!(app.told.lock().iter().all(|name| name == "voice:status"), "the page ended it");
}

#[tokio::test(start_paused = true)]
async fn a_session_ends_with_its_window_and_makes_room() {
    let app = app(Value::Null);
    let small = app.open(DESK_CHAT, "dictation").await["session"].clone();
    assert!(small.is_u64());
    assert_eq!(app.open(MAIN, "dictation").await, fault("busy"));
    assert_eq!(app.feed(&small, 10).await, fault("gone"), "the session of another window");
    app.ask(MAIN, "close", vec![small.clone()]).await;
    assert_eq!(app.ctx.voice.sessions.window().as_deref(), Some(DESK_CHAT));
    window_gone(&app.ctx, MAIN, Ended::Hidden);
    assert!(!app.told.lock().iter().any(|name| name == "voice:ended"));
    window_gone(&app.ctx, DESK_CHAT, Ended::Hidden);
    window_gone(&app.ctx, DESK_CHAT, Ended::Hidden);
    assert_eq!(app.told.lock().iter().filter(|name| *name == "voice:ended").count(), 1);
    assert_eq!(app.ctx.voice.sessions.window(), None);
    let opened = app.open(MAIN, "dictation").await;
    assert_eq!(opened["ok"], true);
}

#[tokio::test(start_paused = true)]
async fn what_was_dictated_before_the_window_hid_is_still_told() {
    let app = app(Value::Null);
    let session = app.open(MAIN, "dictation").await["session"].clone();
    app.feed(&session, 400).await;
    window_gone(&app.ctx, MAIN, Ended::Hidden);
    assert_eq!(app.feed(&session, 10).await, fault("gone"), "the microphone is off");
    assert_eq!(app.ask(MAIN, "hear", vec![session.clone()]).await, json!({ "ok": true, "text": "Popraw testy" }));
    app.ask(MAIN, "close", vec![session.clone()]).await;
    assert_eq!(app.ask(MAIN, "hear", vec![session]).await, fault("gone"));

    // A page that loads again asks for nothing, and a conversation has no text to keep.
    let session = app.open(MAIN, "dictation").await["session"].clone();
    app.feed(&session, 400).await;
    page_gone(&app.ctx, MAIN);
    assert_eq!(app.ask(MAIN, "hear", vec![session]).await, fault("gone"));
    app.ask(MAIN, "prepare", vec![json!("talk")]).await;
    let session = app.ask(MAIN, "open", vec![json!("talk")]).await["session"].clone();
    window_gone(&app.ctx, MAIN, Ended::Hidden);
    assert_eq!(app.ask(MAIN, "hear", vec![session]).await, fault("gone"));
}

/// Of the pack `broken` the download fails, of the others it never ends by itself.
struct FailingShelf {
    broken: Pack,
    cancelled: parking_lot::Mutex<Vec<Pack>>,
    stop: tokio::sync::Notify,
}

impl Shelf for FailingShelf {
    fn status(&self) -> unimux_voice::VoiceStatus {
        unimux_voice::VoiceStatus { packs: Vec::new(), is_there: true, languages: Vec::new() }
    }

    fn watch(&self, _: Arc<dyn Fn(unimux_voice::VoiceStatus) + Send + Sync>) {}

    fn fetch(&self, pack: Pack) -> futures::future::BoxFuture<'_, Result<(), Fault>> {
        Box::pin(async move {
            if pack == self.broken {
                return Err(Fault::Network);
            }
            self.stop.notified().await;
            Err(Fault::Cancelled)
        })
    }

    fn cancel(&self, pack: Pack) {
        self.cancelled.lock().push(pack);
        self.stop.notify_one();
    }

    fn remove(&self, _: Pack) -> Result<(), Fault> {
        Ok(())
    }
}

#[tokio::test(start_paused = true)]
async fn a_failed_download_stops_the_others_and_keeps_its_reason() {
    for (packs, others) in [(vec![Pack::Supertonic], vec![]), (vec![Pack::Ultra, Pack::Supertonic], vec![Pack::Ultra])] {
        let shelf = FailingShelf { broken: Pack::Supertonic, cancelled: Default::default(), stop: Default::default() };
        assert_eq!(fetch_all(&shelf, &packs).await, Err(Fault::Network));
        assert_eq!(*shelf.cancelled.lock(), others, "a cancelled one forgets why it failed");
    }
}

#[tokio::test(start_paused = true)]
async fn the_list_of_microphones_takes_no_sound_and_no_model() {
    let app = app(Value::Null);
    let session = app.ask(MAIN, "open", vec![json!("microphones")]).await["session"].clone();
    assert_eq!(app.ctx.voice.sessions.window().as_deref(), Some(MAIN));
    assert_eq!(app.feed(&session, 10).await, fault("gone"));
    assert_eq!(app.ask(MAIN, "hear", vec![session.clone()]).await, fault("gone"));
    app.ask(MAIN, "close", vec![session]).await;
    assert_eq!(app.ctx.voice.sessions.window(), None);
}

#[tokio::test(start_paused = true)]
async fn an_answer_is_read_aloud_without_a_microphone_and_without_the_model_that_hears() {
    let app = app(Value::Null);
    assert_eq!(app.ask(MAIN, "open", vec![json!("read")]).await, fault("missing"));
    assert_eq!(app.ask(MAIN, "prepare", vec![json!("read")]).await, json!({ "ok": true }));
    let ready: Vec<Pack> =
        app.ctx.voice.shelf().status().packs.iter().filter(|p| p.state == PackState::Ready).map(|p| p.id).collect();
    assert_eq!(ready, [Pack::Supertonic]);
    let session = app.ask(MAIN, "open", vec![json!("read")]).await["session"].clone();
    let part = json!({ "text": "Gotowe.", "language": "pl" });
    let say = async || app.ask(MAIN, "say", vec![session.clone(), part.clone()]).await;
    assert_eq!(say().await["ok"], true);
    assert_eq!(app.ctx.voice.sessions.window(), None, "the page may not open the microphone");
    assert_eq!(app.feed(&session, 10).await, fault("gone"));
    assert_eq!(app.ask(MAIN, "hear", vec![session.clone()]).await, fault("gone"));
    // It has the one place, and its files stay.
    assert_eq!(app.open(MAIN, "dictation").await, fault("busy"));
    assert_eq!(app.ask(MAIN, "remove", vec![json!("supertonic-3")]).await, fault("busy"));
    let hushed = async {
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        app.ask(MAIN, "hush", vec![session.clone()]).await;
    };
    assert_eq!(tokio::join!(say(), hushed).0, fault("cancelled"));
    let closed = async {
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        app.ask(MAIN, "close", vec![session.clone()]).await;
    };
    assert_eq!(tokio::join!(say(), closed).0, fault("cancelled"), "nobody waits for the rest of the sentence");
    assert_eq!(say().await, fault("gone"));
    assert_eq!(app.open(MAIN, "dictation").await["ok"], true);
}

#[tokio::test(start_paused = true)]
async fn each_window_may_do_its_part() {
    let app = app(Value::Null);
    for what in ["talk", "microphones", "read"] {
        assert!(is_refused(app.call(DESK_CHAT, "open", vec![json!(what)], None).await), "{what}");
    }
    assert!(is_refused(app.call(DESK_CHAT, "fetch", vec![json!("supertonic-3")], None).await));
    for channel in ["status", "fetch", "prepare", "open", "feed", "hear", "say", "sample", "openMicrophoneSettings"] {
        assert!(is_refused(app.call("detached-1", channel, vec![json!("dictation")], None).await), "{channel}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_conversation_speaks_with_the_chosen_voice() {
    let app = app(json!({ "speed": 2 }));
    assert_eq!(app.ask(MAIN, "sample", vec![json!("m1")]).await, fault("missing"));
    assert_eq!(app.ask(MAIN, "prepare", vec![json!("talk")]).await, json!({ "ok": true }));
    let opened = app.ask(MAIN, "open", vec![json!("talk")]).await;
    let part = |text: &str, language: &str| json!({ "text": text, "language": language });
    let say = async |part: Value| app.call(MAIN, "say", vec![opened["session"].clone(), part], None).await;
    let Ok(Reply::Binary { value, parts }) = say(part("0123456789", "pl")).await else { panic!("no sound") };
    assert_eq!(value, json!({ "ok": true, "pcm": { "$mcBytes": 0 }, "rate": 24_000 }));
    // 60 ms for a character, at twice the pace, in bytes.
    assert_eq!(parts[0].len(), 24_000 * 300 / 1000 * 2);
    for wrong in [part("", "pl"), part(&"a".repeat(MAX_SAY + 1), "pl"), part("a", "xx")] {
        assert!(matches!(say(wrong).await, Err(IpcError::Failed { .. })));
    }
    assert_eq!(app.ask(MAIN, "sample", vec![json!("m1")]).await["rate"], 24_000);
}

#[test]
fn an_agent_speaks_with_its_own_voice_and_an_unknown_one_with_that_of_the_settings() {
    let of = |part: Value| speaker_of(&part, Speaker::F2);
    assert_eq!(of(json!({ "speaker": "m2" })), Speaker::M2);
    for part in [json!({}), json!({ "speaker": "f9" }), json!({ "speaker": 5 }), Value::Null] {
        assert_eq!(of(part), Speaker::F2);
    }
}

#[test]
fn a_language_that_is_none_of_ours_is_left_to_the_model() {
    assert_eq!(["pl", "auto", "uk", ""].map(|said| spoken(&json!(said)).language), ["pl", "auto", "auto", "auto"]);
    assert_eq!(spoken(&Value::Null).language, "auto");
}

#[tokio::test(start_paused = true)]
async fn the_page_knows_the_languages_of_windows_and_whether_a_text_is_doubtful() {
    let app = app_that_hears("Ха купса клей.", Value::Null);
    let languages = unimux_platform::languages();
    let told = app.ask(MAIN, "status", vec![]).await["languages"].clone();
    assert_eq!(told, if languages.is_empty() { Value::Null } else { json!(languages) });
    let session = app.open(MAIN, "dictation").await["session"].clone();
    app.feed(&session, 400).await;
    let hear = async |language: &str| app.ask(MAIN, "hear", vec![session.clone(), json!(language)]).await;
    assert_eq!(hear("pl").await, json!({ "ok": true, "text": "Ха купса клей.", "isDoubtful": true }));
    assert_eq!(hear("auto").await, json!({ "ok": true, "text": "Ха купса клей." }));
}

#[tokio::test(start_paused = true)]
async fn a_cancelled_download_ends_the_preparation_of_all() {
    let app = app(json!({ "hearModel": "parakeet-ultra" }));
    let prepare = app.ask(MAIN, "prepare", vec![json!("talk")]);
    let cancel = async {
        tokio::time::sleep(std::time::Duration::from_millis(700)).await;
        app.ask(MAIN, "cancelFetch", vec![json!("supertonic-3")]).await;
    };
    assert_eq!(tokio::join!(prepare, cancel).0, fault("cancelled"));
    let status = app.ctx.voice.shelf().status();
    assert!(status.packs.iter().all(|p| p.state == PackState::Absent), "{status:?}");
    assert!(status.packs[0].done > 0, "it goes on from there");
}

#[tokio::test]
async fn too_much_sound_is_refused() {
    let app = app(Value::Null);
    for bytes in [3, MAX_FEED + 2] {
        let answer = app.call(MAIN, "feed", vec![json!(1), Value::Null], Some(vec![0; bytes])).await;
        assert!(matches!(answer, Err(IpcError::Failed { .. })), "{bytes}");
    }
}

/// Voice never decides: a permission or a question is answered on the screen alone.
#[test]
fn the_voice_answers_no_request() {
    for source in [include_str!("voice.rs"), include_str!("../voice/session.rs"), include_str!("../voice/mod.rs")] {
        for word in ["respond", "answer_question", "ensure_chat", "ctx.chat"] {
            assert!(!source.contains(word), "{word}");
        }
    }
}
