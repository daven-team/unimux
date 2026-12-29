//! The one session that hears: whose window it is, what it is for, and how it ends. A second one is refused, whichever window
//! asks, so an open microphone always has one place that shows it.

use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::json;
use unimux_ipc::Scope;
use unimux_voice::{Fault, HearModel, Pack};

use crate::context::AppContext;

/// Why a session ended without the page (`voice:ended`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Ended {
    /// The engine broke down.
    Engine,
    /// Its window is hidden or gone, or loads its page again.
    Hidden,
}

/// What a session is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Use {
    Dictation,
    Talk,
    /// Settings read the list of microphones: the page may open one, and no sound goes anywhere.
    Microphones,
}

/// The engine is started again after it broke down; one that breaks down again at once is given up.
const MOST_BREAKS: u32 = 2;

struct Session {
    id: u64,
    /// The window that may use it.
    label: String,
    what: Use,
    hear: HearModel,
    has_key: bool,
    /// How often in a row the engine broke down.
    breaks: u32,
}

/// The session that runs now.
#[derive(Default)]
pub struct Sessions {
    now: Mutex<Option<Session>>,
    /// The number of the last one: none comes again, and 0 is no session ([`unimux_voice::SAMPLE`]).
    last: AtomicU64,
}

impl Sessions {
    /// Takes the one place.
    fn begin(&self, label: &str, what: Use, hear: HearModel) -> Result<u64, Fault> {
        let mut now = self.now.lock();
        if now.is_some() {
            return Err(Fault::Busy);
        }
        let id = self.last.fetch_add(1, Ordering::Relaxed) + 1;
        *now = Some(Session { id, label: label.into(), what, hear, has_key: false, breaks: 0 });
        Ok(id)
    }

    /// What the session `id` of this window is for.
    pub fn of(&self, id: u64, label: &str) -> Result<Use, Fault> {
        let now = self.now.lock();
        now.as_ref().filter(|s| s.id == id && s.label == label).map(|s| s.what).ok_or(Fault::Gone)
    }

    /// The window that may hear the microphone now.
    pub fn window(&self) -> Option<String> {
        self.now.lock().as_ref().map(|s| s.label.clone())
    }

    /// Whether the session that runs needs these files.
    pub fn uses(&self, pack: Pack) -> bool {
        self.now.lock().as_ref().is_some_and(|s| match s.what {
            Use::Dictation => Pack::from(s.hear) == pack,
            Use::Talk => Pack::from(s.hear) == pack || pack == Pack::Supertonic,
            Use::Microphones => false,
        })
    }

    fn end(&self, is_it: impl FnOnce(&Session) -> bool) -> Option<Session> {
        self.now.lock().take_if(|s| is_it(s))
    }

    /// What became of a request to the engine. True: it is broken for good.
    fn note(&self, id: u64, is_broken: bool) -> bool {
        let mut now = self.now.lock();
        let Some(session) = now.as_mut().filter(|s| s.id == id) else { return false };
        session.breaks = if is_broken { session.breaks + 1 } else { 0 };
        session.breaks >= MOST_BREAKS
    }

    /// Whether the session is still there to get its key.
    fn give_key(&self, id: u64) -> bool {
        self.now.lock().as_mut().filter(|s| s.id == id).map(|s| s.has_key = true).is_some()
    }
}

/// Begins a session of this window; the models are there. Gives its number and the key of a conversation.
pub async fn open(ctx: &Arc<AppContext>, label: &str, what: Use) -> Result<(u64, Option<String>), Fault> {
    // The click may be older than the window's way to the tray: a download lay between them.
    if label == crate::windows::MAIN && ctx.background.is_away() {
        return Err(Fault::Gone);
    }
    let settings = super::Settings::of(ctx);
    let sessions = &ctx.voice.sessions;
    let id = sessions.begin(label, what, settings.hear)?;
    if what == Use::Microphones {
        return Ok((id, None));
    }
    let engine = ctx.voice.engine();
    if let Err(fault) = engine.open(id, settings.hear).await {
        sessions.end(|s| s.id == id);
        return Err(fault);
    }
    // The window may have gone meanwhile.
    if sessions.of(id, label).is_err() {
        engine.close(id);
        return Err(Fault::Gone);
    }
    let mut key = None;
    if what == Use::Talk && settings.holds {
        key = super::key::take(ctx, &settings.talk_key, label);
        if key.is_some() && !sessions.give_key(id) {
            super::key::give_back(ctx);
            return Err(Fault::Gone);
        }
    }
    Ok((id, key))
}

