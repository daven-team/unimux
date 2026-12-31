//! The service of the desktop: one thread that sleeps until something happened. It looks at the chats, agents, terminals and
//! limits at most every 100 ms, asks the models what the dock and the island show, gives that to [`super::life`] and runs the
//! orders it gets back. It never starts the chat service, and makes nothing while there is nothing to show.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use parking_lot::{Condvar, Mutex};
use serde_json::{Value, json};
use unimux_catalog::AgentScope;
use unimux_chat::conductor::agent_name;
use unimux_chat::{ApprovalNews, ApprovedBy, ChatThread, Doing, LimitWindow, OpenApproval, RequestId, ThreadId};
use unimux_core::features::FeatureId;
use unimux_ipc::Scope;
use unimux_ipc::guard::DESK_CHAT;
use unimux_platform::screen::Rect;
use unimux_platform::taskbar::TaskbarCounts;

use super::cells::{Cell, Cells};
use super::faces;
use super::island_card::Press;
use super::life::Kind;
use super::popups::Offer;
use super::small_chat::OpenChat;
use super::store::{Behaviour, DeskStore};
use crate::commands::os::NoticeTarget;
use crate::context::AppContext;
use crate::control::Pill;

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
    /// How it is drawn: its character and its colour as `#rrggbb`.
    pub face: String,
    pub shade: String,
    /// It comes with its provider.
    pub is_built_in: bool,
    /// Where its file is, to tell two of one name apart.
    pub place: Option<String>,
    /// The project its file says it works in.
    pub home: Option<String>,
}

/// An agent in a terminal that works or waits, its alerts on.
#[derive(Debug, Clone, PartialEq, Eq)]
#[allow(dead_code, reason = "read by the dock")]
pub struct BusyCell {
    pub id: String,
    pub waits: bool,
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
    /// Whose the chats are that were put away and that started an open one, by their ids.
    pub archived: HashMap<String, String>,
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
    /// The agents and groups (`channel:<id>`) whose notifications the user switched off.
    pub quiet_agents: HashSet<String>,
    /// Who leads the groups of the chats, by their ids.
    pub leads: HashMap<String, String>,
    /// The user wants faces that stand still.
    pub are_faces_still: bool,
    /// What the chats do that work now.
    pub doing: HashMap<ThreadId, Doing>,
    pub terminals: TaskbarCounts,
    /// What the providers told the chats about their limits.
    pub cells: Vec<BusyCell>,
    /// The chats a window with the keyboard shows.
    pub watched: HashSet<ThreadId>,
    pub limits: BTreeMap<String, Vec<LimitWindow>>,
    /// The windows of the accounts, of the providers at whose limit somebody stands.
    pub accounts: BTreeMap<String, Vec<LimitWindow>>,
    /// Read when the pointer comes to the island.
    pub outlook: Outlook,
    /// A window of unimux has the keyboard.
    pub is_in_front: bool,
    pub behaviour: Behaviour,
    /// An agent uses a program of this computer, or asks to.
    pub control: Option<Pill>,
    /// The small chat, while it is open.
    pub chat: Option<OpenChat>,
}

/// What the card of the island says beside the agents.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Outlook {
    /// The names of the providers whose accounts are in use, with their windows.
    pub limits: Vec<(String, Vec<LimitWindow>)>,
    /// The name of the routine that is due next, and when.
    pub planned: Option<(String, i64)>,
}

impl Facts {
    /// What is open in this window.
    pub fn chat_in(&self, host: Kind) -> Option<&NoticeTarget> {
        self.chat.as_ref().filter(|chat| chat.host == host).map(|chat| &chat.target)
    }
}

/// What a click on the desktop leads to.
#[derive(Debug, Clone, PartialEq)]
#[allow(dead_code, reason = "made by the dock and the island")]
pub enum Deed {
    Open(NoticeTarget),
    /// A click on a seat of the dock, which may be the one whose chat is open.
    Seat {
        key: String,
        is_open: bool,
        target: NoticeTarget,
    },
    /// In the main window, also when the small chat could show it.
    Main(NoticeTarget),
    Behave(Value),
    /// An answer of the user to the request `about` of the island.
    Answer {
        about: String,
        press: Box<Press>,
    },
    /// A menu of the system at the pointer; `None`: a line.
    Menu(Vec<Option<String>>),
    /// The dock follows the pointer until its button is up.
    Drag,
    /// Whoever uses a program of this computer stops.
    StopControl,
    /// The turn of this chat stops.
    StopTurn(ThreadId),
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
    /// Agents or projects may have changed: their files are read again.
    Agents,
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
    /// The user looks for the dock.
    AskDock,
    /// The control of a program began, went on or ended.
    Control,
    /// The small chat opened, closed, or shows something else.
    Chat,
    #[cfg(windows)]
    Told(Kind, super::window::Tale),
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
    /// It comes back as soon as a full screen leaves its display.
    is_dock_waiting: AtomicBool,
    /// The displays with an island on them now, the main one first: its number and where the display is.
    islands: Mutex<Vec<(u8, Rect)>>,
    /// The same for every display that can have one.
    displays: Mutex<Vec<(u8, Rect)>>,
    pub quick_key: super::quick_key::QuickKey,
    /// Epoch ms: a run that failed before is no news.
    since: i64,
    /// What the terminals say.
    cells: Cells,
    offers: Mutex<Vec<Offer>>,
    /// The dock and the island are not there: the thread runs only for the pill of the control.
    is_control_only: AtomicBool,
    /// Check build only: the views a script holds instead of the models, and the words its pages said.
    #[cfg(all(windows, feature = "test-bridge"))]
    pub test: super::test::Test,
}

