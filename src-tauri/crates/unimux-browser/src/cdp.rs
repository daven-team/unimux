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

/// One tab. A call that is dropped may still happen: what was sent is sent.
pub trait Cdp: Send + Sync {
    /// `session` "" is the page itself, else the frame of another site.
    fn call(&self, session: &str, method: &str, params: Value) -> BoxFuture<'static, Result<Value, CdpError>>;
    /// Only what happens from now on. An event comes only once its domain was enabled.
    fn events(&self) -> broadcast::Receiver<CdpEvent>;
}
