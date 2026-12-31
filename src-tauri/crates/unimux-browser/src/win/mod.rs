//! The pages of WebView2: an environment, a data folder and windows of their own, nothing of the app's.
//!
//! Everything about a page happens on the thread of the window ([`Ui`]); it is started there and never waited for. What a page
//! says goes to tokio as text and is read there. [`environment`] starts the browser, [`host`] is the window a page lies in,
//! [`lock`] takes away what a page may not do, [`cdp`] speaks with it, [`sessions`] with its frames and workers, [`tab`] is all
//! of that as one [`crate::Tab`], [`left`] takes away what a browser that broke left, [`popups`] hides the windows that a page opens beside itself, [`peers`] tells the gate who belongs to the browser, and [`engine`] holds it together.

mod cdp;
mod engine;
mod environment;
mod host;
mod left;
mod lock;
mod peers;
mod popups;
mod sessions;
mod tab;

use std::sync::Arc;

use tokio::sync::oneshot;
use windows::Win32::Foundation::E_UNEXPECTED;
use windows::core::Result;

#[cfg(any(test, feature = "testing"))]
pub use engine::Testing;
pub use engine::{Options, WinEngine};

/// Runs something on the thread of the window, in the order it is given.
pub type Ui = Arc<dyn Fn(Box<dyn FnOnce() + Send>) + Send + Sync>;

/// Nothing of ours unwinds into the browser or into Windows: Rust would end the whole app there. `None`: it broke.
fn calm<T>(work: impl FnOnce() -> T) -> Option<T> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(work)).ok()
}

/// Every function that the browser calls goes through one of these two.
fn safe<A: 'static, B: 'static>(mut work: Box<dyn FnMut(A, B) -> Result<()>>) -> Box<dyn FnMut(A, B) -> Result<()>> {
    Box::new(move |a, b| calm(|| work(a, b)).unwrap_or_else(|| Err(E_UNEXPECTED.into())))
}

fn safe_once<A: 'static, B: 'static>(work: Box<dyn FnOnce(A, B) -> Result<()>>) -> Box<dyn FnOnce(A, B) -> Result<()>> {
    Box::new(move |a, b| calm(|| work(a, b)).unwrap_or_else(|| Err(E_UNEXPECTED.into())))
}

/// Runs `work` on the thread of the window. It may answer later, from a callback. `None`: it never will.
async fn on_ui<T: Send + 'static>(ui: &Ui, work: impl FnOnce(oneshot::Sender<T>) + Send + 'static) -> Option<T> {
    let (tell, answer) = oneshot::channel();
    ui(Box::new(move || work(tell)));
    answer.await.ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_breaks_in_a_call_of_the_browser_ends_there() {
        let hook = std::panic::take_hook();
        std::panic::set_hook(Box::new(|_| {}));
        let mut count = 0;
        let mut twice = safe(Box::new(move |a: i32, _: ()| {
            count += a;
            if count == 1 { panic!("the first time") } else { Ok(()) }
        }));
        assert!(twice(1, ()).is_err() && twice(1, ()).is_ok());
        assert!(safe_once(Box::new(|_: (), _: ()| panic!("at once")))((), ()).is_err());
        std::panic::set_hook(hook);
    }

    /// Whoever writes a new one is told here.
    #[test]
    fn every_function_that_the_browser_calls_is_safe() {
        for (name, text) in [
            ("cdp", include_str!("cdp.rs")),
            ("engine", include_str!("engine.rs")),
            ("environment", include_str!("environment.rs")),
            ("lock", include_str!("lock.rs")),
        ] {
            for (at, _) in text.match_indices("Handler::create(") {
                let rest = &text[at + "Handler::create(".len()..];
                assert!(rest.starts_with("safe(") || rest.starts_with("safe_once("), "{name}: {}", rest.lines().next().unwrap());
            }
        }
        for (name, text) in [("host", include_str!("host.rs")), ("popups", include_str!("popups.rs"))] {
            for (at, _) in text.match_indices("extern \"system\" fn") {
                let body: String = text[at..].lines().take(6).collect();
                assert!(body.contains("calm("), "{name}: {body}");
            }
        }
    }
}
