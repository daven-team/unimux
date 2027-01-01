//! The browsers of all chats: their tabs, who has them, and what the panel asks for. What an agent does there is in [`crate::run`].

use std::collections::{BTreeSet, HashMap};
use std::path::PathBuf;
use std::sync::{Arc, Weak};

use futures::future::BoxFuture;
use parking_lot::Mutex;
use serde_json::{Value, json};
use tokio::sync::watch;
use tokio::time::Instant;
use url::Url;

use crate::act::still;
use crate::action::address_of;
use crate::cdp::CdpError;
use crate::ears::{self, Ears};
use crate::engine::{Engine, Failed, Held, Hold, Keys, Place, Tab, TabEvent, TabState};
use crate::error::BrowserError;
use crate::limits::{CLOSE_AFTER, MAX_WAITING, REST_AFTER, TABS_ALIVE, TABS_OF_CHAT};
use crate::log::Log;
use crate::page::{Blocked, Freed, Page, What};
use crate::pages::{local_port, may_be_page};
use crate::policy::{Act, ChatFacts, Level, Need, PageFacts, need};
use crate::session::{Document, Holder, Over, Session, Ticket};
use crate::signin::Trail;
use crate::site::Site;
use crate::sites::Sites;
use crate::step::Step;
use crate::storage::Folders;
use crate::texts::{Texts, Typed, host_of};
use crate::view::{TypedNote, View};

/// The IDs of chats among those of agents.
const THREAD: &str = "thread:";

/// Why nothing was done.
pub(crate) const NOT_HELD: &str = "A part of a page (a frame of another site) did not confirm that it sends nothing by itself, and then a \
                                   text could leave without the user's yes. Nothing was done. Try again in a moment, close the other tabs, \
                                   or use handOver.";

/// The chat of an agent; `None`: it has none.
pub fn thread_of(actor: &str) -> Option<&str> {
    actor.strip_prefix(THREAD).filter(|thread| !thread.is_empty())
}

pub fn actor_of(thread: &str) -> String {
    format!("{THREAD}{thread}")
}

pub(crate) fn site_of(url: &str) -> Option<Site> {
    Url::parse(url).ok().and_then(|url| Site::of(&url))
}

/// What the app hears. It comes from any thread, and nobody waits for it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Heard {
    /// [`Browsers::view`] of the chat is another one.
    Changed(String),
    /// Tab left the page.
    FocusOut { thread: String, back: bool },
    /// A shortcut of the app was pressed in a page.
    Shortcut { thread: String, keys: Keys },
    /// A step is not in the log.
    NotLogged(String),
}

pub struct Options {
    pub engine: Arc<dyn Engine>,
    pub folders: Folders,
    pub heard: Arc<dyn Fn(Heard) + Send + Sync>,
    /// Whether the computer is locked: nobody sees what an agent does then.
    pub is_locked: Arc<dyn Fn() -> bool + Send + Sync>,
}

pub(crate) enum Slot {
    Here(Arc<Page>),
    /// Unloaded, because there were too many: it opens again when somebody wants it.
    Asleep(u32, TabState),
}

impl Slot {
    fn id(&self) -> u32 {
        match self {
            Self::Here(page) => page.id,
            Self::Asleep(id, _) => *id,
        }
    }

    fn state(&self) -> (u32, TabState) {
        match self {
            Self::Here(page) => (page.id, page.state()),
            Self::Asleep(id, state) => (*id, state.clone()),
        }
    }
}

#[derive(Default)]
pub(crate) struct Now {
    pub slots: Vec<Slot>,
    /// The tab in front; 0: there is none.
    pub current: u32,
    last: u32,
    pub step: Option<Step>,
    /// Where the panel shows the page.
    place: Option<Place>,
    /// The level of the last call: what a page does by itself is held to it.
    pub level: Option<Level>,
    /// The ports of this computer that the user opened themselves or allowed the agent.
    local: BTreeSet<u16>,
    pub is_running: bool,
    writes: Writes,
    pub texts: Texts,
    /// The number of the next element: one means the same thing in all tabs.
    pub next_element: u32,
    /// How often the browser of the chat was closed.
    closes: u32,
    /// The tabs that the agent opened, or a page while the agent had it. The others are the user's.
    pub agents: BTreeSet<u32>,
    /// How often it was asked to hold.
    holds: u32,
}

/// Whether what the pages of a chat send waits for the user.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
enum Writes {
    #[default]
    Free,
    /// Asked for, and not everything has said that it does.
    Unsure,
    Held,
}

impl Now {
    /// Where the tabs are.
    fn hosts(&self) -> BTreeSet<String> {
        let pages = self.slots.iter().filter_map(|slot| if let Slot::Here(page) = slot { Some(page) } else { None });
        pages.flat_map(|page| page.hosts()).collect()
    }
}

/// The browser of one chat.
pub(crate) struct Chat {
    pub thread: String,
    pub actor: String,
    /// One action of its agent at a time.
    pub queue: tokio::sync::Mutex<()>,
    pub now: Mutex<Now>,
}

impl Chat {
    pub fn pages(&self) -> Vec<Arc<Page>> {
        let now = self.now.lock();
        now.slots.iter().filter_map(|slot| if let Slot::Here(page) = slot { Some(page.clone()) } else { None }).collect()
    }