/// The numbers of the islands on these displays: the one on the display with the pointer first, else in their order.
fn nearest(all: &[(u8, Rect)], pointer: Option<(f64, f64)>) -> Vec<u8> {
    let is_here = |r: &Rect| pointer.is_some_and(|(x, y)| x >= r.x && x < r.right() && y >= r.y && y < r.bottom());
    let mut all = all.to_vec();
    all.sort_by_key(|(_, rect)| !is_here(rect));
    all.into_iter().map(|(n, _)| n).collect()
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
            is_dock_waiting: AtomicBool::new(false),
            islands: Mutex::default(),
            displays: Mutex::default(),
            quick_key: Default::default(),
            since: unimux_core::time::now_ms(),
            cells: Cells::default(),
            offers: Mutex::default(),
            is_control_only: AtomicBool::new(false),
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

    /// For the tests of others: whether somebody said so since the last call.
    #[cfg(test)]
    pub fn hears_change(&self) -> bool {
        self.runs.store(true, Ordering::Release);
        std::mem::take(&mut *self.notes.lock()).iter().any(|note| matches!(note, Note::Changed))
    }

    /// Something the desktop shows is there now or changed, and no event says so.
    pub fn app_changed(&self) {
        self.note(Note::Changed);
    }

    /// A notification about something the island may show, which decides whether it pops up. Given back when there are no
    /// windows on the desktop.
    pub fn offer(&self, offer: Offer) -> Result<(), Offer> {
        if !self.runs.load(Ordering::Acquire) || self.is_control_only.load(Ordering::Acquire) {
            return Err(offer);
        }
        let show = offer.show;
        // Not on the thread of the desktop, which decides.
        let later = move |quiet: bool| drop(tauri::async_runtime::spawn_blocking(move || show(quiet)));
        self.offers.lock().push(Offer { show: Box::new(later), ..offer });
        self.note(Note::Offered);
        Ok(())
    }

    /// Told at once, from any thread.
    pub fn control_changed(&self) {
        self.note(Note::Control);
    }

    /// The small chat opened, closed, or shows something else.
    pub fn chat_changed(&self) {
        self.note(Note::Chat);
    }

    /// The same about the agents.
    pub fn agents_changed(&self) {
        self.note(Note::Agents);
        self.note(Note::Changed);
    }

    /// The dock is on the screen now.
    pub fn is_dock_shown(&self) -> bool {
        self.is_dock_shown.load(Ordering::Acquire)
    }

    /// It is there, or only away because of a full screen: whoever closes the window finds it.
    pub fn has_dock(&self) -> bool {
        self.is_dock_shown() || self.is_dock_waiting.load(Ordering::Acquire)
    }

    /// The numbers of the islands that are on the screen, the one that is nearest to the user first: on the display with the
    /// pointer, else on the main one.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub(super) fn islands_shown(&self, pointer: Option<(f64, f64)>) -> Vec<u8> {
        nearest(&self.islands.lock(), pointer)
    }

    /// The display a quick question comes on, by the number of its island, whether that is there or not.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub(super) fn display_near(&self, pointer: Option<(f64, f64)>) -> Option<u8> {
        nearest(&self.displays.lock(), pointer).first().copied()
    }

    #[cfg_attr(not(windows), allow(dead_code))]
    pub(super) fn displays_are(&self, all: Vec<(u8, Rect)>) {
        *self.displays.lock() = all;
    }

    #[cfg_attr(not(windows), allow(dead_code))]
    pub(super) fn islands_are(&self, all: Vec<(u8, Rect)>) {
        *self.islands.lock() = all;
    }

    /// One of the windows came or went. An island that came is told by [`DeskService::islands_are`].
    #[cfg_attr(not(windows), allow(dead_code))]
    pub(super) fn window_is(&self, kind: Kind, is_shown: bool) {
        match kind {
            Kind::Dock => self.is_dock_shown.store(is_shown, Ordering::Release),
            Kind::Island(own) if !is_shown => self.islands.lock().retain(|(n, _)| *n != own),
            Kind::Island(_) => {}
        }
    }

    /// A window of unimux was maximized, minimized or the like: the islands and the dock look at the displays at once.
    pub fn own_window_changed(&self) {
        self.note(Note::Front);
    }

    /// The user deleted this agent: its pin goes too. One that is only away keeps it.
    pub fn agent_deleted(&self, agent_ref: &str) {
        let Some(mut pins) = self.store.behaviour().dock.pins else { return };
        if pins.iter().any(|pin| pin == agent_ref) {
            pins.retain(|pin| pin != agent_ref);
            let _ = self.store.set(&json!({ "dock": { "pins": pins } }));
        }
    }

    /// The main window is on the screen: the time of the first window on the desktop counts from here, or from
    /// [`DeskService::main_booted`] when the page takes longer.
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
    /// A script changed the views or the desktop.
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

/// The row of the menu bar and of the palette: hides a dock that is on the screen and brings one that is not. `noChats`: there
/// is nobody to show yet, so nothing is hidden, and it comes with the first chat.
pub fn toggle_dock(ctx: &Arc<AppContext>) -> Result<&'static str, String> {
    let desk = &ctx.desk;
    // The last words of a dock that was just hidden stand there too.
    let choice = desk.store.behaviour().dock;
    if desk.is_dock_shown() && choice.on && choice.hidden_until <= unimux_core::time::now_ms() {
        desk.store.set(&json!({ "dock": { "on": false } }))?;
        return Ok("hidden");
    }
    // After a start in CLI mode nobody has read the chats yet. Without any on the disk there is no service to start.
    if ctx.features.on(FeatureId::AgentMode) && ctx.data_dir.join("chat/threads.json").is_file() {
        crate::chat_wiring::ensure_chat(ctx);
        crate::catalog_wiring::ensure_catalog(ctx);
    }
    desk.store.set(&json!({ "dock": { "on": null, "hiddenUntil": null } }))?;
    desk.note(Note::AskDock);
    let has_somebody = super::dock_model::has_somebody(&collect(ctx, desk.store.behaviour(), true, None));
    Ok(if has_somebody { "shown" } else { "noChats" })
}

/// Whether this run may have windows on the desktop.
pub(super) fn is_available(ctx: &AppContext) -> bool {
    cfg!(windows) && ctx.features.on(FeatureId::Desk) && (!ctx.overrides.offscreen || ctx.overrides.desk)
}

/// Whether the thread of the desktop runs: the pill of the control has to be there also without the dock and the island.
fn may_run(ctx: &AppContext) -> bool {
    let has_control = cfg!(windows) && ctx.features.on(FeatureId::ComputerControl);
    is_available(ctx) || has_control && (!ctx.overrides.offscreen || ctx.overrides.desk)
}

/// Everything of [`Facts`] as it is now. Looks at nothing that is not there yet: no chat service, no list of agents is made
/// for it. `agents`: as they were read before; `None` reads their files.
#[cfg_attr(not(windows), allow(dead_code))]
fn collect(ctx: &AppContext, behaviour: Behaviour, is_in_front: bool, agents: Option<Vec<Agent>>) -> Facts {
    let chat = crate::chat_wiring::chat_if_running(ctx);
    let state = ctx.state.get();
    let language = state["settings"]["language"].as_str().unwrap_or("en").to_string();
    let agent = |entry| agent_from(ctx, &state, &language, entry);
    let taskbar = ctx.os.get().map(|os| &os.taskbar);
    let cells = taskbar.map(|taskbar| taskbar.busy_cells()).unwrap_or_default();
    let threads = chat.as_ref().map(|chat| chat.list(&Default::default())).unwrap_or_default();
    let archived = archived_makers(&threads, |id| chat.as_ref()?.thread(id));
    let agents = agents
        .unwrap_or_else(|| ctx.catalog.get().map(|c| c.list_every_agent().into_iter().map(agent).collect()).unwrap_or_default());
    let unknown = threads.iter().map(|t| &t.agent_ref).filter(|own| !agents.iter().any(|agent| agent.agent_ref == **own));
    let names = unknown.map(|own| (own.clone(), crate::catalog_wiring::name_of_agent(ctx, own))).collect();
    let text = |value: &Value| value.as_str().unwrap_or_default().to_string();
    let clis = ctx.desk.cells.read(&state, &ctx.cells.alive_set());
    let limited = super::island_model::at_a_limit(&threads, &clis);
    let hub = crate::commands::accounts::usage::existing().filter(|_| !limited.is_empty()).map(|hub| hub.usage.state());
    let of_account = |hub| limited.into_iter().map(|one| (one.clone(), super::limits::of_account(hub, &one))).collect();
    let accounts = hub.as_ref().map(of_account).unwrap_or_default();
    let projects = state["projects"].as_array().into_iter().flatten();
    let doing = chat.as_ref().map(|chat| threads.iter().filter_map(|t| Some((t.id.clone(), chat.doing(&t.id)?))).collect());
    Facts {
        now: unimux_core::time::now_ms(),
        leads: leads(ctx, &threads),
        quiet_agents: quiet_agents(&state),
        are_faces_still: state["settings"]["appearance"]["movingFaces"] == false,
        doing: doing.unwrap_or_default(),
        threads,
        archived,
        agents,
        names,
        asks: chat.as_ref().map(|chat| chat.pending_all()).unwrap_or_default(),
        clis,
        runs: runs(ctx),
        projects: projects.map(|project| (text(&project["id"]), text(&project["name"]))).collect(),
        is_quiet: false,
        terminals: taskbar.map(|taskbar| taskbar.counts()).unwrap_or_default(),
        cells: cells.into_iter().map(|(id, waits)| BusyCell { id, waits }).collect(),
        watched: chat.as_ref().map(|chat| chat.watched()).unwrap_or_default(),
        limits: chat.map(|chat| chat.limits()).unwrap_or_default(),
        accounts,
        outlook: Outlook::default(),
        is_in_front,
        behaviour,
        language,
        control: None,
        chat: None,
    }
}

