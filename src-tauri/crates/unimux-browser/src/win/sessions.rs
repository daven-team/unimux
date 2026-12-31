//! The page, its frames of other sites and its workers: each speaks for itself, in a session of its own. A new one stands still
//! until it is dressed: nothing in it runs or loads before its requests can be held.

use std::collections::{BTreeMap, HashSet};
use std::sync::Arc;

use futures::future::{BoxFuture, join_all};
use serde_json::{Value, json};

use super::cdp::{Raw, WinCdp};
use super::tab::WinTab;
use crate::cdp::{Cdp, CdpError, CdpEvent};
use crate::engine::{Held, Hold, Tab, TabEvent};
use crate::limits::LISTENS;
use crate::pages::{local_port, may_ask_here, may_redirect};

/// The world in which it is heard that the user typed: a script of the page sees neither the world nor the word.
const WORLD: &str = "unimux";
const WORD: &str = "unimuxTyped";
/// First of all listeners, because it is there before the page. Once in a while is enough. The word comes a moment after the
/// page, so what was typed before it is told then.
const LISTENER: &str = "(() => {
  let told = 0;
  const tell = (event) => {
    if (!event.isTrusted || Date.now() - told < 500) return;
    told = Date.now();
    const say = () => { if (typeof unimuxTyped === 'function') unimuxTyped(''); else setTimeout(say, 50); };
    say();
  };
  for (const kind of ['keydown', 'beforeinput', 'paste', 'drop']) addEventListener(kind, tell, { capture: true, passive: true });
})()";

/// Printing opens a page of the browser over this one, and every script of the page waits for its end. The other one opens a
/// window that asks the user. Neither has a setting.
const NOT_FOR_PAGES: &str = "(() => {
  delete Navigator.prototype.registerProtocolHandler;
  delete Navigator.prototype.unregisterProtocolHandler;
  window.print = () => {};
  const run = Document.prototype.execCommand;
  Document.prototype.execCommand = function execCommand(name, ...more) {
    return String(name).toLowerCase() !== 'print' && run.call(this, name, ...more);
  };
})()";

/// A request that is held: its session, and the number the browser gave it.
struct Waits {
    session: String,
    request: String,
    what: Held,
    method: String,
    url: String,
}

#[derive(Default)]
pub struct Sessions {
    all: HashSet<String>,
    pub hold: Hold,
    /// The frame that is the page itself. Empty: not known yet, and then every frame is taken for it.
    main: String,
    waiting: BTreeMap<u64, Waits>,
    /// The last request for a page, as the browser calls it, and its address.
    visit: (String, String),
    /// The last visit that was refused here.
    refused: String,
    last: u64,
}

/// Whatever goes to this computer comes by here, from every session. The browser writes the other forms of these names as these
/// two; what else means this computer is refused by the gate.
const LOCAL: [&str; 2] = ["http://localhost*", "http://127.0.0.1*"];

#[derive(Debug, PartialEq, Eq)]
enum Judged {
    Goes,
    Refused,
    Waits(Held),
}

/// Its method and its address.
fn request_of(params: &Value) -> (&str, &str) {
    (params["request"]["method"].as_str().unwrap_or("?"), params["request"]["url"].as_str().unwrap_or_default())
}

fn is_write(method: &str) -> bool {
    !matches!(method, "GET" | "HEAD" | "OPTIONS")
}

/// The word is there only for documents that are open: every new one gets it again. `Runtime.enable` would do it for good, but then
/// every line that a page writes into its console comes here, and pages notice it.
fn give_word(cdp: &WinCdp, session: &str) -> BoxFuture<'static, Result<Value, CdpError>> {
    cdp.call(session, "Runtime.addBinding", json!({ "name": WORD, "executionContextName": WORLD }))
}