    /// What the pages of the chat send may have something in it that the agent typed.
    pub fn has_text(&self) -> bool {
        self.now.lock().texts.holds()
    }

    /// All of that, what was typed in `first` before the rest, and the mark of it.
    pub fn typed(&self, first: &Page) -> (Vec<Typed>, u64) {
        let now = self.now.lock();
        (now.texts.shown(first.id), now.texts.mark())
    }

    pub fn tabs_of_user(&self) -> Vec<u32> {
        let now = self.now.lock();
        now.slots.iter().map(Slot::id).filter(|id| !now.agents.contains(id)).collect()
    }

    pub fn mark(&self) -> u64 {
        self.now.lock().texts.mark()
    }

    /// The tab with this number, or the one in front.
    fn slot(&self, id: Option<u32>) -> Option<Slot> {
        let now = self.now.lock();
        let id = id.unwrap_or(now.current);
        now.slots.iter().find(|slot| slot.id() == id).map(|slot| match slot {
            Slot::Here(page) => Slot::Here(page.clone()),
            Slot::Asleep(id, state) => Slot::Asleep(*id, state.clone()),
        })
    }

    pub fn front(&self) -> Option<Arc<Page>> {
        match self.slot(None) {
            Some(Slot::Here(page)) => Some(page),
            _ => None,
        }
    }

    pub fn has_waiting(&self) -> bool {
        self.pages().iter().any(|page| page.has_waiting())
    }

    pub fn has_room(&self) -> bool {
        self.now.lock().slots.len() < TABS_OF_CHAT
    }

    /// The tab comes to the front, in the place the panel has for it.
    pub fn show(&self, id: u32) {
        let (place, pages) = {
            let mut now = self.now.lock();
            now.current = id;
            (
                now.place.clone(),
                now.slots
                    .iter()
                    .filter_map(|slot| if let Slot::Here(page) = slot { Some(page.clone()) } else { None })
                    .collect::<Vec<_>>(),
            )
        };
        // The one in front first, so there is never nothing.
        for page in pages.iter().filter(|page| page.id == id) {
            page.tab.place(place.clone());
        }
        for page in pages.iter().filter(|page| page.id != id) {
            page.tab.place(None);
        }
    }
}

pub struct Browsers {
    me: Weak<Self>,
    pub(crate) options: Options,
    pub(crate) sites: Sites,
    log: Arc<Log>,
    pub(crate) session: Mutex<Session>,
    chats: Mutex<HashMap<String, Arc<Chat>>>,
    /// Goes up whenever something in [`Self::session`] may have ended a call or given a page away.
    pub(crate) moved: watch::Sender<u64>,
}

impl Browsers {
    pub fn new(options: Options) -> Arc<Self> {
        Arc::new_cyclic(|me| Self {
            me: me.clone(),
            sites: Sites::read(&options.folders),
            log: Arc::new(Log::new(options.folders.clone())),
            options,
            session: Mutex::default(),
            chats: Mutex::default(),
            moved: watch::channel(0).0,
        })
    }

    pub fn log(&self) -> &Arc<Log> {
        &self.log
    }

    pub(crate) fn chat(&self, thread: &str) -> Arc<Chat> {
        let mut chats = self.chats.lock();
        let make = || {
            Arc::new(Chat {
                thread: thread.into(),
                actor: actor_of(thread),
                queue: tokio::sync::Mutex::default(),
                now: Mutex::default(),
            })
        };
        chats.entry(thread.to_string()).or_insert_with(make).clone()
    }

    fn known(&self, thread: &str) -> Option<Arc<Chat>> {
        self.chats.lock().get(thread).cloned()
    }

    fn all(&self) -> Vec<Arc<Chat>> {
        self.chats.lock().values().cloned().collect()
    }

    pub(crate) fn tell(&self, thread: &str) {
        (self.options.heard)(Heard::Changed(thread.to_string()));
    }

    pub(crate) fn holder(&self, chat: &Chat) -> Holder {
        self.session.lock().holder(&chat.actor)
    }

    // ---- the rules, by what is known of a site and a chat ----

    pub(crate) fn page_facts(&self, site: &Site, is_local: bool, has_typed: bool) -> PageFacts {
        PageFacts { site: Some(site.clone()), is_local, is_signed_in: self.sites.is_signed_in(site), has_typed }
    }

    pub(crate) fn chat_facts(&self, chat: &Chat, site: &Site) -> ChatFacts {
        let level = chat.now.lock().level.unwrap_or(Level::Ask);
        let session = self.session.lock();
        ChatFacts {
            level,
            has_visited: session.has_visited(&chat.actor, site),
            has_touched: session.has_touched(&chat.actor, site),
            may_touch: session.may_touch(&chat.actor, site),
            may_send: false,
            may_visit_local: false,
            may_open: false,
            has_opened: false,
            has_read_private: session.has_read_private(&chat.actor, site),
        }
    }

