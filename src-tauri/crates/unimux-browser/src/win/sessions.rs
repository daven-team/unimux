//! The page, its frames of other sites and its workers: each speaks for itself, in a session of its own. A new one stands still
//! until it is dressed: nothing in it runs or loads before its requests can be held.

use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use futures::future::{BoxFuture, join_all};
use parking_lot::Mutex;
use serde_json::{Value, json};
use tokio::task::AbortHandle;
use url::Url;

use super::cdp::{PAUSED, Raw, WinCdp};
use super::tab::WinTab;
use crate::cdp::{Cdp, CdpError, CdpEvent};
use crate::engine::{Held, Hold, Tab, TabEvent};
use crate::limits::{CONFIRMS, HELD_AT_ONCE, LEAVES, LISTENS, MAX_ADDRESS};
use crate::pages::{local_port, may_ask_here, may_redirect};

/// The world in which it is heard that the user typed: a script of the page sees neither the world nor the word.
const WORLD: &str = "unimux";
const WORD: &str = "unimuxTyped";
/// Says what was not sent, as method and address.
const UNSENT: &str = "unimuxRefused";
/// Hears that the user typed, and keeps from the page what only the user gets.
const IN_ITS_WORLD: &str = include_str!("world.js");
/// Takes away what the browser has no setting for.
const IN_THE_PAGE: &str = include_str!("page.js");
/// In the workers of frames of other sites.
const IN_A_WORKER: &str = include_str!("worker.js");

/// What a page could do to the user without asking anybody: take the mouse and the keys, write into the clipboard, wake up later.
/// Without the first three there is no page.
const NEVER: &[&str] = &[
    "clipboard-write",
    "pointer-lock",
    "keyboard-lock",
    "clipboard-read",
    "background-sync",
    "background-fetch",
    "payment-handler",
    "persistent-storage",
    "screen-wake-lock",
    "captured-surface-control",
    "local-network-access",
];

/// A word that no page can know: by it the two scripts of a page find each other. Another one for each beginning of a tab: a new
/// window may have been in the hands of its opener before.
fn new_word() -> String {
    let mut random = [0u8; 16];
    // Without it a page could answer for the user.
    getrandom::fill(&mut random).expect("random numbers of the system");
    random.iter().fold("unimux".into(), |text, byte| format!("{text}{byte:02x}"))
}

/// A request that is held: its session, and the number the browser gave it.
struct Waits {
    session: String,
    request: String,
    what: Held,
    method: String,
    url: String,
    /// Refuses it when its time is over. It ends with the entry.
    clock: Option<AbortHandle>,
}

impl Drop for Waits {
    fn drop(&mut self) {
        if let Some(clock) = &self.clock {
            clock.abort();
        }
    }
}

/// What the scripts of a session were told.
struct Told {
    state: String,
    /// Which time it was, of all in this tab.
    turn: u64,
    /// They said that they have it.
    is_sure: bool,
}

/// The script that says the state to the documents to come, and which time that was.
#[derive(Default)]
struct Script(u64, String);

impl Script {
    /// The answers of the browser may be read in another order than they were asked for. The script that is of no use any more.
    fn outdated(&mut self, turn: u64, new: String) -> Option<String> {
        let old = if turn < self.0 { new } else { std::mem::replace(self, Self(turn, new)).1 };
        (!old.is_empty()).then_some(old)
    }
}

#[derive(Default)]
pub struct Sessions {
    /// Those that have requests of their own, from the moment they are there until they go.
    all: HashSet<String>,
    /// By this the scripts in the pages find each other.
    word: String,
    /// The workers of the page itself, and their workers. Those of its frames are not among them.
    workers: HashSet<String>,
    /// The page is closed: nothing leaves any more.
    pub is_leaving: bool,
    /// So many requests came since then.
    late: u64,
    /// One came that nobody can read, so nobody can refuse it.
    is_unsure: bool,
    /// What the scripts in the documents of each session go by, and the script that says so.
    told: HashMap<String, Told>,
    scripts: HashMap<String, Arc<Mutex<Script>>>,
    turns: u64,
    /// What was wanted for this tab, and for all tabs of its chat.
    pub own: Hold,
    pub chat: Hold,
    /// The tabs because of which the user has this one for themselves: itself, or those that it was opened from. Empty: not free, and
    /// what is held in the chat counts here.
    pub free_by: Vec<u32>,
    /// What was held a moment ago. What was stopped then is still on its way here, and gets the no that all the others got.
    before: (u64, Hold),
    /// The user only got it for themselves: what was stopped before still waits for its answer.
    is_asked_still: bool,
    /// The frame that is the page itself. Empty: not known yet, and then every frame is taken for it.
    main: String,
    waiting: BTreeMap<u64, Waits>,
    /// The last request for a page, as the browser calls it, and its address.
    visit: (String, String),
    /// The last visit that was refused here.
    refused: String,
    last: u64,
}

/// Nothing came for so long: nothing is on its way any more.
const QUIET: Duration = Duration::from_millis(40);

/// Not of the browser: whoever sent it wants to know when it is read.
const MARK: &str = "unimux.mark";

/// Whatever goes to this computer comes by here, from every session. The browser writes the other forms of these names as these
/// two; what else means this computer is refused by the gate.
const LOCAL: [&str; 2] = ["http://localhost*", "http://127.0.0.1*"];

