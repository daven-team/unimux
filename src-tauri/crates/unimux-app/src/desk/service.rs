//! The service of the desktop: one thread that sleeps until something happened. It looks at the chats, agents, terminals and
//! limits at most every 100 ms, asks the models what the dock and the island show, gives that to [`super::life`] and runs the
//! orders it gets back. It never starts the chat service, and makes nothing while there is nothing to show.

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use parking_lot::{Condvar, Mutex};
use serde_json::{Value, json};
use unimux_chat::{ApprovalNews, ApprovedBy, ChatThread, LimitWindow, OpenApproval, RequestId};
use unimux_core::features::FeatureId;
use unimux_ipc::Scope;
use unimux_ipc::guard::DESK_CHAT;
use unimux_platform::taskbar::TaskbarCounts;

use super::cells::{Cell, Cells};
use super::island_card::Press;
use super::popups::Offer;
use super::store::{Behaviour, DeskStore};
use crate::commands::os::NoticeTarget;
use crate::context::AppContext;

/// Between two looks at the app.
#[cfg_attr(not(windows), allow(dead_code))]
const PACE: Duration = Duration::from_millis(100);

/// An agent as the user knows it.
#[derive(Debug, Clone, PartialEq, Default)]
#[allow(dead_code, reason = "read by the dock and the island")]
pub struct Agent {
    pub agent_ref: String,
    pub name: String,
    pub provider: String,
    pub icon: Option<String>,
    pub color: Option<String>,
    /// The colour the file has for Claude Code.
    pub claude_color: Option<String>,
    pub description: String,
}

/// A run of a workflow that waits for the user or failed.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Run {
    pub id: String,
    pub workflow_id: String,
    pub project_id: String,
    /// Of its workflow.
    pub name: String,
    /// Another one for another question.
    pub step: String,
    /// What it asks, or why it failed.
    pub text: Option<String>,
    pub waits: bool,
    pub failed: bool,
}

/// Everything the models know.
#[derive(Debug, Clone, Default)]
#[allow(dead_code, reason = "read by the dock and the island")]
pub struct Facts {
    /// Epoch ms.
    pub now: i64,
    pub language: String,
    /// None before anything used the chats in this run.
    pub threads: Vec<ChatThread>,
    pub agents: Vec<Agent>,
    /// The names of the agents of the chats that are not in the list.
    pub names: BTreeMap<String, String>,
    /// The requests that wait, those that wait longest first.
    pub asks: Vec<OpenApproval>,
    /// The CLIs in the cells of the grids.
    pub clis: Vec<Cell>,
    pub runs: Vec<Run>,
    /// The names of the projects by their ids.
    pub projects: BTreeMap<String, String>,
    /// The notifications are off, or it is a quiet hour.
    pub is_quiet: bool,
    pub terminals: TaskbarCounts,
    /// What the providers told the chats about their limits.
    pub limits: BTreeMap<String, Vec<LimitWindow>>,
    /// The windows of the accounts, of the providers at whose limit somebody stands.
    pub accounts: BTreeMap<String, Vec<LimitWindow>>,
    /// A window of unimux has the keyboard.
    pub is_in_front: bool,
    pub behaviour: Behaviour,
}

/// What a click on the desktop leads to.
#[derive(Debug, Clone, PartialEq)]
#[allow(dead_code, reason = "made by the dock and the island")]
pub enum Deed {
    Open(NoticeTarget),
    Behave(Value),
    /// An answer of the user to the request `about` of the island.
    Answer {
        about: String,
        press: Box<Press>,
    },
}

/// Opens what waits: the one door of the dock, the island and the notifications ([`super::small_chat`]).
pub fn open_attention(ctx: &Arc<AppContext>, target: &NoticeTarget) {
    super::small_chat::open_attention(ctx, target);
}

#[derive(Debug)]
#[cfg_attr(not(windows), allow(dead_code))]
enum Note {
    /// Something of the app changed.
    Changed,
    /// What the small chat knows may have changed.
    ChatState,
    MainShown,
    MainBooted,
    BrowserGone,
    /// A notification waits for a decision ([`DeskService::offer`]).
    Offered,
    /// The answer to this request of the island got to the agent, or did not.
    Answered(String, bool),
    /// This request of a chat was settled.
    Settled(RequestId, ApprovedBy),
    /// Another window came to the front, moved or was minimized.
    Front,
    #[cfg(windows)]
    Told(super::life::Kind, super::window::Tale),
    #[cfg(all(windows, feature = "test-bridge"))]
    Held,
    Stop,
}

pub struct DeskService {
    pub store: DeskStore,
    pub chat: super::small_chat::SmallChat,
    notes: Mutex<Vec<Note>>,
    bell: Condvar,
    runs: AtomicBool,
    is_dock_shown: AtomicBool,
    /// Epoch ms: a run that failed before is no news.
    since: i64,
    /// What the terminals say.
    cells: Cells,
    offers: Mutex<Vec<Offer>>,
    /// Check build only: the views a script holds instead of the models, and the words its pages said.
    #[cfg(all(windows, feature = "test-bridge"))]
    pub test: super::test::Test,
}

