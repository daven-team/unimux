//! An engine without a browser, for tests: a page answers what the test says, and everything that reached it is written down.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering::SeqCst};

use futures::FutureExt;
use futures::future::BoxFuture;
use parking_lot::Mutex;
use serde_json::{Value, json};
use tokio::sync::{broadcast, watch};

use crate::cdp::{Cdp, CdpError, CdpEvent, is_of_the_engine};
use crate::engine::{Engine, Hold, Place, Tab, TabEvent, TabState};
use crate::error::BrowserError;
use crate::events::{TabEvents, Teller};

type Answer = Arc<dyn Fn(&str, &Value) -> Result<Value, CdpError> + Send + Sync>;

/// One call that went to a page.
#[derive(Debug, Clone, PartialEq)]
pub struct Call {
    pub session: String,
    pub method: String,
    pub params: Value,
}

pub struct FakeCdp {
    answers: Mutex<HashMap<String, Answer>>,
    calls: Mutex<Vec<Call>>,
    events: broadcast::Sender<CdpEvent>,
    held: watch::Sender<HashSet<String>>,
    is_closed: watch::Sender<bool>,
}

impl Default for FakeCdp {
    fn default() -> Self {
        Self {
            answers: Mutex::default(),
            calls: Mutex::default(),
            events: broadcast::channel(256).0,
            held: watch::channel(HashSet::new()).0,
            is_closed: watch::channel(false).0,
        }
    }
}

impl FakeCdp {
    /// What the page answers to `method` from now on; the function gets the session and the parameters. Without an answer an
    /// `enable` and an `Input` work, and everything else fails.
    pub fn on(&self, method: &str, answer: impl Fn(&str, &Value) -> Result<Value, CdpError> + Send + Sync + 'static) {
        self.answers.lock().insert(method.into(), Arc::new(answer));
    }

    /// The same answer every time.
    pub fn say(&self, method: &str, answer: Value) {
        self.on(method, move |_, _| Ok(answer.clone()));
    }

    /// Calls of `method` get no answer before [`Self::release`]. They are written down at once, as they are sent at once.
    pub fn hold(&self, method: &str) {
        self.held.send_modify(|held| _ = held.insert(method.into()));
    }

    pub fn release(&self, method: &str) {
        self.held.send_modify(|held| _ = held.remove(method));
    }

    pub fn emit(&self, session: &str, method: &str, params: Value) {
        _ = self.events.send(CdpEvent { session: session.into(), method: method.into(), params });
    }

    pub fn calls(&self) -> Vec<Call> {
        self.calls.lock().clone()
    }

    /// The parameters of every call of `method`.
    pub fn calls_of(&self, method: &str) -> Vec<Value> {
        self.calls.lock().iter().filter(|call| call.method == method).map(|call| call.params.clone()).collect()
    }
}

impl Cdp for FakeCdp {
    fn call(&self, session: &str, method: &str, params: Value) -> BoxFuture<'static, Result<Value, CdpError>> {
        if *self.is_closed.borrow() {
            return async { Err(CdpError::Closed) }.boxed();
        }
        if is_of_the_engine(method) {
            let why = format!("only the engine calls {method}");
            return async { Err(CdpError::Failed(why)) }.boxed();
        }
        self.calls.lock().push(Call { session: session.into(), method: method.into(), params: params.clone() });
        let answer = self.answers.lock().get(method).cloned();
        let (mut held, mut is_closed) = (self.held.subscribe(), self.is_closed.subscribe());
        let (session, method) = (session.to_string(), method.to_string());
        async move {
            tokio::select! {
                biased;
                _ = is_closed.wait_for(|closed| *closed) => return Err(CdpError::Closed),
                _ = held.wait_for(|held| !held.contains(&method)) => {}
            }
            match answer {
                Some(answer) => answer(&session, &params),
                None if method.ends_with(".enable") || method.starts_with("Input.") => Ok(json!({})),
                None => Err(CdpError::Failed(format!("the test has no answer for {method}"))),
            }
        }
        .boxed()
    }

    fn events(&self) -> broadcast::Receiver<CdpEvent> {
        self.events.subscribe()
    }
}

/// What was done to a tab from outside of the page.
#[derive(Debug, Clone, PartialEq)]
pub enum Done {
    Placed(Option<Place>),
    MouseTo {
        user: bool,
    },
    Focused {
        back: bool,
    },
    Rests(bool),
    Download {
        id: u64,
        to: Option<PathBuf>,
    },
    Holds(Hold),
    Freed(bool),
    /// [`Engine::hold_chat`].
    ChatHolds(Hold),
    Held {
        id: u64,
        may_go: bool,
    },
    Closed,
}

pub struct FakeTab {
    id: u32,
    pub thread: String,
    pub page: Arc<FakeCdp>,
    state: Mutex<TabState>,
    done: Mutex<Vec<Done>>,
    events: Teller,
    taken_back: Mutex<HashSet<u64>>,
    lets_slip: Arc<AtomicBool>,
}