#[derive(Debug, PartialEq, Eq)]
enum Judged {
    Goes,
    Refused,
    /// It would have to wait and cannot.
    Unheld(Held),
    Waits(Held),
}

/// Its method and its address.
fn request_of(params: &Value) -> (&str, &str) {
    (params["request"]["method"].as_str().unwrap_or("?"), params["request"]["url"].as_str().unwrap_or_default())
}

/// An address as it is kept and told: whose it is stands at its beginning, and it is not longer than somebody reads.
pub fn short(address: &str) -> String {
    let named = Url::parse(address).ok().filter(|url| !url.username().is_empty() || url.password().is_some());
    let address = named.map_or(Cow::Borrowed(address), |mut url| {
        _ = url.set_username("").and_then(|()| url.set_password(None));
        Cow::Owned(url.into())
    });
    address.chars().take(MAX_ADDRESS).collect()
}

fn is_write(method: &str) -> bool {
    !matches!(method, "GET" | "HEAD" | "OPTIONS")
}

/// The words are there only for documents that are open: every new one gets them again. `Runtime.enable` would do it for good, but then
/// every line that a page writes into its console comes here, and pages notice it.
fn give_words(cdp: &WinCdp, session: &str) -> BoxFuture<'static, Result<Value, CdpError>> {
    let give = |word: &str| cdp.call(session, "Runtime.addBinding", json!({ "name": word, "executionContextName": WORLD }));
    let both = futures::future::join(give(WORD), give(UNSENT));
    Box::pin(async move {
        let (one, two) = both.await;
        one.and(two)
    })
}

