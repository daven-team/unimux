//! One page as [`Cdp`]. Calls are begun on the thread of the window in the order they were made; what comes back is text there
//! and is read here.

use std::cell::RefCell;
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures::FutureExt;
use futures::future::BoxFuture;
use parking_lot::Mutex;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::{broadcast, mpsc, oneshot, watch};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2, ICoreWebView2_11, ICoreWebView2DevToolsProtocolEventReceivedEventArgs,
    ICoreWebView2DevToolsProtocolEventReceivedEventArgs2,
};
use webview2_com::{CallDevToolsProtocolMethodCompletedHandler, DevToolsProtocolEventReceivedEventHandler, take_pwstr};
use windows::Win32::System::Com::CoTaskMemFree;
use windows::core::{HSTRING, Interface, PWSTR, Result as WinResult};

use super::sessions::short;
use super::tab::WinTab;
use super::{Ui, engine, memory, safe, safe_once};
use crate::cdp::{Cdp, CdpError, CdpEvent, EVENTS, is_of_the_engine};
use crate::engine::TabEvent;
use crate::limits::{ANSWER, EVENTS_A_SECOND, EVENTS_AT_ONCE, LARGE_EVENT, MAX_ADDRESS};

type Answer = Result<String, String>;

/// An event as the browser gives it, without what nobody needs ([`slim`]).
pub struct Raw {
    pub session: String,
    pub method: &'static str,
    /// `None`: nobody can read it.
    pub params: Option<String>,
}

pub const PAUSED: &str = "Fetch.requestPaused";

/// A request that stands still. Nothing else of it is kept.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Paused {
    request_id: String,
    request: Asked,
    frame_id: Option<String>,
    resource_type: Option<String>,
    redirected_request_id: Option<String>,
}

#[derive(Deserialize)]
struct Asked {
    method: String,
    url: String,
}

impl Paused {
    fn short(self) -> Value {
        json!({
            "requestId": self.request_id,
            "request": { "method": short(&self.request.method), "url": short(&self.request.url) },
            "frameId": self.frame_id,
            "resourceType": self.resource_type,
            "redirectedRequestId": self.redirected_request_id,
        })
    }
}

/// How often the process of the page ended, and whether the tab is closed.
#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub struct Life {
    pub ended: u32,
    pub is_closed: bool,
}

/// What the browser said and nobody read yet.
#[derive(Default)]
pub struct Unread(Mutex<Backlog>);

#[derive(Default)]
struct Backlog {
    bytes: usize,
    /// It was too much: nothing more is taken until the half of it was read.
    is_over: bool,
    /// What came a moment ago, however long it was before it was cut, and when that was.
    flood: usize,
    last: Option<Instant>,
    /// When its page was ended.
    ended: Option<Instant>,
}

impl Unread {
    /// So many characters come now. What the browser has ready for us lies in our memory before we hear of it, and grows as long as we
    /// are slower than the page: too much in too short a time is as bad as too much that waits.
    fn comes(&self, count: usize, now: Instant) -> Comes {
        let mut is = self.0.lock();
        let since = is.last.map_or(Duration::ZERO, |last| now.duration_since(last));
        let gone = (since.as_secs_f64() * EVENTS_A_SECOND as f64) as usize;
        is.flood = is.flood.saturating_sub(gone) + count;
        is.last = Some(now);
        let is_flood = is.flood > EVENTS_AT_ONCE;
        if is.is_over || is.has_just_ended(now) {
            Comes::Late
        } else if is_flood {
            Comes::TooMuch
        } else {
            Comes::Good
        }
    }

    /// False: it is not to be kept.
    fn takes(&self, bytes: usize, limit: usize) -> bool {
        let mut is = self.0.lock();
        if is.bytes + bytes <= limit {
            is.bytes += bytes;
            return true;
        }
        is.is_over = is.bytes > limit / 2;
        false
    }

