//! What the app asks of the voice, and the types it shares with the page (`src/shared/voice.ts` is their twin).

use std::sync::Arc;

use futures::future::BoxFuture;
use serde::{Deserialize, Serialize};

use crate::steer;

/// The samples of the microphone in a second: mono, i16.
pub const RATE: u32 = 16_000;
/// The longest speech of one turn; what comes after it is dropped.
pub const MAX_SPEECH_MS: u32 = 5 * 60 * 1000;
/// What is kept of the sound before somebody speaks.
pub const KEPT_BEFORE_MS: u32 = 500;
/// The longest text of one [`Say`], in characters.
pub const MAX_SAY: usize = 600;
/// The session of a sample of a voice: it is never opened.
pub const SAMPLE: u64 = 0;
/// The language of a speech when nobody says which: the model finds out by itself.
pub const AUTO: &str = "auto";

/// A model that hears.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum HearModel {
    #[default]
    #[serde(rename = "parakeet-ultra")]
    Ultra,
    #[serde(rename = "parakeet-redux")]
    Redux,
    /// A small one for every few languages. It also writes the words of a dictation while they are said, whichever model hears.
    #[serde(rename = "quick")]
    Quick,
}

impl HearModel {
    /// The model of a user who chose none. For Polish the small one hears as well as the big one and short sentences better, in
    /// a sixth of the memory; in our other languages the big one makes a third fewer mistakes.
    pub fn best_for(speech: &Speech) -> HearModel {
        if steer::main_language(speech) == Some("pl") { HearModel::Quick } else { HearModel::Ultra }
    }

    /// Its files for what the user speaks.
    pub fn pack(self, speech: &Speech) -> Pack {
        match self {
            HearModel::Ultra => Pack::Ultra,
            HearModel::Redux => Pack::Redux,
            HearModel::Quick => match steer::main_language(speech) {
                Some("pl") => Pack::QuickPl,
                Some("es" | "pt") => Pack::QuickEsPt,
                Some("de" | "fr") => Pack::QuickDeFr,
                _ => Pack::QuickEn,
            },
        }
    }
}

/// A voice of the model that speaks.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Speaker {
    F1,
    #[default]
    F2,
    M1,
    M2,
}

impl Speaker {
    /// Its number in the model.
    pub fn number(self) -> i32 {
        match self {
            Speaker::F1 => 4,
            Speaker::F2 => 0,
            Speaker::M1 => 8,
            Speaker::M2 => 5,
        }
    }
}

/// What is fetched as one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Pack {
    #[serde(rename = "parakeet-ultra")]
    Ultra,
    #[serde(rename = "parakeet-redux")]
    Redux,
    #[serde(rename = "supertonic-3")]
    Supertonic,
    #[serde(rename = "quick-pl")]
    QuickPl,
    #[serde(rename = "quick-en")]
    QuickEn,
    #[serde(rename = "quick-es-pt")]
    QuickEsPt,
    #[serde(rename = "quick-de-fr")]
    QuickDeFr,
}

impl Pack {
    pub const ALL: [Pack; 7] =
        [Pack::Ultra, Pack::Redux, Pack::Supertonic, Pack::QuickPl, Pack::QuickEn, Pack::QuickEsPt, Pack::QuickDeFr];
}

/// Why something did not work (`VoiceFault`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fault {
    Network,
    /// `missing`: the bytes the disk lacks.
    Disk {
        missing: u64,
    },
    Damaged,
    /// A model is not there.
    Missing,
    /// The engine broke down or takes too long.
    Engine,
    /// This build has no engine.
    NoEngine,
    Cancelled,
    /// Another session runs, or a session uses it.
    Busy,
    /// The session has ended.
    Gone,
}

impl Fault {
    /// As the page has it.
    pub fn as_str(self) -> &'static str {
        match self {
            Fault::Network => "network",
            Fault::Disk { .. } => "disk",
            Fault::Damaged => "damaged",
            Fault::Missing => "missing",
            Fault::Engine => "engine",
            Fault::NoEngine => "noEngine",
            Fault::Cancelled => "cancelled",
            Fault::Busy => "busy",
            Fault::Gone => "gone",
        }
    }
}

