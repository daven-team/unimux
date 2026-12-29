//! Voice (1.3.0): dictation and the spoken conversation. `unimux-voice` hears and speaks; here is who may use it and when:
//! - [`session`] has the one session that runs, and ends it with its window;
//! - [`permission`] says which page may hear the microphone;
//! - [`key`] is the key of a conversation, which works in every program.
//!
//! The channels are in `commands/voice.rs`.

use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

use serde::de::DeserializeOwned;
use serde_json::json;
use unimux_core::dev_overrides::DevOverrides;
use unimux_ipc::{Events, Scope};
use unimux_voice::{Engine, HearModel, Shelf, Speaker, VoiceStatus};

pub mod key;
pub mod permission;
pub mod session;

/// The part of `settings.voice` that counts here, with the defaults of `resolveVoice` (src/shared/voice.ts).
#[derive(Debug, Clone, PartialEq)]
pub struct Settings {
    pub hear: HearModel,
    pub speaker: Speaker,
    pub speed: f32,
    /// The user holds a key to speak.
    pub holds: bool,
    pub talk_key: String,
}

impl Settings {
    pub fn of(ctx: &crate::context::AppContext) -> Self {
        Self::read(&ctx.state.get()["settings"]["voice"])
    }

    fn read(saved: &serde_json::Value) -> Self {
        fn known<T: DeserializeOwned>(value: &serde_json::Value) -> Option<T> {
            serde_json::from_value(value.clone()).ok()
        }
        Self {
            hear: known(&saved["hearModel"]).unwrap_or_default(),
            speaker: known(&saved["speaker"]).unwrap_or_default(),
            speed: known(&saved["speed"]).unwrap_or(1.0),
            holds: saved["mode"] != "free",
            talk_key: known(&saved["talkKey"]).unwrap_or_else(|| "Ctrl+Shift+Space".into()),
        }
    }
}

/// The voice of this run ([`crate::context::AppContext::voice`]).
pub struct Voice {
    events: Arc<Events>,
    models: PathBuf,
    helper: PathBuf,
    /// `MC_FAKE_VOICE`: what the fake hears.
    fake: Option<String>,
    /// Made at the first use: most starts never need it.
    parts: OnceLock<unimux_voice::Voice>,
    pub sessions: session::Sessions,
}

impl Voice {
    pub fn new(overrides: &DevOverrides, events: Arc<Events>) -> Self {
        // Not the folder `unimux`, which may be where the app is installed.
        let models = match &overrides.data_dir {
            Some(data) => data.join("voice"),
            None => unimux_core::home::local_app_data_dir().join("unimux-voice"),
        };
        let beside = std::env::current_exe().ok().and_then(|exe| exe.parent().map(Path::to_path_buf)).unwrap_or_default();
        Self {
            events,
            models,
            helper: beside.join(format!("unimux-voice{}", std::env::consts::EXE_SUFFIX)),
            fake: overrides.fake_voice.clone(),
            parts: OnceLock::new(),
            sessions: Default::default(),
        }
    }

    fn parts(&self) -> &unimux_voice::Voice {
        self.parts.get_or_init(|| {
            let parts = match &self.fake {
                Some(hears) => unimux_voice::fake::fake(hears),
                None => unimux_voice::system(self.models.clone(), self.helper.clone()),
            };
            let events = self.events.clone();
            parts.0.watch(Arc::new(move |status: VoiceStatus| {
                events.emit(Scope::Broadcast, "voice:status", vec![json!(status)]);
            }));
            parts
        })
    }

    /// The models on the disk. Every change of them goes to the pages (`voice:status`).
    pub fn shelf(&self) -> Arc<dyn Shelf> {
        self.parts().0.clone()
    }

    pub fn engine(&self) -> Arc<dyn Engine> {
        self.parts().1.clone()
    }

    /// unimux ends.
    fn end(&self) {
        if let Some((_, engine)) = self.parts.get() {
            engine.end();
        }
    }

    /// Ends the engine with unimux.
    pub fn end_with(ctx: &Arc<crate::context::AppContext>) {
        let weak = Arc::downgrade(ctx);
        ctx.lifecycle.on_exit(move || {
            if let Some(ctx) = weak.upgrade() {
                ctx.voice.end();
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_settings_have_the_defaults_of_the_page() {
        let read = |saved| {
            let s = Settings::read(&saved);
            (s.hear, s.speaker, s.speed, s.holds, s.talk_key)
        };
        let of = |key: &str| key.to_string();
        assert_eq!(read(json!(null)), (HearModel::Ultra, Speaker::F1, 1.0, true, of("Ctrl+Shift+Space")));
        let saved =
            json!({ "hearModel": "parakeet-redux", "speaker": "m2", "speed": 1.25, "mode": "free", "talkKey": "Ctrl+Shift+F9" });
        assert_eq!(read(saved), (HearModel::Redux, Speaker::M2, 1.25, false, of("Ctrl+Shift+F9")));
    }
}