impl DeskService {
    pub fn new(data_dir: &Path) -> Arc<Self> {
        Arc::new(Self {
            store: DeskStore::new(data_dir),
            chat: Default::default(),
            notes: Mutex::default(),
            bell: Condvar::new(),
            runs: AtomicBool::new(false),
            is_dock_shown: AtomicBool::new(false),
            since: unimux_core::time::now_ms(),
            cells: Cells::default(),
            offers: Mutex::default(),
            #[cfg(all(windows, feature = "test-bridge"))]
            test: Default::default(),
        })
    }

    fn note(&self, note: Note) {
        if self.runs.load(Ordering::Acquire) {
            self.notes.lock().push(note);
            self.bell.notify_one();
        }
    }

    /// Something the desktop shows is there now or changed, and no event says so.
    pub fn app_changed(&self) {
        self.note(Note::Changed);
    }

    /// The dock is on the screen now.
    pub fn is_dock_shown(&self) -> bool {
        self.is_dock_shown.load(Ordering::Acquire)
    }

    /// The windows of the dock came or went.
    #[cfg_attr(not(windows), allow(dead_code))]
    fn dock_is(&self, is_shown: Option<bool>) {
        if let Some(is_shown) = is_shown {
            self.is_dock_shown.store(is_shown, Ordering::Release);
        }
    }

    /// A notification about something the island may show, which decides whether it pops up. Given back when there are no
    /// windows on the desktop.
    pub fn offer(&self, offer: Offer) -> Result<(), Offer> {
        if !self.runs.load(Ordering::Acquire) {
            return Err(offer);
        }
        let show = offer.show;
        // Not on the thread of the desktop, which decides.
        let later = move |quiet: bool| drop(tauri::async_runtime::spawn_blocking(move || show(quiet)));
        self.offers.lock().push(Offer { show: Box::new(later), ..offer });
        self.note(Note::Offered);
        Ok(())
    }

    /// The main window is on the screen: the time of the first window on the desktop counts from here.
    pub fn main_shown(&self) {
        self.note(Note::MainShown);
    }

    /// The main page runs (again).
    pub fn main_booted(&self) {
        self.note(Note::MainBooted);
    }

    /// The browser of every page ended.
    pub fn browser_gone(&self) {
        self.note(Note::BrowserGone);
    }

    #[cfg(all(windows, feature = "test-bridge"))]
    pub fn held(&self) {
        self.note(Note::Held);
    }

    /// The notes since the last time, or none at `until`.
    #[cfg_attr(not(windows), allow(dead_code))]
    fn wait(&self, until: Option<Instant>) -> Vec<Note> {
        let mut notes = self.notes.lock();
        while notes.is_empty() {
            match until {
                Some(until) => {
                    if self.bell.wait_until(&mut notes, until).timed_out() {
                        break;
                    }
                }
                None => self.bell.wait(&mut notes),
            }
        }
        std::mem::take(&mut *notes)
    }
}

/// Whether this run may have windows on the desktop.
pub(super) fn is_available(ctx: &AppContext) -> bool {
    cfg!(windows) && ctx.features.on(FeatureId::Desk) && (!ctx.overrides.offscreen || ctx.overrides.desk)
}

/// Everything of [`Facts`] as it is now. Looks at nothing that is not there yet: no chat service, no list of agents is made
/// for it.
#[cfg_attr(not(windows), allow(dead_code))]
fn collect(ctx: &AppContext, behaviour: Behaviour, is_in_front: bool) -> Facts {
    let chat = crate::chat_wiring::chat_if_running(ctx);
    let agent = |entry: unimux_catalog::AgentEntry| {
        let name = crate::catalog_wiring::name_of_agent(ctx, &entry.agent_ref);
        let fields = entry.def.unimux.unwrap_or_default();
        let provider = fields.provider.unwrap_or_else(|| "claude".into());
        Agent {
            agent_ref: entry.agent_ref,
            name,
            provider,
            icon: fields.icon,
            color: fields.color,
            claude_color: entry.def.color,
            description: entry.def.description,
        }
    };
    let state = ctx.state.get();
    let threads = chat.as_ref().map(|chat| chat.list(&Default::default())).unwrap_or_default();
    let agents: Vec<Agent> = ctx.catalog.get().map(|c| c.list_every_agent().into_iter().map(agent).collect()).unwrap_or_default();
    let unknown = threads.iter().map(|t| &t.agent_ref).filter(|own| !agents.iter().any(|agent| agent.agent_ref == **own));
    let names = unknown.map(|own| (own.clone(), crate::catalog_wiring::name_of_agent(ctx, own))).collect();
    let text = |value: &Value| value.as_str().unwrap_or_default().to_string();
    let clis = ctx.desk.cells.read(&state, &ctx.cells.alive_set());
    let limited = super::island_model::at_a_limit(&threads, &clis);
    let hub = crate::commands::accounts::usage::existing().filter(|_| !limited.is_empty()).map(|hub| hub.usage.state());
    let of_account = |hub| limited.into_iter().map(|one| (one.clone(), super::limits::of_account(hub, &one))).collect();
    let accounts = hub.as_ref().map(of_account).unwrap_or_default();
    let projects = state["projects"].as_array().into_iter().flatten();
    Facts {
        now: unimux_core::time::now_ms(),
        language: state["settings"]["language"].as_str().unwrap_or("en").to_string(),
        threads,
        agents,
        names,
        asks: chat.as_ref().map(|chat| chat.pending_all()).unwrap_or_default(),
        clis,
        runs: runs(ctx),
        projects: projects.map(|project| (text(&project["id"]), text(&project["name"]))).collect(),
        is_quiet: false,
        terminals: ctx.os.get().map(|os| os.taskbar.counts()).unwrap_or_default(),
        limits: chat.map(|chat| chat.limits()).unwrap_or_default(),
        accounts,
        is_in_front,
        behaviour,
    }
}

