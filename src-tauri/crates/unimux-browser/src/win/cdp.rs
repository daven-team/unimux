//! One page as [`Cdp`]. Calls are begun on the thread of the window in the order they were made; what comes back is text there
//! and is read here.

use futures::FutureExt;
use futures::future::BoxFuture;
use serde_json::Value;
use tokio::sync::{broadcast, mpsc, oneshot, watch};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2, ICoreWebView2_11, ICoreWebView2DevToolsProtocolEventReceivedEventArgs2,
};
use webview2_com::{CallDevToolsProtocolMethodCompletedHandler, DevToolsProtocolEventReceivedEventHandler, take_pwstr};
use windows::core::{HSTRING, Interface, PWSTR, Result as WinResult};

use super::{Ui, engine, safe, safe_once};
use crate::cdp::{Cdp, CdpError, CdpEvent, EVENTS};
use crate::limits::ANSWER;

type Answer = Result<String, String>;

/// An event as the browser gives it.
pub struct Raw {
    pub session: String,
    pub method: &'static str,
    pub params: String,
}

/// How often the process of the page ended, and whether the tab is closed.
#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub struct Life {
    pub ended: u32,
    pub is_closed: bool,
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

/// From now on every one of [`EVENTS`] goes into `to`, in the order it happened.
pub fn listen(core: &ICoreWebView2, to: &mpsc::UnboundedSender<Raw>) -> WinResult<()> {
    for method in EVENTS {
        let to = to.clone();
        let heard = DevToolsProtocolEventReceivedEventHandler::create(safe(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let (mut params, mut session) = (PWSTR::null(), PWSTR::null());
            // SAFETY: the live arguments; both texts are ours to free.
            unsafe {
                args.ParameterObjectAsJson(&mut params)?;
                args.cast::<ICoreWebView2DevToolsProtocolEventReceivedEventArgs2>()?.SessionId(&mut session)?;
            }
            _ = to.send(Raw { session: take_pwstr(session), method, params: take_pwstr(params) });
            Ok(())
        })));
        let mut token = 0;
        // SAFETY: as above. The page keeps its receivers.
        unsafe {
            core.GetDevToolsProtocolEventReceiver(&HSTRING::from(*method))?
                .add_DevToolsProtocolEventReceived(&heard, &mut token)?;
        }
    }
    Ok(())
}