    /// Whether the page may go there.
    /// `opens`: the agent wrote the address.
    pub(crate) fn need_visit(&self, chat: &Chat, url: &str, site: &Site, opens: bool) -> Need {
        let port = local_port(url);
        let (may_visit_local, may_open, has_opened) = {
            let session = self.session.lock();
            let may_visit_local = port.is_some_and(|port| session.may_visit_local(&chat.actor, port));
            (may_visit_local, session.may_open(&chat.actor, url), session.has_opened(&chat.actor, url))
        };
        let page = self.page_facts(site, port.is_some(), false);
        let chat = ChatFacts { may_visit_local, may_open, has_opened, ..self.chat_facts(chat, site) };
        need(&Act::Visit { opens }, &page, &chat)
    }

    /// Whether this document may send there. `may_send`: a yes that is for this very request.
    pub(crate) fn need_send(&self, chat: &Chat, page: &Page, is_form: bool, site: &Site, may_send: bool) -> Need {
        let is_allowed = !is_form && self.session.lock().may_send(&chat.actor, page.document(), site);
        let facts = self.page_facts(site, false, chat.has_text());
        let chat = ChatFacts { may_send: may_send || is_allowed, ..self.chat_facts(chat, site) };
        need(&Act::Send { is_form }, &facts, &chat)
    }

    /// What any page of the chat sends waits while a tab is where the agent typed ([`crate::texts`]): from before the first letter, and
    /// whoever has the page and whether a turn runs or not. Only a tab that the user uses themselves is free ([`Page::free`]).
    /// An error: something can slip by, so nothing is typed and no page is opened.
    pub(crate) async fn hold_writes(&self, chat: &Chat) -> Result<(), BrowserError> {
        loop {
            let Some((nth, held)) = self.settle_writes(chat) else { return Ok(()) };
            held.await.map_err(|_| BrowserError::Wrong(NOT_HELD.into()))?;
            let mut now = chat.now.lock();
            // Another one began meanwhile, and this answer says nothing of it.
            if now.holds == nth {
                if now.writes == Writes::Unsure {
                    now.writes = Writes::Held;
                }
                return Ok(());
            }
        }
    }

    /// The tabs are somewhere else, or there is one more text. The hold that is returned began already, and says whether it is one.
    pub(crate) fn settle_writes(&self, chat: &Chat) -> Option<(u32, BoxFuture<'static, Result<(), CdpError>>)> {
        // All of it under one lock, so that a hold and its end stay in turn.
        let mut now = chat.now.lock();
        let open = now.hosts();
        if now.texts.settle(&open) {
            // No card showed this text.
            self.session.lock().forget_sends(&chat.actor);
        }
        let hold = |writes| self.options.engine.hold_chat(&chat.thread, Hold { visits: false, writes });
        match (now.texts.holds(), now.writes) {
            (true, Writes::Held) | (false, Writes::Free) => None,
            (true, _) => {
                now.writes = Writes::Unsure;
                now.holds += 1;
                Some((now.holds, hold(true)))
            }
            (false, _) => {
                now.writes = Writes::Free;
                now.holds += 1;
                drop(hold(false));
                None
            }
        }
    }

    /// Before it is typed or given: from then on nothing goes by itself, and no yes of before is one for it.
    pub(crate) fn note_text(&self, chat: &Chat, page: &Page, sites: &[&Site], typed: Typed) {
        // The page that opened this one can have it a moment later, and this one may be gone then.
        let hosts = sites.iter().map(|site| host_of(site)).chain(page.around());
        chat.now.lock().texts.add(hosts, page.id, typed);
        self.session.lock().forget_sends(&chat.actor);
    }

    /// The page did not get the last one: its element was gone before anything was done.
    pub(crate) fn take_back_text(&self, chat: &Chat) {
        chat.now.lock().texts.take_back();
        drop(self.settle_writes(chat));
    }

    /// The tab is on its way there. Said before it may go, so that the page finds the hold when it comes.
    pub(crate) fn heads(&self, chat: &Chat, page: &Page, url: &str) {
        if let Some(site) = site_of(url) {
            page.heads_for(&site);
            drop(self.settle_writes(chat));
        }
    }

    // ---- tabs ----

    /// A new tab of the chat, at the end and in front.
    pub(crate) async fn new_page(&self, chat: &Arc<Chat>) -> Result<Arc<Page>, BrowserError> {
        if !chat.has_room() {
            return Err(BrowserError::TooManyTabs);
        }
        self.make_room(chat);
        // From here on there are pages where the user may type.
        self.sites.keep();
        let tab = self.open_tab(chat).await?;
        Ok(self.add(chat, tab, None, None))
    }

    /// The first one takes a while, and the chat may be closed meanwhile: then nobody would close this tab.
    async fn open_tab(&self, chat: &Arc<Chat>) -> Result<Arc<dyn Tab>, BrowserError> {
        let closes = chat.now.lock().closes;
        let tab = self.options.engine.open_tab(&chat.thread).await?;
        let is_there = self.known(&chat.thread).is_some_and(|known| Arc::ptr_eq(&known, chat));
        if !is_there || chat.now.lock().closes != closes {
            tab.close();
            return Err(BrowserError::Cancelled);
        }
        Ok(tab)
    }