/// The runs of workflows that wait for the user, and those that failed since unimux started.
fn runs(ctx: &AppContext) -> Vec<Run> {
    use unimux_routines::{RunState, Step};
    let Some(service) = ctx.routines.get() else { return vec![] };
    let language = crate::lifecycle::language(ctx);
    let of = |run: unimux_routines::WorkflowRunState| {
        let waits = run.status == RunState::WaitingApproval;
        let failed = run.status == RunState::Failed && run.ended_at.is_some_and(|at| at >= ctx.desk.since);
        if run.read_only || !(waits || failed) {
            return None;
        }
        let text = match run.step() {
            Some(Step::Approval { text, .. }) if waits => Some(text.clone()),
            _ => run.error.as_deref().map(|key| unimux_core::i18n::translate(&language, key, &[])),
        };
        let name = service.workflows.store.get(&run.workflow_id).map(|w| w.name).unwrap_or_default();
        let step = run.current_step.unwrap_or_default();
        Some(Run { id: run.run_id, workflow_id: run.workflow_id, project_id: run.project_id, name, step, text, waits, failed })
    };
    service.workflows.runner.runs(None).into_iter().filter_map(of).collect()
}

/// What the models are asked with. The app is read again only for a round that `looks` at it; the time, the choices and the
/// window in front change without it, so they are those of now in every round.
#[cfg_attr(not(windows), allow(dead_code))]
fn refresh<'a>(
    facts: &'a mut Option<Facts>,
    ctx: &AppContext,
    looks: bool,
    behaviour: &Behaviour,
    is_in_front: bool,
) -> &'a mut Facts {
    if looks {
        *facts = None;
    }
    let facts = facts.get_or_insert_with(|| collect(ctx, behaviour.clone(), is_in_front));
    facts.now = unimux_core::time::now_ms();
    facts.behaviour = behaviour.clone();
    facts.is_in_front = is_in_front;
    facts.is_quiet = crate::commands::os::is_quiet(&ctx.state.get(), facts.now);
    facts
}

/// Follows the app. Called with the main window; the first window on the desktop comes seconds later at the earliest.
pub fn start(ctx: &Arc<AppContext>) {
    let (app, desk) = (ctx.clone(), ctx.desk.clone());
    desk.store.on_change({
        let app = Arc::downgrade(&app);
        move |now| {
            if let Some(ctx) = app.upgrade() {
                ctx.events.emit(Scope::Broadcast, "behaviour:changed", vec![now.clone()]);
                ctx.desk.note(Note::Changed);
                ctx.desk.note(Note::ChatState);
            }
        }
    });
    if !is_available(ctx) || desk.runs.swap(true, Ordering::AcqRel) {
        return;
    }
    let noted = desk.clone();
    ctx.events.on_event(move |event| match event {
        "chat:threads" | "chat:limits" | "workflows:run" => noted.note(Note::Changed),
        "state:changed" | "catalog:changed" | "cli:changed" | "providers:signin" | "usage:state" => {
            noted.note(Note::Changed);
            noted.note(Note::ChatState);
        }
        _ => {}
    });
    if ctx.background.was_seen() {
        desk.main_shown();
    }
    let noted = desk.clone();
    ctx.cells.on_runtime("desk", move |report| {
        noted.cells.report(report, unimux_core::time::now_ms());
        noted.note(Note::Changed);
    });
    let noted = desk.clone();
    ctx.hooks.observe(move |signal| noted.cells.hears(signal));
    // The windows on the desktop go first: a service that stops must not leave a picture of itself.
    let stopped = desk.clone();
    ctx.lifecycle.wind_down.register(
        crate::lifecycle::wind_down::phase::STOP_SERVICES,
        "desk windows",
        Duration::from_secs(1),
        move || async move { stopped.note(Note::Stop) },
    );
    #[cfg(windows)]
    run::start(ctx);
    #[cfg(not(windows))]
    let _ = Note::MainShown;
}

