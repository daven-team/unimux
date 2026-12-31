//! The engine of the app: `unimux-voice` started when it is first needed, and again when it broke down. A request that lost
//! nothing is simply done again; sound that was lost with the program is said once ([`Fault::Engine`]), and the session goes on.

use std::collections::HashMap;
use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use futures::future::BoxFuture;
use parking_lot::Mutex;
use tokio_util::sync::CancellationToken;

use crate::link::{Broken, Link};
use crate::reading;
use crate::shelf::DiskShelf;
use crate::wire::{Ask, HearAt, Line, Told};
use crate::{Engine, Fault, HearModel, Heard, HeardText, Pack, RATE, SAMPLE, Say, Sound, Speech};

/// Loading takes 2 to 4 seconds here; a slow disk and a virus scanner need more.
const LOADS_IN: Duration = Duration::from_secs(90);
/// Every answer may take this long, and half as long again as the sound it is about.
const PATIENCE: Duration = Duration::from_secs(30);
/// Fewer sound rougher; every part of an answer has the same.
const STEPS: i32 = 8;
/// The pace of the model that its makers use, for the speed 1 of the settings.
const PACE: f32 = 1.05;
/// The rate of the model that speaks, for a text without a word.
const VOICE_RATE: u32 = 44_100;

struct Session {
    hear: HearModel,
    /// As it was said last.
    speech: Speech,
    /// The [`Link::number`] it is open in; 0: none.
    link: u64,
    /// Sound of speech that would be lost with the program, in ms.
    sound: u32,
    /// Speech was lost, and [`Engine::hear`] has not said so yet.
    is_lost: bool,
    /// It is a conversation, so it has the voice too: the model that speaks may not go.
    talks: bool,
    /// Ends what is being said.
    quiet: CancellationToken,
}

#[derive(Default)]
struct State {
    link: Option<Arc<Link>>,
    starts: u64,
    sessions: HashMap<u64, Session>,
    sample: CancellationToken,
    /// unimux ends: nothing starts any more.
    is_over: bool,
}

pub(crate) struct Remote {
    program: PathBuf,
    args: Vec<OsString>,
    shelf: Arc<DiskShelf>,
    patience: Duration,
    state: Mutex<State>,
}

impl Remote {
    pub fn new(program: PathBuf, args: Vec<OsString>, shelf: Arc<DiskShelf>) -> Self {
        Self { program, args, shelf, patience: PATIENCE, state: Mutex::default() }
    }

    #[cfg(test)]
    pub fn with_patience(mut self, patience: Duration) -> Self {
        self.patience = patience;
        self
    }

    fn link(&self) -> Result<Arc<Link>, Fault> {
        let mut state = self.state.lock();
        if state.is_over {
            return Err(Fault::Engine);
        }
        if let Some(link) = state.link.as_ref().filter(|link| !link.is_dead()) {
            return Ok(link.clone());
        }
        state.starts += 1;
        let link = Arc::new(Link::start(state.starts, &self.program, &self.args)?);
        state.link = Some(link.clone());
        Ok(link)
    }

    fn hear_at(&self, model: HearModel, speech: &Speech) -> Result<HearAt, Fault> {
        Ok(HearAt { model, folder: self.folder(model.pack(speech))? })
    }

    fn folder(&self, pack: Pack) -> Result<String, Fault> {
        Ok(self.shelf.ready(pack).ok_or(Fault::Missing)?.to_string_lossy().into_owned())
    }

    /// Asks what needs no session, twice when the program ends in between. No model came out of the files of `pack`, or the
    /// program broke down over them two times: then they are looked at again.
    async fn ask(&self, ask: Ask, pack: Pack, limit: Duration) -> Result<(Told, Vec<i16>), Fault> {
        for _ in 0..2 {
            match self.link()?.call(ask.clone(), &[], limit).await {
                Ok((Told::No(no), _)) if Fault::from(no) == Fault::Damaged => return Err(self.shelf.look_again(pack).await),
                Ok((Told::No(no), _)) => return Err(no.into()),
                Ok(reply) => return Ok(reply),
                Err(Broken::Dead) => {}
                Err(Broken::Slow) => return Err(Fault::Engine),
            }
        }
        Err(self.shelf.look_again(pack).await)
    }

