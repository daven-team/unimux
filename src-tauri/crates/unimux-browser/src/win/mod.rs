//! The pages of WebView2: an environment, a data folder and windows of their own, nothing of the app's.
//!
//! Everything about a page happens on the thread of the window ([`Ui`]); it is started there and never waited for. What a page
//! says goes to tokio as text and is read there. [`environment`] starts the browser, [`host`] is the window a page lies in,
//! [`lock`] takes away what a page may not do, [`cdp`] speaks with it, [`sessions`] with its frames and workers, [`tab`] is all
//! of that as one [`crate::Tab`], [`peers`] tells the gate who belongs to the browser, and [`engine`] holds it together.

mod cdp;
mod engine;
mod environment;
mod host;
mod lock;
mod peers;
mod sessions;
mod tab;

use std::sync::Arc;

use tokio::sync::oneshot;

#[cfg(any(test, feature = "testing"))]
pub use engine::Testing;
pub use engine::{Options, WinEngine};

/// Runs something on the thread of the window, in the order it is given.
pub type Ui = Arc<dyn Fn(Box<dyn FnOnce() + Send>) + Send + Sync>;

/// Runs `work` on the thread of the window. It may answer later, from a callback. `None`: it never will.
async fn on_ui<T: Send + 'static>(ui: &Ui, work: impl FnOnce(oneshot::Sender<T>) + Send + 'static) -> Option<T> {
    let (tell, answer) = oneshot::channel();
    ui(Box::new(move || work(tell)));
    answer.await.ok()
}
