//! One tab of a chat: what is known of its document, what the agent typed there, and what waits for the user.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::Ordering::SeqCst;
use std::sync::{Arc, Weak};

use futures::FutureExt;
use futures::future::BoxFuture;
use parking_lot::Mutex;
use serde_json::{Value, json};
use tokio::time::Instant;

use crate::cdp::{CdpError, CdpEvent};
use crate::elements::Elements;
use crate::engine::{Failed, Held, Hold, Tab, TabState};
use crate::limits::LOOK_AT_FRAMES;
use crate::session::Document;
use crate::signin::Trail;
use crate::site::Site;
use crate::texts::host_of;
use crate::view::Dialog;
use crate::world::{Attached, Frame, World, frames};

/// Something that the page wants and that waits for an answer. Dropped without one it is refused.
pub struct Waiting {
    tab: Arc<dyn Tab>,
    pub what: What,
    is_answered: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum What {
    Request { id: u64, what: Held, url: String },
    File { id: u64, url: String, name: String, size: Option<u64> },
}

impl Waiting {
    pub fn new(tab: Arc<dyn Tab>, what: What) -> Self {
        Self { tab, what, is_answered: false }
    }

    /// The request goes on. An error: it did not, because the page had taken it back meanwhile.
    pub fn go(mut self) -> BoxFuture<'static, Result<(), CdpError>> {
        let What::Request { id, .. } = self.what else { return async { Ok(()) }.boxed() };
        self.is_answered = true;
        self.tab.answer_held(id, true)
    }

    /// The file comes into this place.
    pub fn save(mut self, to: PathBuf) {
        if let What::File { id, .. } = self.what {
            self.is_answered = true;
            self.tab.answer_download(id, Some(to));
        }
    }
}

impl Drop for Waiting {
    fn drop(&mut self) {
        if self.is_answered {
            return;
        }
        match self.what {
            What::Request { id, .. } => drop(self.tab.answer_held(id, false)),
            What::File { id, .. } => self.tab.answer_download(id, None),
        }
    }
}

/// A request that was refused without a question.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Blocked {
    pub what: Held,
    pub site: Site,
    pub may_have_left: bool,
    /// Nobody worked with the page then, so there was nobody to ask.
    pub is_between: bool,
}

/// Whether what this tab sends goes without a question, because the user themselves used it since they have it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Freed {
    #[default]
    No,
    /// It is held again, and not everything has said that it is.
    Unsure,
    Yes,
}

pub struct Now {
    attached: Vec<(String, Attached)>,
    /// By the frame.
    worlds: HashMap<String, Arc<World>>,
    pub elements: Elements,
    /// The document that is there: how many there were, and how the browser calls it.
    number: u64,
    loader: String,
    /// The browser's name for the frame of the page itself.
    frame: String,
    /// The site that is there, and the one it goes to: what the agent typed there may come with it.
    at: Option<String>,
    next: Option<String>,
    /// The document that `at` is about: a newer one may be there already, and the news of where it is still on its way.
    at_loader: String,
    /// Where the page that opened this one was: the two can talk to each other.
    from: BTreeSet<String>,
    pub freed: Freed,
    /// Something it wanted to send was refused since the user has it, and they were told.
    pub was_refused: bool,
    /// The documents that were there when the agent got the page: the user may have filled something in. `None`: nobody could tell.
    theirs: Option<HashSet<(String, String)>>,
    /// Where the user typed something in this tab, whatever document was there then: the browser fills it in again.
    pub filled: BTreeSet<String>,
    /// How often it got it.
    period: u32,
    /// The agent has the page: where it goes waits for the rules. What it sends is a matter of the whole chat (`Browsers::hold_writes`).
    pub is_agents: bool,
    pub waiting: Vec<Waiting>,
    /// The requests the user is or was asked about: the engine tells of one again as long as it has no answer.
    asked: HashSet<u64>,
    /// Where the page may not send any more in this turn.
    pub refused: Vec<Site>,
    pub dialog: Option<Dialog>,
    /// It was ended because it filled the memory of the app.
    pub took_too_much: bool,
    /// Files on their way, and where they go.
    pub files: HashMap<u64, PathBuf>,
    /// Files that came or did not, for the next answer.
    pub arrived: Vec<(PathBuf, bool)>,
    /// What a part of the page wanted and could not wait for, for the next answer.
    pub blocked: Vec<Blocked>,
    /// Where it was, for who is signed in where.
    pub trail: Trail,
    /// The user pressed a key in it since they have it.
    pub has_user_typed: bool,
    /// Somebody used or saw it last.
    pub used: Instant,
    pub is_resting: bool,
}

pub struct Page {
    /// Its number in the chat: the agent and the panel call it so.
    pub id: u32,
    pub tab: Arc<dyn Tab>,
    /// The page that opened it.
    pub opener: Option<Weak<Page>>,
    pub now: Mutex<Now>,
}