    /// `as_id`: it takes the place of a tab that was unloaded.
    fn add(&self, chat: &Arc<Chat>, tab: Arc<dyn Tab>, opener: Option<&Arc<Page>>, as_id: Option<u32>) -> Arc<Page> {
        let page = {
            let mut now = chat.now.lock();
            let id = as_id.unwrap_or_else(|| {
                now.last += 1;
                now.last
            });
            let page = Page::new(id, tab, opener);
            if page.now.lock().is_agents {
                now.agents.insert(id);
            }
            match now.slots.iter().position(|slot| slot.id() == id) {
                Some(at) => now.slots[at] = Slot::Here(page.clone()),
                None => now.slots.push(Slot::Here(page.clone())),
            }
            page
        };
        self.follow(chat, &page);
        self.catches_up(chat, &page);
        page.tab.give_mouse(self.holder(chat).is_users());
        chat.show(page.id);
        self.tell(&chat.thread);
        page
    }

    /// The oldest tabs that nobody uses are unloaded when there are too many in all chats.
    fn make_room(&self, wants: &Chat) {
        let mut idle: Vec<(Instant, Arc<Chat>, Arc<Page>)> = Vec::new();
        let mut count = 0;
        for chat in self.all() {
            let pages = chat.pages();
            count += pages.len();
            let (front, is_shown) = {
                let now = chat.now.lock();
                (now.current, now.is_running || now.place.is_some())
            };
            let is_used = is_shown || !self.holder(&chat).is_users();
            let free = pages.into_iter().filter(|page| !(is_used || chat.thread == wants.thread) || page.id != front);
            idle.extend(free.map(|page| (page.now.lock().used, chat.clone(), page.clone())).collect::<Vec<_>>());
        }
        idle.sort_by_key(|(used, ..)| *used);
        let too_many = (count + 1).saturating_sub(TABS_ALIVE);
        for (_, chat, page) in idle.into_iter().take(too_many) {
            let state = TabState { is_loading: false, can_go_back: false, can_go_forward: false, ..page.state() };
            if let Some(slot) = chat.now.lock().slots.iter_mut().find(|slot| slot.id() == page.id) {
                *slot = Slot::Asleep(page.id, state);
            }
            page.tab.close();
            drop(self.settle_writes(&chat));
            self.tell(&chat.thread);
        }
    }

    /// The tab with this number, or the one in front, ready to be used.
    pub(crate) async fn page(&self, chat: &Arc<Chat>, id: Option<u32>) -> Result<Arc<Page>, BrowserError> {
        let page = match chat.slot(id).ok_or(BrowserError::NoTab)? {
            Slot::Here(page) => page,
            Slot::Asleep(id, state) => {
                self.make_room(chat);
                let tab = self.open_tab(chat).await?;
                let page = self.add(chat, tab, None, Some(id));
                page.now.lock().trail = Trail::from(site_of(&state.url));
                if may_be_page(&state.url) {
                    page.hold(!self.holder(chat).is_users()).await.map_err(why)?;
                    self.heads(chat, &page, &state.url);
                    self.hold_writes(chat).await?;
                    page.tab.cdp().call("", "Page.navigate", json!({ "url": state.url })).await.map_err(why)?;
                }
                page
            }
        };
        self.wake(&page);
        Ok(page)
    }

    pub(crate) fn wake(&self, page: &Page) {
        let mut now = page.now.lock();
        now.used = Instant::now();
        if std::mem::take(&mut now.is_resting) {
            page.tab.rest(false);
        }
    }

    /// The tab is gone, whoever closed it.
    fn gone(&self, chat: &Chat, page: &Page) {
        // The site that opened it asked who the user is, and has the answer.
        let opener = page.opener.as_ref().and_then(Weak::upgrade).filter(|_| page.now.lock().trail.may_have_signed_in());
        if let Some(site) = opener.and_then(|opener| opener.now.lock().trail.site().cloned()) {
            self.sites.add(&site);
        }
        {
            let mut now = chat.now.lock();
            let is_it = |slot: &Slot| matches!(slot, Slot::Here(one) if std::ptr::eq(&**one, page));
            let Some(at) = now.slots.iter().position(is_it) else { return };
            now.slots.remove(at);
            now.agents.remove(&page.id);
            if now.current == page.id {
                now.current = now.slots.get(at).or(now.slots.last()).map_or(0, Slot::id);
            }
        }
        drop(self.settle_writes(chat));
        let front = chat.now.lock().current;
        chat.show(front);
        self.tell(&chat.thread);
    }

    pub(crate) fn close_page(&self, chat: &Chat, id: u32) -> Result<(), BrowserError> {
        match chat.slot(Some(id)).ok_or(BrowserError::NoTab)? {
            Slot::Here(page) => {
                self.gone(chat, &page);
                page.tab.close();
            }
            Slot::Asleep(..) => {
                let mut now = chat.now.lock();
                now.slots.retain(|slot| slot.id() != id);
                now.agents.remove(&id);
                drop(now);
                self.tell(&chat.thread);
            }
        }
        Ok(())
    }