impl Serialize for Fault {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.as_str())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PackState {
    /// With `done` over 0: a download that was broken off and goes on from there.
    Absent,
    Waiting,
    Loading,
    Checking,
    Ready,
}

/// `VoicePack`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackStatus {
    pub id: Pack,
    /// The size on the disk.
    pub bytes: u64,
    pub done: u64,
    pub state: PackState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fault: Option<Fault>,
}

/// `VoiceStatus`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceStatus {
    pub packs: Vec<PackStatus>,
    /// The program `unimux-voice` is installed.
    pub is_there: bool,
    /// The languages of Windows (BCP 47): the preferred first, then the region. Empty: nobody knows. The app fills it.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub languages: Vec<String>,
}

/// The speech that runs now (0: none), from its first sound to its last, and the silence after it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Heard {
    pub speech_ms: u32,
    pub silence_ms: u32,
    /// The words so far while somebody dictates; [`Engine::hear`] has the ones that count.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub live: Option<String>,
}

/// Mono.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sound {
    pub rate: u32,
    pub pcm: Vec<i16>,
}

/// A part of an answer to speak.
#[derive(Debug, Clone, PartialEq)]
pub struct Say {
    /// [`SAMPLE`]: of no session.
    pub session: u64,
    pub text: String,
    /// `pl`, `en`, `de`, `es`, `fr` or `pt`.
    pub language: String,
    pub speaker: Speaker,
    /// 0.75 to 2.
    pub speed: f32,
}

/// What the user speaks.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Speech {
    /// [`AUTO`], or one of [`Say::language`]: the model is held to it.
    pub language: String,
    /// [`VoiceStatus::languages`]: what [`AUTO`] prefers.
    pub system: Vec<String>,
}

impl Speech {
    /// The model finds out by itself, and nobody knows more.
    pub fn auto() -> Self {
        Self { language: AUTO.into(), system: Vec::new() }
    }
}

/// The text of what somebody said.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct HeardText {
    pub text: String,
    /// It has letters of another language than the one the user speaks, also after a second try.
    pub is_doubtful: bool,
}

impl From<&str> for HeardText {
    fn from(text: &str) -> Self {
        Self { text: text.into(), is_doubtful: false }
    }
}

/// Hears and speaks. Numbers of sessions come from the app and never come again.
pub trait Engine: Send + Sync {
    /// Loads the model that hears, so that the first word is quick.
    fn warm(&self, hear: HearModel, speech: Speech) -> BoxFuture<'_, Result<(), Fault>>;
    /// Does not wait for a model. `talks`: a conversation, which needs the voice too; else a dictation, whose words are told
    /// while they are said ([`Heard::live`]) when the small model is on the disk.
    fn open(&self, session: u64, hear: HearModel, speech: Speech, talks: bool) -> BoxFuture<'_, Result<(), Fault>>;
    /// Sound of the microphone at [`RATE`].
    fn feed(&self, session: u64, pcm: Vec<i16>) -> BoxFuture<'_, Result<Heard, Fault>>;
    /// The text of all sound since the last [`Engine::forget`]; keeps the sound. What was heard
    /// already while the user spoke stays, also when `speech` is another one now.
    fn hear(&self, session: u64, speech: Speech) -> BoxFuture<'_, Result<HeardText, Fault>>;
    fn forget(&self, session: u64);
    fn say(&self, say: Say) -> BoxFuture<'_, Result<Sound, Fault>>;
    /// A [`Engine::say`] under way answers [`Fault::Cancelled`].
    fn hush(&self, session: u64);
    fn close(&self, session: u64);
    /// unimux ends, also for an update that replaces the program: nothing of it may run on.
    fn end(&self) {}
}