impl Page {
    pub fn new(id: u32, tab: Arc<dyn Tab>, opener: Option<&Arc<Page>>) -> Arc<Self> {
        let now = Now {
            attached: Vec::new(),
            worlds: HashMap::new(),
            elements: Elements::default(),
            number: 0,
            loader: String::new(),
            frame: String::new(),
            at: None,
            next: None,
            at_loader: String::new(),
            from: opener.map(|opener| opener.hosts()).unwrap_or_default(),
            // The engine does the same.
            freed: opener.map(|opener| opener.now.lock().freed).unwrap_or_default(),
            was_refused: false,
            theirs: Some(HashSet::new()),
            filled: BTreeSet::new(),
            period: 0,
            // The engine gives a page that another one opened the same hold.
            is_agents: opener.is_some_and(|opener| opener.now.lock().is_agents),
            waiting: Vec::new(),
            asked: HashSet::new(),
            refused: Vec::new(),
            dialog: None,
            took_too_much: false,
            files: HashMap::new(),
            arrived: Vec::new(),
            blocked: Vec::new(),
            trail: Trail::default(),
            has_user_typed: false,
            used: Instant::now(),
            is_resting: false,
        };
        Arc::new(Self { id, tab, opener: opener.map(Arc::downgrade), now: Mutex::new(now) })
    }

    pub fn document(&self) -> Document {
        Document { tab: self.id, number: self.now.lock().number }
    }

    /// The sites whose texts it may have.
    pub fn hosts(&self) -> BTreeSet<String> {
        let now = self.now.lock();
        now.from.iter().chain(&now.at).chain(&now.next).cloned().collect()
    }

    /// The sites that can get what is typed here and are not in this tab: the page that opened it.
    pub fn around(&self) -> BTreeSet<String> {
        let mut all = self.opener.as_ref().and_then(Weak::upgrade).map(|opener| opener.hosts()).unwrap_or_default();
        all.extend(self.now.lock().from.iter().cloned());
        all
    }

    /// It is on its way there.
    pub fn heads_for(&self, site: &Site) {
        self.now.lock().next = Some(host_of(site));
    }

    /// It is there. An empty page says no site: it is still the one before that writes it.
    pub fn arrives(&self, site: Option<&Site>) {
        let mut now = self.now.lock();
        if let Some(site) = site {
            now.at = Some(host_of(site));
        }
        if now.at_loader != now.loader {
            now.at_loader = now.loader.clone();
            now.next = None;
        }
    }

    /// The user used it themselves: from now on it may send, until the agent has it again. What waited stays refused.
    pub fn free(&self) {
        let is_new = {
            let mut now = self.now.lock();
            now.was_refused = false;
            std::mem::replace(&mut now.freed, Freed::Yes) != Freed::Yes
        };
        if is_new {
            // Sent when it is called; nobody waits for the answer.
            drop(self.tab.free(true));
        }
    }

    /// The agent has it again. An error: something can still slip by.
    pub async fn hold_again(&self) -> Result<(), CdpError> {
        if self.now.lock().freed == Freed::No {
            return Ok(());
        }
        self.begin_to_hold().await?;
        self.now.lock().freed = Freed::No;
        Ok(())
    }

