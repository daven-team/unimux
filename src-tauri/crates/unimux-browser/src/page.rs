//! One tab of a chat: what is known of its document, what the agent typed there, and what waits for the user.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Weak};

use futures::FutureExt;
use futures::future::BoxFuture;
use parking_lot::Mutex;
use serde_json::Value;
use tokio::time::Instant;

use crate::cdp::{CdpError, CdpEvent};
use crate::elements::Elements;
use crate::engine::{Held, Hold, Tab};
use crate::session::Document;
use crate::signin::Trail;
use crate::site::Site;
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

/// Something the agent put into a field.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Typed {
    pub field: String,
    pub text: String,
    /// False: chosen from a list. It is shown with the rest and is no reason to hold what the page sends.
    pub is_text: bool,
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
    typed: Vec<Typed>,
    /// What the agent had typed in the page that opened this one, which can still give it on.
    from_opener: Vec<Typed>,
    /// The agent has the page: where it goes waits for the rules. What it sends is a matter of the whole chat (`Browsers::hold_writes`).
    pub is_agents: bool,
    pub waiting: Vec<Waiting>,
    /// The requests the user is or was asked about: the engine tells of one again as long as it has no answer.
    asked: HashSet<u64>,
    /// Where the page may not send any more in this turn.
    pub refused: Vec<Site>,
    pub dialog: Option<Dialog>,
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
            typed: Vec::new(),
            from_opener: opener.map(|opener| opener.typed()).unwrap_or_default(),
            // The engine gives a page that another one opened the same hold.
            is_agents: opener.is_some_and(|opener| opener.now.lock().is_agents),
            waiting: Vec::new(),
            asked: HashSet::new(),
            refused: Vec::new(),
            dialog: None,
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

    /// What the agent typed and chose in this document, and in the one that opened it.
    pub fn typed(&self) -> Vec<Typed> {
        let now = self.now.lock();
        now.from_opener.iter().chain(&now.typed).cloned().collect()
    }

    pub fn has_typed(&self) -> bool {
        self.typed().iter().any(|typed| typed.is_text)
    }

    /// Written down before it is done: from then on nothing that the page sends goes by itself.
    pub fn note_typed(&self, typed: Typed) {
        self.now.lock().typed.push(typed);
    }

    /// The last one did not happen.
    pub fn take_back_typed(&self) {
        self.now.lock().typed.pop();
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
            now.is_agents = false;
            std::mem::take(&mut now.waiting)
        };
        drop(waiting);
        // Sent when it is called; nobody waits for the answer.
        drop(self.tab.hold(Hold::default()));
        self.tab.give_mouse(true);
    }

    fn is_at(&self, document: &str) {
        let mut now = self.now.lock();
        if now.loader != document {
            now.loader = document.into();
            now.number += 1;
            now.typed.clear();
            now.refused.clear();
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
        let known = self.now.lock().worlds.get(&frame.id).cloned();
        if let Some(world) = known.filter(|world| world.frame.document == frame.document && world.frame.session == frame.session)
        {
            return Ok(world);
        }
        let world = Arc::new(World::open(self.tab.cdp(), frame).await?);
        self.now.lock().worlds.insert(frame.id.clone(), world.clone());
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