/// Gives an answer of the island to whoever asked. Whether it got there; that of a cell is typed by its window, which looks at
/// the dialog once more.
#[cfg_attr(not(windows), allow(dead_code))]
async fn answer(ctx: &AppContext, press: Press) -> bool {
    match press {
        Press::Chat(asked, decision) => {
            let Some(chat) = crate::chat_wiring::chat_if_running(ctx) else { return false };
            super::island_card::still_waits(&chat.pending_all(), &asked, &decision)
                && chat.respond(&asked.request.request_id, decision).await.is_ok()
        }
        Press::Cell { cell, token, allow, command } => {
            let answer = if allow { "allow" } else { "deny" };
            let args = vec![json!(cell), json!(token), json!(answer), json!(command)];
            ctx.events.emit(Scope::Cell(cell), "notify:answer", args);
            true
        }
        Press::Show => false,
    }
}

/// Listens to the requests of the chats: one that is settled changes nothing in the list while another one waits.
#[cfg_attr(not(windows), allow(dead_code))]
fn follow_requests(ctx: &AppContext) -> bool {
    let Some(chat) = crate::chat_wiring::chat_if_running(ctx) else { return false };
    let (_, mut news) = chat.watch_approvals();
    let desk = Arc::downgrade(&ctx.desk);
    tauri::async_runtime::spawn(async move {
        while let Some(news) = news.recv().await {
            let Some(desk) = desk.upgrade() else { return };
            if let ApprovalNews::Over { id, by, .. } = news {
                desk.note(Note::Settled(id, by));
            }
            desk.note(Note::Changed);
        }
    });
    true
}

/// The state of the small chat, sent when it says something else than before.
#[cfg_attr(not(windows), allow(dead_code))]
fn send_chat_state(ctx: &Arc<AppContext>, last: &mut Value) {
    use unimux_ipc::EventSink;
    if !ctx.sink.has_desk_chat() {
        *last = Value::Null;
        return;
    }
    let now = super::chat_state::read(ctx);
    if now != *last {
        *last = now.clone();
        ctx.events.emit_raw(&Scope::Window(DESK_CHAT.into()), "desk:chatState", &json!([now]));
    }
}

#[cfg(windows)]
pub(super) use run::PARKED;

#[cfg(windows)]
mod run {
    use std::collections::HashMap;
    use std::sync::Weak;

    use tauri::{AppHandle, Manager};
    use unimux_platform::screen::Rect;

    use super::super::island_model::{self, Island};
    use super::super::life::{Kind, LOOK_MS, Life, Order, Shape, Sight, Sky, Views};
    use super::super::popups::{Popups, Scene};
    use super::super::view::{DockWord, IslandWord, dock_word, island_word};
    use super::super::window::{self, Host, Tale};
    use super::super::{dock_model, native_win};
    use super::*;

    /// Where the windows of an off-screen run are (`MC_DESK`): right of every screen, and not where the main window of such
    /// a run lies.
    pub const PARKED: f64 = 20_000.0;

    pub fn start(ctx: &Arc<AppContext>) {
        let (Some(app), weak) = (ctx.app().cloned(), Arc::downgrade(ctx)) else { return };
        let desk = ctx.desk.clone();
        let files = app.clone();
        window::set_host(Host {
            tell: Box::new(move |kind, tale| desk.note(Note::Told(kind, tale))),
            file: Box::new(move |name| {
                let asset = files.asset_resolver().get(format!("desk/{name}"))?;
                Some((asset.bytes, asset.mime_type))
            }),
        });
        let desk = ctx.desk.clone();
        native_win::on_change(move || desk.note(Note::Front));
        let spawned = std::thread::Builder::new().name("desk".into()).spawn(move || {
            let desk = weak.upgrade().map(|ctx| ctx.desk.clone());
            if let Some(desk) = desk {
                Runner::new(app, weak).run(&desk);
            }
        });
        if let Err(e) = spawned {
            ctx.crash.warn(&format!("desk: no thread ({e})"));
        }
    }

    /// Whether the dock is on the screen after `order`, if that changes it.
    fn dock_after(order: &Order) -> Option<bool> {
        match order {
            Order::Show(Kind::Dock, _) => Some(true),
            Order::Hide(Kind::Dock) | Order::Destroy(Kind::Dock) => Some(false),
            _ => None,
        }
    }

    /// The same after what a window told: nobody orders its end then.
    pub(super) fn dock_after_tale(kind: Kind, tale: &Tale) -> Option<bool> {
        let is_gone = matches!(tale, Tale::BrowserGone) || kind == Kind::Dock && matches!(tale, Tale::Died(_));
        is_gone.then_some(false)
    }

