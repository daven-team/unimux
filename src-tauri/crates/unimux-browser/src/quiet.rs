//! When a page is quiet after a step: [`crate::limits::QUIET`] without a new request, at most [`crate::limits::QUIET_AT_MOST`].

use tokio::sync::broadcast::Receiver;
use tokio::sync::broadcast::error::RecvError;
use tokio::sync::watch;
use tokio::time::{Instant, sleep_until, timeout_at};

use crate::cdp::CdpEvent;
use crate::engine::{Tab, TabEvent};
use crate::events::TabEvents;
use crate::limits::{QUIET, QUIET_AT_MOST};

/// Hears a page from before a step on.
pub struct Quiet {
    requests: Receiver<CdpEvent>,
    events: TabEvents,
}

impl Quiet {
    pub fn of(tab: &dyn Tab) -> Self {
        Self { requests: tab.cdp().events(), events: tab.events() }
    }

    /// Until nothing new was asked for, or something waits for the user. True: it does. `moved` says that this may have changed:
    /// whoever writes it down hears of it no sooner than we do.
    pub async fn wait(&mut self, tab: &dyn Tab, moved: &mut watch::Receiver<u64>, waits: impl Fn() -> bool) -> bool {
        let end = Instant::now() + QUIET_AT_MOST;
        let mut last = Instant::now();
        while !waits() {
            let is_loading = tab.state().is_loading;
            let until = if is_loading { end } else { (last + QUIET).min(end) };
            if Instant::now() >= until {
                return false;
            }
            tokio::select! {
                () = sleep_until(until) => {}
                Ok(()) = moved.changed() => {}
                event = self.requests.recv() => match event {
                    Ok(event) if event.method == "Network.requestWillBeSent" => last = Instant::now(),
                    Ok(_) => {}
                    Err(RecvError::Lagged(_)) => last = Instant::now(),
                    Err(RecvError::Closed) => return false,
                },
                event = self.events.recv() => match event {
                    Ok(TabEvent::Closed | TabEvent::Crashed) | Err(RecvError::Closed) => return false,
                    // It began or ended to load: what comes with it is not there yet.
                    Ok(TabEvent::Changed) if tab.state().is_loading != is_loading => last = Instant::now(),
                    _ => {}
                },
            }
        }
        true
    }

    /// Waits a moment more for others of the same kind, so that the user is asked once for all of them.
    pub async fn rest(&mut self) {
        let end = Instant::now() + QUIET;
        while matches!(timeout_at(end, self.requests.recv()).await, Ok(Ok(_) | Err(RecvError::Lagged(_)))) {}
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use serde_json::json;

    use super::*;
    use crate::engine::Engine;
    use crate::fake::FakeEngine;

    #[tokio::test(start_paused = true)]
    async fn a_page_is_quiet_when_it_asks_for_nothing_new() {
        let engine = FakeEngine::new();
        let tab = engine.open_tab("t").await.unwrap();
        let fake = engine.tabs()[0].clone();
        let began = Instant::now();
        let (tell, mut moved) = watch::channel(0);
        assert!(!Quiet::of(&*tab).wait(&*tab, &mut moved, || false).await);
        assert_eq!(began.elapsed(), QUIET);

        let mut quiet = Quiet::of(&*tab);
        fake.set(|state| state.is_loading = true);
        let page = fake.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(1)).await;
            page.set(|state| state.is_loading = false);
            tokio::time::sleep(Duration::from_millis(200)).await;
            page.page.emit("", "Network.requestWillBeSent", json!({}));
        });
        let began = Instant::now();
        assert!(!quiet.wait(&*tab, &mut moved, || false).await);
        assert_eq!(began.elapsed(), Duration::from_millis(1_500));

        // One that never ends to load, and one that always asks for more.
        fake.set(|state| state.is_loading = true);
        let began = Instant::now();
        assert!(!Quiet::of(&*tab).wait(&*tab, &mut moved, || false).await);
        assert_eq!(began.elapsed(), QUIET_AT_MOST);
        assert!(Quiet::of(&*tab).wait(&*tab, &mut moved, || true).await);

        // The page loads until the user answers, and that somebody waits for them is written down after the last event of the page.
        let is_there = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let there = is_there.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(10)).await;
            there.store(true, std::sync::atomic::Ordering::SeqCst);
            tell.send_modify(|count| *count += 1);
        });
        let began = Instant::now();
        let waits = || is_there.load(std::sync::atomic::Ordering::SeqCst);
        assert!(Quiet::of(&*tab).wait(&*tab, &mut moved, waits).await);
        assert_eq!(began.elapsed(), Duration::from_millis(10));
    }
}
