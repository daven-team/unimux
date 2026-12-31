//! The one session that hears: whose window it is, what it is for, and how it ends. A second one is refused, whichever window
//! asks, so an open microphone always has one place that shows it. Dictation in a window that hides hears nothing more, but
//! stays a while beside the next one: the page still fetches the text of what was said.

use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::json;
use unimux_ipc::Scope;
use unimux_voice::{Fault, HearModel, Pack, SAMPLE, Speech};

use crate::context::AppContext;

/// Why a session ended without the page (`voice:ended`). `Hidden` of dictation: its text is still there until the page closes it.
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
    /// An answer is read aloud. Nothing hears.
    Read,
}

impl Use {
    /// The files it cannot do without.
    pub fn needs(self, hear: HearModel, speech: &Speech) -> Vec<Pack> {
        match self {
            Use::Dictation => vec![hear.pack(speech)],
            Use::Talk => vec![hear.pack(speech), Pack::Supertonic],
            Use::Read => vec![Pack::Supertonic],
            Use::Microphones => Vec::new(),
        }
    }

    /// Whether the engine hears for it, and so has a session too.
    pub fn hears(self) -> bool {
        matches!(self, Use::Dictation | Use::Talk)
    }
}

/// The engine is started again after it broke down; one that breaks down again at once is given up.
const MOST_BREAKS: u32 = 2;

/// How long the text of a hidden window waits for its page. Writing five minutes down takes a part of it on a slow computer.
const TEXT_KEPT: Duration = Duration::from_secs(120);

struct Session {
    id: u64,
    /// The window that may use it.
    label: String,
    what: Use,
    /// The files it needs.
    packs: Vec<Pack>,
    has_key: bool,
    /// How often in a row the engine broke down.
    breaks: u32,
    /// Its window is hidden: only its text may still be fetched.
    is_left: bool,
}

/// The session that runs now, and those of hidden windows whose text is not fetched yet.
#[derive(Default)]
pub struct Sessions {
    all: Mutex<Vec<Session>>,
    /// The number of the last one: none comes again, and 0 is no session ([`unimux_voice::SAMPLE`]).
    last: AtomicU64,
}

impl Sessions {
    /// Takes the one place.
    fn begin(&self, label: &str, what: Use, packs: Vec<Pack>) -> Result<u64, Fault> {
        let mut all = self.all.lock();
        if all.iter().any(|s| !s.is_left) {
            return Err(Fault::Busy);
        }
        let id = self.last.fetch_add(1, Ordering::Relaxed) + 1;
        all.push(Session { id, label: label.into(), what, packs, has_key: false, breaks: 0, is_left: false });
        Ok(id)
    }

    /// What the session `id` of this window is for.
    pub fn of(&self, id: u64, label: &str) -> Result<Use, Fault> {
        self.all.lock().iter().find(|s| s.id == id && s.label == label).map(|s| s.what).ok_or(Fault::Gone)
    }

    /// Whether the session takes sound: its window is not hidden.
    pub fn hears(&self, id: u64) -> bool {
        self.all.lock().iter().any(|s| s.id == id && !s.is_left)
    }

    /// The window that may hear the microphone now.
    pub fn window(&self) -> Option<String> {
        self.all.lock().iter().find(|s| !s.is_left && s.what != Use::Read).map(|s| s.label.clone())
    }

    /// Whether a session needs these files.
    pub fn uses(&self, pack: Pack) -> bool {
        self.all.lock().iter().any(|s| s.packs.contains(&pack))
    }

    fn end(&self, is_it: impl Fn(&Session) -> bool) -> Option<Session> {
        let mut all = self.all.lock();
        let at = all.iter().position(is_it)?;
        Some(all.remove(at))
    }

    /// The window of the dictation that runs is hidden. Gives its number, once.
    fn leave(&self, label: &str) -> Option<u64> {
        let mut all = self.all.lock();
        let session = all.iter_mut().find(|s| s.label == label && s.what == Use::Dictation && !s.is_left)?;
        session.is_left = true;
        Some(session.id)
    }

    /// What became of a request to the engine. True: it is broken for good.
    fn note(&self, id: u64, is_broken: bool) -> bool {
        let mut all = self.all.lock();
        let Some(session) = all.iter_mut().find(|s| s.id == id) else { return false };
        session.breaks = if is_broken { session.breaks + 1 } else { 0 };
        session.breaks >= MOST_BREAKS
    }

    /// Whether the session is still there to get its key.
    fn give_key(&self, id: u64) -> bool {
        self.all.lock().iter_mut().find(|s| s.id == id).map(|s| s.has_key = true).is_some()
    }
}