    /// The shape of a window in pixels, kept while neither the shape nor the scale changes: it takes some milliseconds.
    type Region = (Shape, f64, Arc<Vec<[i32; 4]>>);

    struct Runner {
        app: AppHandle,
        ctx: Weak<AppContext>,
        life: Life,
        began: Instant,
        facts: Option<Facts>,
        /// When the app was looked at last, and whether something changed since.
        looked: Option<Instant>,
        is_stale: bool,
        sky: Option<(Instant, Sky)>,
        regions: HashMap<Kind, Region>,
        chat_state: Value,
        is_chat_state_due: bool,
        island: Island,
        popups: Popups,
        cut: Option<Cut>,
        hears_requests: bool,
    }

    /// The island gets smaller: until `at` its window keeps the old shape, so that the page can be seen to do it.
    struct Cut {
        at: Instant,
        from: Arc<Vec<[i32; 4]>>,
        to: Arc<Vec<[i32; 4]>>,
    }

    /// As long as `island.css` takes to close the card, and a moment.
    const CLOSING: Duration = Duration::from_millis(200);

    impl Runner {
        fn new(app: AppHandle, ctx: Weak<AppContext>) -> Self {
            Self {
                app,
                ctx,
                life: Life::default(),
                began: Instant::now(),
                facts: None,
                looked: None,
                is_stale: false,
                sky: None,
                regions: HashMap::new(),
                chat_state: Value::Null,
                is_chat_state_due: false,
                island: Island::default(),
                popups: Popups::default(),
                cut: None,
                hears_requests: false,
            }
        }

        fn now(&self) -> i64 {
            self.began.elapsed().as_millis() as i64
        }

        fn run(&mut self, desk: &DeskService) {
            // When the windows want to be looked at again.
            let mut due: Option<Instant> = None;
            loop {
                let wants_look = self.is_stale || self.is_chat_state_due;
                let look = wants_look.then(|| self.looked.map_or_else(Instant::now, |at| at + PACE));
                let cut = self.cut.as_ref().map(|cut| cut.at);
                let notes = desk.wait(due.into_iter().chain(look).chain(cut).min());
                let Some(ctx) = self.ctx.upgrade() else { return };
                if let Some(cut) = self.cut.take_if(|cut| cut.at <= Instant::now()) {
                    self.on_ui(move || window::cut(Kind::Island, &cut.to));
                }
                let mut is_urgent = false;
                for note in notes {
                    match note {
                        Note::Changed => self.is_stale = true,
                        Note::ChatState => self.is_chat_state_due = true,
                        Note::Stop => {
                            for order in self.life.all_gone() {
                                self.order(&ctx, order);
                            }
                            return self.on_ui(|| native_win::watch(false));
                        }
                        note => {
                            is_urgent = true;
                            self.take(&ctx, note);
                        }
                    }
                }
                let now = Instant::now();
                let may_look = self.looked.is_none_or(|at| at + PACE <= now);
                let looks = may_look && (self.is_stale || self.is_chat_state_due);
                if looks || is_urgent || due.is_some_and(|at| at <= now) {
                    let next = self.round(&ctx, looks);
                    due = next.map(|at| self.began + Duration::from_millis(at.max(0) as u64));
                }
            }
        }

        fn take(&mut self, ctx: &Arc<AppContext>, note: Note) {
            let now = self.now();
            match note {
                Note::MainShown => self.life.main_shown(now),
                Note::MainBooted => self.life.main_booted(now),
                Note::BrowserGone => self.told(ctx, Kind::Dock, Tale::BrowserGone),
                Note::Offered => {
                    let epoch = unimux_core::time::now_ms();
                    for offer in std::mem::take(&mut *ctx.desk.offers.lock()) {
                        self.popups.offer(offer, epoch);
                    }
                }
                Note::Answered(about, is_sent) => {
                    self.island.answered(&about, is_sent);
                    self.is_stale = true;
                }
                Note::Settled(id, by) => self.island.settled(&id, by, unimux_core::time::now_ms()),
                Note::Front => {
                    self.sky = None;
                    if self.life.is_shown() {
                        self.on_ui(|| Kind::ALL.into_iter().for_each(window::raise));
                    }
                }
                Note::Told(kind, tale) => self.told(ctx, kind, tale),
                #[cfg(all(windows, feature = "test-bridge"))]
                Note::Held => {}
                Note::Changed | Note::ChatState | Note::Stop => {}
            }
        }