    /// Every tab of the chat goes, and with them what was allowed for them.
    pub(crate) fn close_pages(&self, chat: &Chat) {
        let pages = chat.pages();
        {
            let mut now = chat.now.lock();
            now.slots.clear();
            now.current = 0;
            now.local.clear();
            now.writes = Writes::Free;
            // What a site kept of them is still there when a tab opens it again.
            now.texts.settle(&BTreeSet::new());
            now.agents.clear();
            now.closes += 1;
        }
        pages.iter().for_each(|page| page.tab.close());
        // Those too that a page opened and nobody heard of yet. What was held and what was allowed of this computer goes with them.
        self.options.engine.close_chat(&chat.thread);
        self.session.lock().forget_sites(&chat.actor);
        self.tell(&chat.thread);
    }

    /// The user allowed a page of this computer, or opens it.
    pub(crate) fn let_local(&self, chat: &Chat, port: u16) {
        let ports: Vec<u16> = {
            let mut now = chat.now.lock();
            now.local.insert(port);
            now.local.iter().copied().collect()
        };
        self.options.engine.local_pages(&chat.thread, &ports);
    }

    // ---- what a page says ----

    fn follow(&self, chat: &Arc<Chat>, page: &Arc<Page>) {
        // Before anything else, so that nothing it says is missed.
        let mut ears = Ears::of(&*page.tab);
        let cdp = page.tab.cdp();
        // Sent when they are called.
        for method in ["Page.enable", "Network.enable", "DOM.enable"] {
            drop(cdp.call("", method, json!({})));
        }
        let (me, chat, page) = (self.me.clone(), Arc::downgrade(chat), Arc::downgrade(page));
        tokio::spawn(async move {
            loop {
                let heard = ears.hear().await;
                let (Some(me), Some(chat), Some(page)) = (me.upgrade(), chat.upgrade(), page.upgrade()) else { return };
                match heard {
                    ears::Heard::Browser(event) => {
                        page.hear(&event);
                        if let Some((url, document)) = page.goes(&event) {
                            me.went(&chat, &page, &url, document.as_deref());
                        }
                    }
                    ears::Heard::Lost => page.lost_track(),
                    ears::Heard::Tab(TabEvent::Closed) => {
                        me.gone(&chat, &page);
                        return;
                    }
                    ears::Heard::Tab(event) => me.heard(&chat, &page, event),
                    ears::Heard::Over => return,
                }
            }
        });
    }

    fn heard(&self, chat: &Arc<Chat>, page: &Arc<Page>, event: TabEvent) {
        match event {
            TabEvent::Changed | TabEvent::Crashed => {
                self.catches_up(chat, page);
                let site = page.now.lock().trail.is_called(&page.tab.state().title);
                site.iter().for_each(|site| self.sites.add(site));
                self.tell(&chat.thread);
            }
            TabEvent::Opened(tab) => {
                let is_wanted = chat.has_room();
                if is_wanted {
                    self.add(chat, tab, Some(page), None);
                } else {
                    tab.close();
                }
            }
            TabEvent::Held { id, what, url, .. } => {
                self.held(chat, page, id, what, url);
                self.moved.send_modify(|count| *count += 1);
            }
            TabEvent::Download { id, url, file, size } => {
                // Nobody asked for it, or the user did: they have a browser of their own for files.
                if self.holder(chat).is_users() {
                    page.tab.answer_download(id, None);
                } else {
                    page.wait_for_user(What::File { id, url, name: file, size }, MAX_WAITING);
                    self.moved.send_modify(|count| *count += 1);
                }
            }
            TabEvent::Downloaded { id, is_there } => {
                let place = page.now.lock().files.remove(&id);
                if let Some(place) = place {
                    page.now.lock().arrived.push((place, is_there));
                    self.moved.send_modify(|count| *count += 1);
                }
            }
            TabEvent::Refused { what, url, may_have_left, .. } => {
                self.note_blocked(chat, page, what, &url, may_have_left);
            }
            TabEvent::Dialog(dialog) => page.now.lock().dialog = Some(dialog),
            TabEvent::TookTooMuch => page.now.lock().took_too_much = true,
            TabEvent::UserTyped { url, is_act } => {
                if self.holder(chat).is_users() {
                    {
                        let mut now = page.now.lock();
                        now.has_user_typed = true;
                        now.filled.extend(site_of(&url).as_ref().map(host_of));
                    }
                    if is_act {
                        page.free();
                        self.tell(&chat.thread);
                    }
                    // A sign-in in a frame is one of its site too.
                    site_of(&url).iter().for_each(|site| self.sites.add(site));
                    self.note_sign_in(page);
                }
            }
            TabEvent::Shortcut(keys) => (self.options.heard)(Heard::Shortcut { thread: chat.thread.clone(), keys }),
            TabEvent::FocusOut { back } => (self.options.heard)(Heard::FocusOut { thread: chat.thread.clone(), back }),
            TabEvent::Touched | TabEvent::Closed => {}
        }
    }

    /// The user typed something in the page that is there: they may be signed in (rule C3).
    fn note_sign_in(&self, page: &Page) {
        if let Some(site) = site_of(&page.tab.state().url) {
            self.sites.add(&site);
        }
    }