impl FakeTab {
    pub fn set(&self, change: impl FnOnce(&mut TabState)) {
        change(&mut self.state.lock());
        self.emit(TabEvent::Changed);
    }

    pub fn emit(&self, event: TabEvent) {
        self.events.tell(event);
    }

    pub fn done(&self) -> Vec<Done> {
        self.done.lock().clone()
    }

    /// The page does not want this request any more. Nobody hears of it before the answer.
    pub fn take_back(&self, id: u64) {
        self.taken_back.lock().insert(id);
    }

    pub fn is_closed(&self) -> bool {
        *self.page.is_closed.borrow()
    }

    fn note(&self, done: Done) {
        self.done.lock().push(done);
    }
}

impl Tab for FakeTab {
    fn id(&self) -> u32 {
        self.id
    }
    fn cdp(&self) -> Arc<dyn Cdp> {
        self.page.clone()
    }
    fn state(&self) -> TabState {
        self.state.lock().clone()
    }
    fn events(&self) -> TabEvents {
        self.events.listen()
    }
    fn place(&self, place: Option<Place>) {
        self.note(Done::Placed(place));
    }
    fn give_mouse(&self, to_user: bool) {
        self.note(Done::MouseTo { user: to_user });
    }
    fn focus(&self, back: bool) {
        self.note(Done::Focused { back });
    }
    fn rest(&self, is_resting: bool) {
        self.note(Done::Rests(is_resting));
    }
    fn answer_download(&self, id: u64, to: Option<PathBuf>) {
        self.note(Done::Download { id, to });
    }
    fn hold(&self, hold: Hold) -> BoxFuture<'static, Result<(), CdpError>> {
        self.note(Done::Holds(hold));
        async { Ok(()) }.boxed()
    }
    fn free(&self, is_free: bool) -> BoxFuture<'static, Result<(), CdpError>> {
        self.note(Done::Freed(is_free));
        let slips = !is_free && self.lets_slip.load(SeqCst);
        async move { if slips { Err(CdpError::NoAnswer) } else { Ok(()) } }.boxed()
    }
    fn answer_held(&self, id: u64, may_go: bool) -> BoxFuture<'static, Result<(), CdpError>> {
        self.note(Done::Held { id, may_go });
        let is_gone = self.taken_back.lock().contains(&id);
        async move { if is_gone { Err(CdpError::Failed("it does not wait any more".into())) } else { Ok(()) } }.boxed()
    }
    fn close(&self) {
        if !self.page.is_closed.send_replace(true) {
            self.note(Done::Closed);
            self.emit(TabEvent::Closed);
        }
    }
}

type Setup = Box<dyn Fn(&FakeTab) + Send + Sync>;

#[derive(Default)]
pub struct FakeEngine {
    tabs: Mutex<Vec<Arc<FakeTab>>>,
    setup: Mutex<Option<Setup>>,
    refuses: Mutex<Option<BrowserError>>,
    last_id: AtomicU32,
    cleared: AtomicU32,
    local: Mutex<HashMap<String, Vec<u16>>>,
    held: Mutex<HashMap<String, Hold>>,
    lets_slip: Arc<AtomicBool>,
}

impl FakeEngine {
    pub fn new() -> Arc<Self> {
        Arc::default()
    }

    /// Runs with every new tab before anybody has it: the answers of its page.
    pub fn each_tab(&self, setup: impl Fn(&FakeTab) + Send + Sync + 'static) {
        *self.setup.lock() = Some(Box::new(setup));
    }

    /// `Some`: no tab opens from now on.
    pub fn refuse(&self, why: Option<BrowserError>) {
        *self.refuses.lock() = why;
    }

    /// Every tab that was ever opened, closed ones too.
    pub fn tabs(&self) -> Vec<Arc<FakeTab>> {
        self.tabs.lock().clone()
    }

    pub fn cleared(&self) -> u32 {
        self.cleared.load(SeqCst)
    }

    /// What is held in the whole chat.
    pub fn held_in(&self, thread: &str) -> Hold {
        self.held.lock().get(thread).copied().unwrap_or_default()
    }

    /// A frame does not say that it sends nothing: from now on [`Engine::hold_chat`] and an end of [`Tab::free`] are no success.
    pub fn let_slip(&self, does: bool) {
        self.lets_slip.store(does, SeqCst);
    }

    /// What the chat may open of this computer.
    pub fn local_of(&self, thread: &str) -> Vec<u16> {
        self.local.lock().get(thread).cloned().unwrap_or_default()
    }

    /// Whether anybody said that since the chat was closed.
    pub fn has_local(&self, thread: &str) -> bool {
        self.local.lock().contains_key(thread)
    }