        fn told(&mut self, ctx: &Arc<AppContext>, kind: Kind, tale: Tale) {
            ctx.desk.dock_is(dock_after_tale(kind, &tale));
            match tale {
                Tale::Word(word) => {
                    #[cfg(all(windows, feature = "test-bridge"))]
                    ctx.desk.test.heard(kind.label(), &word);
                    self.word(ctx, kind, &word);
                }
                Tale::Died(why) => {
                    ctx.crash.warn(&format!("{}: {why}", kind.label()));
                    self.on_ui(move || window::destroy(kind));
                    self.life.died(kind);
                }
                Tale::Screens => self.sky = None,
                Tale::Woke => {
                    for order in self.life.all_gone() {
                        self.order(ctx, order);
                    }
                }
                Tale::BrowserGone => {
                    self.on_ui(|| Kind::ALL.into_iter().for_each(window::destroy));
                    self.life.browser_gone();
                }
            }
        }

        /// A message of a page, read against its list; anything else is dropped.
        fn word(&mut self, ctx: &Arc<AppContext>, kind: Kind, word: &str) {
            let now = self.now();
            let facts = self.facts.get_or_insert_default();
            facts.now = unimux_core::time::now_ms();
            let deed = match kind {
                Kind::Dock => match dock_word(word) {
                    Some(DockWord::Ready) => {
                        self.life.ready(kind, now);
                        None
                    }
                    word => word.and_then(|word| dock_model::act(facts, word)),
                },
                Kind::Island => match island_word(word) {
                    Some(IslandWord::Ready) => {
                        self.life.ready(kind, now);
                        None
                    }
                    Some(IslandWord::Size { v, width, height }) => {
                        self.life.sized(v, (width, height));
                        None
                    }
                    Some(IslandWord::Drawn { v }) => {
                        // One for an older view says nothing about the buttons of this one.
                        if v == self.life.island_v() {
                            self.island.drawn(facts.now);
                        }
                        None
                    }
                    word => word.and_then(|word| self.island.act(facts, word)),
                },
            };
            match deed {
                Some(Deed::Open(target)) => {
                    let ctx = ctx.clone();
                    // It asks the windows of the app, so not on this thread, which their events wait for.
                    tauri::async_runtime::spawn_blocking(move || match kind {
                        Kind::Dock => super::super::small_chat::click_face(&ctx, &target),
                        Kind::Island => open_attention(&ctx, &target),
                    });
                }
                Some(Deed::Behave(patch)) => {
                    let _ = ctx.desk.store.set(&patch);
                }
                Some(Deed::Answer { about, press }) => {
                    let ctx = ctx.clone();
                    tauri::async_runtime::spawn(async move {
                        let is_sent = answer(&ctx, *press).await;
                        ctx.desk.note(Note::Answered(about, is_sent));
                    });
                }
                None => {}
            }
        }

        /// The desktop as it is now, looked at again when something said so or after 2 s.
        fn sky(&mut self, ctx: &AppContext) -> Sky {
            let old = Duration::from_millis(LOOK_MS as u64 - 100);
            if let Some((at, sky)) = &self.sky
                && at.elapsed() < old
            {
                return sky.clone();
            }
            let mut sky = native_win::sky();
            if ctx.overrides.offscreen {
                let park = |rect: Rect| Rect { x: rect.x + PARKED, ..rect };
                for monitor in &mut sky.monitors {
                    (monitor.bounds, monitor.work_area) = (park(monitor.bounds), park(monitor.work_area));
                }
            }
            #[cfg(all(windows, feature = "test-bridge"))]
            ctx.desk.test.paint(&mut sky);
            self.sky = Some((Instant::now(), sky.clone()));
            sky
        }

        /// `looks`: the app too, not only the desktop.
        fn round(&mut self, ctx: &Arc<AppContext>, looks: bool) -> Option<i64> {
            let mut behaviour = ctx.desk.store.behaviour();
            // Switched off a moment ago, it still says where to find it.
            behaviour.island.on |= self.island.says_goodbye(unimux_core::time::now_ms());
            if !self.hears_requests {
                self.hears_requests = follow_requests(ctx);
            }
            if looks {
                self.looked = Some(Instant::now());
            }
            if looks && std::mem::take(&mut self.is_chat_state_due) {
                send_chat_state(ctx, &mut self.chat_state);
            }
            let sky = self.sky(ctx);
            let reads = looks && std::mem::take(&mut self.is_stale);
            let facts = refresh(&mut self.facts, ctx, reads, &behaviour, native_win::is_in_front());
            if reads {
                self.island.follow(facts);
                if !behaviour.has_worked && island_model::somebody_works(facts) {
                    let _ = ctx.desk.store.set(&json!({ "hasWorked": true }));
                }
            }
            let now = self.began.elapsed().as_millis() as i64;
            let since_input = native_win::since_input();
            #[cfg(all(windows, feature = "test-bridge"))]
            let since_input = ctx.desk.test.since_input().unwrap_or(since_input);
            let model = &mut self.island;
            let (orders, next) = self.life.round(now, now - since_input, &behaviour, &sky, |dock, island| {
                #[cfg(all(windows, feature = "test-bridge"))]
                if let Some(held) = ctx.desk.test.held() {
                    return held;
                }
                Views { dock: dock_model::view(facts, dock), island: model.view(facts, island), waits: Island::waits(facts) }
            });
            let epoch = facts.now;
            let is_shown = self.life.is_island_shown();
            self.island.on_screen(is_shown, epoch);
            if !is_shown {
                self.island.left();
            }
            let scene = Scene {
                may_show: Island::waits(facts) && !facts.is_quiet && self.life.may_show_island(&behaviour, &sky),
                is_shown,
                is_alone: sky.is_alone(since_input),
                has_reader: native_win::has_reader(),
                is_in_front: facts.is_in_front,
            };
            self.popups.round(epoch, scene, &mut self.island);
            for order in orders {
                self.order(ctx, order);
            }
            let own = self.island.due(epoch).into_iter().chain(self.popups.due(epoch));
            next.into_iter().chain(own.map(|at| now + at - epoch)).min()
        }

