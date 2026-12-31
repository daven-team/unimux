//! The page, its frames of other sites and its workers: each speaks for itself, in a session of its own. A new one stands still
//! until it is dressed: nothing in it runs or loads before its requests can be held.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use futures::future::{BoxFuture, join_all};
use serde_json::{Value, json};

use super::cdp::{Raw, WinCdp};
use super::tab::WinTab;
use crate::cdp::{Cdp, CdpError, CdpEvent};
use crate::engine::{Held, Hold, TabEvent};
use crate::pages::may_redirect;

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

#[derive(Default)]
pub struct Sessions {
    all: HashSet<String>,
    pub hold: Hold,
    /// The frame that is the page itself. Empty: not known yet, and then every frame is taken for it.
    main: String,
    /// What waits: its session and the number the browser gave it.
    waiting: HashMap<u64, (String, String, Held)>,
    /// The last request for a page, as the browser calls it, and its address.
    visit: (String, String),
    last: u64,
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
            if kind != "worker" {
                sessions.all.insert(session.into());
            }
            // Sent while nobody can change what is held.
            // The requests of a worker of one page are heard with those of the page. It has no `Fetch` of its own.
            if kind != "worker" {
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
            _ if session.is_empty() => json!([{ "urlPattern": "*", "resourceType": "Document" }]),
            _ => return self.cdp.call(session, "Fetch.disable", json!({})),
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
            let gone: Vec<u64> = sessions.waiting.iter().filter(|(_, (_, _, what))| !is_held(*what)).map(|(id, _)| *id).collect();
            for id in gone {
                if let Some((session, request, _)) = sessions.waiting.remove(&id) {
                    self.refuse(&session, &request);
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
        let Some((session, request, _)) = self.sessions.lock().waiting.remove(&id) else { return };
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
                    sessions.waiting.retain(|_, (session, _, _)| session != gone);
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

    fn paused(&self, session: &str, params: &Value) {
        let Some(request) = params["requestId"].as_str() else { return };
        let (method, url) = (params["request"]["method"].as_str().unwrap_or("?"), params["request"]["url"].as_str());
        let is_document = params["resourceType"] == "Document";
        let mut sessions = self.sessions.lock();
        let frame = params["frameId"].as_str().unwrap_or_default();
        let is_page = is_document && session.is_empty() && (sessions.main.is_empty() || sessions.main == frame);
        let address = url.unwrap_or_default();
        if is_page {
            let may_go = params["redirectedRequestId"].as_str().is_none_or(|before| {
                let from = if sessions.visit.0 == before { sessions.visit.1.as_str() } else { "" };
                may_redirect(from, address)
            });
            sessions.visit = (request.into(), address.into());
            // The event of the window comes when the request is already on its way.
            if !may_go {
                return self.refuse(session, request);
            }
        }
        let what = if sessions.hold.writes && is_write(method) {
            if is_document { Held::Form } else { Held::Script }
        } else if sessions.hold.visits && is_page {
            if is_write(method) { Held::Form } else { Held::Visit }
        } else {
            drop(self.cdp.call(session, "Fetch.continueRequest", json!({ "requestId": request })));
            return;
        };
        sessions.last += 1;
        let id = sessions.last;
        sessions.waiting.insert(id, (session.into(), request.into(), what));
        drop(sessions);
        self.emit(TabEvent::Held { id, what, method: method.into(), url: address.into() });
    }
}