/// The displays the island can be on, from the left to the right (`DeskDisplay`). None where there is no island.
pub fn displays() -> Value {
    #[cfg(windows)]
    let mut all = super::native_win::monitors();
    #[cfg(not(windows))]
    let mut all: Vec<unimux_platform::screen::Monitor> = Vec::new();
    all.sort_by(|a, b| a.bounds.x.total_cmp(&b.bounds.x).then(a.bounds.y.total_cmp(&b.bounds.y)));
    let display = |one: &unimux_platform::screen::Monitor| json!({ "name": one.name, "width": one.bounds.width, "height": one.bounds.height, "isMain": one.primary });
    all.iter().map(display).collect()
}

/// See [`Facts::outlook`]. It starts no service: without one there is nothing to say.
#[cfg_attr(not(windows), allow(dead_code))]
fn outlook(ctx: &AppContext, now: i64) -> Outlook {
    let state = ctx.state.get();
    let usage = crate::commands::accounts::usage::existing().map(|hub| hub.usage.state());
    let limits = usage.iter().flat_map(|usage| {
        unimux_accounts::usage::types::Provider::ALL.into_iter().filter_map(|provider| {
            let name = crate::providers::descriptor_of(&state, provider.as_str())?.display_name;
            Some((name, crate::routines::deps::windows_of(usage, provider.as_str())?.windows))
        })
    });
    let routines = ctx.routines.get().filter(|_| state["settings"]["routinesEnabled"] == true);
    let due = |routine: unimux_routines::Routine| Some((unimux_routines::next_due(&routine, now)?, routine.name));
    let next = routines.and_then(|service| service.engine.list().into_iter().filter_map(due).min());
    Outlook { limits: limits.collect(), planned: next.map(|(at, name)| (name, at)) }
}

/// See [`Facts::leads`]. Without the chat of a group nobody asks for the groups.
fn leads(ctx: &AppContext, threads: &[ChatThread]) -> HashMap<String, String> {
    let ids: HashSet<&String> = threads.iter().filter_map(|thread| thread.channel_id.as_ref()).collect();
    let lead = |id: &String| Some((id.clone(), crate::commands::chat::channel_store(ctx).get(id)?.lead_agent_ref));
    ids.into_iter().filter_map(lead).collect()
}

/// `isQuiet` of the agents and groups in the settings.
fn quiet_agents(state: &Value) -> HashSet<String> {
    let all = state["settings"]["agentMode"]["agents"].as_object().into_iter().flatten();
    all.filter(|(_, prefs)| prefs["isQuiet"] == true).map(|(agent, _)| agent.clone()).collect()
}

/// See [`Facts::archived`]. Only the chats that may be a copy ask for theirs: the archive has no end.
fn archived_makers(threads: &[ChatThread], find: impl Fn(&ThreadId) -> Option<ChatThread>) -> HashMap<String, String> {
    let open: HashSet<&str> = threads.iter().map(|thread| thread.id.0.as_str()).collect();
    let spawned = threads.iter().filter(|thread| !thread.user_wrote).filter_map(|thread| thread.spawn.as_ref());
    let makers: HashSet<&str> =
        spawned.filter_map(|spawn| spawn.by_thread_id.as_deref()).filter(|id| !open.contains(id)).collect();
    let found = makers.into_iter().filter_map(|id| find(&ThreadId(id.into())));
    found.filter(|maker| maker.archived).map(|maker| (maker.id.0, maker.agent_ref)).collect()
}