    /// The program in which the session is open, opened there anew when it broke down since.
    async fn open_in(&self, session: u64) -> Result<Arc<Link>, Fault> {
        for _ in 0..2 {
            // Before a program starts for nobody.
            self.with(session, |_| ())?;
            let link = self.link()?;
            let (hear, speech, talks) = {
                let mut state = self.state.lock();
                let of = state.sessions.get_mut(&session).ok_or(Fault::Gone)?;
                if of.link == link.number {
                    return Ok(link);
                }
                of.is_lost |= of.sound > 0;
                of.sound = 0;
                (of.hear, of.speech.clone(), of.talks)
            };
            // Without its files the words come at the end, as they always did.
            let live = if talks { None } else { self.hear_at(HearModel::Quick, &speech).ok() };
            let hear = self.hear_at(hear, &speech)?;
            match link.call(Ask::Open { session, hear, speech, live }, &[], self.patience).await {
                Ok((Told::No(no), _)) => return Err(no.into()),
                Ok(_) => match self.state.lock().sessions.get_mut(&session) {
                    Some(of) => {
                        of.link = link.number;
                        return Ok(link);
                    }
                    None => {
                        link.tell(Ask::Close { session });
                        return Err(Fault::Gone);
                    }
                },
                Err(Broken::Dead) => {}
                Err(Broken::Slow) => return Err(Fault::Engine),
            }
        }
        Err(Fault::Engine)
    }

    /// Changes what is known of a session; [`Fault::Gone`] without it.
    fn with<T>(&self, session: u64, change: impl FnOnce(&mut Session) -> T) -> Result<T, Fault> {
        self.state.lock().sessions.get_mut(&session).map(change).ok_or(Fault::Gone)
    }

    /// The program that runs, if one does.
    fn running(&self) -> Option<Arc<Link>> {
        self.state.lock().link.clone().filter(|link| !link.is_dead())
    }

    /// The files of `pack` are about to go: [`Fault::Busy`] when a session needs them, else nothing has them open afterwards.
    pub fn let_go(&self, pack: Pack) -> Result<(), Fault> {
        let mut state = self.state.lock();
        let needs = |of: &Session| {
            let is_live = !of.talks && HearModel::Quick.pack(&of.speech) == pack;
            of.hear.pack(&of.speech) == pack || is_live || (of.talks && pack == Pack::Supertonic)
        };
        if state.sessions.values().any(needs) {
            return Err(Fault::Busy);
        }
        if state.sessions.is_empty()
            && let Some(link) = state.link.take()
        {
            link.kill();
        }
        Ok(())
    }

    async fn feed_all(&self, session: u64, pcm: Vec<i16>) -> Result<Heard, Fault> {
        for _ in 0..2 {
            let link = self.open_in(session).await?;
            let limit = self.patience + sound_time(pcm.len());
            match link.call(Ask::Feed { session }, &pcm, limit).await {
                Ok((Told::Heard { speech, silence, live }, _)) => {
                    self.with(session, |of| of.sound = speech)?;
                    return Ok(Heard { speech_ms: speech, silence_ms: silence, live });
                }
                Ok((Told::No(no), _)) if Fault::from(no) == Fault::Damaged => {
                    let pack = self.with(session, |of| of.hear.pack(&of.speech))?;
                    return Err(self.shelf.look_again(pack).await);
                }
                Ok((Told::No(no), _)) => return Err(no.into()),
                Ok(_) => return Err(Fault::Engine),
                Err(broken) => {
                    let was_lost = self.with(session, |of| {
                        of.is_lost |= of.sound > 0;
                        std::mem::take(&mut of.sound) > 0
                    })?;
                    if was_lost || broken == Broken::Slow {
                        return Err(Fault::Engine);
                    }
                }
            }
        }
        Err(Fault::Engine)
    }

    async fn hear_all(&self, session: u64, speech: Speech) -> Result<HeardText, Fault> {
        let hear = self.with(session, |of| of.hear)?;
        // The small model has other files for the language that was chosen since. When they are not here, what was said is heard
        // as before, and the user looks at it before it goes anywhere.
        let is_other = self.shelf.ready(hear.pack(&speech)).is_none();
        let speech = self.with(session, |of| {
            if !is_other {
                of.speech.clone_from(&speech);
            }
            of.speech.clone()
        })?;
        let at = self.hear_at(hear, &speech)?;
        let link = self.open_in(session).await?;
        let (is_lost, sound, talks) = self.with(session, |of| (std::mem::take(&mut of.is_lost), of.sound, of.talks))?;
        if is_lost {
            return Err(Fault::Engine);
        }
        if sound == 0 {
            return Ok(HeardText::default());
        }
        let limit = self.patience + LOADS_IN / 3 + Duration::from_millis(u64::from(sound)) * 3 / 2;
        let pack = hear.pack(&speech);
        match link.call(Ask::Hear { session, hear: at, speech }, &[], limit).await {
            Ok((Told::Text(text), _)) => {
                // While the agent thinks, the voice for its answer comes.
                if talks
                    && !text.text.is_empty()
                    && let Ok(folder) = self.folder(Pack::Supertonic)
                {
                    link.tell(Ask::LoadVoice { folder });
                }
                Ok(HeardText { is_doubtful: text.is_doubtful || is_other && !text.text.is_empty(), ..text })
            }
            Ok((Told::No(no), _)) if Fault::from(no) == Fault::Damaged => Err(self.shelf.look_again(pack).await),
            Ok((Told::No(no), _)) => Err(no.into()),
            Ok(_) => Err(Fault::Engine),
            Err(_) => {
                // Said here, so not once more.
                self.with(session, |of| of.sound = 0)?;
                Err(Fault::Engine)
            }
        }
    }