/// The page is done with its session.
pub fn close(ctx: &Arc<AppContext>, id: u64, label: &str) {
    if let Some(session) = ctx.voice.sessions.end(|s| s.id == id && s.label == label) {
        clear(ctx, &session);
    }
}

fn clear(ctx: &Arc<AppContext>, session: &Session) {
    if session.what != Use::Microphones {
        ctx.voice.engine().close(session.id);
    }
    if session.has_key {
        super::key::give_back(ctx);
    }
}

fn end_and_tell(ctx: &Arc<AppContext>, session: Option<Session>, why: Ended) {
    let Some(session) = session else { return };
    clear(ctx, &session);
    ctx.events.emit(Scope::Window(session.label), "voice:ended", vec![json!(session.id), json!(why)]);
}

/// The window hides, closes or loads its page again: the microphone is off at once and its session ends.
pub fn window_gone(ctx: &Arc<AppContext>, label: &str, why: Ended) {
    end_and_tell(ctx, ctx.voice.sessions.end(|s| s.label == label), why);
}

/// What the engine answered to a request of the session. One that broke down starts again with the next request; the second time
/// in a row the session ends.
pub fn answered<T>(ctx: &Arc<AppContext>, id: u64, answer: Result<T, Fault>) -> Result<T, Fault> {
    if ctx.voice.sessions.note(id, matches!(answer, Err(Fault::Engine))) {
        end_and_tell(ctx, ctx.voice.sessions.end(|s| s.id == id), Ended::Engine);
    }
    answer
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_session_at_a_time_and_only_for_its_window() {
        let sessions = Sessions::default();
        assert_eq!((sessions.window(), sessions.of(0, "main")), (None, Err(Fault::Gone)));
        let id = sessions.begin("main", Use::Dictation, HearModel::Redux).unwrap();
        assert_ne!(id, unimux_voice::SAMPLE);
        assert_eq!(sessions.begin("desk-chat", Use::Dictation, HearModel::Redux), Err(Fault::Busy));
        assert_eq!(sessions.begin("main", Use::Microphones, HearModel::Redux), Err(Fault::Busy));
        assert_eq!((sessions.of(id, "main"), sessions.of(id, "desk-chat")), (Ok(Use::Dictation), Err(Fault::Gone)));
        assert_eq!(sessions.window().as_deref(), Some("main"));
        assert_eq!([Pack::Ultra, Pack::Redux, Pack::Supertonic].map(|p| sessions.uses(p)), [false, true, false]);
        assert!(sessions.end(|s| s.label == "desk-chat").is_none());
        assert!(sessions.end(|s| s.label == "main").is_some());
        let next = sessions.begin("main", Use::Talk, HearModel::Ultra).unwrap();
        assert!(next > id, "a number never comes again");
        assert_eq!(sessions.of(id, "main"), Err(Fault::Gone));
        assert_eq!([Pack::Ultra, Pack::Redux, Pack::Supertonic].map(|p| sessions.uses(p)), [true, false, true]);
    }

    #[test]
    fn the_engine_may_break_down_once() {
        let sessions = Sessions::default();
        let id = sessions.begin("main", Use::Talk, HearModel::Ultra).unwrap();
        let told = [true, false, true, true].map(|is_broken| sessions.note(id, is_broken));
        assert_eq!(told, [false, false, false, true]);
        assert!(!sessions.note(id + 1, true), "of a session that has ended");
    }
}