    /// Sent when it is called.
    pub fn begin_to_hold(&self) -> BoxFuture<'static, Result<(), CdpError>> {
        self.now.lock().freed = Freed::Unsure;
        self.tab.free(false)
    }

    /// The agent has it again. Where the user may have filled something in, page.js tells only what the agent knows already.
    pub async fn is_back(&self) {
        let frames = tokio::time::timeout(LOOK_AT_FRAMES, self.frames()).await;
        let mut now = self.now.lock();
        now.period += 1;
        now.theirs = frames.ok().and_then(Result::ok).map(|all| all.into_iter().map(|one| (one.id, one.document)).collect());
    }

    /// Whether the page may go somewhere by itself from now on. Nothing is asked of it before this is done.
    pub async fn hold(&self, is_agents: bool) -> Result<(), CdpError> {
        if std::mem::replace(&mut self.now.lock().is_agents, is_agents) == is_agents {
            return Ok(());
        }
        let held = self.tab.hold(Hold { visits: is_agents, writes: false }).await;
        if held.is_err() {
            self.now.lock().is_agents = false;
        }
        held
    }

    /// The user gets the page: nothing of it waits for an answer any more, and no number of the agent means anything. What the agent
    /// typed is still in it, so it sends nothing by itself all the same.
    pub fn give_to_user(&self) {
        let waiting = {
            let mut now = self.now.lock();
            now.elements.void();
            now.refused.clear();
            now.blocked.clear();
            now.has_user_typed = false;
            now.was_refused = false;
            now.is_agents = false;
            std::mem::take(&mut now.waiting)
        };
        drop(waiting);
        // Sent when it is called; nobody waits for the answer.
        drop(self.tab.hold(Hold::default()));
        self.tab.give_mouse(true);
    }

    /// As the panel shows it.
    pub fn state(&self) -> TabState {
        let mut state = self.tab.state();
        if state.failed == Some(Failed::Crashed) && self.now.lock().took_too_much {
            state.failed = Some(Failed::TookTooMuch);
        }
        state
    }

    fn is_at(&self, document: &str) {
        let mut now = self.now.lock();
        if now.loader != document {
            now.loader = document.into();
            now.number += 1;
            now.refused.clear();
            now.took_too_much = false;
            now.worlds.clear();
            now.elements.void();
        }
    }

    /// A page may say it as often as it likes: once for each site is enough.
    pub fn note_blocked(&self, blocked: Blocked) {
        let mut now = self.now.lock();
        if now.blocked.len() < 5 && !now.blocked.contains(&blocked) {
            now.blocked.push(blocked);
        }
    }

    /// Another document may be there and nobody heard of it: what the user allowed this one is over.
    pub fn lost_track(&self) {
        self.now.lock().number += 1;
    }

    /// Where the page itself goes, by what the browser says: `(url, document)`, without a document one hop of a redirect.
    pub fn goes(&self, event: &CdpEvent) -> Option<(String, Option<String>)> {
        let params = &event.params;
        let text = |value: &Value| value.as_str().unwrap_or_default().to_string();
        match event.method.as_str() {
            _ if !event.session.is_empty() => None,
            "Page.frameNavigated" if params["frame"]["parentId"].is_null() => {
                self.now.lock().frame = text(&params["frame"]["id"]);
                Some((text(&params["frame"]["url"]), Some(text(&params["frame"]["loaderId"]))))
            }
            "Network.requestWillBeSent" if params["type"] == "Document" => {
                // Before the first document there is no frame in it.
                let frame = self.now.lock().frame.clone();
                (frame.is_empty() || params["frameId"] == *frame).then(|| (text(&params["request"]["url"]), None))
            }
            _ => None,
        }
    }

    /// What the browser says of its frames and documents.
    pub fn hear(&self, event: &CdpEvent) {
        let params = &event.params;
        let text = |value: &Value| value.as_str().unwrap_or_default().to_string();
        match event.method.as_str() {
            "Target.attachedToTarget" if params["targetInfo"]["type"] == "iframe" => {
                let session = text(&params["sessionId"]);
                self.now.lock().attached.push((session.clone(), Attached { session, around: event.session.clone() }));
            }
            "Target.detachedFromTarget" => {
                let session = text(&params["sessionId"]);
                self.now.lock().attached.retain(|(one, _)| *one != session);
            }
            "Page.frameNavigated" if event.session.is_empty() && params["frame"]["parentId"].is_null() => {
                self.is_at(&text(&params["frame"]["loaderId"]));
            }
            _ => {}
        }
    }

    pub async fn frames(&self) -> Result<Vec<Frame>, CdpError> {
        let attached: Vec<Attached> = self.now.lock().attached.iter().map(|(_, one)| one.clone()).collect();
        let frames = frames(&*self.tab.cdp(), &attached).await?;
        // The news of a new document may still be on its way.
        self.is_at(&frames[0].document);
        Ok(frames)
    }

    pub async fn world(&self, frame: &Frame) -> Result<Arc<World>, CdpError> {
        let (known, period, is_later) = {
            let now = self.now.lock();
            let is_theirs = now.theirs.as_ref().is_none_or(|all| all.contains(&(frame.id.clone(), frame.document.clone())));
            // A later document where they typed: a way back fills it in again, and so may the page itself.
            let is_later = !is_theirs && frame.site().is_some_and(|site| now.filled.contains(&host_of(&site)));
            (now.worlds.get(&frame.id).cloned(), if is_theirs || is_later { now.period } else { 0 }, is_later)
        };
        let known = known.filter(|world| world.frame.document == frame.document && world.frame.session == frame.session);
        let world = match known {
            Some(world) => world,
            None => {
                let world = Arc::new(World::open(self.tab.cdp(), frame).await?);
                self.now.lock().worlds.insert(frame.id.clone(), world.clone());
                world
            }
        };
        if world.period.load(SeqCst) < period {
            world.call("isBack", json!([is_later])).await?;
            world.period.store(period, SeqCst);
        }
        Ok(world)
    }

    /// Whether this request was told of before and has its question.
    pub fn is_asked(&self, id: u64) -> bool {
        self.now.lock().asked.contains(&id)
    }

    pub fn wait_for_user(&self, what: What, most: usize) {
        let request = if let What::Request { id, .. } = what { Some(id) } else { None };
        let waiting = Waiting::new(self.tab.clone(), what);
        let mut now = self.now.lock();
        if now.waiting.len() < most {
            now.asked.extend(request);
            now.waiting.push(waiting);
        } else {
            drop(now);
            drop(waiting);
        }
    }

    pub fn has_waiting(&self) -> bool {
        !self.now.lock().waiting.is_empty()
    }
}
