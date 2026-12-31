//! `window.mc.voice`. Who may call what: the main window everything, a detached one nothing, the small chat what the guard
//! lists, and there only to dictate.

use std::future::Future;
use std::sync::Arc;

use futures::StreamExt;
use futures::stream::FuturesUnordered;
use serde::Deserialize;
use serde_json::{Value, json};
use unimux_core::i18n::{is_language, translate};
use unimux_ipc::{Call, IpcError, Reply, RouterBuilder, binary};
use unimux_voice::{AUTO, Fault, HearModel, MAX_SAY, Pack, PackState, SAMPLE, Say, Shelf, Sound, Speaker, Speech};

use crate::commands::os::language;
use crate::context::AppContext;
use crate::voice::session::{self, Use};
use crate::voice::{Settings, Voice, speech};
use crate::windows::MAIN;

/// Most bytes of one `voice:feed` (`MAX_FEED` in src/shared/voice.ts).
const MAX_FEED: usize = 1024 * 1024;

/// Where the system lets programs hear the microphone. Never an address of the page.
const MICROPHONE_SETTINGS: &str = if cfg!(target_os = "macos") {
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
} else {
    "ms-settings:privacy-microphone"
};

/// `VoiceResult` of a refusal.
fn refused(fault: Fault) -> Value {
    let mut answer = json!({ "ok": false, "fault": fault });
    if let Fault::Disk { missing } = fault {
        answer["missingBytes"] = json!(missing);
    }
    answer
}

/// `VoiceResult`, with the fields of `more`.
fn result<T>(answer: Result<T, Fault>, more: impl FnOnce(T) -> Value) -> Reply {
    Reply::Json(match answer {
        Ok(value) => {
            let mut answer = more(value);
            answer["ok"] = json!(true);
            answer
        }
        Err(fault) => refused(fault),
    })
}

fn sound(answer: Result<Sound, Fault>) -> Reply {
    match answer {
        Ok(Sound { rate, pcm }) => Reply::Binary {
            value: json!({ "ok": true, "pcm": binary::part(0), "rate": rate }),
            parts: vec![pcm.iter().flat_map(|sample| sample.to_le_bytes()).collect()],
        },
        Err(fault) => Reply::Json(refused(fault)),
    }
}

/// Fetches what is missing of these at once. When one fails the others stop too: without it they are of no use.
async fn fetch_all(shelf: &dyn Shelf, packs: &[Pack]) -> Result<(), Fault> {
    let mut runs: FuturesUnordered<_> = packs.iter().map(|&pack| async move { (pack, shelf.fetch(pack).await) }).collect();
    let mut running = packs.to_vec();
    let mut answer = Ok(());
    while let Some((pack, done)) = runs.next().await {
        running.retain(|other| *other != pack);
        if answer.is_ok() && done.is_err() {
            answer = done;
            // Not the one that failed: a cancelled one forgets why, and Settings would have nothing to say.
            running.iter().for_each(|pack| shelf.cancel(*pack));
        }
    }
    answer
}

/// Those of `packs` that are not on the disk yet.
fn missing(shelf: &dyn Shelf, packs: &[Pack]) -> Result<Vec<Pack>, Fault> {
    let status = shelf.status();
    if !status.is_there {
        return Err(Fault::NoEngine);
    }
    let is_ready = |pack: &Pack| status.packs.iter().any(|p| p.id == *pack && p.state == PackState::Ready);
    Ok(packs.iter().copied().filter(|pack| !is_ready(pack)).collect())
}

async fn status(ctx: Arc<AppContext>, _: Call) -> Result<Reply, IpcError> {
    Ok(json!(ctx.voice.status()).into())
}

async fn fetch(ctx: Arc<AppContext>, call: Call) -> Result<Reply, IpcError> {
    let pack = call.arg_as::<Pack>(0)?;
    let shelf = ctx.voice.shelf();
    let answer = match missing(&*shelf, &[pack]) {
        Ok(packs) => fetch_all(&*shelf, &packs).await,
        Err(fault) => Err(fault),
    };
    Ok(result(answer, |()| json!({})))
}

async fn cancel_fetch(ctx: Arc<AppContext>, call: Call) -> Result<Reply, IpcError> {
    ctx.voice.shelf().cancel(call.arg_as(0)?);
    Ok(Value::Null.into())
}

async fn remove(ctx: Arc<AppContext>, call: Call) -> Result<Reply, IpcError> {
    let pack = call.arg_as::<Pack>(0)?;
    if ctx.voice.sessions.uses(pack) {
        return Ok(refused(Fault::Busy).into());
    }
    let shelf = ctx.voice.shelf();
    let answer = tokio::task::spawn_blocking(move || shelf.remove(pack)).await.unwrap_or(Err(Fault::Engine));
    Ok(result(answer, |()| json!({})))
}