impl WinTab {
    /// The page itself, before anything opens in it. All of it is asked for when this returns, as in [`WinTab::dress`].
    pub fn prepare(self: &Arc<Self>) -> BoxFuture<'static, Result<(), CdpError>> {
        self.sessions.lock().main.clear();
        let (dressed, tree, tab) = (self.dress("", "page"), self.cdp.call("", "Page.getFrameTree", json!({})), self.clone());
        Box::pin(async move {
            dressed.await?;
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
        // A worker has no page and no keys.
        let mut others = if !is_frame {
            Vec::new()
        } else {
            vec![
                call("Network.setBypassServiceWorker", json!({ "bypass": true })),
                call("Page.enable", json!({})),
                give_word(&self.cdp, session),
                call(
                    "Page.addScriptToEvaluateOnNewDocument",
                    json!({ "source": LISTENER, "worldName": WORLD, "runImmediately": true }),
                ),
                call("Page.addScriptToEvaluateOnNewDocument", json!({ "source": NOT_FOR_PAGES, "runImmediately": true })),
                // A window for files is one of the system: only the user gets it. The page tells that it wanted one.
                call("Page.setInterceptFileChooserDialog", json!({ "enabled": !self.is_users() })),
            ]
        };
        if session.is_empty() {
            wanted.append(&mut others);
            wanted.push(self.passkeys(self.is_users()));
        }
        {
            let mut sessions = self.sessions.lock();
            // The requests of a worker of one page are heard with those of the page. It has no `Fetch` of its own.
            if kind != "worker" {
                sessions.all.insert(session.into());
                // Sent while nobody can change what is held.
                wanted.push(self.fetch(session, sessions.hold));
            }
        }
        let word = is_frame.then(|| (self.cdp.clone(), session.to_string()));
        Box::pin(async move {
            let (wanted, _) = futures::join!(join_all(wanted), join_all(others));
            // A page that opened meanwhile has the listener by now, and nobody heard that it needs the word.
            if let Some((cdp, session)) = word {
                drop(give_word(&cdp, &session));
            }
            wanted.into_iter().collect::<Result<Vec<_>, _>>().map(|_| ())
        })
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

    pub fn set_hold(&self, hold: Hold) -> BoxFuture<'static, Result<(), CdpError>> {
        let calls = {
            let mut sessions = self.sessions.lock();
            sessions.hold = hold;
            let is_held = |what: Held| match what {
                Held::Visit => hold.visits,
                Held::Form | Held::Script => hold.writes,
            };
            let gone: Vec<u64> = sessions.waiting.iter().filter(|(_, waits)| !is_held(waits.what)).map(|(id, _)| *id).collect();
            for id in gone {
                if let Some(waits) = sessions.waiting.remove(&id) {
                    self.refuse(&waits.session, &waits.request);
                }
            }
            sessions.all.iter().map(|session| self.fetch(session, hold)).collect::<Vec<_>>()
        };
        Box::pin(async move {
            // A frame that is gone meanwhile holds nothing.
            let lost = |why: &CdpError| matches!(why, CdpError::Failed(why) if why.contains("ession"));
            join_all(calls)
                .await
                .into_iter()
                .filter(|done| !matches!(done, Err(why) if lost(why)))
                .try_for_each(|done| done.map(|_| ()))
        })
    }

    pub fn answer(&self, id: u64, may_go: bool) {
        let Some(Waits { session, request, .. }) = self.sessions.lock().waiting.remove(&id) else { return };
        if may_go {
            drop(self.cdp.call(&session, "Fetch.continueRequest", json!({ "requestId": request })));
        } else {
            self.refuse(&session, &request);
        }
    }

    /// The page stays as it was.
    fn refuse(&self, session: &str, request: &str) {
        drop(self.cdp.call(session, "Fetch.failRequest", json!({ "requestId": request, "errorReason": "Aborted" })));
    }

    /// Reads what the page says until the tab is closed.
    pub async fn hear(self: Arc<Self>, mut from: tokio::sync::mpsc::UnboundedReceiver<Raw>) {
        while let Some(raw) = from.recv().await {
            let Ok(params) = serde_json::from_str::<Value>(&raw.params) else { continue };
            match raw.method {
                "Fetch.requestPaused" => self.paused(&raw.session, &params),
                "Page.frameNavigated" | "Page.frameStoppedLoading" => drop(give_word(&self.cdp, &raw.session)),
                "Target.attachedToTarget" => self.attached(&params),
                "Target.detachedFromTarget" => {
                    let gone = params["sessionId"].as_str().unwrap_or_default();
                    let mut sessions = self.sessions.lock();
                    sessions.all.remove(gone);
                    sessions.waiting.retain(|_, waits| waits.session != gone);
                }
                "Runtime.bindingCalled" if params["name"] == WORD => {
                    if self.is_users() {
                        self.emit(TabEvent::UserTyped);
                    }
                    continue;
                }
                _ => {}
            }
            _ = self.cdp.events.send(CdpEvent { session: raw.session, method: raw.method.into(), params });
        }
    }

    fn attached(self: &Arc<Self>, params: &Value) {
        let Some(session) = params["sessionId"].as_str().map(String::from) else { return };
        let kind = params["targetInfo"]["type"].as_str().unwrap_or_default().to_string();
        let tab = self.clone();
        tokio::spawn(async move {
            match tab.dress(&session, &kind).await {
                Ok(()) => drop(tab.cdp.call(&session, "Runtime.runIfWaitingForDebugger", json!({}))),
                Err(_) => _ = tab.sessions.lock().all.remove(&session),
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
            Judged::Refused => return self.refuse(session, request),
            Judged::Waits(what) => what,
        };
        sessions.last += 1;
        let id = sessions.last;
        let waits = Waits { session: session.into(), request: request.into(), what, method: method.into(), url: address.into() };
        self.emit(waits.event(id));
        sessions.waiting.insert(id, waits);
        drop(sessions);
        let (tab, limit) = (Arc::downgrade(self), self.held);
        tokio::spawn(async move {
            tokio::time::sleep(LISTENS.min(limit)).await;
            match tab.upgrade() {
                Some(tab) if tab.is_heard() => {}
                Some(tab) => return tab.answer(id, false),
                None => return,
            }
            tokio::time::sleep(limit.saturating_sub(LISTENS)).await;
            if let Some(tab) = tab.upgrade() {
                tab.answer(id, false);
            }
        });
    }

    /// Whether the last visit of the page to `address` was refused here.
    pub fn was_refused(&self, address: &str) -> bool {
        self.sessions.lock().refused == address
    }

    /// The page goes away if it is one of this computer that the chat may not have any more.
    pub fn leave_local(&self, ports: &[u16]) {
        let (open, visit) = (self.state().url, self.sessions.lock().visit.1.clone());
        if [open, visit].iter().filter_map(|url| local_port(url)).any(|port| !ports.contains(&port)) {
            drop(self.cdp.call("", "Page.navigate", json!({ "url": "about:blank" })));
        }
    }
}

impl Sessions {
    /// What becomes of the request that `Fetch.requestPaused` tells about. `open` is the page that is there now, `has_port` whether
    /// the chat of the tab may have this port of this computer.
    fn judge(&mut self, session: &str, params: &Value, open: &str, has_port: impl Fn(u16) -> bool) -> Judged {
        let (method, address) = request_of(params);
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
                self.refused = address.into();
            }
            return Judged::Refused;
        }
        if is_page {
            self.visit = (params["requestId"].as_str().unwrap_or_default().into(), address.into());
            self.refused.clear();
        }
        if self.hold.writes && is_write(method) {
            Judged::Waits(if is_document { Held::Form } else { Held::Script })
        } else if self.hold.visits && is_page {
            Judged::Waits(if is_write(method) { Held::Form } else { Held::Visit })
        } else {
            Judged::Goes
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
        Sessions { main: main.into(), hold: Hold { visits, writes }, ..Sessions::default() }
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
}