impl WinTab {
    /// The page itself, before anything opens in it. All of it is asked for when this returns, as in [`WinTab::dress`].
    pub fn prepare(self: &Arc<Self>) -> BoxFuture<'static, Result<(), CdpError>> {
        {
            let mut sessions = self.sessions.lock();
            sessions.main.clear();
            sessions.word = new_word();
            sessions.all.insert(String::new());
        }
        let (dressed, tree, tab) = (self.dress("", "page"), self.cdp.call("", "Page.getFrameTree", json!({})), self.clone());
        Box::pin(async move {
            dressed.await?;
            tab.refuse_rights().await?;
            let tree = tree.await?;
            tab.sessions.lock().main = tree["frameTree"]["frame"]["id"].as_str().unwrap_or_default().into();
            Ok(())
        })
    }

    /// Whatever has to be so before the session goes on. An error: it cannot be held, so it must not go on. All of it is asked
    /// for when this returns; the answers come later.
    fn dress(&self, session: &str, kind: &str) -> BoxFuture<'static, Result<(), CdpError>> {
        let is_frame = matches!(kind, "page" | "iframe");
        let call = |method: &str, params: Value| self.cdp.call(session, method, params);
        let mut wanted = vec![
            // Frames in frames, workers of workers.
            call("Target.setAutoAttach", json!({ "autoAttach": true, "waitForDebuggerOnStart": true, "flatten": true })),
        ];
        let own_word = self.sessions.lock().word.clone();
        let script = |source: &str, world: Option<&str>| {
            let mut params = json!({ "source": source.replace("NONCE", &own_word), "runImmediately": true });
            if let Some(world) = world {
                params["worldName"] = world.into();
            }
            call("Page.addScriptToEvaluateOnNewDocument", params)
        };
        // A worker has no page and no keys.
        let mut others = if !is_frame {
            Vec::new()
        } else {
            vec![
                call("Network.setBypassServiceWorker", json!({ "bypass": true })),
                call("Page.enable", json!({})),
                give_words(&self.cdp, session),
                // A window for files is one of the system: only the user gets it. The page tells that it wanted one.
                call("Page.setInterceptFileChooserDialog", json!({ "enabled": !self.is_users() })),
            ]
        };
        if is_frame {
            wanted.push(script(IN_ITS_WORLD, Some(WORLD)));
            wanted.push(script(IN_THE_PAGE, None));
        }
        if session.is_empty() {
            wanted.append(&mut others);
            wanted.push(self.passkeys(self.is_users()));
        }
        {
            let mut sessions = self.sessions.lock();
            // The requests of a worker of one page are heard with those of the page. It has no `Fetch` of its own. And one that is
            // gone meanwhile has none any more.
            if sessions.all.contains(session) {
                // Sent while nobody can change what is held.
                wanted.push(self.fetch(session, sessions.hold()));
                if is_frame {
                    let state = sessions.state(session, self.is_users());
                    wanted.push(script(&state, Some(WORLD)));
                    sessions.told.insert(session.into(), Told { state, turn: 0, is_sure: false });
                }
            }
        }
        let word = is_frame.then(|| (self.cdp.clone(), session.to_string()));
        Box::pin(async move {
            let (wanted, _) = futures::join!(join_all(wanted), join_all(others));
            // A page that opened meanwhile has the listener by now, and nobody heard that it needs the word.
            if let Some((cdp, session)) = word {
                drop(give_words(&cdp, &session));
            }
            wanted.into_iter().collect::<Result<Vec<_>, _>>().map(|_| ())
        })
    }

    /// What the scripts of a page go by ([`IN_ITS_WORLD`]), in the documents that are open and in those to come: the last one counts.
    /// Told again to those who did not say yet that they have it.
    /// Whose answer it is comes with each. Nobody has to wait for them.
    pub fn tell_state(&self) -> Vec<(String, BoxFuture<'static, Result<Value, CdpError>>)> {
        let runtime = self.engine.upgrade().and_then(|engine| engine.runtime());
        let sessions = &mut *self.sessions.lock();
        let states = sessions.told.iter().map(|(session, old)| (session.clone(), old, sessions.state(session, self.is_users())));
        let is_new = |old: &Told, new: &String| !old.is_sure || old.state != *new;
        let new: Vec<_> = states.filter(|(_, old, new)| is_new(old, new)).map(|(session, _, new)| (session, new)).collect();
        let tell = |(session, state): (String, String)| {
            let params = json!({ "source": state, "worldName": WORLD, "runImmediately": true });
            sessions.turns += 1;
            let turn = sessions.turns;
            sessions.told.insert(session.clone(), Told { state, turn, is_sure: false });
            let told = self.cdp.call(&session, "Page.addScriptToEvaluateOnNewDocument", params);
            // The ones before are of no use any more.
            let (tab, cdp, old) =
                (self.me.clone(), self.cdp.clone(), sessions.scripts.entry(session.clone()).or_default().clone());
            let whose = session.clone();
            let told = async move {
                let said = told.await?;
                if let Some(tab) = tab.upgrade()
                    && let Some(told) = tab.sessions.lock().told.get_mut(&session).filter(|told| told.turn == turn)
                {
                    told.is_sure = true;
                }
                let new = said["identifier"].as_str().unwrap_or_default().to_string();
                let old = old.lock().outdated(turn, new);
                if let Some(old) = old {
                    drop(cdp.call(&session, "Page.removeScriptToEvaluateOnNewDocument", json!({ "identifier": old })));
                }
                Ok(said)
            };
            let Some(runtime) = &runtime else { return (whose, Box::pin(told) as BoxFuture<'static, _>) };
            let told = runtime.spawn(told);
            (whose, Box::pin(async move { told.await.unwrap_or(Err(CdpError::Closed)) }) as BoxFuture<'static, _>)
        };
        new.into_iter().map(tell).collect()
    }

    /// It holds for every page of the browser, and until the tab that asked for it is closed: so each asks, and once more when
    /// another one was closed.
    pub fn refuse_rights(&self) -> BoxFuture<'static, Result<(), CdpError>> {
        let calls: Vec<_> = NEVER
            .iter()
            .map(|name| {
                self.cdp.call("", "Browser.setPermission", json!({ "permission": { "name": name }, "setting": "denied" }))
            })
            .collect();
        Box::pin(async move { join_all(calls).await.into_iter().take(3).collect::<Result<Vec<_>, _>>().map(|_| ()) })
    }

    /// What opens windows of the system is there only for the user.
    pub fn give_windows(&self, to_user: bool) {
        drop(self.passkeys(to_user));
        for session in &self.sessions.lock().all {
            drop(self.cdp.call(session, "Page.setInterceptFileChooserDialog", json!({ "enabled": !to_user })));
        }
    }

    fn passkeys(&self, of_user: bool) -> BoxFuture<'static, Result<Value, CdpError>> {
        if of_user {
            self.cdp.call("", "WebAuthn.disable", json!({}))
        } else {
            self.cdp.call("", "WebAuthn.enable", json!({ "enableUI": false }))
        }
    }

    fn fetch(&self, session: &str, hold: Hold) -> BoxFuture<'static, Result<Value, CdpError>> {
        let patterns = match hold {
            Hold { writes: true, .. } => json!([{ "urlPattern": "*" }]),
            // Only the page itself makes visits. They always come by here, because of where they may be led.
            _ if session.is_empty() => {
                json!([{ "urlPattern": "*", "resourceType": "Document" }, { "urlPattern": LOCAL[0] }, { "urlPattern": LOCAL[1] }])
            }
            _ => json!([{ "urlPattern": LOCAL[0] }, { "urlPattern": LOCAL[1] }]),
        };
        self.cdp.call(session, "Fetch.enable", json!({ "patterns": patterns }))
    }

    /// Changes what is held here. The error of a frame that did not say in time that it sends nothing: then it is not held.
    pub fn change_hold(&self, change: impl FnOnce(&mut Sessions)) -> BoxFuture<'static, Result<(), CdpError>> {
        let (calls, hold, is_less) = {
            let mut sessions = self.sessions.lock();
            let (before, was_free) = (sessions.hold(), !sessions.free_by.is_empty());
            change(&mut sessions);
            let hold = sessions.hold();
            let is_less = (before.visits && !hold.visits) || (before.writes && !hold.writes);
            // Only that it is free now is no answer to what waits.
            let is_freed = was_free != !sessions.free_by.is_empty();
            let is_over = |waits: &Waits| is_less && !is_freed && !hold.has(waits.what);
            let gone: Vec<u64> = sessions.waiting.iter().filter(|(_, waits)| is_over(waits)).map(|(id, _)| *id).collect();
            for id in gone {
                if let Some(waits) = sessions.waiting.remove(&id) {
                    drop(self.refuse(&waits.session, &waits.request));
                }
            }
            // What was stopped even before that may still come. Whoever takes it away then is the last one.
            let turn = sessions.before.0 + u64::from(is_less);
            if is_less {
                let old = sessions.before.1;
                sessions.before = (turn, Hold { visits: before.visits || old.visits, writes: before.writes || old.writes });
                sessions.is_asked_still = is_freed;
            }
            let calls: Vec<_> = sessions.all.iter().map(|session| self.fetch(session, hold)).collect();
            (calls, hold, is_less.then_some(turn))
        };
        // The page itself is held by the browser. Only a frame of another site has to do it by itself.
        let told: Vec<_> =
            self.tell_state().into_iter().filter(|(session, _)| !session.is_empty()).map(|(_, told)| told).collect();
        // A frame that is gone meanwhile sends nothing.
        let is_lost = |why: &CdpError| matches!(why, CdpError::Failed(why) if why.contains("ession"));
        let done = async move {
            join_all(calls)
                .await
                .into_iter()
                .filter(|done| !matches!(done, Err(why) if is_lost(why)))
                .try_for_each(|done| done.map(|_| ()))
        };
        if let Some(turn) = is_less {
            // Also when nobody waits for it: what was stopped before is refused until all of it was heard.
            let me = self.me.clone();
            let done = async move {
                let done = done.await;
                if let Some(tab) = me.upgrade() {
                    tab.is_all_heard().await;
                    let mut sessions = tab.sessions.lock();
                    if sessions.before.0 == turn {
                        sessions.before.1 = Hold::default();
                    }
                }
                done
            };
            let runtime = self.engine.upgrade().and_then(|engine| engine.runtime());
            let Some(runtime) = runtime else { return Box::pin(done) };
            let done = runtime.spawn(done);
            return Box::pin(async move { done.await.unwrap_or(Err(CdpError::Closed)) });
        }
        Box::pin(async move {
            // All at the same time: the time for an answer is one for all.
            let told = tokio::time::timeout(CONFIRMS, join_all(told)).await;
            done.await?;
            if !hold.writes {
                return Ok(());
            }
            let told = told.map_err(|_| CdpError::NoAnswer)?;
            told.into_iter().filter(|told| !matches!(told, Err(why) if is_lost(why))).try_for_each(|told| told.map(|_| ()))
        })
    }

    /// Whether it went: a page may have taken its request back, and nobody hears of that.
    pub fn answer(&self, id: u64, may_go: bool) -> BoxFuture<'static, Result<(), CdpError>> {
        let Some(waits) = self.sessions.lock().waiting.remove(&id) else {
            return Box::pin(async { Err(CdpError::Failed("it does not wait any more".into())) });
        };
        let done = if may_go {
            self.cdp.call(&waits.session, "Fetch.continueRequest", json!({ "requestId": waits.request }))
        } else {
            self.refuse(&waits.session, &waits.request)
        };
        Box::pin(async move { done.await.map(|_| ()) })
    }

    /// Everything that waits is refused. The browser lets go of what waits when its page ends, so this comes first.
    pub fn refuse_waiting(&self) -> Vec<BoxFuture<'static, Result<Value, CdpError>>> {
        let waiting = std::mem::take(&mut self.sessions.lock().waiting);
        waiting.values().map(|waits| self.refuse(&waits.session, &waits.request)).collect()
    }

    /// Nothing leaves the page from now on. `None`: it was so already. `Some(false)`: nothing is held here, nothing has to be done.
    pub fn begin_to_leave(&self) -> Option<bool> {
        let mut sessions = self.sessions.lock();
        if std::mem::replace(&mut sessions.is_leaving, true) {
            return None;
        }
        let is_held = |hold: Hold| hold != Hold::default();
        Some(is_held(sessions.hold()) || is_held(sessions.before.1) || !sessions.waiting.is_empty())
    }

    /// The page goes while it can still be held: it sends nothing any more, and what is on its way is refused like all that waited.
    /// False: that is not certain, and then the browser must not go on.
    pub async fn leave(self: Arc<Self>) -> bool {
        let refused = self.refuse_waiting();
        let mut quiet: Vec<_> = self.tell_state().into_iter().map(|(_, told)| told).collect();
        // The page gets a word and says nothing any more, a worker does not hear one: it stands still.
        for worker in &self.sessions.lock().workers {
            quiet.extend(["Debugger.enable", "Debugger.pause"].map(|method| self.cdp.call(worker, method, json!({}))));
        }
        let gone = async {
            join_all(quiet).await;
            let said = self.cdp.call("", "Page.navigate", json!({ "url": "about:blank" })).await.ok()?;
            let now = || self.cdp.call("", "Page.getFrameTree", json!({}));
            while now().await.ok()?["frameTree"]["frame"]["loaderId"] != said["loaderId"] {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            Some(())
        };
        if tokio::time::timeout(LEAVES, gone).await.ok().flatten().is_none() {
            // It hangs. Without its process it says nothing either.
            drop(self.cdp.call("", "Page.crash", json!({})));
        }
        let certain = async {
            let is_known = |done: Result<Value, CdpError>| matches!(done, Ok(_) | Err(CdpError::Failed(_)));
            let mut is_good = join_all(refused).await.into_iter().all(is_known);
            // Until nothing comes any more.
            loop {
                let before = self.sessions.lock().late;
                tokio::time::sleep(QUIET).await;
                is_good &= self.is_all_heard().await;
                if !is_good || self.sessions.lock().late == before {
                    return is_good;
                }
            }
        };
        tokio::time::timeout(3 * LEAVES, certain).await.unwrap_or(false) && !self.sessions.lock().is_unsure
    }

    /// Comes back when everything the browser said until now was read, and what was answered to it has arrived.
    async fn is_all_heard(&self) -> bool {
        let browser = || self.cdp.call("", "Page.getNavigationHistory", json!({}));
        let (tell, is_read) = tokio::sync::oneshot::channel();
        if browser().await.is_err() {
            return false;
        }
        self.marks.lock().push(tell);
        _ = self.said.send(Raw { session: String::new(), method: MARK, params: Some(String::new()) });
        is_read.await.is_ok() && browser().await.is_ok()
    }

    /// The page stays as it was.
    fn refuse(&self, session: &str, request: &str) -> BoxFuture<'static, Result<Value, CdpError>> {
        self.cdp.call(session, "Fetch.failRequest", json!({ "requestId": request, "errorReason": "Aborted" }))
    }

    /// Reads what the page says until the tab is closed.
    pub async fn hear(self: Arc<Self>, mut from: tokio::sync::mpsc::UnboundedReceiver<Raw>) {
        let mut life = self.cdp.life.subscribe();
        loop {
            let raw = tokio::select! {
                biased;
                // What was not read then is of no use.
                _ = life.wait_for(|life| life.is_closed) => None,
                raw = from.recv() => raw,
            };
            let Some(raw) = raw else { return };
            if raw.method == MARK {
                self.marks.lock().drain(..).for_each(|mark| _ = mark.send(()));
                continue;
            }
            self.unread.read(raw.params.as_ref().map_or(0, String::len), self.unread_limit);
            let Some(params) = raw.params.and_then(|text| serde_json::from_str::<Value>(&text).ok()) else {
                self.sessions.lock().is_unsure |= raw.method == PAUSED;
                continue;
            };
            match raw.method {
                PAUSED => self.paused(&raw.session, &params),
                "Page.frameNavigated" | "Page.frameStoppedLoading" => drop(give_words(&self.cdp, &raw.session)),
                "Target.attachedToTarget" => self.attached(&raw.session, &params),
                "Target.detachedFromTarget" => {
                    let gone = params["sessionId"].as_str().unwrap_or_default();
                    let mut sessions = self.sessions.lock();
                    sessions.all.remove(gone);
                    sessions.workers.remove(gone);
                    sessions.told.remove(gone);
                    sessions.scripts.remove(gone);
                    sessions.waiting.retain(|_, waits| waits.session != gone);
                }
                "Runtime.bindingCalled" if params["name"] == WORD => {
                    if let Some((is_act, place)) = params["payload"].as_str().and_then(|said| said.split_at_checked(1))
                        && self.is_users()
                    {
                        let url = if place.is_empty() { self.state().url } else { short(place) };
                        self.emit(TabEvent::UserTyped { url, is_act: is_act == "1" });
                    }
                    continue;
                }
                "Runtime.bindingCalled" if params["name"] == UNSENT => {
                    if let Some((method, url)) = params["payload"].as_str().and_then(|text| text.split_once(' ')) {
                        let (method, url) = (short(method), short(url));
                        self.emit(TabEvent::Refused { what: Held::Script, method, url, may_have_left: false });
                    }
                    continue;
                }
                _ => {}
            }
            _ = self.cdp.events.send(CdpEvent { session: raw.session, method: raw.method.into(), params });
        }
    }

    /// `parent`: the session in which it began.
    fn attached(self: &Arc<Self>, parent: &str, params: &Value) {
        let Some(session) = params["sessionId"].as_str().map(String::from) else { return };
        let target = &params["targetInfo"];
        let kind = target["type"].as_str().unwrap_or_default().to_string();
        // It stands still and never begins. It would go on without its page, and nobody would hold what it sends.
        if kind == "service_worker" {
            return drop(self.cdp.call("", "Target.closeTarget", json!({ "targetId": target["targetId"] })));
        }
        if kind != "worker" {
            self.sessions.lock().all.insert(session.clone());
        }
        let is_foreign = kind == "worker" && {
            let mut sessions = self.sessions.lock();
            let is_foreign = !parent.is_empty() && !sessions.workers.contains(parent);
            if !is_foreign {
                sessions.workers.insert(session.clone());
            }
            is_foreign
        };
        let tab = self.clone();
        tokio::spawn(async move {
            let dressed = tab.dress(&session, &kind);
            let quiet = is_foreign.then(|| {
                drop(tab.cdp.call(&session, "Runtime.addBinding", json!({ "name": UNSENT })));
                tab.cdp.call(&session, "Runtime.evaluate", json!({ "expression": IN_A_WORKER }))
            });
            let is_good = dressed.await.is_ok()
                && match quiet {
                    Some(quiet) => quiet.await.is_ok_and(|said| said["exceptionDetails"].is_null()),
                    None => true,
                };
            if is_good {
                drop(tab.cdp.call(&session, "Runtime.runIfWaitingForDebugger", json!({})));
            } else {
                tab.sessions.lock().all.remove(&session);
            }
        });
    }

    fn paused(self: &Arc<Self>, session: &str, params: &Value) {
        let Some(request) = params["requestId"].as_str() else { return };
        let (method, address) = request_of(params);
        let open = self.state().url;
        let has_port = |port| self.engine.upgrade().is_some_and(|engine| engine.has_local(&self.thread, port));
        let mut sessions = self.sessions.lock();
        let what = match sessions.judge(session, params, &open, has_port) {
            Judged::Goes => return drop(self.cdp.call(session, "Fetch.continueRequest", json!({ "requestId": request }))),
            Judged::Refused => return drop(self.refuse(session, request)),
            Judged::Unheld(what) => {
                let (refused, tab) = (self.refuse(session, request), self.clone());
                let (method, url) = (method.into(), short(address));
                return drop(tokio::spawn(async move {
                    let may_have_left = refused.await.is_err();
                    tab.emit(TabEvent::Refused { what, method, url, may_have_left });
                }));
            }
            Judged::Waits(what) => what,
        };
        let oldest = if sessions.waiting.len() < HELD_AT_ONCE { None } else { sessions.waiting.pop_first() };
        sessions.last += 1;
        let id = sessions.last;
        let (tab, limit) = (Arc::downgrade(self), self.held);
        let clock = tokio::spawn(async move {
            tokio::time::sleep(LISTENS.min(limit)).await;
            let is_heard = tab.upgrade().is_some_and(|tab| tab.is_heard());
            if is_heard {
                tokio::time::sleep(limit.saturating_sub(LISTENS)).await;
            }
            if let Some(tab) = tab.upgrade() {
                drop(tab.answer(id, false));
            }
        });
        let (session, request, method) = (session.into(), request.into(), method.into());
        let waits = Waits { session, request, what, method, url: short(address), clock: Some(clock.abort_handle()) };
        self.emit(waits.event(id));
        sessions.waiting.insert(id, waits);
        drop(sessions);
        if let Some((id, oldest)) = oldest {
            self.withdraw(id);
            let (refused, tab) = (self.refuse(&oldest.session, &oldest.request), self.clone());
            tokio::spawn(async move {
                // An error: the page had taken it back long ago.
                if refused.await.is_ok() {
                    let (what, method, url) = (oldest.what, oldest.method.clone(), oldest.url.clone());
                    tab.emit(TabEvent::Refused { what, method, url, may_have_left: false });
                }
            });
        }
    }

    /// How many sessions are known, for tests.
    #[cfg(any(test, feature = "testing"))]
    pub fn known_sessions(&self) -> usize {
        let sessions = self.sessions.lock();
        sessions.all.len().max(sessions.told.len()).max(sessions.scripts.len())
    }

    /// Whether the last visit of the page to `address` was refused here.
    pub fn was_refused(&self, address: &str) -> bool {
        self.sessions.lock().refused == short(address)
    }

    /// The page goes away if it is one of this computer that the chat may not have any more.
    pub fn leave_local(&self, ports: &[u16]) {
        let (open, visit) = (self.state().url, self.sessions.lock().visit.1.clone());
        // An empty page has the rights of the page that opened it.
        let born_of = self.born_of.filter(|_| open.starts_with("about:"));
        if [open, visit].iter().filter_map(|url| local_port(url)).chain(born_of).any(|port| !ports.contains(&port)) {
            drop(self.cdp.call("", "Page.navigate", json!({ "url": "about:blank" })));
        }
    }
}