async fn prepare(ctx: Arc<AppContext>, call: Call) -> Result<Reply, IpcError> {
    let what = call.arg_as::<Use>(0)?;
    if what == Use::Microphones {
        return Err(call.fail("nothing to prepare"));
    }
    let settings = Settings::of(&ctx);
    let speech = settings.speech();
    let hear = settings.hear(&speech);
    let shelf = ctx.voice.shelf();
    let answer = async { fetch_all(&*shelf, &missing(&*shelf, &what.needs(hear, &speech))?).await }.await;
    if answer.is_ok() {
        // The words of a dictation while they are said: 32 MB more for one of the big models, and nobody waits for them. Nor for
        // the models: the session loads them, and the user can stop at any time.
        let live = HearModel::Quick.pack(&speech);
        if what == Use::Dictation && missing(&*shelf, &[live]).is_ok_and(|packs| !packs.is_empty()) {
            tokio::spawn(async move { shelf.fetch(live).await });
        }
    }
    Ok(result(answer, |()| json!({})))
}

/// What the user speaks, as the page says it (`speechLanguage`).
fn spoken(said: &Value) -> Speech {
    speech(said.as_str().filter(|code| is_language(code)).unwrap_or(AUTO).into())
}

async fn open(ctx: Arc<AppContext>, call: Call) -> Result<Reply, IpcError> {
    let what = call.arg_as::<Use>(0)?;
    let label = &call.caller.label;
    // The small chat closes when it loses the focus: no place for a conversation.
    if label != MAIN && what != Use::Dictation {
        return Err(IpcError::Refused { command: call.command });
    }
    let speech = spoken(call.arg(1));
    let answer = match missing(&*ctx.voice.shelf(), &what.needs(Settings::of(&ctx).hear(&speech), &speech)) {
        // The list of microphones needs no engine.
        _ if what == Use::Microphones => session::open(&ctx, label, what, speech).await,
        Ok(packs) if packs.is_empty() => session::open(&ctx, label, what, speech).await,
        Ok(_) => Err(Fault::Missing),
        Err(fault) => Err(fault),
    };
    Ok(result(answer, |(session, key)| json!({ "session": session, "key": key })))
}

/// The number of the session a call is about, when it is one of its window that hears.
fn hearing(ctx: &AppContext, call: &Call) -> Result<Result<u64, Fault>, IpcError> {
    let id = call.arg_as::<u64>(0)?;
    Ok(match ctx.voice.sessions.of(id, &call.caller.label) {
        Ok(what) if !what.hears() => Err(Fault::Gone),
        answer => answer.map(|_| id),
    })
}

async fn feed(ctx: Arc<AppContext>, call: Call) -> Result<Reply, IpcError> {
    let body = call.body.as_deref().unwrap_or_default();
    if body.len() > MAX_FEED || !body.len().is_multiple_of(2) {
        return Err(call.fail(format!("{} bytes of sound", body.len())));
    }
    let answer = match hearing(&ctx, &call)? {
        Ok(id) if !ctx.voice.sessions.hears(id) => Err(Fault::Gone),
        Ok(id) => {
            let pcm = body.as_chunks().0.iter().map(|b| i16::from_le_bytes(*b)).collect();
            session::answered(&ctx, id, ctx.voice.engine().feed(id, pcm).await)
        }
        Err(fault) => Err(fault),
    };
    Ok(result(answer, |heard| json!(heard)))
}

async fn hear(ctx: Arc<AppContext>, call: Call) -> Result<Reply, IpcError> {
    let answer = match hearing(&ctx, &call)? {
        Ok(id) => session::answered(&ctx, id, ctx.voice.engine().hear(id, spoken(call.arg(1))).await),
        Err(fault) => Err(fault),
    };
    Ok(result(answer, |heard| {
        if heard.is_doubtful { json!({ "text": heard.text, "isDoubtful": true }) } else { json!({ "text": heard.text }) }
    }))
}

async fn forget(ctx: Arc<AppContext>, call: Call) -> Result<Reply, IpcError> {
    if let Ok(id) = hearing(&ctx, &call)? {
        ctx.voice.engine().forget(id);
    }
    Ok(Value::Null.into())
}

/// The voice of the agent that speaks, else the one of the settings.
fn speaker_of(part: &Value, chosen: Speaker) -> Speaker {
    Speaker::deserialize(&part["speaker"]).unwrap_or(chosen)
}