    /// A window that a page opened may be somewhere before anybody listens to it.
    fn catches_up(&self, chat: &Chat, page: &Page) {
        let url = page.tab.state().url;
        let is_elsewhere = site_of(&url).is_some_and(|site| page.now.lock().trail.site() != Some(&site));
        if is_elsewhere {
            self.went(chat, page, &url, Some(&format!("at {url}")));
        }
    }

    /// The page is somewhere else (`document`), or on its way there.
    pub(crate) fn went(&self, chat: &Chat, page: &Page, url: &str, document: Option<&str>) {
        match (site_of(url), document) {
            (site, Some(_)) => page.arrives(site.as_ref()),
            (Some(site), None) => page.heads_for(&site),
            (None, None) => {}
        }
        drop(self.settle_writes(chat));
        let is_users = self.holder(chat).is_users();
        let sites = {
            let trail = &mut page.now.lock().trail;
            match document {
                Some(document) => trail.comes(url, document, is_users),
                None => trail.passes(url),
            }
        };
        sites.iter().for_each(|site| self.sites.add(site));
    }

    /// The page wants to send something or to go somewhere. What needs nobody goes on at once, the rest waits for the next moment
    /// in which the agent does something: only then is there somebody to ask.
    fn held(&self, chat: &Chat, page: &Page, id: u64, what: Held, url: String) {
        if page.is_asked(id) {
            return;
        }
        let site = site_of(&url);
        let need = match site {
            // Nobody is there to ask, and what the agent typed goes nowhere before the user used this tab themselves.
            _ if self.holder(chat).is_users() => match what != Held::Visit && page.now.lock().freed == Freed::Yes {
                true => Need::Free,
                false => {
                    self.note_blocked(chat, page, what, &url, false);
                    Need::Never("")
                }
            },
            None => Need::Never(""),
            Some(site) => match what {
                Held::Visit if !may_be_page(&url) => Need::Never(""),
                Held::Visit => {
                    let need = self.need_visit(chat, &url, &site, false);
                    if need == Need::Free {
                        self.session.lock().visit(&chat.actor, &site);
                        self.heads(chat, page, &url);
                    }
                    need
                }
                Held::Form | Held::Script => self.need_send(chat, page, what == Held::Form, &site, false),
            },
        };
        match need {
            Need::Free => drop(page.tab.answer_held(id, true)),
            Need::Never(_) | Need::HandOver => drop(page.tab.answer_held(id, false)),
            Need::Ask(_) => page.wait_for_user(What::Request { id, what, url }, MAX_WAITING),
        }
    }

    /// For the next answer to the agent. What happens while the user took the page is theirs, and they are told of it.
    fn note_blocked(&self, chat: &Chat, page: &Page, what: Held, url: &str, may_have_left: bool) {
        let holder = self.holder(chat);
        if holder.is_users() && !std::mem::replace(&mut page.now.lock().was_refused, true) {
            self.tell(&chat.thread);
        }
        if matches!(holder, Holder::Agent | Holder::Nobody)
            && let Some(site) = site_of(url)
        {
            page.note_blocked(Blocked { what, site, may_have_left, is_between: holder == Holder::Nobody });
        }
    }

    // ---- turns and stops ([`Session`] has the words) ----

    pub fn ticket(&self, actor: &str) -> Ticket {
        self.session.lock().ticket(actor)
    }

    pub fn nos(&self) -> u64 {
        self.session.lock().nos()
    }

    pub fn is_stopped(&self, actor: &str) -> bool {
        self.session.lock().is_stopped(actor)
    }

    pub fn stands_on(&self, actor: &str, chain: Vec<String>) {
        self.session.lock().stands_on(actor, chain);
    }

    pub fn turn_began(&self, actor: &str, written: u64) {
        self.session.lock().new_turn(actor, written);
        if let Some(chat) = thread_of(actor).and_then(|thread| self.known(thread)) {
            chat.now.lock().step = None;
            self.tell(&chat.thread);
        }
    }

    pub fn withdraw(&self, actor: &str) {
        self.session.lock().withdraw(actor);
        self.after(false);
    }

    /// Everything that [`Session::stop`] says.
    pub fn stop(&self, actor: &str) {
        self.session.lock().stop(actor);
        self.after(true);
    }

    pub fn stop_chat(&self, actor: &str) {
        self.session.lock().stop_chat(actor);
        self.after(true);
    }

    pub fn end_all(&self, why: Over) {
        self.session.lock().end_all(why);
        self.after(true);
    }

    /// The agents may use it no more: every page that is open is the user's from now on, and no agent gets one before they give it
    /// back themselves. What an agent typed there is held as before.
    pub fn leave_to_user(&self) {
        self.end_all(Over::Off);
        for chat in self.all() {
            if !chat.now.lock().slots.is_empty() {
                self.take(&chat.thread);
            }
        }
    }

    /// The chat is gone for good, and so is what is known of it.
    pub fn closed(&self, actor: &str) {
        let Some(thread) = thread_of(actor) else { return self.session.lock().forget(actor) };
        self.session.lock().close(actor);
        self.after(true);
        if let Some(chat) = self.known(thread) {
            self.close_pages(&chat);
            self.chats.lock().remove(thread);
        }
        self.session.lock().forget(actor);
        self.log.forget(thread);
    }