/// Begins a session of this window; the models are there. Gives its number and the key of a conversation.
pub async fn open(ctx: &Arc<AppContext>, label: &str, what: Use, speech: Speech) -> Result<(u64, Option<String>), Fault> {
    // The click may be older than the window's way to the tray: a download lay between them.
    if label == crate::windows::MAIN && ctx.background.is_away() {
        return Err(Fault::Gone);
    }
    let settings = super::Settings::of(ctx);
    let sessions = &ctx.voice.sessions;
    let hear = settings.hear(&speech);
    let id = sessions.begin(label, what, what.needs(hear, &speech))?;
    if !what.hears() {
        return Ok((id, None));
    }
    let engine = ctx.voice.engine();
    if let Err(fault) = engine.open(id, hear, speech, what == Use::Talk).await {
        sessions.end(|s| s.id == id);
        return Err(fault);
    }
    // The window may have gone meanwhile.
    if !sessions.hears(id) {
        sessions.end(|s| s.id == id);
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
    match session.what {
        Use::Dictation | Use::Talk => ctx.voice.engine().close(session.id),
        Use::Read => ctx.voice.engine().hush(SAMPLE),
        Use::Microphones => {}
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

/// The window hides, closes or loads its page again: it hears nothing from now on. A conversation ends; of dictation the page
/// may still fetch the text, and closes it then.
pub fn window_gone(ctx: &Arc<AppContext>, label: &str, why: Ended) {
    let Some(id) = ctx.voice.sessions.leave(label) else {
        return end_and_tell(ctx, ctx.voice.sessions.end(|s| s.label == label && !s.is_left), why);
    };
    ctx.events.emit(Scope::Window(label.into()), "voice:ended", vec![json!(id), json!(why)]);
    let weak = Arc::downgrade(ctx);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(TEXT_KEPT).await;
        if let Some(ctx) = weak.upgrade() {
            forget_left(&ctx, |s| s.id == id);
        }
    });
}

/// A page that is gone fetches no text any more.
pub fn page_gone(ctx: &Arc<AppContext>, label: &str) {
    window_gone(ctx, label, Ended::Hidden);
    forget_left(ctx, |s| s.label == label);
}

fn forget_left(ctx: &Arc<AppContext>, is_it: impl Fn(&Session) -> bool) {
    while let Some(session) = ctx.voice.sessions.end(|s| s.is_left && is_it(s)) {
        clear(ctx, &session);
    }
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
        let id = sessions.begin("main", Use::Dictation, Use::Dictation.needs(HearModel::Redux, &Speech::auto())).unwrap();
        assert_ne!(id, unimux_voice::SAMPLE);
        assert_eq!(
            sessions.begin("desk-chat", Use::Dictation, Use::Dictation.needs(HearModel::Redux, &Speech::auto())),
            Err(Fault::Busy)
        );
        assert_eq!(
            sessions.begin("main", Use::Microphones, Use::Microphones.needs(HearModel::Redux, &Speech::auto())),
            Err(Fault::Busy)
        );
        assert_eq!((sessions.of(id, "main"), sessions.of(id, "desk-chat")), (Ok(Use::Dictation), Err(Fault::Gone)));
        assert_eq!(sessions.window().as_deref(), Some("main"));
        assert_eq!([Pack::Ultra, Pack::Redux, Pack::Supertonic].map(|p| sessions.uses(p)), [false, true, false]);
        assert!(sessions.end(|s| s.label == "desk-chat").is_none());
        assert!(sessions.end(|s| s.label == "main").is_some());
        let next = sessions.begin("main", Use::Talk, Use::Talk.needs(HearModel::Ultra, &Speech::auto())).unwrap();
        assert!(next > id, "a number never comes again");
        assert_eq!(sessions.of(id, "main"), Err(Fault::Gone));
        assert_eq!([Pack::Ultra, Pack::Redux, Pack::Supertonic].map(|p| sessions.uses(p)), [true, false, true]);
    }

    #[test]
    fn a_hidden_dictation_keeps_its_text_but_hears_nothing_and_makes_room() {
        let sessions = Sessions::default();
        let id = sessions.begin("desk-chat", Use::Dictation, Use::Dictation.needs(HearModel::Ultra, &Speech::auto())).unwrap();
        assert_eq!((sessions.leave("main"), sessions.leave("desk-chat"), sessions.leave("desk-chat")), (None, Some(id), None));
        assert_eq!((sessions.hears(id), sessions.window()), (false, None));
        assert_eq!(sessions.of(id, "desk-chat"), Ok(Use::Dictation));
        assert!(sessions.uses(Pack::Ultra), "its model may not go yet");
        let next = sessions.begin("main", Use::Talk, Use::Talk.needs(HearModel::Ultra, &Speech::auto())).unwrap();
        assert_eq!((sessions.hears(next), sessions.window().as_deref()), (true, Some("main")));
        assert_eq!(sessions.leave("main"), None, "a conversation just ends");
    }

    #[test]
    fn the_engine_may_break_down_once() {
        let sessions = Sessions::default();
        let id = sessions.begin("main", Use::Talk, Use::Talk.needs(HearModel::Ultra, &Speech::auto())).unwrap();
        let told = [true, false, true, true].map(|is_broken| sessions.note(id, is_broken));
        assert_eq!(told, [false, false, false, true]);
        assert!(!sessions.note(id + 1, true), "of a session that has ended");
    }
}
