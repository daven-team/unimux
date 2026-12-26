//! The browser process of the pages ended: no reload brings a page back, so the main window and the windows of their own are
//! built again. The terminals and the chats live in this process and go on; the new pages adopt them as after a reload. A
//! window that was in the background comes back there, one behind others or minimized stays so.
//!
//! A few times in ten minutes; after that one notification, and the next try when the user opens the window.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use tauri::{Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

use super::renderer::ReloadLimiter;
use crate::context::AppContext;
use crate::windows::MAIN;

/// How long the old windows may take to go.
const GONE_WITHIN: Duration = Duration::from_secs(10);

/// How a window comes up.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stance {
    Front,
    Behind,
    Minimized,
}

/// The main window as it was.
#[derive(Debug, Clone)]
pub struct Place {
    pub stance: Stance,
    position: Option<PhysicalPosition<i32>>,
    size: Option<PhysicalSize<u32>>,
    is_maximized: bool,
}

impl Place {
    fn of(window: &WebviewWindow) -> Self {
        let is_maximized = window.is_maximized().unwrap_or(false);
        let is_minimized = window.is_minimized().unwrap_or(false);
        let stance = if is_minimized {
            Stance::Minimized
        } else if window.is_focused().unwrap_or(true) {
            Stance::Front
        } else {
            Stance::Behind
        };
        // The bounds of one that fills the screen or lies in the taskbar are not its own.
        let is_normal = !is_maximized && !is_minimized;
        Self {
            stance,
            position: window.outer_position().ok().filter(|_| is_normal),
            size: window.inner_size().ok().filter(|_| is_normal),
            is_maximized,
        }
    }

    /// On the hidden new window, right before it comes up: maximizing shows it.
    pub fn put(&self, window: &WebviewWindow) {
        if let Some(size) = self.size {
            let _ = window.set_size(size);
        }
        if let Some(position) = self.position {
            let _ = window.set_position(position);
        }
        if self.is_maximized {
            let _ = window.maximize();
        }
    }
}

pub struct Rebuild {
    runs: AtomicBool,
    /// The windows are dead, and nothing builds them again by itself.
    gave_up: AtomicBool,
    limiter: Mutex<ReloadLimiter>,
    place: Mutex<Option<Place>>,
}