    /// The page of `tab` opens another one.
    pub fn open_from(&self, tab: &FakeTab) -> Arc<FakeTab> {
        let opened = self.new_tab(&tab.thread);
        tab.emit(TabEvent::Opened(opened.clone()));
        opened
    }

    fn new_tab(&self, thread: &str) -> Arc<FakeTab> {
        let tab = Arc::new(FakeTab {
            id: self.last_id.fetch_add(1, SeqCst) + 1,
            thread: thread.into(),
            page: Arc::default(),
            state: Mutex::new(TabState { url: "about:blank".into(), ..TabState::default() }),
            done: Mutex::default(),
            events: Teller::default(),
            taken_back: Mutex::default(),
            lets_slip: self.lets_slip.clone(),
        });
        if let Some(setup) = &*self.setup.lock() {
            setup(&tab);
        }
        self.tabs.lock().push(tab.clone());
        tab
    }
}

impl Engine for FakeEngine {
    fn open_tab(&self, thread: &str) -> BoxFuture<'static, Result<Arc<dyn Tab>, BrowserError>> {
        let opened = match self.refuses.lock().clone() {
            Some(why) => Err(why),
            None => Ok(self.new_tab(thread) as Arc<dyn Tab>),
        };
        async move { opened }.boxed()
    }

    fn local_pages(&self, thread: &str, ports: &[u16]) {
        self.local.lock().insert(thread.into(), ports.to_vec());
    }

    fn close_chat(&self, thread: &str) {
        self.local.lock().remove(thread);
        self.held.lock().remove(thread);
        self.tabs().iter().filter(|tab| tab.thread == thread).for_each(|tab| tab.close());
    }

    fn hold_chat(&self, thread: &str, hold: Hold) -> BoxFuture<'static, Result<(), CdpError>> {
        self.held.lock().insert(thread.into(), hold);
        self.tabs().iter().filter(|tab| tab.thread == thread).for_each(|tab| tab.note(Done::ChatHolds(hold)));
        let slips = hold.writes && self.lets_slip.load(SeqCst);
        async move { if slips { Err(CdpError::NoAnswer) } else { Ok(()) } }.boxed()
    }

    fn clear(&self) -> BoxFuture<'static, Result<(), BrowserError>> {
        self.tabs().iter().for_each(|tab| tab.close());
        self.cleared.fetch_add(1, SeqCst);
        async { Ok(()) }.boxed()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_page_says_what_the_test_says_and_a_closed_one_nothing() {
        let engine = FakeEngine::new();
        engine.each_tab(|tab| tab.page.say("Page.getFrameTree", json!({ "id": 1 })));
        let tab = engine.open_tab("t1").await.unwrap();
        let fake = engine.tabs()[0].clone();
        let (cdp, mut events) = (tab.cdp(), tab.cdp().events());
        assert_eq!(cdp.call("", "Page.getFrameTree", json!({})).await, Ok(json!({ "id": 1 })));
        assert_eq!(cdp.call("", "Page.enable", json!({})).await, Ok(json!({})));
        assert!(matches!(cdp.call("", "DOM.getDocument", json!({})).await, Err(CdpError::Failed(_))));
        fake.page.emit("s", "Page.loadEventFired", json!({}));
        assert_eq!(events.recv().await.unwrap().session, "s");

        fake.page.hold("Input.insertText");
        let typed = tokio::spawn(cdp.call("s", "Input.insertText", json!({ "text": "a" })));
        tokio::task::yield_now().await;
        assert!(!typed.is_finished());
        assert_eq!(fake.page.calls_of("Input.insertText"), [json!({ "text": "a" })]);
        fake.page.release("Input.insertText");
        assert_eq!(typed.await.unwrap(), Ok(json!({})));

        fake.page.hold("Input.insertText");
        let typed = tokio::spawn(cdp.call("s", "Input.insertText", json!({ "text": "b" })));
        tokio::task::yield_now().await;
        tab.close();
        tab.close();
        assert_eq!(typed.await.unwrap(), Err(CdpError::Closed));
        assert_eq!(cdp.call("", "Page.enable", json!({})).await, Err(CdpError::Closed));
        assert_eq!(fake.done(), [Done::Closed]);
    }

    #[tokio::test]
    async fn a_page_can_open_another_and_an_engine_can_refuse() {
        let engine = FakeEngine::new();
        let first = engine.open_tab("t1").await.unwrap();
        let mut events = first.events();
        let second = engine.open_from(&engine.tabs()[0]);
        let Ok(TabEvent::Opened(opened)) = events.recv().await else { panic!("no tab") };
        assert_eq!((opened.id(), second.thread.as_str()), (second.id(), "t1"));
        assert_ne!(first.id(), second.id());
        engine.refuse(Some(BrowserError::NoGate));
        assert!(matches!(engine.open_tab("t1").await, Err(BrowserError::NoGate)));
        engine.clear().await.unwrap();
        assert!(engine.tabs().iter().all(|tab| tab.is_closed()) && engine.cleared() == 1);
    }
}