/// The models on the disk.
pub trait Shelf: Send + Sync {
    fn status(&self) -> VoiceStatus;
    /// Who is told of every change, at most 5 times a second. The one before is told no more.
    fn watch(&self, tell: Arc<dyn Fn(VoiceStatus) + Send + Sync>);
    /// Ends when the pack is ready, failed or cancelled. Two at once for the same pack are one download.
    fn fetch(&self, pack: Pack) -> BoxFuture<'_, Result<(), Fault>>;
    /// Keeps the part that is there.
    fn cancel(&self, pack: Pack);
    fn remove(&self, pack: Pack) -> Result<(), Fault>;
}

/// The two that belong together.
pub type Voice = (Arc<dyn Shelf>, Arc<dyn Engine>);

/// `bytes` of every pack: its files together.
pub fn bytes_of(pack: Pack) -> u64 {
    crate::models::bytes_of(pack)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_page_reads_the_status() {
        let pack = |state, done, fault| PackStatus { id: Pack::Ultra, bytes: 10, done, state, fault };
        let mut status = VoiceStatus {
            packs: vec![pack(PackState::Ready, 10, None), pack(PackState::Absent, 4, Some(Fault::Disk { missing: 7 }))],
            is_there: true,
            languages: Vec::new(),
        };
        let ready = json!({ "id": "parakeet-ultra", "bytes": 10, "done": 10, "state": "ready" });
        let broken = json!({ "id": "parakeet-ultra", "bytes": 10, "done": 4, "state": "absent", "fault": "disk" });
        assert_eq!(serde_json::to_value(&status).unwrap(), json!({ "packs": [ready, broken], "isThere": true }));
        (status.packs, status.languages) = (Vec::new(), vec!["uk".into(), "pl-PL".into()]);
        assert_eq!(serde_json::to_value(status).unwrap(), json!({ "packs": [], "isThere": true, "languages": ["uk", "pl-PL"] }));
        assert_eq!(
            serde_json::to_value(Heard { speech_ms: 1, silence_ms: 2, live: None }).unwrap(),
            json!({ "speechMs": 1, "silenceMs": 2 })
        );
    }

    #[test]
    fn the_small_model_has_other_files_for_other_languages_and_is_the_first_choice_for_polish() {
        let of = |language: &str, system: &[&str]| {
            let speech = Speech { language: language.into(), system: system.iter().map(|tag| tag.to_string()).collect() };
            (HearModel::best_for(&speech), HearModel::Quick.pack(&speech))
        };
        assert_eq!(of("pl", &["de-DE"]), (HearModel::Quick, Pack::QuickPl));
        assert_eq!(of(AUTO, &["uk", "pl-PL", "en-US"]), (HearModel::Quick, Pack::QuickPl));
        assert_eq!(of("en", &["pl-PL"]), (HearModel::Ultra, Pack::QuickEn));
        assert_eq!((of("es", &[]).1, of("pt", &[]).1), (Pack::QuickEsPt, Pack::QuickEsPt));
        assert_eq!((of("de", &[]).1, of("fr", &[]).1), (Pack::QuickDeFr, Pack::QuickDeFr));
        assert_eq!(of(AUTO, &[]), (HearModel::Ultra, Pack::QuickEn));
        assert_eq!(HearModel::Redux.pack(&Speech::auto()), Pack::Redux);
    }

    #[test]
    fn the_names_are_those_of_the_settings() {
        let of = |text: &str| -> (Option<HearModel>, Option<Speaker>, Option<Pack>) {
            let value = json!(text);
            (
                serde_json::from_value(value.clone()).ok(),
                serde_json::from_value(value.clone()).ok(),
                serde_json::from_value(value).ok(),
            )
        };
        assert_eq!(of("parakeet-ultra"), (Some(HearModel::Ultra), None, Some(Pack::Ultra)));
        assert_eq!(of("parakeet-redux"), (Some(HearModel::Redux), None, Some(Pack::Redux)));
        assert_eq!(of("quick"), (Some(HearModel::Quick), None, None));
        assert_eq!(of("supertonic-3"), (None, None, Some(Pack::Supertonic)));
        assert_eq!(["f1", "f2", "m1", "m2"].map(|name| of(name).1.unwrap().number()), [4, 0, 8, 5]);
    }
}