        fn on_ui(&self, f: impl FnOnce() + Send + 'static) {
            let _ = self.app.run_on_main_thread(f);
        }

        fn order(&mut self, ctx: &Arc<AppContext>, order: Order) {
            #[cfg(all(windows, feature = "test-bridge"))]
            ctx.desk.test.ordered(&order);
            ctx.desk.dock_is(dock_after(&order));
            match order {
                Order::Build(kind, place) => match self.app.get_webview_window(crate::windows::MAIN) {
                    Some(main) => {
                        let _ = main.with_webview(move |webview| window::build(kind, &place, &webview.environment()));
                    }
                    None => ctx.desk.note(Note::Told(kind, Tale::Died("no main window".into()))),
                },
                Order::Show(kind, sight) => {
                    let old = self.regions.get(&kind).map(|(shape, _, region)| (shape.spot, region.clone()));
                    let mut region = self.region(kind, &sight);
                    if kind == Kind::Island {
                        let [_, _, width, height] = sight.shape.spot;
                        let before = self.cut.take();
                        if let Some((spot, old)) = old {
                            let is_smaller = spot[2] > width || spot[3] > height;
                            let at = if is_smaller { Some(Instant::now() + CLOSING) } else { before.as_ref().map(|cut| cut.at) };
                            if let Some(at) = at.filter(|_| is_smaller || spot == sight.shape.spot) {
                                let from = before.map_or(old, |cut| cut.from);
                                self.cut = Some(Cut { at, from: from.clone(), to: region });
                                region = from;
                            }
                        }
                    }
                    self.on_ui(move || window::show(kind, &sight, &region));
                }
                Order::Hide(kind) => self.on_ui(move || window::hide(kind)),
                Order::Destroy(kind) => self.on_ui(move || window::destroy(kind)),
                Order::Watch(on) => self.on_ui(move || native_win::watch(on)),
            }
        }

