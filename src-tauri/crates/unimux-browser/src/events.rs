//! What a tab says, to everybody who listens. What has to be heard is never lost, however much the page says besides: each
//! listener has a list of its own, and what a page can say as often as it likes stands in it only once, or a few times.

use std::collections::VecDeque;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};

use parking_lot::Mutex;
use tokio::sync::Notify;
use tokio::sync::broadcast::error::{RecvError, TryRecvError};
use url::Url;

use crate::engine::TabEvent;

/// So many of those that nobody needs for certain wait for one listener.
const AT_MOST: usize = 64;

#[derive(Default)]
struct List {
    waits: Mutex<VecDeque<TabEvent>>,
    comes: Notify,
    /// Nobody speaks any more.
    is_over: AtomicBool,
}

/// The one who speaks.
#[derive(Default)]
pub struct Teller(Mutex<Vec<Arc<List>>>);

/// One who listens. As a `broadcast::Receiver`, but it never says that something was lost.
pub struct TabEvents(Arc<List>);

impl Teller {
    pub fn listen(&self) -> TabEvents {
        let list = Arc::<List>::default();
        self.0.lock().push(list.clone());
        TabEvents(list)
    }

    /// Whether anybody listens.
    pub fn is_heard(&self) -> bool {
        // A list that only we have is one of somebody who went.
        self.0.lock().iter().any(|list| Arc::strong_count(list) > 1)
    }

    pub fn tell(&self, event: TabEvent) {
        let mut lists = self.0.lock();
        lists.retain(|list| Arc::strong_count(list) > 1);
        for list in lists.iter() {
            let mut waits = list.waits.lock();
            if fits(&waits, &event) {
                waits.push_back(event.clone());
                drop(waits);
                list.comes.notify_one();
            }
        }
    }
}

impl Teller {
    /// This one does not wait any more: whoever did not read of it yet need not.
    pub fn withdraw(&self, held: u64) {
        for list in self.0.lock().iter() {
            list.waits.lock().retain(|event| !matches!(event, TabEvent::Held { id, .. } if *id == held));
        }
    }
}

impl Drop for Teller {
    fn drop(&mut self) {
        for list in self.0.get_mut() {
            list.is_over.store(true, SeqCst);
            list.comes.notify_one();
        }
    }
}

fn fits(waits: &VecDeque<TabEvent>, event: &TabEvent) -> bool {
    use TabEvent::{Changed, Dialog, FocusOut, Refused, Shortcut, Touched, UserTyped};
    match event {
        // Heard once is heard: the state is asked for, and what was typed is not told.
        Changed => !waits.iter().any(|one| matches!(one, Changed)),
        UserTyped { url, is_act } => !waits.iter().any(
            |one| matches!(one, UserTyped { url: other, is_act: was_act } if is_same_place(url, other) && (*was_act || !is_act)),
        ),
        Touched => !waits.iter().any(|one| matches!(one, Touched)),
        Dialog(_) | FocusOut { .. } | Refused { .. } | Shortcut(_) => {
            let is_such = |one: &&TabEvent| matches!(one, Dialog(_) | FocusOut { .. } | Refused { .. } | Shortcut(_));
            waits.iter().filter(is_such).count() < AT_MOST
        }
        // There are only so many of each as a page may have tabs, files and requests that wait.
        _ => true,
    }
}

fn is_same_place(one: &str, other: &str) -> bool {
    let origin = |address| Url::parse(address).ok().map(|url| url.origin()).filter(|origin| origin.is_tuple());
    one == other || origin(one).is_some_and(|one| origin(other) == Some(one))
}

impl TabEvents {
    pub async fn recv(&mut self) -> Result<TabEvent, RecvError> {
        loop {
            match self.try_recv() {
                Ok(event) => return Ok(event),
                Err(TryRecvError::Closed) => return Err(RecvError::Closed),
                Err(_) => self.0.comes.notified().await,
            }
        }
    }

    pub fn try_recv(&mut self) -> Result<TabEvent, TryRecvError> {
        // Read before the list: what was said last is still heard.
        let is_over = self.0.is_over.load(SeqCst);
        self.0.waits.lock().pop_front().ok_or(if is_over { TryRecvError::Closed } else { TryRecvError::Empty })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::Held;
    use crate::view::{Dialog, DialogKind};

    fn held(id: u64) -> TabEvent {
        TabEvent::Held { id, what: Held::Script, method: "POST".into(), url: "http://a.test/".into() }
    }

    #[tokio::test]
    async fn noise_does_not_drown_what_has_to_be_heard() {
        let teller = Teller::default();
        assert!(!teller.is_heard());
        let mut events = teller.listen();
        for id in 0..3 {
            for _ in 0..10_000 {
                teller.tell(TabEvent::Changed);
                teller.tell(TabEvent::Dialog(Dialog { kind: DialogKind::Alert, text: "x".into() }));
            }
            teller.tell(held(id));
            for url in ["http://a.test/one", "http://a.test/two", "http://b.test/", "about:blank", "about:blank"] {
                teller.tell(TabEvent::UserTyped { url: url.into(), is_act: false });
            }
        }
        teller.tell(TabEvent::Closed);
        drop(teller);
        let (mut ids, mut all, mut typed, mut is_closed) = (Vec::new(), 0, Vec::new(), false);
        while let Ok(event) = events.recv().await {
            all += 1;
            match event {
                TabEvent::Held { id, .. } => ids.push(id),
                TabEvent::UserTyped { url, .. } => typed.push(url),
                TabEvent::Closed => is_closed = true,
                _ => {}
            }
        }
        // Every site in which was typed, each once.
        assert_eq!(typed, ["http://a.test/one", "http://b.test/", "about:blank"]);
        assert_eq!((ids, is_closed), (vec![0, 1, 2], true));
        assert!(all < 80, "{all}");
    }

    #[test]
    fn what_does_not_wait_any_more_is_not_told() {
        let teller = Teller::default();
        let mut events = teller.listen();
        (0..3).for_each(|id| teller.tell(held(id)));
        teller.withdraw(1);
        let ids = std::iter::from_fn(|| events.try_recv().ok()).filter_map(|event| match event {
            TabEvent::Held { id, .. } => Some(id),
            _ => None,
        });
        assert_eq!(ids.collect::<Vec<_>>(), [0, 2]);
    }

    #[tokio::test]
    async fn one_who_waits_is_woken_and_one_who_went_is_forgotten() {
        let teller = Arc::new(Teller::default());
        let (mut one, two) = (teller.listen(), teller.listen());
        let waits = tokio::spawn(async move { matches!(one.recv().await, Ok(TabEvent::Crashed)) });
        tokio::task::yield_now().await;
        teller.tell(TabEvent::Crashed);
        assert!(waits.await.unwrap());
        assert!(teller.is_heard());
        drop(two);
        assert!(!teller.is_heard());
    }
}