    async fn say_all(&self, say: Say) -> Result<Sound, Fault> {
        let quiet =
            if say.session == SAMPLE { self.state.lock().sample.clone() } else { self.with(say.session, |of| of.quiet.clone())? };
        let text = reading::read(&say.text, &say.language);
        if !text.chars().any(char::is_alphanumeric) {
            return Ok(Sound { rate: VOICE_RATE, pcm: Vec::new() });
        }
        // A character is some 70 ms of speech.
        let limit = self.patience + Duration::from_millis(70 * 3 / 2) * text.chars().count() as u32;
        let line = Line {
            text,
            language: say.language,
            voice: say.speaker.number(),
            speed: if say.speed.is_finite() { (say.speed * PACE).clamp(0.5, 2.0) } else { PACE },
            steps: STEPS,
        };
        let ask = Ask::Say { session: say.session, folder: self.folder(Pack::Supertonic)?, line };
        tokio::select! {
            biased;
            () = quiet.cancelled() => Err(Fault::Cancelled),
            said = self.ask(ask, Pack::Supertonic, limit) => match said? {
                (Told::Sound { rate }, pcm) => Ok(Sound { rate, pcm }),
                _ => Err(Fault::Engine),
            },
        }
    }

    #[cfg(test)]
    pub fn pid(&self) -> Option<u32> {
        self.running().map(|link| link.pid())
    }
}

/// One and a half times as long as the sound.
fn sound_time(samples: usize) -> Duration {
    Duration::from_millis(samples as u64 * 1500 / u64::from(RATE))
}

impl Engine for Remote {
    fn warm(&self, hear: HearModel, speech: Speech) -> BoxFuture<'_, Result<(), Fault>> {
        Box::pin(async move {
            let (pack, hear) = (hear.pack(&speech), self.hear_at(hear, &speech)?);
            self.ask(Ask::LoadHear { hear, speech }, pack, LOADS_IN).await.map(|_| ())
        })
    }

    fn open(&self, session: u64, hear: HearModel, speech: Speech, talks: bool) -> BoxFuture<'_, Result<(), Fault>> {
        Box::pin(async move {
            self.folder(hear.pack(&speech))?;
            {
                let mut state = self.state.lock();
                let quiet = CancellationToken::new();
                state.sessions.insert(session, Session { hear, speech, link: 0, sound: 0, is_lost: false, talks, quiet });
            }
            let opened = self.open_in(session).await.map(|_| ());
            if opened.is_err() {
                self.state.lock().sessions.remove(&session);
            }
            opened
        })
    }

    fn feed(&self, session: u64, pcm: Vec<i16>) -> BoxFuture<'_, Result<Heard, Fault>> {
        Box::pin(self.feed_all(session, pcm))
    }

    fn hear(&self, session: u64, speech: Speech) -> BoxFuture<'_, Result<HeardText, Fault>> {
        Box::pin(self.hear_all(session, speech))
    }

    fn forget(&self, session: u64) {
        let _ = self.with(session, |of| (of.sound, of.is_lost) = (0, false));
        if let Some(link) = self.running() {
            link.tell(Ask::Forget { session });
        }
    }

    fn say(&self, say: Say) -> BoxFuture<'_, Result<Sound, Fault>> {
        Box::pin(self.say_all(say))
    }

    fn hush(&self, session: u64) {
        {
            let mut state = self.state.lock();
            let quiet = match state.sessions.get_mut(&session) {
                Some(of) => &mut of.quiet,
                None if session == SAMPLE => &mut state.sample,
                None => return,
            };
            std::mem::take(quiet).cancel();
        }
        if let Some(link) = self.running() {
            link.tell(Ask::Hush { session });
        }
    }

    fn close(&self, session: u64) {
        let of = self.state.lock().sessions.remove(&session);
        if let Some(of) = of {
            of.quiet.cancel();
            if let Some(link) = self.running() {
                link.tell(Ask::Close { session });
            }
        }
    }

    fn end(&self) {
        let link = {
            let mut state = self.state.lock();
            state.is_over = true;
            state.sessions.clear();
            state.link.take()
        };
        if let Some(link) = link {
            link.kill();
        }
    }
}

#[cfg(test)]
#[path = "remote_tests.rs"]
mod tests;