impl Default for Rebuild {
    fn default() -> Self {
        Self {
            runs: AtomicBool::new(false),
            gave_up: AtomicBool::new(false),
            limiter: Mutex::new(ReloadLimiter::new(3, 10 * 60_000)),
            place: Mutex::new(None),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Next {
    Build,
    /// Say so, once.
    GiveUp,
    Nothing,
}

impl Rebuild {
    /// The windows go and come: neither their end nor a moment without one ends the app.
    pub fn runs(&self) -> bool {
        self.runs.load(Ordering::SeqCst)
    }

    /// Where the window was, once.
    pub fn take_place(&self) -> Option<Place> {
        self.place.lock().take()
    }

    /// The browser ended at `now`.
    fn ended(&self, now: u64) -> Next {
        if self.runs() || self.gave_up() {
            Next::Nothing
        } else if self.limiter.lock().allow(now) {
            self.runs.store(true, Ordering::SeqCst);
            Next::Build
        } else {
            self.gave_up.store(true, Ordering::SeqCst);
            Next::GiveUp
        }
    }

    /// The user opens a window that nothing would build again: whether it is tried once more.
    fn asked_for(&self) -> bool {
        self.gave_up.swap(false, Ordering::SeqCst) && !self.runs.swap(true, Ordering::SeqCst)
    }

    /// Nothing builds the windows again by itself: the user has to say so.
    pub fn gave_up(&self) -> bool {
        self.gave_up.load(Ordering::SeqCst)
    }

    /// Somebody wants the window: it comes in front of the others, wherever the old one stood.
    pub fn wanted(&self) {
        if let Some(place) = self.place.lock().as_mut() {
            place.stance = Stance::Front;
        }
    }

    fn done(&self, is_built: bool) {
        self.gave_up.store(!is_built, Ordering::SeqCst);
        self.runs.store(false, Ordering::SeqCst);
    }
}

/// The main page's browser ended.
pub fn browser_ended(ctx: &Arc<AppContext>) {
    if ctx.lifecycle.is_quitting() || ctx.lifecycle.is_gating() {
        return;
    }
    match ctx.lifecycle.rebuild.ended(super::wall_ms()) {
        Next::Build => build_later(ctx),
        Next::GiveUp => say(ctx),
        Next::Nothing => {}
    }
    // The icon stays as long as nothing else leads to a window.
    ctx.background.changed();
}

/// The main window was opened.
pub fn opened(ctx: &Arc<AppContext>) {
    if ctx.lifecycle.rebuild.asked_for() {
        build_later(ctx);
    }
}

/// Not in the message of the dead browser, and not on the thread the old windows need to go.
fn build_later(ctx: &Arc<AppContext>) {
    let ctx = ctx.clone();
    std::thread::spawn(move || {
        let built = build(&ctx);
        ctx.lifecycle.rebuild.done(built.is_ok());
        ctx.background.changed();
        match built {
            Ok(()) => ctx.crash.info("the windows are built again"),
            Err(e) if !ctx.lifecycle.is_quitting() => {
                ctx.crash.error(&format!("the windows could not be built again: {e}"));
                say(&ctx);
            }
            Err(_) => {}
        }
    });
}

/// The agents work on, so the button tries once more and ends nothing.
fn say(ctx: &Arc<AppContext>) {
    crate::background::offer_window(ctx, "Okno unimux przestało działać. Agenci pracują dalej.");
}

/// Runs `f` on the main thread and waits for it.
fn on_main<T: Send + 'static>(
    ctx: &Arc<AppContext>,
    f: impl FnOnce(&Arc<AppContext>) -> T + Send + 'static,
) -> Result<T, String> {
    let (done, answer) = std::sync::mpsc::channel();
    crate::background::on_main(ctx, move |ctx| {
        let _ = done.send(f(ctx));
    });
    answer.recv().map_err(|e| e.to_string())
}

fn build(ctx: &Arc<AppContext>) -> Result<(), String> {
    let app = ctx.app().cloned().ok_or("no app")?;
    let had_detached = on_main(ctx, |ctx| {
        let had_detached = ctx.detached.let_go();
        if let Some(window) = super::main_window(ctx) {
            *ctx.lifecycle.rebuild.place.lock() = Some(Place::of(&window));
            let _ = window.destroy();
        }
        had_detached
    })?;
    // The labels are free once the event loop has handled the end of the windows.
    let deadline = Instant::now() + GONE_WITHIN;
    let is_there = || app.webview_windows().into_keys().any(|label| label == MAIN || label.starts_with("detached-"));
    while is_there() {
        if Instant::now() >= deadline {
            return Err("the old windows did not go".into());
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    on_main(ctx, move |ctx| {
        if ctx.lifecycle.is_quitting() {
            return Err("unimux ends".into());
        }
        crate::windows::create_main(&app, ctx).map_err(|e| e.to_string())?;
        if had_detached {
            ctx.detached.start();
        }
        Ok(())
    })?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn three_times_in_ten_minutes_and_then_the_user_says() {
        let rebuild = Rebuild::default();
        for minute in 0..3 {
            assert_eq!(rebuild.ended(minute * 60_000), Next::Build);
            assert!(rebuild.runs());
            assert_eq!(rebuild.ended(minute * 60_000), Next::Nothing, "every window says that the browser ended");
            rebuild.done(true);
        }
        assert_eq!(rebuild.ended(180_000), Next::GiveUp);
        assert_eq!(rebuild.ended(190_000), Next::Nothing, "it is said once");
        assert!(!rebuild.runs());
        assert!(rebuild.asked_for() && rebuild.runs(), "the user opens the window");
        assert!(!rebuild.asked_for());
        *rebuild.place.lock() = Some(Place { stance: Stance::Minimized, position: None, size: None, is_maximized: true });
        rebuild.wanted();
        let place = rebuild.take_place().unwrap();
        assert!(place.stance == Stance::Front && place.is_maximized, "in front, and as large as it was");
        rebuild.done(true);
        assert!(!rebuild.asked_for(), "a window that works is left alone");
        assert_eq!(rebuild.ended(11 * 60_000), Next::Build);
    }

    #[test]
    fn a_window_that_could_not_be_built_waits_for_the_user() {
        let rebuild = Rebuild::default();
        assert_eq!(rebuild.ended(0), Next::Build);
        rebuild.done(false);
        assert_eq!(rebuild.ended(1), Next::Nothing);
        assert!(rebuild.asked_for());
    }
}