/// The colour of an agent, `#rrggbb`; `None` while nobody has read the agents.
pub(crate) fn shade_of(ctx: &AppContext, agent_ref: &str) -> Option<String> {
    let entry = ctx.catalog.get()?.list_every_agent().into_iter().find(|entry| entry.agent_ref == agent_ref)?;
    Some(agent_from(ctx, &ctx.state.get(), "en", entry).shade)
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

/// There are chats, and nobody has asked for the agents yet: the window does so only in Agent mode, and without them the dock
/// would have no face for a chat after a start in CLI mode. The list tells when it is there (`agents_changed`).
#[cfg_attr(not(windows), allow(dead_code))]
fn lacks_agents(ctx: &AppContext, facts: &Facts) -> bool {
    ctx.catalog.get().is_none() && !facts.threads.is_empty()
}

fn agent_from(ctx: &AppContext, state: &Value, language: &str, entry: unimux_catalog::AgentEntry) -> Agent {
    let name = crate::catalog_wiring::name_of_agent(ctx, &entry.agent_ref);
    let is_built_in = entry.scope == AgentScope::Builtin;
    let project = |id: &str| {
        let all = state["projects"].as_array()?;
        all.iter().find(|project| project["id"] == id)?["name"].as_str().map(str::to_string)
    };
    let text = |key| unimux_core::i18n::translate(language, key, &[]);
    let file = agent_name(&entry.agent_ref);
    let place = match entry.scope {
        AgentScope::Builtin => None,
        AgentScope::Unimux => Some("unimux".into()),
        AgentScope::User => Some(text("Dla mnie")),
        AgentScope::Project => Some(entry.project_id.as_deref().and_then(project).unwrap_or_else(|| text("Projekt"))),
    };
    let place = place.map(|place: String| if file == name { place } else { format!("{file}, {place}") });
    let fields = entry.def.unimux.unwrap_or_default();
    let provider = fields.provider.unwrap_or_else(|| "claude".into());
    let (face, shade) = if is_built_in {
        let (face, shade) = faces::built_in(&provider);
        (face, shade.to_string())
    } else {
        faces::of_file(&faces::Written {
            name: file,
            description: &entry.def.description,
            icon: fields.icon.as_deref(),
            color: fields.color.as_deref(),
            claude_color: entry.def.color.as_deref(),
        })
    };
    Agent {
        name,
        provider,
        icon: fields.icon,
        color: fields.color,
        home: fields.project,
        face: face.into(),
        shade,
        is_built_in,
        place,
        agent_ref: entry.agent_ref,
    }
}

/// How much of the app is read again: a chat that writes changes many times a second, the files of the agents hardly ever.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(windows), allow(dead_code))]
enum Look {
    Nothing,
    Chats,
    Everything,
}

/// What the models are asked with. The app is read again only as far as `looks` says; the time, the choices and the window in
/// front change without it, so they are those of now in every round.
#[cfg_attr(not(windows), allow(dead_code))]
fn refresh<'a>(
    facts: &'a mut Option<Facts>,
    ctx: &AppContext,
    looks: Look,
    behaviour: &Behaviour,
    is_in_front: bool,
) -> &'a mut Facts {
    let outlook = facts.as_mut().map(|facts| std::mem::take(&mut facts.outlook)).unwrap_or_default();
    let agents = match looks {
        Look::Chats => facts.take().map(|facts| facts.agents),
        Look::Everything => {
            *facts = None;
            None
        }
        Look::Nothing => None,
    };
    let facts = facts.get_or_insert_with(|| collect(ctx, behaviour.clone(), is_in_front, agents));
    facts.now = unimux_core::time::now_ms();
    facts.outlook = outlook;
    facts.behaviour = behaviour.clone();
    facts.is_in_front = is_in_front;
    facts.is_quiet = crate::commands::os::is_quiet(&ctx.state.get(), facts.now);
    facts.chat = ctx.desk.chat.now();
    if let Some(chat) = crate::chat_wiring::chat_if_running(ctx) {
        facts.watched = chat.watched();
    }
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
    if !may_run(ctx) {
        return;
    }
    desk.is_control_only.store(!is_available(ctx), Ordering::Release);
    desk.note(Note::ChatState);
    if desk.runs.swap(true, Ordering::AcqRel) {
        return;
    }
    let noted = desk.clone();
    ctx.events.on_event(move |event| match event {
        "chat:threads" | "chat:limits" | "workflows:run" => noted.note(Note::Changed),
        "state:changed" | "catalog:changed" | "cli:changed" | "providers:signin" | "usage:state" => {
            if matches!(event, "state:changed" | "catalog:changed") {
                noted.note(Note::Agents);
            }
            noted.note(Note::Changed);
            noted.note(Note::ChatState);
        }
        _ => {}
    });
    if ctx.background.was_seen() {
        desk.main_shown();
    }
    if ctx.timer.has("renderer-boot") {
        desk.main_booted();
    }
    let noted = desk.clone();
    ctx.cells.on_runtime("desk", move |report| {
        noted.cells.report(report, unimux_core::time::now_ms());
        noted.note(Note::Changed);
    });
    let noted = desk.clone();
    ctx.hooks.observe(move |signal| {
        if noted.cells.hears(signal) {
            noted.note(Note::Changed);
        }
    });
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