    /// Something ended: the calls look whether it was theirs, and every page that no agent has any more is the user's.
    /// `stops`: what still loads there ends too.
    fn after(&self, stops: bool) {
        self.moved.send_modify(|count| *count += 1);
        for chat in self.all() {
            let is_agents = !self.holder(&chat).is_users();
            let mut is_new = false;
            for page in chat.pages() {
                if is_agents || !page.now.lock().is_agents {
                    continue;
                }
                is_new = true;
                page.give_to_user();
                if stops && page.tab.state().is_loading {
                    drop(page.tab.cdp().call("", "Page.stopLoading", json!({})));
                }
            }
            if is_new || stops {
                self.tell(&chat.thread);
            }
        }
    }

    // ---- the panel ----

    /// `None`: the chat has no browser, and nobody stopped it.
    pub fn view(&self, thread: &str) -> Option<View> {
        let chat = self.known(thread)?;
        let (holder, is_stopped) = {
            let session = self.session.lock();
            (session.holder(&chat.actor), session.is_stopped(&chat.actor))
        };
        let now = chat.now.lock();
        if now.slots.is_empty() && holder == Holder::Nobody && !is_stopped {
            return None;
        }
        let tabs: Vec<(u32, TabState)> = now.slots.iter().map(Slot::state).collect();
        let mut view = View::new(thread, &tabs, now.current, holder);
        let front = now.slots.iter().find(|slot| slot.id() == now.current);
        if let Some(Slot::Here(front)) = front
            && holder.is_users()
            && now.texts.is_at(&front.hosts())
        {
            view.typed = Some(if front.now.lock().was_refused { TypedNote::Refused } else { TypedNote::There });
        }
        view.step = now.step.clone();
        view.is_stopped = is_stopped;
        Some(view)
    }

    /// The last thing the panel hears of a chat whose browser is closed.
    pub fn view_or_empty(&self, thread: &str) -> View {
        self.view(thread).unwrap_or_else(|| View::new(thread, &[], 0, Holder::Nobody))
    }

    /// The panel locks what the user may not do meanwhile, and may be a moment late.
    fn users_chat(&self, thread: &str) -> Result<Arc<Chat>, BrowserError> {
        let chat = self.chat(thread);
        match self.holder(&chat).is_users() {
            true => Ok(chat),
            false => Err(BrowserError::Refused),
        }
    }

    /// The user opens an address.
    pub async fn open(&self, thread: &str, address: &str, new_tab: bool) -> Result<View, BrowserError> {
        let url = address_of(address)?;
        if !may_be_page(url.as_str()) {
            return Err(BrowserError::NotAllowed(url.host_str().unwrap_or_default().into()));
        }
        let chat = self.users_chat(thread)?;
        if let Some(port) = local_port(url.as_str()) {
            self.let_local(&chat, port);
        }
        let page = match chat.slot(None) {
            Some(_) if !new_tab => self.page(&chat, None).await?,
            _ => self.new_page(&chat).await?,
        };
        page.now.lock().trail.starts_anew();
        self.heads(&chat, &page, url.as_str());
        // They go there themselves: a code for the phone may be all that the page shows.
        site_of(url.as_str()).iter().for_each(|site| self.sites.add(site));
        page.tab.cdp().call("", "Page.navigate", json!({ "url": url.as_str() })).await.map_err(why)?;
        Ok(self.view_or_empty(thread))
    }

    pub async fn go(&self, thread: &str, to: &str) -> Result<(), BrowserError> {
        let chat = self.users_chat(thread)?;
        let page = self.page(&chat, None).await?;
        let cdp = page.tab.cdp();
        let done = match to {
            "reload" if page.tab.state().failed.is_some() => {
                cdp.call("", "Page.navigate", json!({ "url": page.tab.state().url })).await.map(drop)
            }
            "reload" => cdp.call("", "Page.reload", json!({})).await.map(drop),
            "stop" => cdp.call("", "Page.stopLoading", json!({})).await.map(drop),
            "back" | "forward" => match history(&page, if to == "back" { -1 } else { 1 }).await.map_err(why)? {
                Some((entry, url)) => {
                    self.heads(&chat, &page, &url);
                    cdp.call("", "Page.navigateToHistoryEntry", json!({ "entryId": entry })).await.map(drop)
                }
                None => Ok(()),
            },
            _ => Ok(()),
        };
        done.map_err(why)
    }

    pub async fn show_tab(&self, thread: &str, id: u32) -> Result<(), BrowserError> {
        // To look at another tab takes nothing from the agent.
        let chat = self.chat(thread);
        let page = self.page(&chat, Some(id)).await?;
        chat.show(page.id);
        if self.holder(&chat) == Holder::User {
            self.note_sign_in(&page);
        }
        self.tell(thread);
        Ok(())
    }

    pub fn close_tab(&self, thread: &str, id: u32) -> Result<(), BrowserError> {
        self.close_page(&*self.users_chat(thread)?, id)
    }

    /// Where the panel has the page; `None`: nowhere.
    pub fn place(&self, thread: &str, place: Option<Place>) {
        let Some(chat) = self.known(thread) else { return };
        chat.now.lock().place = place.clone();
        if let Some(page) = chat.front() {
            self.wake(&page);
            page.tab.place(place);
        }
    }

