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
mod memory;
mod peers;
mod popups;
mod sessions;
mod tab;

use std::collections::VecDeque;
use std::sync::atomic::{AtomicU32, Ordering::SeqCst};
use std::sync::{Arc, OnceLock};

use parking_lot::Mutex;
use tokio::runtime::Handle;
use tokio::sync::oneshot;
use windows::Win32::Foundation::E_UNEXPECTED;
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::core::Result;

#[cfg(any(test, feature = "testing"))]
pub use engine::Testing;
pub use engine::{Options, WinEngine};

type Work = Box<dyn FnOnce() + Send>;

/// Runs something on the thread of the window. Called from that thread itself it may do it at once or later: the engine takes care that
/// nothing happens to a page from inside of its own event ([`in_turn`]).
pub type Ui = Arc<dyn Fn(Work) + Send + Sync>;

/// Everything in the order it was given, and never before the caller is done, whatever `ui` does. Whoever closes a page inside of an
/// event of that page takes away the ground the browser stands on. Nothing unwinds out of it.
fn in_turn(ui: Ui, runtime: Arc<OnceLock<Handle>>) -> Ui {
    let (waits, window) = (Arc::<Mutex<VecDeque<Work>>>::default(), Arc::<AtomicU32>::default());
    Arc::new(move |work| {
        waits.lock().push_back(work);
        let (from, thread) = (waits.clone(), window.clone());
        let next: Work = Box::new(move || {
            // SAFETY: a call without arguments.
            thread.store(unsafe { GetCurrentThreadId() }, SeqCst);
            let work = from.lock().pop_front();
            if let Some(work) = work {
                _ = calm(work);
            }
        });
        // SAFETY: as above.
        let is_window = window.load(SeqCst) == unsafe { GetCurrentThreadId() };
        match runtime.get() {
            // From another thread it can only be done later.
            Some(runtime) if is_window => {
                let ui = ui.clone();
                drop(runtime.spawn(async move { ui(next) }));
            }
            _ => ui(next),
        }
    })
}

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

    /// As the app does it: on the thread of the window at once, from any other one after a message to it.
    #[tokio::test(flavor = "multi_thread")]
    async fn nothing_is_done_inside_of_what_runs() {
        let (tell, told) = std::sync::mpsc::channel::<Work>();
        let window = std::thread::spawn(move || told.into_iter().for_each(|work| work()));
        let thread = window.thread().id();
        let at_once: Ui = Arc::new(move |work| if std::thread::current().id() == thread { work() } else { _ = tell.send(work) });
        let ui = in_turn(at_once, Arc::new(OnceLock::from(Handle::current())));
        let (said, all) = (Arc::<Mutex<Vec<u32>>>::default(), 50);
        let (own, inner) = (said.clone(), ui.clone());
        // The first one learns which thread it is.
        assert!(on_ui(&ui, |tell| _ = tell.send(())).await.is_some());
        let done = on_ui(&ui, move |tell| {
            for number in 1..=all {
                let own = own.clone();
                inner(Box::new(move || own.lock().push(number)));
            }
            inner(Box::new(move || _ = tell.send(())));
            own.lock().push(0);
        });
        done.await.unwrap();
        assert_eq!(*said.lock(), (0..=all).collect::<Vec<_>>());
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