    /// False: it was ended a moment ago, and what still comes is of that page.
    fn ends(&self, now: Instant) -> bool {
        let mut is = self.0.lock();
        let is_first = !is.has_just_ended(now);
        if is_first {
            is.ended = Some(now);
        }
        is_first
    }

    pub fn read(&self, bytes: usize, limit: usize) {
        let mut is = self.0.lock();
        is.bytes -= bytes;
        is.is_over &= is.bytes > limit / 2;
    }
}

impl Backlog {
    fn has_just_ended(&self, now: Instant) -> bool {
        self.ended.is_some_and(|at| now.duration_since(at) < ENDS_IN)
    }
}

/// Characters of a request that no page sends without tricks: 6 MB of text come to 14 million, because the browser says a body twice.
/// Many smaller ones are [`EVENTS_AT_ONCE`].
const LARGE_BODY: usize = 16 * 1024 * 1024;

/// So long the process of a page may need to end. What comes meanwhile is thrown away.
const ENDS_IN: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Comes {
    Good,
    TooMuch,
    /// The page was ended already, and this is still of it.
    Late,
}

/// [`Cdp`] for everybody but the engine.
pub struct Outside(pub Arc<WinCdp>);

impl Cdp for Outside {
    fn call(&self, session: &str, method: &str, params: Value) -> BoxFuture<'static, Result<Value, CdpError>> {
        if is_of_the_engine(method) {
            let why = format!("only the engine calls {method}");
            return async { Err(CdpError::Failed(why)) }.boxed();
        }
        let mut params = params;
        if method == "Network.enable" && params["maxPostDataSize"].is_null() {
            // Else each request comes with its whole body.
            params["maxPostDataSize"] = 1.into();
        }
        self.0.call(session, method, params)
    }

    fn events(&self) -> broadcast::Receiver<CdpEvent> {
        self.0.events()
    }
}

pub struct WinCdp {
    pub tab: u32,
    pub ui: Ui,
    pub events: broadcast::Sender<CdpEvent>,
    pub life: watch::Sender<Life>,
}

impl WinCdp {
    fn begin(&self, session: &str, method: &str, params: &Value, tell: oneshot::Sender<Answer>) {
        let (id, session, method, params) = (self.tab, session.to_string(), method.to_string(), params.to_string());
        (self.ui)(Box::new(move || {
            // A closed tab drops `tell`, and the caller hears that.
            if let Some(page) = engine::page(id) {
                _ = call(&page.core, &session, &method, &params, tell);
            }
        }));
    }
}

impl Cdp for WinCdp {
    fn call(&self, session: &str, method: &str, params: Value) -> BoxFuture<'static, Result<Value, CdpError>> {
        let mut life = self.life.subscribe();
        let before = *life.borrow();
        if before.is_closed {
            return async { Err(CdpError::Closed) }.boxed();
        }
        let (tell, answer) = oneshot::channel();
        self.begin(session, method, &params, tell);
        // A page that hangs is freed: its scripts end. An address that opens slowly is no such page.
        let ends_scripts = !matches!(method.split('.').next(), Some("Page" | "Fetch" | "Target"));
        let (tab, ui, session) = (self.tab, self.ui.clone(), session.to_string());
        async move {
            tokio::select! {
                biased;
                answer = answer => match answer {
                    Ok(Ok(text)) => Ok(serde_json::from_str(&text).unwrap_or(Value::Null)),
                    Ok(Err(why)) => Err(CdpError::Failed(why)),
                    Err(_) => Err(CdpError::Closed),
                },
                _ = life.wait_for(|now| *now != before) => Err(CdpError::Closed),
                () = tokio::time::sleep(ANSWER) => {
                    if ends_scripts {
                        ui(Box::new(move || {
                            if let Some(page) = engine::page(tab) {
                                _ = call(&page.core, &session, "Runtime.terminateExecution", "{}", oneshot::channel().0);
                            }
                        }));
                    }
                    Err(CdpError::NoAnswer)
                }
            }
        }
        .boxed()
    }

    fn events(&self) -> broadcast::Receiver<CdpEvent> {
        self.events.subscribe()
    }
}

