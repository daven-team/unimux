//! The language the engine speaks with a page (Chrome DevTools Protocol), inside this process: there is no port.

use futures::future::BoxFuture;
use serde_json::Value;
use tokio::sync::broadcast;

#[derive(Debug, Clone, PartialEq)]
pub struct CdpEvent {
    /// "" is the page itself, else the frame of another site.
    pub session: String,
    pub method: String,
    pub params: Value,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CdpError {
    /// The page answered with an error.
    Failed(String),
    /// No answer in [`crate::limits::ANSWER`].
    NoAnswer,
    /// The tab is closed, or its process is gone.
    Closed,
}

/// The events that come to [`Cdp::events`]: the browser wants to be asked for each by its name.
pub const EVENTS: &[&str] = &[
    "Accessibility.loadComplete",
    "DOM.documentUpdated",
    "Fetch.requestPaused",
    "Inspector.targetCrashed",
    "Network.loadingFailed",
    "Network.loadingFinished",
    "Network.requestWillBeSent",
    "Network.responseReceived",
    "Page.domContentEventFired",
    "Page.fileChooserOpened",
    "Page.frameAttached",
    "Page.frameDetached",
    "Page.frameNavigated",
    "Page.frameStartedLoading",
    "Page.frameStoppedLoading",
    "Page.lifecycleEvent",
    "Page.loadEventFired",
    "Page.navigatedWithinDocument",
    "Runtime.bindingCalled",
    "Runtime.executionContextsCleared",
    "Target.attachedToTarget",
    "Target.detachedFromTarget",
];

/// What only the engine calls. With one of these somebody else would undo what holds a request, answers a dialog or refuses a
/// permission, or let the page know that it is watched.
pub fn is_of_the_engine(method: &str) -> bool {
    method.starts_with("Fetch.")
        || matches!(method, "Target.setAutoAttach" | "Runtime.enable" | "Page.handleJavaScriptDialog" | "Browser.setPermission")
}

/// One tab. [`crate::Tab::cdp`] refuses what [`is_of_the_engine`]. A call that is dropped may still happen: what was sent is sent.
pub trait Cdp: Send + Sync {
    /// `session` "" is the page itself, else the frame of another site.
    fn call(&self, session: &str, method: &str, params: Value) -> BoxFuture<'static, Result<Value, CdpError>>;
    /// Only what happens from now on, and of [`EVENTS`]. An event comes only once its domain was enabled. Of a large one the body, the
    /// headers and the end of every long text are missing.
    fn events(&self) -> broadcast::Receiver<CdpEvent>;
}