/// Whether the user took the place away that a chat lay in.
#[cfg_attr(not(windows), allow(dead_code))]
fn is_users_doing(host: Option<Kind>, chosen: &Behaviour, now: i64) -> bool {
    host == Some(Kind::Dock) && (!chosen.dock.on || chosen.dock.hidden_until > now)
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
mod run {
    use std::sync::Weak;

    use super::super::cuts::Cuts;
    use super::super::dock_model::Dock;
    use super::super::island_model::Island;
    use super::super::lay::{Lay, Wish};
    use super::super::life::{LOOK_MS, Life, Order, Sky, Views};
    use super::super::native_win;
    use super::super::popups::{Popups, Scene};
    use super::super::presence::Why;
    use super::super::quick_key;
    use super::super::small_chat::{self, Ask};
    use super::super::view::{DockWord, IslandWord, dock_word, island_word};
    use super::super::window::{self, Host, Tale};
    use super::*;
    use tauri::{AppHandle, Manager};
    use unimux_core::crash_log::ReportLimiter;

    /// Where the windows of an off-screen run are (`MC_DESK`): right of every screen, and not where the main window of such
    /// a run lies.
    pub const PARKED: f64 = 20_000.0;

    /// Between two looks at what lies above the pill of the control.
    const ABOVE: Duration = Duration::from_millis(250);
    /// The word that the computer woke up comes from every window, and counts once.
    const AWAKE: Duration = Duration::from_secs(5);
    /// The most lines an hour about windows that came and went.
    const LINES: u32 = 60;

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

    /// The window that comes or goes with `order`, and whether it is on the screen then.
    fn after(order: &Order) -> Option<(Kind, bool)> {
        match order {
            Order::Show(kind, _) => Some((*kind, true)),
            Order::Leave(kind) | Order::Hide(kind) | Order::Destroy(kind) => Some((*kind, false)),
            _ => None,
        }
    }

    /// The windows that are gone after what one told: nobody orders their end then.
    pub(super) fn gone_after(kind: Kind, tale: &Tale) -> Vec<Kind> {
        match tale {
            Tale::BrowserGone => Kind::ALL.to_vec(),
            Tale::Died(_) => vec![kind],
            _ => vec![],
        }
    }

    struct Runner {
        app: AppHandle,
        ctx: Weak<AppContext>,
        life: Life,
        dock: Dock,
        began: Instant,
        facts: Option<Facts>,
        /// When the app was looked at last, and whether something changed since.
        looked: Option<Instant>,
        is_stale: bool,
        are_agents_stale: bool,
        sky: Option<(Instant, Sky)>,
        chat_state: Value,
        is_chat_state_due: bool,
        island: Island,
        popups: Popups,
        cuts: Cuts,
        lay: Lay,
        hears_requests: bool,
        /// When somebody looked last whether the pill of the control is on top.
        looked_above: Option<Instant>,
        /// When the computer woke up last.
        woke: Option<Instant>,
        /// The lines about what came and went, never so many that they push the errors out of the log.
        lines: ReportLimiter,
    }

    impl Runner {
        fn new(app: AppHandle, ctx: Weak<AppContext>) -> Self {
            Self {
                app,
                ctx,
                life: Life::default(),
                dock: Dock::default(),
                began: Instant::now(),
                facts: None,
                looked: None,
                is_stale: false,
                are_agents_stale: true,
                sky: None,
                chat_state: Value::Null,
                // The key for a quick question is taken with the first look at the settings.
                is_chat_state_due: true,
                island: Island::default(),
                popups: Popups::default(),
                cuts: Cuts::default(),
                lay: Lay::default(),
                hears_requests: false,
                looked_above: None,
                woke: None,
                lines: ReportLimiter::new(LINES, 3_600_000),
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
                let cut = self.cuts.due().map(|at| self.began + Duration::from_millis(at.max(0) as u64));
                let notes = desk.wait(due.into_iter().chain(look).chain(cut).min());
                let Some(ctx) = self.ctx.upgrade() else { return };
                for (kind, region) in self.cuts.take(self.now()) {
                    self.on_ui(move || window::cut(kind, &region));
                }
                let mut is_urgent = false;
                for note in notes {
                    match note {
                        Note::Changed => self.is_stale = true,
                        Note::Agents => self.are_agents_stale = true,
                        Note::ChatState => self.is_chat_state_due = true,
                        Note::Stop => {
                            for order in self.life.all_gone(Why::Off) {
                                self.order(&ctx, order);
                            }
                            if let Some(control) = crate::control::of(&ctx) {
                                control.pill_is(false);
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
                Note::AskDock => {
                    self.life.try_again(Kind::Dock);
                    self.dock.ask();
                }
                Note::Told(kind, tale) => self.told(ctx, kind, tale),
                #[cfg(all(windows, feature = "test-bridge"))]
                Note::Held => self.sky = None,
                // The round after it asks who uses what.
                Note::Control | Note::Chat => {}
                Note::Changed | Note::Agents | Note::ChatState | Note::Stop => {}
            }
        }

        fn told(&mut self, ctx: &Arc<AppContext>, kind: Kind, tale: Tale) {
            let gone = gone_after(kind, &tale);
            for kind in &gone {
                ctx.desk.window_is(*kind, false);
            }
            // The page of the chat went with the browser. When only the window around it died, it waits for the next one.
            if matches!(tale, Tale::BrowserGone) {
                small_chat::lost(ctx);
            }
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
                Tale::Dragged { x, y, grab } => {
                    if let (Some(sky), Some(height)) = (self.sky_now(ctx), self.life.dock_height()) {
                        let choice = ctx.desk.store.behaviour().dock;
                        self.dock.dragged(&sky.monitors, (f64::from(x), f64::from(y)), grab, height, &choice);
                    }
                }
                Tale::Dropped => {
                    let deed = self.dock.dropped();
                    self.run_deed(ctx, kind, deed);
                }
                Tale::Picked(row) => {
                    let mut facts = self.facts.take().unwrap_or_default();
                    facts.now = unimux_core::time::now_ms();
                    let deed = self.dock.picked(&facts, row);
                    self.facts = Some(facts);
                    self.run_deed(ctx, kind, deed);
                    // The menu had the keyboard. Who left it for another program left the chat too.
                    small_chat::look_again(ctx);
                }
                Tale::Screens => self.sky = None,
                Tale::OnTop(is, stands) => self.life.seen_on_top((kind, stands), is, self.now()),
                // Every window hears of it by itself.
                Tale::Woke if self.woke.is_some_and(|at| at.elapsed() < AWAKE) => {}
                Tale::Woke => {
                    self.woke = Some(Instant::now());
                    for order in self.life.all_gone(Why::Woke) {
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
                    Some(DockWord::Tip { at }) => {
                        self.life.tip_is(at);
                        None
                    }
                    word => word.and_then(|word| self.dock.act(facts, word)),
                },
                Kind::Island(n) => match island_word(word) {
                    Some(IslandWord::Ready) => {
                        self.life.ready(kind, now);
                        None
                    }
                    Some(IslandWord::Size { v, width, height }) => {
                        self.life.sized(kind, v, (width, height));
                        None
                    }
                    Some(IslandWord::Drawn { v }) => {
                        // One for an older view says nothing about the buttons of this one.
                        if self.life.drawn(kind, v) {
                            self.island.drawn(facts.now);
                        }
                        None
                    }
                    word => {
                        if matches!(word, Some(IslandWord::Hover { on: true, .. })) && !self.island.is_touched() {
                            facts.outlook = outlook(ctx, facts.now);
                        }
                        word.and_then(|word| self.island.act(facts, n, word))
                    }
                },
            };
            self.run_deed(ctx, kind, deed);
        }

        fn run_deed(&mut self, ctx: &Arc<AppContext>, kind: Kind, deed: Option<Deed>) {
            match deed {
                // They ask the windows of the app, so not on this thread, which their events wait for.
                Some(Deed::Open(target)) => {
                    let ask = match kind {
                        Kind::Dock => Ask::Dock,
                        Kind::Island(n) => Ask::Island(n),
                    };
                    let ctx = ctx.clone();
                    tauri::async_runtime::spawn_blocking(move || small_chat::ask(&ctx, &target, &ask));
                }
                Some(Deed::Seat { key, is_open, target }) => {
                    let ctx = ctx.clone();
                    let ask = Ask::Seat { key, is_open };
                    tauri::async_runtime::spawn_blocking(move || small_chat::ask(&ctx, &target, &ask));
                }
                Some(Deed::Main(target)) => {
                    let ctx = ctx.clone();
                    tauri::async_runtime::spawn_blocking(move || ctx.os.get().map(|os| os.open(&target)));
                }
                Some(Deed::Answer { about, press }) => {
                    let ctx = ctx.clone();
                    tauri::async_runtime::spawn(async move {
                        let is_sent = answer(&ctx, *press).await;
                        ctx.desk.note(Note::Answered(about, is_sent));
                    });
                }
                Some(Deed::Behave(patch)) => {
                    if let Err(why) = ctx.desk.store.set(&patch) {
                        ctx.crash.warn(&why);
                    }
                }
                Some(Deed::Menu(rows)) => {
                    #[cfg(feature = "test-bridge")]
                    if let Some(row) = ctx.desk.test.menu(&rows) {
                        return ctx.desk.note(Note::Told(kind, Tale::Picked(row)));
                    }
                    self.on_ui(move || window::open_menu(kind, rows));
                }
                Some(Deed::StopControl) => {
                    if let Some(control) = crate::control::of(ctx) {
                        control.stop();
                    }
                }
                Some(Deed::StopTurn(thread)) => {
                    let ctx = ctx.clone();
                    tauri::async_runtime::spawn(async move {
                        if let Some(chat) = crate::chat_wiring::chat_if_running(&ctx) {
                            let _ = chat.stop_turn(&thread).await;
                        }
                        ctx.desk.note(Note::Changed);
                    });
                }
                Some(Deed::Drag) => self.on_ui(move || window::drag(kind)),
                None => {}
            }
        }

        /// The desktop as it was seen last, or as it is now.
        fn sky_now(&mut self, ctx: &AppContext) -> Option<Sky> {
            match &self.sky {
                Some((_, sky)) => Some(sky.clone()),
                None => Some(self.sky(ctx)),
            }
        }

        /// The desktop as it is now, looked at again when something said so or after 2 s.
        fn sky(&mut self, ctx: &AppContext) -> Sky {
            // Whether a reason holds only the windows of now can tell.
            let old =
                if self.life.is_deciding(self.now()) { Duration::ZERO } else { Duration::from_millis(LOOK_MS as u64 - 100) };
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
            if self.life.is_shown() {
                self.on_ui(window::come_up);
            }
            self.sky = Some((Instant::now(), sky.clone()));
            sky
        }

        /// `looks`: the app too, not only the desktop.
        fn round(&mut self, ctx: &Arc<AppContext>, looks: bool) -> Option<i64> {
            let mut behaviour = ctx.desk.store.behaviour();
            let is_control_only = ctx.desk.is_control_only.load(Ordering::Acquire);
            if is_control_only {
                (behaviour.dock.on, behaviour.island.on) = (false, false);
            }
            // Switched off a moment ago, it still says where to find it.
            behaviour.island.on |= self.island.says_goodbye(unimux_core::time::now_ms());
            if !self.hears_requests {
                self.hears_requests = follow_requests(ctx);
            }
            behaviour.dock = self.dock.choice(&behaviour.dock);
            if looks {
                self.looked = Some(Instant::now());
            }
            if looks && std::mem::take(&mut self.is_chat_state_due) {
                quick_key::follow(ctx);
                send_chat_state(ctx, &mut self.chat_state);
            }
            let sky = self.sky(ctx);
            let reads = match looks && std::mem::take(&mut self.is_stale) && !is_control_only {
                true if std::mem::take(&mut self.are_agents_stale) => Look::Everything,
                true => Look::Chats,
                false => Look::Nothing,
            };
            let is_in_front = native_win::is_in_front();
            #[cfg(feature = "test-bridge")]
            let is_in_front = ctx.desk.test.is_in_front().unwrap_or(is_in_front);
            let control = crate::control::of(ctx).and_then(|control| control.pill(unimux_core::time::now_ms()));
            self.life.needs_main = control.is_some();
            self.life.follow(self.now(), &sky, behaviour.island.screens.as_deref());
            // The display of its island is gone: the chat goes on in the one of the main display, with what was typed in it.
            if let Some(main) = ctx.desk.chat.now().and_then(|chat| self.life.refuge(chat.host, &sky)) {
                ctx.desk.chat.moves(main);
            }
            let facts = refresh(&mut self.facts, ctx, reads, &behaviour, is_in_front);
            facts.control = control;
            if facts.control.is_some() {
                facts.language = crate::lifecycle::language(ctx);
            }
            if lacks_agents(ctx, facts) && !is_control_only {
                crate::catalog_wiring::ensure_catalog(ctx);
            }
            if reads != Look::Nothing {
                self.island.follow(facts);
            }
            // The dock says where it went a little longer than it is there.
            behaviour.dock.on |= self.dock.says_goodbye(facts.now) && !is_control_only;
            let is_controlled = facts.control.is_some();
            // Whoever uses the computer is seen, whether the user wants an island or not. The models know only the choice.
            behaviour.island.on |= is_controlled;
            // Whoever writes there closes it themselves, and it goes as it came.
            behaviour.island.on |=
                facts.chat.as_ref().is_some_and(|chat| chat.host.is_island()) || self.island.goes_back(facts.now);
            self.life.is_pulled = self.dock.is_pulled();
            let now = self.began.elapsed().as_millis() as i64;
            let since_input = native_win::since_input();
            #[cfg(all(windows, feature = "test-bridge"))]
            let since_input = ctx.desk.test.since_input().unwrap_or(since_input);
            let (dock, model) = (&mut self.dock, &mut self.island);
            // Whether the window the chat is open in still has a place for it.
            let host = facts.chat.as_ref().map(|chat| chat.host);
            let mut has_place = true;
            let (orders, mut next) = self.life.round(now, now - since_input, &behaviour, &sky, |place, displays| {
                #[cfg(all(windows, feature = "test-bridge"))]
                if let Some(held) = ctx.desk.test.held() {
                    return held;
                }
                let view = dock.view(facts, place);
                let shows = model.views(facts, displays);
                has_place = match host {
                    Some(Kind::Dock) => view.as_ref().is_some_and(|view| view.open.is_some()),
                    Some(Kind::Island(n)) => shows.islands[usize::from(n)].as_ref().is_some_and(|view| view.chat),
                    None => true,
                };
                Views {
                    dock: view,
                    keeps_dock: dock.is_looked_for(),
                    islands: shows.islands,
                    is_news: shows.is_news,
                    waits: Island::waits(facts),
                    are_faces_still: facts.are_faces_still,
                }
            });
            if !has_place {
                small_chat::close(ctx, is_users_doing(host, &ctx.desk.store.behaviour(), facts.now));
            }
            let epoch = facts.now;
            let pills = self.life.pills();
            self.island.on_screen(pills, epoch);
            if !self.life.is_island_shown(self.island.is_on()) {
                self.island.left();
            }
            let scene = Scene {
                may_show: Island::waits(facts) && !facts.is_quiet && self.life.may_tell(),
                is_shown: pills.contains(&true),
                is_alone: sky.is_alone(since_input),
                has_reader: native_win::has_reader(),
                is_in_front: facts.is_in_front,
            };
            self.popups.round(epoch, scene, &mut self.island);
            if let Some(due) = self.dock.due() {
                let at = now + (due - epoch).max(0);
                next = Some(next.map_or(at, |next| next.min(at)));
            }
            for deed in self.dock.take_deeds() {
                self.run_deed(ctx, Kind::Dock, Some(deed));
            }
            for order in orders {
                self.order(ctx, order);
            }
            for change in self.life.take_changes() {
                #[cfg(feature = "test-bridge")]
                ctx.desk.test.changed(&change);
                if self.lines.allow(now) {
                    ctx.crash.info(&change.line());
                }
            }
            ctx.desk.displays_are(self.life.places(&sky));
            ctx.desk.islands_are(self.life.islands_shown(&sky));
            ctx.desk.is_dock_waiting.store(self.life.is_dock_waiting(), Ordering::Release);
            self.lay(ctx, now);
            next = next.into_iter().chain(self.lay.due()).min();
            next = next.into_iter().chain(self.look_above(now)).min();
            let is_control_up = self.life.is_control_up(now);
            #[cfg(feature = "test-bridge")]
            ctx.desk.test.is_control_up.store(is_control_up, Ordering::Release);
            if let Some(control) = crate::control::of(ctx) {
                control.pill_is(is_control_up);
            }
            let own = self.island.due(epoch).into_iter().chain(self.popups.due(epoch));
            next.into_iter().chain(own.map(|at| now + at - epoch)).min()
        }

        /// While the computer is used, somebody looks whether anything lies above the pill that says so.
        fn look_above(&mut self, now: i64) -> Option<i64> {
            let controls = self.life.controls();
            if controls.is_empty() {
                self.looked_above = None;
                return None;
            }
            let ago = self.looked_above.map_or(ABOVE, |at| at.elapsed());
            if ago < ABOVE {
                return Some(now + (ABOVE - ago).as_millis() as i64 + 1);
            }
            self.looked_above = Some(Instant::now());
            for (kind, stands) in controls {
                self.on_ui(move || window::look_above(kind, stands));
            }
            Some(now + ABOVE.as_millis() as i64 + 1)
        }

        /// Shows, moves or hides the window of the chat after those of the dock and the island: it lies in front of them.
        fn lay(&mut self, ctx: &Arc<AppContext>, now: i64) {
            let chat = ctx.desk.chat.now();
            let wish = Wish {
                is_alone: chat.as_ref().is_some_and(|chat| self.life.is_chat_alone(chat.host)),
                is_open: chat.is_some(),
                asked: chat.as_ref().map_or(0, |chat| chat.asked),
                is_built: self.app.get_webview_window(DESK_CHAT).is_some(),
                place: self.life.chat_place().filter(|(kind, _)| chat.as_ref().is_some_and(|chat| chat.host == *kind)),
            };
            if let Some(step) = self.lay.round(now, wish) {
                let ctx = ctx.clone();
                self.on_ui(move || small_chat::run_step(&ctx, step));
            }
        }

        fn on_ui(&self, f: impl FnOnce() + Send + 'static) {
            let _ = self.app.run_on_main_thread(f);
        }

        fn order(&mut self, ctx: &Arc<AppContext>, order: Order) {
            #[cfg(all(windows, feature = "test-bridge"))]
            ctx.desk.test.ordered(&order);
            if let Some((kind, is_shown)) = after(&order) {
                ctx.desk.window_is(kind, is_shown);
            }
            match order {
                Order::Build(kind, place) => match self.app.get_webview_window(crate::windows::MAIN) {
                    Some(main) => {
                        let _ = main.with_webview(move |webview| window::build(kind, &place, &webview.environment()));
                    }
                    None => ctx.desk.note(Note::Told(kind, Tale::Died("no main window".into()))),
                },
                Order::Show(kind, sight) => {
                    let region = self.cuts.show(kind, &sight, self.now());
                    self.on_ui(move || window::show(kind, &sight, &region));
                }
                Order::Leave(kind) => self.on_ui(move || window::leave(kind)),
                Order::Hide(kind) => {
                    self.cuts.gone(kind);
                    self.on_ui(move || window::hide(kind));
                }
                Order::Destroy(kind) => {
                    self.cuts.gone(kind);
                    self.on_ui(move || window::destroy(kind));
                }
                Order::Watch(on) => self.on_ui(move || native_win::watch(on)),
            }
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

    #[test]
    fn only_the_makers_of_open_chats_are_looked_up_in_the_archive() {
        let thread = |id: &str, more: Value| -> ChatThread {
            let mut thread = json!({
                "id": id, "agentRef": "builtin:claude", "projectId": "p", "cwd": "C:/p", "title": id, "titleSource": "auto",
                "provider": "claude", "model": null, "permission": "ask", "status": "idle", "createdAt": 1, "updatedAt": 1,
            });
            thread.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            serde_json::from_value(thread).unwrap()
        };
        let by = |id: &str, by: &str, wrote: bool| {
            thread(id, json!({ "userWrote": wrote, "spawn": { "byThreadId": by, "depth": 1, "at": 1 } }))
        };
        let open = [
            thread("a", json!({})),
            by("b", "a", false),
            by("c", "old", false),
            by("d", "old", false),
            by("e", "talked", true),
            by("f", "gone", false),
        ];
        let asked = std::cell::RefCell::new(Vec::new());
        let found = archived_makers(&open, |id| {
            asked.borrow_mut().push(id.0.clone());
            (id.0 == "old").then(|| thread("old", json!({ "archived": true })))
        });
        asked.borrow_mut().sort();
        assert_eq!(*asked.borrow(), ["gone", "old"]);
        assert_eq!(found, HashMap::from([("old".to_string(), "builtin:claude".to_string())]));
    }

    /// The pill of the control is there without the dock and the island, and only with its switch.
    #[test]
    fn the_control_has_its_pill_without_the_module_of_the_desktop() {
        let run = |offscreen, desk, features: &str| {
            let overrides = DevOverrides { offscreen, desk, features: Some(features.into()), ..DevOverrides::default() };
            may_run(&context(overrides).1)
        };
        assert_eq!(run(false, false, "desk=off,computerControl=on"), cfg!(windows));
        assert_eq!(run(false, false, "desk=on,computerControl=off"), cfg!(windows));
        assert!(!run(false, false, "desk=off,computerControl=off"));
        assert!(!run(true, false, "desk=on,computerControl=on"));
        // Notifications go their way as before: nobody shows them on the desktop.
        let (_dir, ctx) = context(DevOverrides::default());
        ctx.desk.runs.store(true, Ordering::Release);
        ctx.desk.is_control_only.store(true, Ordering::Release);
        let sources = vec![super::super::island_model::Source::Cell("c".into())];
        let class = super::super::island_model::Class::Asks;
        assert!(ctx.desk.offer(Offer { class, sources, show: Box::new(|_| ()) }).is_err());
    }

    /// The services of a run are made when somebody uses them, and a look from the desktop is no use.
    #[test]
    fn a_look_at_the_app_starts_nothing() {
        let (_dir, ctx) = context(DevOverrides::default());
        let facts = collect(&ctx, Behaviour::default(), false, None);
        assert!(ctx.chat.get().is_none() && ctx.catalog.get().is_none());
        assert_eq!((facts.language.as_str(), facts.threads.len(), facts.agents.len()), ("pl", 0, 0));
    }

    #[test]
    fn chats_ask_for_the_agents_they_are_with() {
        let (_dir, ctx) = context(DevOverrides::default());
        let mut facts = collect(&ctx, Behaviour::default(), false, None);
        assert!(!lacks_agents(&ctx, &facts), "somebody without a chat never needs them");
        let thread = json!({
            "id": "t", "agentRef": "builtin:claude", "projectId": "p", "cwd": "C:/p", "title": "t", "titleSource": "auto",
            "provider": "claude", "model": null, "permission": "ask", "status": "idle", "createdAt": 1, "updatedAt": 1,
            "unread": 0, "needsYou": false,
        });
        facts.threads = vec![serde_json::from_value(thread).unwrap()];
        assert!(lacks_agents(&ctx, &facts));
        crate::catalog_wiring::ensure_catalog(&ctx);
        assert!(!lacks_agents(&ctx, &facts));
    }

    /// Another window came to the front and nothing happened in the app.
    #[test]
    fn the_window_in_front_is_that_of_now_without_a_look_at_the_app() {
        let (_dir, ctx) = context(DevOverrides::default());
        let (mut facts, behaviour) = (None, Behaviour::default());
        assert!(refresh(&mut facts, &ctx, Look::Everything, &behaviour, true).is_in_front);
        facts.as_mut().unwrap().language = "as read before".into();
        for is_in_front in [false, true] {
            let asked = refresh(&mut facts, &ctx, Look::Nothing, &behaviour, is_in_front);
            assert_eq!((asked.is_in_front, asked.language.as_str()), (is_in_front, "as read before"));
        }
        assert_eq!(refresh(&mut facts, &ctx, Look::Everything, &behaviour, false).language, "pl");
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
        let facts = collect(&ctx, Behaviour::default(), false, None);
        let known: Vec<&str> = facts.agents.iter().map(|agent| agent.agent_ref.as_str()).collect();
        let known_len = known.len();
        assert!(known.contains(&"project:p1:bada") && known.contains(&"project:p2:bada"), "{known:?}");
        assert_eq!(known, small);

        // A chat that writes changes many times a second: the files of the agents are read again only when they changed.
        let (mut facts, behaviour) = (Some(facts), Behaviour::default());
        facts.as_mut().unwrap().agents.truncate(1);
        assert_eq!(refresh(&mut facts, &ctx, Look::Chats, &behaviour, false).agents.len(), 1);
        assert_eq!(refresh(&mut facts, &ctx, Look::Everything, &behaviour, false).agents.len(), known_len);
    }

    /// The one deed of the row in the menu bar: it never switches off a dock that nobody sees.
    #[tokio::test(flavor = "multi_thread")]
    async fn the_row_of_the_dock_hides_only_one_that_is_there() {
        let saved = |threads: Value| {
            let state = json!({ "projects": [], "settings": { "language": "pl" } });
            let (dir, ctx, _router) = crate::cells::test_ctx_with(DevOverrides::default(), state);
            if !threads.is_null() {
                std::fs::create_dir_all(dir.path().join("chat")).unwrap();
                std::fs::write(dir.path().join("chat/threads.json"), json!({ "version": 1, "threads": threads }).to_string())
                    .unwrap();
            }
            (dir, ctx)
        };
        // Nobody to show: nothing is written, however often it is clicked, and nothing is started for it.
        let (dir, ctx) = saved(Value::Null);
        for _ in 0..2 {
            assert_eq!(toggle_dock(&ctx), Ok("noChats"));
        }
        assert_eq!(ctx.desk.store.chosen(), json!({}));
        assert!(ctx.chat.get().is_none() && !dir.path().join("chat").exists());
        // Chats of the last run that nobody has read yet: they are read, and the dock is asked for.
        let thread = json!({
            "id": "t", "agentRef": "builtin:claude", "projectId": "p", "cwd": "C:/p", "title": "t", "titleSource": "auto",
            "provider": "claude", "model": null, "permission": "ask", "status": "idle", "createdAt": 1, "updatedAt": 1,
            "unread": 0, "needsYou": false,
        });
        let (_dir, ctx) = saved(json!([thread]));
        ctx.desk.runs.store(true, Ordering::Release);
        assert_eq!(toggle_dock(&ctx), Ok("shown"));
        assert_eq!(ctx.desk.store.chosen(), json!({}), "the line of its first time comes with it");
        assert!(ctx.desk.notes.lock().iter().any(|note| matches!(note, Note::AskDock)));
        ctx.desk.window_is(Kind::Dock, true);
        assert_eq!(toggle_dock(&ctx), Ok("hidden"));
        assert!(!ctx.desk.store.behaviour().dock.on);
        // Its last words may still stand there.
        assert_eq!(toggle_dock(&ctx), Ok("shown"));
        assert!(ctx.desk.store.behaviour().dock.on);
    }

    #[test]
    fn only_a_deleted_agent_loses_its_pin() {
        let (_dir, ctx) = context(DevOverrides::default());
        ctx.desk.agent_deleted("unimux:a");
        assert_eq!(ctx.desk.store.chosen(), json!({}), "nobody pinned anything yet");
        ctx.desk.store.set(&json!({ "dock": { "pins": ["unimux:a", "unimux:b"] } })).unwrap();
        ctx.desk.agent_deleted("unimux:a");
        assert_eq!(ctx.desk.store.behaviour().dock.pins, Some(vec!["unimux:b".into()]));
    }

    /// Closing the window asks because of the dock only while it is there: also one that died is not.
    #[cfg(windows)]
    #[test]
    fn a_dock_that_died_is_not_on_the_screen() {
        use super::super::window::Tale;
        let (_dir, ctx) = context(DevOverrides::default());
        let dock_after = |kind: Kind, tale: Tale| {
            ctx.desk.window_is(Kind::Dock, true);
            for gone in run::gone_after(kind, &tale) {
                ctx.desk.window_is(gone, false);
            }
            crate::background::alive(&ctx).dock
        };
        assert!(!dock_after(Kind::Dock, Tale::Died("crashed".into())));
        assert!(!dock_after(Kind::Dock, Tale::BrowserGone));
        assert!(dock_after(Kind::Island(0), Tale::Died("crashed".into())), "the island is another window");
        assert!(dock_after(Kind::Dock, Tale::Screens));
    }

    #[test]
    fn a_quiet_agent_is_known_by_its_settings() {
        let agents = json!({ "a": { "isQuiet": true }, "b": { "isQuiet": false }, "c": {} });
        let state = json!({ "settings": { "agentMode": { "agents": agents } } });
        assert_eq!(quiet_agents(&state), HashSet::from(["a".to_string()]));
        assert!(quiet_agents(&json!({})).is_empty());
    }

    /// Where the pointer is comes first, then the main display, whose island is the first of those that are there.
    #[test]
    fn the_nearest_island_is_that_of_the_display_with_the_pointer() {
        let (_dir, ctx) = context(DevOverrides::default());
        let display = |x: f64| Rect::new(x, 0.0, 1920.0, 1080.0);
        ctx.desk.islands_are(vec![(1, display(0.0)), (0, display(1920.0))]);
        assert_eq!(ctx.desk.islands_shown(Some((10.0, 10.0))), [1, 0]);
        assert_eq!(ctx.desk.islands_shown(Some((1920.0, 10.0))), [0, 1]);
        assert_eq!(ctx.desk.islands_shown(None), [1, 0]);
        ctx.desk.window_is(Kind::Island(1), false);
        assert_eq!(ctx.desk.islands_shown(Some((10.0, 10.0))), [0]);
    }

    /// Whoever closes the main window finds the dock again: it was away only because of that window.
    #[test]
    fn a_dock_that_waits_for_its_display_keeps_unimux_running() {
        let (_dir, ctx) = context(DevOverrides::default());
        assert!(!crate::background::alive(&ctx).dock);
        ctx.desk.is_dock_waiting.store(true, Ordering::Release);
        assert!(crate::background::alive(&ctx).dock);
    }

    /// The rest of a word that was meant for the chat must not go on in another program.
    #[test]
    fn a_chat_that_lost_its_place_gives_the_keyboard_back_only_when_the_user_hid_the_dock() {
        let (mut on, mut off) = (Behaviour::default(), Behaviour::default());
        (on.dock.on, off.dock.on) = (true, false);
        assert!(is_users_doing(Some(Kind::Dock), &off, 5));
        assert!(!is_users_doing(Some(Kind::Dock), &on, 5) && !is_users_doing(Some(Kind::Island(0)), &off, 5));
        on.dock.hidden_until = 6;
        assert!(is_users_doing(Some(Kind::Dock), &on, 5) && !is_users_doing(Some(Kind::Dock), &on, 6));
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