fn call(core: &ICoreWebView2, session: &str, method: &str, params: &str, tell: oneshot::Sender<Answer>) -> WinResult<()> {
    let done = CallDevToolsProtocolMethodCompletedHandler::create(safe_once(Box::new(move |code, answer| {
        _ = tell.send(match code {
            Ok(()) => Ok(answer),
            // `{"code":-32000,"message":"..."}`; without it only the number of the system is known.
            Err(why) => Err(match serde_json::from_str::<Value>(&answer) {
                Ok(told) if told["message"].is_string() => told["message"].as_str().unwrap_or_default().to_string(),
                _ => why.to_string(),
            }),
        });
        Ok(())
    })));
    let (session, method, params) = (HSTRING::from(session), HSTRING::from(method), HSTRING::from(params));
    // SAFETY: the live page, on its thread; the handler keeps what it needs.
    unsafe { core.cast::<ICoreWebView2_11>()?.CallDevToolsProtocolMethodForSession(&session, &method, &params, &done) }
}

/// What is left of an event. A page writes most of it, as long as it likes: what goes round is short. `None`: it cannot be read.
fn slim(method: &str, params: String) -> Option<String> {
    if method == PAUSED {
        return serde_json::from_str::<Paused>(&params).ok().map(|paused| paused.short().to_string());
    }
    if params.len() <= LARGE_EVENT {
        return Some(params);
    }
    let mut all = serde_json::from_str(&params).ok()?;
    cut(&mut all);
    let text = all.to_string();
    if text.len() <= LARGE_EVENT {
        return Some(text);
    }
    // Many short texts. Whose it is stands at the top.
    all.as_object_mut()?.retain(|_, one| !one.is_object() && !one.is_array());
    Some(all.to_string()).filter(|text| text.len() <= LARGE_EVENT)
}

