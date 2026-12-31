//! The two voices of a tab in one order. What the tab wants (a request, a new tab, its end) comes before the noise of the browser, or
//! a page with much traffic would keep it from being heard. But what the browser said before it comes first: a request of a new
//! document must not meet a yes that was for the document before it.

use tokio::sync::broadcast::Receiver;
use tokio::sync::broadcast::error::{RecvError, TryRecvError};

use crate::cdp::CdpEvent;
use crate::engine::{Tab, TabEvent};

pub enum Heard {
    Browser(CdpEvent),
    /// Some of what the browser said is gone.
    Lost,
    Tab(TabEvent),
    Over,
}

pub struct Ears {
    events: Receiver<TabEvent>,
    said: Receiver<CdpEvent>,
    /// An event of the tab, and how much the browser had said when it came.
    next: Option<(TabEvent, usize)>,
}

impl Ears {
    pub fn of(tab: &dyn Tab) -> Self {
        Self { events: tab.events(), said: tab.cdp().events(), next: None }
    }

    pub async fn hear(&mut self) -> Heard {
        loop {
            if let Some((event, before)) = self.next.take() {
                if before == 0 {
                    return Heard::Tab(event);
                }
                match self.said.try_recv() {
                    Ok(said) => {
                        self.next = Some((event, before - 1));
                        return Heard::Browser(said);
                    }
                    Err(TryRecvError::Lagged(_)) => {
                        self.next = Some((event, self.said.len()));
                        return Heard::Lost;
                    }
                    Err(TryRecvError::Empty | TryRecvError::Closed) => return Heard::Tab(event),
                }
            }
            tokio::select! {
                biased;
                event = self.events.recv() => match event {
                    Ok(event) => self.next = Some((event, self.said.len())),
                    // A request among them never leaves, and the page is asked for the rest.
                    Err(RecvError::Lagged(_)) => {}
                    Err(RecvError::Closed) => return Heard::Over,
                },
                said = self.said.recv() => return match said {
                    Ok(said) => Heard::Browser(said),
                    Err(RecvError::Lagged(_)) => Heard::Lost,
                    Err(RecvError::Closed) => Heard::Over,
                },
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::engine::Engine;
    use crate::fake::FakeEngine;

    #[tokio::test]
    async fn a_noisy_page_does_not_drown_what_its_tab_wants() {
        let engine = FakeEngine::new();
        let tab = engine.open_tab("t").await.unwrap();
        let fake = engine.tabs()[0].clone();
        let mut ears = Ears::of(&*tab);
        let noise = |method: &str| fake.page.emit("", method, json!({}));
        noise("before 1");
        noise("before 2");
        fake.emit(TabEvent::Crashed);
        let mut heard = Vec::new();
        // The page says more than one can hear.
        for _ in 0..10 {
            noise("after");
            noise("after");
            match ears.hear().await {
                Heard::Browser(said) => heard.push(said.method),
                Heard::Tab(TabEvent::Crashed) => break,
                _ => panic!("nothing else was said"),
            }
        }
        // As much as was there when it was heard, in its order, and not one more.
        assert_eq!(heard, ["before 1", "before 2", "after", "after"]);
        assert!(matches!(ears.hear().await, Heard::Browser(_)));
    }
}