impl Sessions {
    pub fn hold(&self) -> Hold {
        let chat = if self.free_by.is_empty() { self.chat } else { Hold::default() };
        Hold { visits: self.own.visits || chat.visits, writes: self.own.writes || chat.writes }
    }

    /// What the scripts in the documents of a session go by.
    fn state(&self, session: &str, is_users: bool) -> String {
        // What a frame of another site sends goes as soon as the frame is gone, so it stays until that was refused.
        let stays = self.is_leaving || (!session.is_empty() && self.hold().writes);
        let is_held = self.is_leaving || self.hold().writes;
        let is_users = is_users && !self.is_leaving;
        // The time only begins again when it was not the user's before.
        let since = "since: globalThis.unimuxState?.isUsers ? globalThis.unimuxState.since : performance.now()";
        format!("globalThis.unimuxState = {{ isUsers: {is_users}, stays: {stays}, isHeld: {is_held}, {since} }}")
    }

    /// What becomes of the request that `Fetch.requestPaused` tells about. `open` is the page that is there now, `has_port` whether
    /// the chat of the tab may have this port of this computer.
    fn judge(&mut self, session: &str, params: &Value, open: &str, has_port: impl Fn(u16) -> bool) -> Judged {
        let (method, address) = request_of(params);
        if self.is_leaving {
            // We lead it there.
            if address == "about:blank" {
                return Judged::Goes;
            }
            self.late += 1;
            return Judged::Refused;
        }
        let is_document = params["resourceType"] == "Document";
        let frame = params["frameId"].as_str().unwrap_or_default();
        let is_page = is_document && session.is_empty() && (self.main.is_empty() || self.main == frame);
        let is_led_well = params["redirectedRequestId"].as_str().filter(|_| is_page).is_none_or(|before| {
            let from = if self.visit.0 == before { self.visit.1.as_str() } else { "" };
            may_redirect(from, address)
        });
        let is_ours = local_port(address).is_none_or(|port| {
            // Frames of other sites and service workers have a session of their own: neither is of the page.
            let asks = [open, self.visit.1.as_str()];
            let asks = if session.is_empty() { &asks[..] } else { &[] };
            may_ask_here(has_port(port), is_page, asks, address)
        });
        // The event of the window comes when the request is already on its way.
        if !is_led_well || !is_ours {
            if is_page {
                self.refused = short(address);
            }
            return Judged::Refused;
        }
        if is_page {
            self.visit = (params["requestId"].as_str().unwrap_or_default().into(), short(address));
            self.refused.clear();
        }
        let what_of = |hold: Hold| {
            if hold.writes && is_write(method) {
                Some(if is_document { Held::Form } else { Held::Script })
            } else if hold.visits && is_page {
                Some(if is_write(method) { Held::Form } else { Held::Visit })
            } else {
                None
            }
        };
        let stopped = what_of(self.before.1);
        match what_of(self.hold()).or(stopped.filter(|_| self.is_asked_still)) {
            // The page is ours to close, a frame of another site is not: it can be gone in the next moment, and its request on its way.
            Some(what) if session.is_empty() => Judged::Waits(what),
            Some(what) => Judged::Unheld(what),
            // It was stopped before the hold ended.
            None if stopped.is_some() => {
                if is_page {
                    self.refused = short(address);
                }
                Judged::Refused
            }
            None => Judged::Goes,
        }
    }