        fn region(&mut self, kind: Kind, sight: &Sight) -> Arc<Vec<[i32; 4]>> {
            let scale = sight.place.scale;
            if let Some((shape, at, region)) = self.regions.get(&kind)
                && *shape == sight.shape
                && *at == scale
            {
                return region.clone();
            }
            let region = Arc::new(sight.shape.outline.region(scale).rects());
            self.regions.insert(kind, (sight.shape.clone(), scale, region.clone()));
            region
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use unimux_core::dev_overrides::DevOverrides;

    fn context(overrides: DevOverrides) -> (tempfile::TempDir, Arc<AppContext>) {
        let state = json!({ "projects": [], "settings": { "language": "pl" } });
        let (dir, ctx, _router) = crate::cells::test_ctx_with(overrides, state);
        (dir, ctx)
    }

    #[test]
    fn an_off_screen_run_has_no_window_on_the_desktop_unless_it_asks_for_them() {
        let run = |offscreen, desk, features: &str| {
            let overrides = DevOverrides { offscreen, desk, features: Some(features.into()), ..DevOverrides::default() };
            is_available(&context(overrides).1)
        };
        assert_eq!(run(false, false, "desk=on"), cfg!(windows));
        assert!(!run(true, false, "desk=on"));
        assert_eq!(run(true, true, "desk=on"), cfg!(windows));
        assert!(!run(false, false, "desk=off"));
    }

    /// The services of a run are made when somebody uses them, and a look from the desktop is no use.
    #[test]
    fn a_look_at_the_app_starts_nothing() {
        let (_dir, ctx) = context(DevOverrides::default());
        let facts = collect(&ctx, Behaviour::default(), false);
        assert!(ctx.chat.get().is_none() && ctx.catalog.get().is_none());
        assert_eq!((facts.language.as_str(), facts.threads.len(), facts.agents.len()), ("pl", 0, 0));
    }

    /// Another window came to the front and nothing happened in the app.
    #[test]
    fn the_window_in_front_is_that_of_now_without_a_look_at_the_app() {
        let (_dir, ctx) = context(DevOverrides::default());
        let (mut facts, behaviour) = (None, Behaviour::default());
        assert!(refresh(&mut facts, &ctx, true, &behaviour, true).is_in_front);
        facts.as_mut().unwrap().language = "as read before".into();
        for is_in_front in [false, true] {
            let asked = refresh(&mut facts, &ctx, false, &behaviour, is_in_front);
            assert_eq!((asked.is_in_front, asked.language.as_str()), (is_in_front, "as read before"));
        }
        assert_eq!(refresh(&mut facts, &ctx, true, &behaviour, false).language, "pl");
    }

    /// The first round finds neither: the main page asks for its chats and agents seconds later, and that is no event.
    #[tokio::test(flavor = "multi_thread")]
    async fn it_hears_when_the_chats_and_the_agents_are_there() {
        let (_dir, ctx) = context(DevOverrides::default());
        ctx.desk.runs.store(true, Ordering::Release);
        let heard = || std::mem::take(&mut *ctx.desk.notes.lock()).iter().any(|note| matches!(note, Note::Changed));
        crate::catalog_wiring::ensure_catalog(&ctx);
        assert!(heard(), "the agents");
        crate::chat_wiring::ensure_chat(&ctx);
        assert!(heard(), "the chats");
        crate::catalog_wiring::ensure_catalog(&ctx);
        crate::chat_wiring::ensure_chat(&ctx);
        assert!(!heard(), "nothing new");
    }

    #[test]
    fn a_notification_waits_for_the_island_only_where_there_is_one() {
        use super::super::island_model::{Class, Source};
        let (_dir, ctx) = context(DevOverrides::default());
        let offer = || Offer { class: Class::Asks, sources: vec![Source::Cell("c".into())], show: Box::new(|_| ()) };
        assert!(ctx.desk.offer(offer()).is_err());
        ctx.desk.runs.store(true, Ordering::Release);
        assert!(ctx.desk.offer(offer()).is_ok());
        assert_eq!(ctx.desk.offers.lock().len(), 1);
    }

    /// Two agents of one name in two projects are two agents, for the models as for the small chat.
    #[test]
    fn the_agents_of_every_project_are_there() {
        let dir = tempfile::tempdir().unwrap();
        let projects = ["p1", "p2"].map(|id| {
            let agents = dir.path().join(id).join(".claude/agents");
            std::fs::create_dir_all(&agents).unwrap();
            std::fs::write(agents.join("bada.md"), "---\nname: bada\ndescription: d\n---\nRead.\n").unwrap();
            json!({ "id": id, "name": id, "path": dir.path().join(id) })
        });
        let state = json!({ "projects": projects, "settings": { "language": "pl" } });
        let (_data, ctx, _router) = crate::cells::test_ctx_with(DevOverrides::default(), state);
        let small = super::super::chat_state::read(&ctx);
        let small: Vec<&str> = small["agents"].as_array().unwrap().iter().filter_map(|a| a["agentRef"].as_str()).collect();
        let facts = collect(&ctx, Behaviour::default(), false);
        let known: Vec<&str> = facts.agents.iter().map(|agent| agent.agent_ref.as_str()).collect();
        assert!(known.contains(&"project:p1:bada") && known.contains(&"project:p2:bada"), "{known:?}");
        assert_eq!(known, small);
    }

    /// Closing the window asks because of the dock only while it is there: also one that died is not.
    #[cfg(windows)]
    #[test]
    fn a_dock_that_died_is_not_on_the_screen() {
        use super::super::life::Kind;
        use super::super::window::Tale;
        let (_dir, ctx) = context(DevOverrides::default());
        let dock_after = |kind: Kind, tale: Tale| {
            ctx.desk.dock_is(Some(true));
            ctx.desk.dock_is(run::dock_after_tale(kind, &tale));
            crate::background::alive(&ctx).dock
        };
        assert!(!dock_after(Kind::Dock, Tale::Died("crashed".into())));
        assert!(!dock_after(Kind::Dock, Tale::BrowserGone));
        assert!(dock_after(Kind::Island, Tale::Died("crashed".into())), "the island is another window");
        assert!(dock_after(Kind::Dock, Tale::Screens));
    }

    #[test]
    fn a_note_wakes_it_and_the_time_ends_the_wait() {
        let dir = tempfile::tempdir().unwrap();
        let desk = DeskService::new(dir.path());
        desk.main_shown();
        assert!(desk.notes.lock().is_empty(), "nobody listens in a run without windows on the desktop");
        desk.runs.store(true, Ordering::Release);
        assert!(desk.wait(Some(Instant::now() + Duration::from_millis(5))).is_empty());
        let other = desk.clone();
        let waiting = std::thread::spawn(move || other.wait(None).len());
        desk.main_booted();
        assert_eq!(waiting.join().unwrap(), 1);
    }
}