/// Whose event it is, from its end: the names in it are sorted, and what a page writes cannot look like one of them.
fn request_of(end: &str) -> Option<&str> {
    end.rsplit_once(r#","requestId":""#)?.1.split_once('"').map(|(request, _)| request)
}

/// The bodies and the headers, and what comes after the first characters of a long text.
fn cut(value: &mut Value) {
    const LARGE: &[&str] = &[
        "postData",
        "postDataEntries",
        "headers",
        "headersText",
        "requestHeaders",
        "requestHeadersText",
        "initiator",
        "securityDetails",
    ];
    match value {
        Value::String(text) if text.len() > MAX_ADDRESS => *text = short(text),
        Value::Array(all) => all.iter_mut().for_each(cut),
        Value::Object(all) => {
            all.retain(|name, _| !LARGE.contains(&name.as_str()));
            all.values_mut().for_each(cut);
        }
        _ => {}
    }
}

/// From now on every one of [`EVENTS`] goes into `to`, in the order it happened. With more than `limit` bytes that nobody read the
/// page ends: nothing that a page does may take the memory of the app.
pub fn listen(core: &ICoreWebView2, to: &mpsc::UnboundedSender<Raw>, tab: &Arc<WinTab>) -> WinResult<()> {
    for method in EVENTS {
        let (to, tab) = (to.clone(), Arc::downgrade(tab));
        let heard = DevToolsProtocolEventReceivedEventHandler::create(safe(Box::new(move |core, args| {
            let (Some(core), Some(args), Some(tab)) = (core, args, tab.upgrade()) else { return Ok(()) };
            if *method != PAUSED || !memory::is_too_much() {
                return hear(method, &core, &Said::of(&args)?, &tab, &to);
            }
            // Its text only once the rest of it is gone: together they take the most. The app may have grown for another reason,
            // so that text says whose fault it is.
            LATER.with_borrow_mut(|later| later.push((core, args, tab.clone(), to.clone())));
            (tab.ui)(Box::new(|| {
                for (core, args, tab, to) in LATER.take() {
                    _ = Said::of(&args).and_then(|said| {
                        if said.text().len() < LARGE_BODY {
                            return hear(PAUSED, &core, &said, &tab, &to);
                        }
                        said.refuse(&core)?;
                        end(&core, &tab)
                    });
                }
            }));
            Ok(())
        })));
        let mut token = 0;
        // SAFETY: the live page on its thread, which keeps its receivers.
        unsafe {
            core.GetDevToolsProtocolEventReceiver(&HSTRING::from(*method))?
                .add_DevToolsProtocolEventReceived(&heard, &mut token)?;
        }
    }
    Ok(())
}

fn hear(method: &'static str, core: &ICoreWebView2, said: &Said, tab: &WinTab, to: &mpsc::UnboundedSender<Raw>) -> WinResult<()> {
    let mut comes = tab.unread.comes(said.text().len(), Instant::now());
    if comes == Comes::Good {
        let params = slim(method, String::from_utf16_lossy(said.text()));
        if tab.unread.takes(params.as_ref().map_or(0, String::len), tab.unread_limit) {
            _ = to.send(Raw { session: said.session.clone(), method, params });
            return Ok(());
        }
        comes = Comes::TooMuch;
    }
    // Nobody will answer it any more.
    if method == PAUSED {
        said.refuse(core)?;
    }
    if comes == Comes::Late { Ok(()) } else { end(core, tab) }
}

type Event = (ICoreWebView2, ICoreWebView2DevToolsProtocolEventReceivedEventArgs, Arc<WinTab>, mpsc::UnboundedSender<Raw>);

thread_local! {
    /// Events that are read once there is room.
    static LATER: RefCell<Vec<Event>> = RefCell::default();
}

/// Its page took too much of our memory.
fn end(core: &ICoreWebView2, tab: &WinTab) -> WinResult<()> {
    if !tab.unread.ends(Instant::now()) {
        return Ok(());
    }
    tab.emit(TabEvent::TookTooMuch);
    call(core, "", "Page.crash", "{}", oneshot::channel().0)
}

/// The text of an event, as the browser gives it.
struct Said {
    session: String,
    params: PWSTR,
}

impl Said {
    fn of(args: &ICoreWebView2DevToolsProtocolEventReceivedEventArgs) -> WinResult<Self> {
        let (mut params, mut session) = (PWSTR::null(), PWSTR::null());
        // SAFETY: arguments that we hold; both texts are ours to free.
        unsafe {
            args.cast::<ICoreWebView2DevToolsProtocolEventReceivedEventArgs2>()?.SessionId(&mut session)?;
            let session = take_pwstr(session);
            args.ParameterObjectAsJson(&mut params)?;
            Ok(Self { session, params })
        }
    }

    fn text(&self) -> &[u16] {
        // SAFETY: the browser ends its texts, and it is freed with this.
        if self.params.is_null() { &[] } else { unsafe { self.params.as_wide() } }
    }

    fn refuse(&self, core: &ICoreWebView2) -> WinResult<()> {
        let text = self.text();
        let end = String::from_utf16_lossy(&text[text.len().saturating_sub(400)..]);
        let Some(request) = request_of(&end) else { return Ok(()) };
        let params = json!({ "requestId": request, "errorReason": "Aborted" }).to_string();
        call(core, &self.session, "Fetch.failRequest", &params, oneshot::channel().0)
    }
}

impl Drop for Said {
    fn drop(&mut self) {
        // SAFETY: the browser made it for us, and nobody else frees it.
        unsafe { CoTaskMemFree(Some(self.params.as_ptr().cast())) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_request_goes_round_without_its_body() {
        let long = "y".repeat(3_000_000);
        // Half of a sign, as a script can write it: a reader of texts refuses it.
        let said = format!(
            r#"{{"requestId":"i1","request":{{"url":"http://a:b@shop.test/{long}","method":"POST","postData":"\ud800{long}","headers":{{"x":"{long}"}}}},"frameId":"f","resourceType":"Fetch"}}"#
        );
        let text = slim(PAUSED, said).unwrap();
        assert!(text.len() < 2 * MAX_ADDRESS, "{}", text.len());
        let is: Value = serde_json::from_str(&text).unwrap();
        assert!(is["request"]["url"].as_str().unwrap().starts_with("http://shop.test/yyy"));
        assert_eq!((&is["requestId"], &is["request"]["method"], &is["frameId"]), (&json!("i1"), &json!("POST"), &json!("f")));
        assert_eq!(is["redirectedRequestId"], Value::Null);
        assert!(slim(PAUSED, r#"{"request":{}}"#.into()).is_none());
    }

    #[test]
    fn a_large_event_keeps_whose_it_is() {
        let small = json!({ "requestId": "1", "request": { "headers": { "a": "b" } } }).to_string();
        assert_eq!(slim("Network.requestWillBeSent", small.clone()).unwrap(), small);
        let large =
            json!({ "requestId": "1", "type": "Document", "request": { "url": "z".repeat(1 << 20), "headers": { "a": "b" } } });
        let is: Value = serde_json::from_str(&slim("Network.requestWillBeSent", large.to_string()).unwrap()).unwrap();
        assert_eq!((&is["requestId"], &is["type"]), (&json!("1"), &json!("Document")));
        assert_eq!((is["request"]["url"].as_str().unwrap().len(), &is["request"]["headers"]), (MAX_ADDRESS, &Value::Null));
        let many = json!({ "id": 7, "all": vec!["some words"; 100_000] }).to_string();
        assert_eq!(slim("Page.frameNavigated", many).unwrap(), r#"{"id":7}"#);
    }

    #[test]
    fn what_nobody_reads_has_an_end() {
        let (unread, now) = (Unread::default(), Instant::now());
        assert!(unread.takes(60, 100) && unread.takes(40, 100));
        assert!(!unread.takes(1, 100));
        assert_eq!(unread.comes(1, now), Comes::Late, "from then on nothing");
        unread.read(40, 100);
        assert_eq!(unread.comes(1, now), Comes::Late);
        unread.read(20, 100);
        assert_eq!(unread.comes(1, now), Comes::Good, "the half was read");
        unread.read(40, 100);
        // One alone that is too long: nobody will read anything that could end it.
        assert!(!unread.takes(101, 100));
        assert_eq!(unread.comes(1, now), Comes::Good);
    }

    #[test]
    fn a_flood_is_known_by_its_length_and_time() {
        let (unread, start) = (Unread::default(), Instant::now());
        let part = EVENTS_AT_ONCE / 4;
        assert!((0..4).all(|_| unread.comes(part, start) == Comes::Good));
        assert_eq!(unread.comes(1, start), Comes::TooMuch);
        assert!(unread.ends(start) && !unread.ends(start), "once");
        assert_eq!(unread.comes(1, start), Comes::Late);
        // It has gone by.
        assert_eq!(unread.comes(part, start + Duration::from_secs(3600)), Comes::Good);
        assert_eq!(unread.comes(EVENTS_AT_ONCE + 1, start + Duration::from_secs(9999)), Comes::TooMuch, "one alone");
    }

    #[test]
    fn a_request_is_known_without_reading_all_of_it() {
        let end = r#"\",\"requestId\":\"no\""},"requestId":"interception-job-7.0","resourceType":"XHR"}"#;
        assert_eq!(request_of(end), Some("interception-job-7.0"));
        assert_eq!(request_of(r#"{"frameId":"x"}"#), None);
    }

    #[test]
    fn some_calls_are_only_for_the_engine() {
        for method in ["Fetch.enable", "Fetch.disable", "Target.setAutoAttach", "Runtime.enable", "Browser.setPermission"] {
            assert!(is_of_the_engine(method), "{method}");
        }
        assert!(!is_of_the_engine("Runtime.evaluate") && !is_of_the_engine("Page.navigate"));
    }
}