    /// Everything that waits, for one who did not hear it.
    pub fn waiting(&self) -> impl Iterator<Item = TabEvent> {
        self.waiting.iter().map(|(id, waits)| waits.event(*id))
    }
}

impl Waits {
    fn event(&self, id: u64) -> TabEvent {
        TabEvent::Held { id, what: self.what, method: self.method.clone(), url: self.url.clone() }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const EVIL: &str = "http://evil.test/";
    const LOCAL: &str = "http://localhost:3000/";

    /// As the browser would tell of it. `kind` is `Document` for a page or a frame.
    fn asks(id: &str, frame: &str, kind: &str, method: &str, url: &str) -> Value {
        json!({ "requestId": id, "frameId": frame, "resourceType": kind, "request": { "method": method, "url": url } })
    }

    fn led(before: &str, mut event: Value) -> Value {
        event["redirectedRequestId"] = before.into();
        event
    }

    fn sessions(main: &str, visits: bool, writes: bool) -> Sessions {
        Sessions { main: main.into(), own: Hold { visits, writes }, ..Sessions::default() }
    }

    #[test]
    fn a_page_whose_frame_is_not_known_yet_makes_visits() {
        let first = asks("1", "new", "Document", "GET", "http://shop.test/");
        // A new window begins like this: it is another frame than before, and the browser was not asked yet which.
        assert_eq!(sessions("", true, false).judge("", &first, "about:blank", |_| false), Judged::Waits(Held::Visit));
        // What it would be if the frame before were still taken for the page: it would go.
        assert_eq!(sessions("old", true, false).judge("", &first, "about:blank", |_| false), Judged::Goes);
        // And where it may be led is looked at from the first request on.
        let mut new = sessions("", false, false);
        assert_eq!(new.judge("", &asks("1", "new", "Document", "GET", EVIL), "about:blank", |_| true), Judged::Goes);
        let on = led("1", asks("2", "new", "Document", "GET", LOCAL));
        assert_eq!(new.judge("", &on, "about:blank", |_| true), Judged::Refused);
    }

    #[test]
    fn a_page_of_this_computer_is_reached_from_its_own_chat_only() {
        let visit = asks("1", "f", "Document", "GET", LOCAL);
        // The same request from two chats: only the ports of the chat are different.
        assert_eq!(sessions("f", false, false).judge("", &visit, "about:blank", |port| port == 3000), Judged::Goes);
        for others in [None, Some(3001)] {
            let mut other = sessions("f", false, false);
            assert_eq!(other.judge("", &visit, "about:blank", |port| Some(port) == others), Judged::Refused);
            assert_eq!(other.refused, LOCAL);
        }
        let script = asks("2", "f", "XHR", "GET", LOCAL);
        for (session, open, may_go) in [("", LOCAL, true), ("", EVIL, false), ("", "about:blank", false), ("s", LOCAL, false)] {
            let is = sessions("f", false, false).judge(session, &script, open, |_| true);
            assert_eq!(is == Judged::Goes, may_go, "{session:?} {open}");
            // The page has gone, or another chat has the port now.
            assert_eq!(sessions("f", false, false).judge(session, &script, open, |_| false), Judged::Refused);
        }
        // A frame is no visit: an internet page around it does not open the door.
        let frame = asks("3", "inner", "Document", "GET", LOCAL);
        assert_eq!(sessions("f", false, false).judge("", &frame, EVIL, |_| true), Judged::Refused);
    }

    #[test]
    fn what_is_held_and_what_goes() {
        for (kind, method, visits, writes, is) in [
            ("Document", "GET", false, false, Judged::Goes),
            ("Document", "GET", true, false, Judged::Waits(Held::Visit)),
            ("Document", "GET", false, true, Judged::Goes),
            ("Document", "POST", true, false, Judged::Waits(Held::Form)),
            ("Document", "POST", false, true, Judged::Waits(Held::Form)),
            ("XHR", "GET", true, true, Judged::Goes),
            ("XHR", "OPTIONS", true, true, Judged::Goes),
            ("XHR", "POST", true, false, Judged::Goes),
            ("XHR", "POST", false, true, Judged::Waits(Held::Script)),
            ("Ping", "POST", false, true, Judged::Waits(Held::Script)),
            ("XHR", "SOMETHING", false, true, Judged::Waits(Held::Script)),
        ] {
            let event = asks("1", "f", kind, method, "http://shop.test/");
            assert_eq!(sessions("f", visits, writes).judge("", &event, EVIL, |_| false), is, "{kind} {method} {visits} {writes}");
        }
    }

    #[test]
    fn what_cannot_wait_is_refused() {
        let write = asks("1", "f", "XHR", "POST", "http://shop.test/");
        let mut page = sessions("f", true, true);
        assert_eq!(page.judge("", &write, EVIL, |_| false), Judged::Waits(Held::Script));
        // The same from a frame of another site, which the page can take away.
        assert_eq!(page.judge("s", &write, EVIL, |_| false), Judged::Unheld(Held::Script));
        assert_eq!(page.judge("s", &asks("2", "f", "XHR", "GET", EVIL), EVIL, |_| false), Judged::Goes);
        for id in 0..HELD_AT_ONCE as u64 {
            let (session, request) = (String::new(), id.to_string());
            let (method, url) = ("POST".into(), EVIL.into());
            page.waiting.insert(id, Waits { session, request, what: Held::Script, method, url, clock: None });
        }
        // The oldest makes place.
        assert_eq!(page.judge("", &write, EVIL, |_| false), Judged::Waits(Held::Script));
        // Closed: nothing leaves, whatever is held.
        for hold in [Hold::default(), Hold { visits: true, writes: true }] {
            let mut page = Sessions { own: hold, is_leaving: true, ..Sessions::default() };
            for kind in ["Document", "XHR"] {
                assert_eq!(page.judge("", &asks("1", "f", kind, "GET", EVIL), EVIL, |_| true), Judged::Refused);
            }
            assert_eq!(page.judge("", &asks("1", "f", "Document", "GET", "about:blank"), EVIL, |_| true), Judged::Goes);
        }
    }

    #[test]
    fn what_was_stopped_before_a_hold_ended_does_not_go_after_it() {
        let write = asks("1", "f", "XHR", "POST", "http://shop.test/");
        let mut page = sessions("f", false, false);
        page.before = (1, Hold { visits: false, writes: true });
        assert_eq!(page.judge("", &write, EVIL, |_| false), Judged::Refused);
        assert_eq!(page.judge("s", &write, EVIL, |_| false), Judged::Refused);
        assert_eq!(page.judge("", &asks("2", "f", "XHR", "GET", EVIL), EVIL, |_| false), Judged::Goes);
        // The user has the tab for themselves now: it may be what they just did.
        page.is_asked_still = true;
        assert_eq!(page.judge("", &write, EVIL, |_| false), Judged::Waits(Held::Script));
        assert_eq!(page.judge("s", &write, EVIL, |_| false), Judged::Unheld(Held::Script));
        page.is_asked_still = false;
        // Held again in between: it waits like the others.
        page.chat.writes = true;
        assert_eq!(page.judge("", &write, EVIL, |_| false), Judged::Waits(Held::Script));
        (page.chat, page.before.1) = (Hold::default(), Hold::default());
        assert_eq!(page.judge("", &write, EVIL, |_| false), Judged::Goes);
    }

    #[test]
    fn the_last_state_stays_whichever_answer_is_read_first() {
        let mut script = Script::default();
        assert_eq!(script.outdated(1, "a".into()), None);
        assert_eq!(script.outdated(3, "c".into()).as_deref(), Some("a"));
        assert_eq!(script.outdated(2, "b".into()).as_deref(), Some("b"));
        assert_eq!(script.1, "c");
    }

    #[test]
    fn a_tab_holds_what_it_or_its_chat_holds() {
        let mut page = sessions("f", true, false);
        page.chat.writes = true;
        assert_eq!(page.hold(), Hold { visits: true, writes: true });
        page.own = Hold::default();
        assert_eq!(page.hold(), Hold { visits: false, writes: true });
        page.free_by.push(1);
        assert_eq!(page.hold(), Hold::default());
        page.own.visits = true;
        assert_eq!(page.hold(), Hold { visits: true, writes: false }, "what it holds itself stays");
    }

    #[test]
    fn an_address_says_whose_it_is_and_is_short() {
        assert_eq!(short("http://shop.test:80@evil.test/a"), "http://evil.test/a");
        assert_eq!(short("http://evil.test/a?b=c@d"), "http://evil.test/a?b=c@d");
        let long = short(&format!("http://evil.test/{}", "\u{17c}".repeat(1 << 20)));
        assert_eq!((long.chars().count(), long.starts_with("http://evil.test/")), (MAX_ADDRESS, true));
        // What cannot be read is told as it is.
        assert_eq!(short("no address"), "no address");
    }

    #[test]
    fn the_scripts_know_who_has_the_page_and_when_it_must_stay() {
        let mut page = sessions("f", false, false);
        let is = |page: &Sessions, session: &str, is_users: bool| {
            let state = page.state(session, is_users);
            state.split_once(", since: ").map(|(says, _)| format!("{says} }}")).unwrap()
        };
        assert_eq!(is(&page, "s", true), "globalThis.unimuxState = { isUsers: true, stays: false, isHeld: false }");
        page.own.writes = true;
        assert_eq!(is(&page, "", false), "globalThis.unimuxState = { isUsers: false, stays: false, isHeld: true }");
        assert_eq!(is(&page, "s", false), "globalThis.unimuxState = { isUsers: false, stays: true, isHeld: true }");
        page.is_leaving = true;
        assert_eq!(is(&page, "", true), "globalThis.unimuxState = { isUsers: false, stays: true, isHeld: true }");
    }
}