    pub fn focus(&self, thread: &str, back: bool) {
        let page = self.known(thread).filter(|chat| self.holder(chat).is_users()).and_then(|chat| chat.front());
        if let Some(page) = page {
            page.tab.focus(back);
        }
    }

    /// What the user sees of the page right now, for the time something lies over it.
    pub async fn still(&self, thread: &str) -> Option<Vec<u8>> {
        let chat = self.known(thread)?;
        // Nobody sees it.
        chat.now.lock().place.as_ref()?;
        let page = chat.front()?;
        still(&*page.tab.cdp()).await.ok()
    }

    /// The user takes the page.
    pub fn take(&self, thread: &str) {
        let Some(chat) = self.known(thread) else { return };
        self.session.lock().take(&chat.actor);
        self.after(false);
        // Whatever they do there, a click may be enough to be signed in.
        chat.front().iter().for_each(|front| self.note_sign_in(front));
        self.tell(thread);
    }

    /// And gives it back.
    pub fn give_back(&self, thread: &str) {
        let Some(chat) = self.known(thread) else { return };
        chat.front().iter().for_each(|front| self.note_sign_in(front));
        // A site that the user went to meanwhile is asked about like any other, before the agent learns of it.
        let is_given = self.session.lock().give_back(&chat.actor);
        if is_given {
            // The next step waits until all of them are held.
            for page in chat.pages().iter().filter(|page| page.now.lock().freed == Freed::Yes) {
                drop(page.begin_to_hold());
            }
            self.moved.send_modify(|count| *count += 1);
            self.tell(thread);
        }
    }

    /// The user closes the browser of the chat.
    pub fn close(&self, thread: &str) {
        let Some(chat) = self.known(thread) else { return };
        self.session.lock().close(&chat.actor);
        self.after(true);
        self.close_pages(&chat);
    }

    /// No page is left, in no chat.
    pub fn close_all(&self, why: Over) {
        self.end_all(why);
        for chat in self.all() {
            self.close_pages(&chat);
        }
    }

    pub fn has_tabs(&self) -> bool {
        self.all().iter().any(|chat| !chat.now.lock().slots.is_empty())
    }

    pub fn steps(&self, thread: &str) -> Vec<Value> {
        self.log.read(thread)
    }

    /// Every sign-in, every file of a page and the log go.
    pub async fn clear(&self) -> Result<(), BrowserError> {
        self.close_all(Over::Turn);
        self.options.engine.clear().await?;
        self.all().iter().for_each(|chat| chat.now.lock().texts.clear());
        self.session.lock().forget_private();
        // Only now: until the sign-ins are gone the sites count.
        self.sites.clear();
        self.log.clear();
        _ = std::fs::remove_dir_all(self.options.folders.all_downloads());
        Ok(())
    }

    /// Now and then: pages that nobody uses rest, and later they go.
    pub fn tick(&self) {
        for chat in self.all() {
            let (is_shown, front, is_running) = {
                let now = chat.now.lock();
                (now.place.is_some(), now.current, now.is_running)
            };
            let is_agents = is_running || !self.holder(&chat).is_users();
            for page in chat.pages() {
                if is_agents || is_shown && page.id == front {
                    page.now.lock().used = Instant::now();
                    continue;
                }
                let (idle, is_resting) = {
                    let now = page.now.lock();
                    (now.used.elapsed(), now.is_resting)
                };
                if idle >= REST_AFTER + CLOSE_AFTER {
                    _ = self.close_page(&chat, page.id);
                } else if idle >= REST_AFTER && !is_resting {
                    page.now.lock().is_resting = true;
                    page.tab.rest(true);
                }
            }
        }
    }

    /// Where a file of a page goes.
    pub(crate) fn downloads(&self, chat: &Chat) -> Option<PathBuf> {
        self.options.folders.downloads(&chat.thread)
    }

    pub(crate) fn may_send_document(&self, chat: &Chat, ticket: Ticket, document: Document, site: &Site) {
        self.session.lock().allow_send(&chat.actor, ticket, document, site);
    }
}

/// The entry of the history that lies `by` from the one that is shown, and its address.
pub(crate) async fn history(page: &Page, by: i64) -> Result<Option<(i64, String)>, CdpError> {
    let answer = page.tab.cdp().call("", "Page.getNavigationHistory", json!({})).await?;
    let at = answer["currentIndex"].as_i64().unwrap_or(0) + by;
    let entry = usize::try_from(at).ok().and_then(|at| answer["entries"].get(at));
    Ok(entry.and_then(|entry| Some((entry["id"].as_i64()?, entry["url"].as_str()?.to_string()))))
}

/// An error of a page in the words of the browser.
pub(crate) fn why(error: CdpError) -> BrowserError {
    match error {
        CdpError::Failed(_) => BrowserError::Failed,
        CdpError::NoAnswer => BrowserError::NotResponding,
        CdpError::Closed => BrowserError::NoTab,
    }
}

pub(crate) fn has_crashed(page: &Page) -> bool {
    page.tab.state().failed == Some(Failed::Crashed)
}
