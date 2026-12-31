//! One page as [`Tab`]: what is known of it on every thread. The page itself is an [`engine::Page`] on the thread of the window.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::{Arc, Weak};
use std::time::Duration;

use futures::future::BoxFuture;
use parking_lot::Mutex;
use tokio::sync::{broadcast, watch};

use super::cdp::{Life, WinCdp};
use super::engine::{self, Inner};
use super::sessions::Sessions;
use super::{Ui, host};
use crate::cdp::{Cdp, CdpError};
use crate::engine::{Hold, Place, Tab, TabEvent, TabState};

pub struct WinTab {
    pub id: u32,
    pub thread: String,
    pub ui: Ui,
    pub engine: Weak<Inner>,
    pub cdp: Arc<WinCdp>,
    pub sessions: Mutex<Sessions>,
    state: Mutex<TabState>,
    events: broadcast::Sender<TabEvent>,
    is_users: AtomicBool,
    /// How long a request waits for its answer.
    pub held: Duration,
    me: Weak<WinTab>,
}

impl WinTab {
    pub fn new(id: u32, thread: &str, ui: &Ui, engine: Weak<Inner>, hold: Hold, held: Duration) -> Arc<Self> {
        let cdp = WinCdp { tab: id, ui: ui.clone(), events: broadcast::channel(4096).0, life: watch::channel(Life::default()).0 };
        let mut sessions = Sessions::default();
        sessions.hold = hold;
        Arc::new_cyclic(|me| Self {
            id,
            thread: thread.into(),
            ui: ui.clone(),
            engine,
            cdp: Arc::new(cdp),
            sessions: Mutex::new(sessions),
            state: Mutex::new(TabState { url: "about:blank".into(), ..TabState::default() }),
            events: broadcast::channel(256).0,
            is_users: AtomicBool::new(false),
            held,
            me: me.clone(),
        })
    }

    pub fn is_users(&self) -> bool {
        self.is_users.load(SeqCst)
    }

    /// Whether anybody hears the events.
    pub fn is_heard(&self) -> bool {
        self.events.receiver_count() > 0
    }

    pub fn emit(&self, event: TabEvent) {
        _ = self.events.send(event);
    }

    /// Tells about it only when something is another way than before.
    pub fn change(&self, change: impl FnOnce(&mut TabState)) {
        let is_new = {
            let mut state = self.state.lock();
            let before = state.clone();
            change(&mut state);
            *state != before
        };
        if is_new {
            self.emit(TabEvent::Changed);
        }
    }

    /// Every call that waits ends.
    pub fn end(&self, is_closed: bool) {
        self.cdp.life.send_modify(|life| {
            life.ended += 1;
            life.is_closed |= is_closed;
        });
    }

    /// Does something with the page, if it is still there.
    fn with_page(&self, work: impl FnOnce(&engine::Page) + Send + 'static) {
        let id = self.id;
        (self.ui)(Box::new(move || {
            if let Some(page) = engine::page(id) {
                work(&page);
            }
        }));
    }
}

impl Tab for WinTab {
    fn id(&self) -> u32 {
        self.id
    }

    fn cdp(&self) -> Arc<dyn Cdp> {
        self.cdp.clone()
    }

    fn state(&self) -> TabState {
        self.state.lock().clone()
    }

    fn events(&self) -> broadcast::Receiver<TabEvent> {
        // Nothing comes to wait between the two.
        let sessions = self.sessions.lock();
        let events = self.events.subscribe();
        sessions.waiting().for_each(|waits| self.emit(waits));
        events
    }

    fn place(&self, place: Option<Place>) {
        self.with_page(move |page| _ = host::place(page.window, &page.controller, place.as_ref()));
    }

    fn give_mouse(&self, to_user: bool) {
        self.is_users.store(to_user, SeqCst);
        self.give_windows(to_user);
        self.with_page(move |page| {
            host::give_mouse(page.window, to_user);
            page.answer_dialogs(!to_user);
        });
    }

    fn focus(&self, back: bool) {
        self.with_page(move |page| host::focus(&page.controller, back));
    }

    fn rest(&self, is_resting: bool) {
        self.with_page(move |page| page.rest(is_resting));
    }

    fn answer_download(&self, id: u64, to: Option<PathBuf>) {
        self.with_page(move |page| page.answer_download(id, to));
    }

    fn hold(&self, hold: Hold) -> BoxFuture<'static, Result<(), CdpError>> {
        self.set_hold(hold)
    }

    fn answer_held(&self, id: u64, may_go: bool) {
        self.answer(id, may_go);
    }

    fn close(&self) {
        let (id, me) = (self.id, self.me.upgrade());
        (self.ui)(Box::new(move || {
            engine::close(id);
            drop(me);
        }));
    }
}