async fn say(ctx: Arc<AppContext>, call: Call) -> Result<Reply, IpcError> {
    let part = call.arg(1);
    let text = part["text"].as_str().unwrap_or_default().to_string();
    let language = part["language"].as_str().unwrap_or_default().to_string();
    if text.trim().is_empty() || text.chars().count() > MAX_SAY || !is_language(&language) {
        return Err(call.fail("no text to say"));
    }
    let id = call.arg_as::<u64>(0)?;
    let session = match ctx.voice.sessions.of(id, &call.caller.label) {
        Ok(Use::Talk) => id,
        // Nothing hears, so the engine has no session for it: that would load the model that does.
        Ok(Use::Read) => SAMPLE,
        _ => return Ok(refused(Fault::Gone).into()),
    };
    let settings = Settings::of(&ctx);
    let say = Say { session, text, language, speaker: speaker_of(part, settings.speaker), speed: settings.speed };
    Ok(sound(session::answered(&ctx, id, ctx.voice.engine().say(say).await)))
}

async fn hush(ctx: Arc<AppContext>, call: Call) -> Result<Reply, IpcError> {
    let id = call.arg_as::<u64>(0)?;
    match ctx.voice.sessions.of(id, &call.caller.label) {
        Ok(Use::Read) => ctx.voice.engine().hush(SAMPLE),
        Ok(what) if what.hears() => ctx.voice.engine().hush(id),
        _ => {}
    }
    Ok(Value::Null.into())
}

async fn sample(ctx: Arc<AppContext>, call: Call) -> Result<Reply, IpcError> {
    let speaker = call.arg_as::<Speaker>(0)?;
    match missing(&*ctx.voice.shelf(), &[Pack::Supertonic]) {
        Ok(packs) if packs.is_empty() => {}
        Ok(_) => return Ok(refused(Fault::Missing).into()),
        Err(fault) => return Ok(refused(fault).into()),
    }
    let engine = ctx.voice.engine();
    // Of two samples only the last one is wanted.
    engine.hush(SAMPLE);
    let language = language(&ctx.state.get());
    let text = translate(&language, "Cześć! Tak będę czytać odpowiedzi agentów.", &[]);
    let speed = Settings::of(&ctx).speed;
    Ok(sound(engine.say(Say { session: SAMPLE, text, language, speaker, speed }).await))
}

async fn close(ctx: Arc<AppContext>, call: Call) -> Result<Reply, IpcError> {
    session::close(&ctx, call.arg_as(0)?, &call.caller.label);
    Ok(Value::Null.into())
}

async fn open_microphone_settings(ctx: Arc<AppContext>, _: Call) -> Result<Reply, IpcError> {
    if let Some(os) = ctx.os.get() {
        os.desktop.open_external(MICROPHONE_SETTINGS);
    }
    Ok(Value::Null.into())
}

/// A channel of the voice: never for a detached window, which has no chat.
fn on<F, Fut>(r: &mut RouterBuilder, ctx: &Arc<AppContext>, channel: &str, run: F)
where
    F: Fn(Arc<AppContext>, Call) -> Fut + Copy + Send + Sync + 'static,
    Fut: Future<Output = Result<Reply, IpcError>> + Send + 'static,
{
    let weak = Arc::downgrade(ctx);
    r.invoke_reply(channel, move |call| {
        let ctx = weak.upgrade();
        async move {
            if call.caller.label.starts_with("detached-") {
                return Err(IpcError::Refused { command: call.command });
            }
            match ctx {
                Some(ctx) => run(ctx, call).await,
                None => Ok(Value::Null.into()),
            }
        }
    });
}

pub fn register(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    // A page that loads again has no microphone any more.
    let weak = Arc::downgrade(ctx);
    ctx.lifecycle.on_page_gone(move |label| {
        if let Some(ctx) = weak.upgrade() {
            session::page_gone(&ctx, label);
        }
    });
    Voice::end_with(ctx);
    on(r, ctx, "voice:status", status);
    on(r, ctx, "voice:fetch", fetch);
    on(r, ctx, "voice:cancelFetch", cancel_fetch);
    on(r, ctx, "voice:remove", remove);
    on(r, ctx, "voice:prepare", prepare);
    on(r, ctx, "voice:open", open);
    on(r, ctx, "voice:feed", feed);
    on(r, ctx, "voice:hear", hear);
    on(r, ctx, "voice:forget", forget);
    on(r, ctx, "voice:say", say);
    on(r, ctx, "voice:hush", hush);
    on(r, ctx, "voice:sample", sample);
    on(r, ctx, "voice:close", close);
    on(r, ctx, "voice:openMicrophoneSettings", open_microphone_settings);
}

#[cfg(test)]
#[path = "voice_tests.rs"]
mod tests;
