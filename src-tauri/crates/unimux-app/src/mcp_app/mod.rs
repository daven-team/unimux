//! 1.2.8: the app side of the unimux tools for agents (unimux-mcp `apptools`): [`AppBridge`] implements its `AppActions`.
//!
//! - Core actions call the IPC commands the windows use, in-process ([`AppBridge::core`]: the router with the main window as
//!   the caller), so an action through MCP and the same click in the UI run the same code. Each group has its module:
//!   [`ssh`] (keys, known hosts), [`ssh_probe`] (test, installKey), [`db`] (connections), [`db_query`] (query), [`git`],
//!   [`usage`] (limits and costs), [`threads`] (the project's Agent mode threads), [`skills`], [`mcp_servers`] (list, test),
//!   [`agents`] (definitions, starting one), [`dashboard`] (cards and pages),
//!   [`routines`] (the schedule of the project), [`workflows`] (its workflows and their runs), [`waits`] (what its agents
//!   wait for), [`chat`] (pictures and files an agent shows in its chat).
//! - Window actions run in the main window ([`window`]): src/renderer/src/mcpApp.ts calls the same src/shared functions the
//!   UI calls (projects, grids, SSH hosts and identities, notes, files, opening things).
//! - A confirmation of an Agent mode thread is a card in its chat ([`in_chat`]). Those of a terminal cell, and every password
//!   question, use one main-window dialog ([`confirm`]). The outcome of every change goes to the AI panel's Activity list
//!   ([`activity`]). Window actions whose arguments need a question ask it first ([`guard`]).
//! - The agent behind a call, a terminal cell or an Agent mode thread: [`caller`]. Which of a thread's calls need no permission
//!   card in Agent mode: [`vouch`].

pub mod activity;
pub mod agents;
pub mod browser;
pub mod caller;
pub mod chat;
pub mod computer;
pub mod confirm;
pub mod dashboard;
pub mod db;
pub mod db_query;
pub mod git;
pub mod guard;
pub mod in_chat;
pub mod mcp_servers;
pub mod own_question;
pub mod pause;
pub mod routines;
pub mod skills;
pub mod spawn_ledger;
pub mod ssh;
pub mod ssh_probe;
pub mod threads;
pub mod usage;
pub mod vouch;
pub mod waits;
pub mod window;
pub mod workflows;

#[cfg(test)]
pub(crate) mod tests;
#[cfg(test)]
mod usage_threads_tests;

use std::collections::BTreeMap;
use std::sync::atomic::Ordering::SeqCst;
use std::sync::{Arc, Weak};
use std::time::Duration;

use parking_lot::Mutex;
use serde_json::{Value, json};
use tokio::time::Instant;
use unimux_chat::ThreadFilter;
use unimux_core::i18n::translate;
use unimux_ipc::{Call, Caller, Reply, Scope};
use unimux_mcp::approval::{thread_key, thread_of};
use unimux_mcp::apptools::registry::{BROWSER_GROUP, COMPUTER_GROUP, CONFIRM_ANY, CONFIRM_PROJECT_REMOVE_WORKING};
use unimux_mcp::apptools::{ActionDef, Gate, Runs, Said, asks, denial, find, target_of};
use unimux_mcp::service::{PAUSED, model};
use unimux_mcp::tools::BoxFuture;
use unimux_mcp::unasked::OwnCall;
use unimux_mcp::{AppActions, AppCall, AutomationService, ConfirmText, OpError};

use crate::commands::os::{NoticeKind, NoticeTarget, language};
use crate::context::AppContext;

/// Sends an event to the main window (`Scope::Main`; tests capture it).
pub type Emit = Arc<dyn Fn(&str, Value) + Send + Sync>;
/// Tells the user about the questions in the main window's dialogs ([`ask_user`]; tests capture it).
pub type Attention = Arc<dyn Fn(Asking<'_>) + Send + Sync>;

/// What [`Attention`] hears.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Asking<'a> {
    /// The agent `name` asks and waits. `cell` is a terminal cell, which may be muted.
    New { cell: Option<&'a str>, name: &'a str },
    /// So many questions are open now.
    Open(usize),
}

/// A call that Claude asked nothing about because unimux would, and when unimux said so.
struct Promised {
    actor: String,
    group: String,
    args: Value,
    at: Instant,
}

/// Claude runs a call right after it heard that it may. One that comes later than this is refused: nobody was asked about it.
const PROMISE_KEPT: Duration = Duration::from_secs(10 * 60);
/// The most promises of one thread that wait for their call: with more of them the card of Claude stays. As many late ones are
/// kept, to refuse their calls.
const PROMISES_MOST: usize = 50;
const TOO_LATE: &str = "Nobody was asked about this call in time, so it did not run. Call the tool again.";

/// Nobody answered a question in time.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Unanswered;

pub const NOT_IMPLEMENTED: &str = "This action is not available in this version of unimux.";
/// The caller a core action runs as: the main window (the guard admits it like the UI's own calls).
const MAIN_URL: &str = "http://tauri.localhost/";

// Polish keys of `src/shared/needsYouMessages.ts`.
const QUESTION: &str = "Pytanie agenta";
const WAITS_FOR_ANSWER: &str = "{name} czeka na Twoją odpowiedź.";

/// How the user hears of a question an agent waits on. The window never takes the keyboard from another program: while it is
/// not in front, its taskbar button flashes and a notification comes, both by the alert settings. The open questions count
/// with the others that need the user, as `source`.
pub fn ask_user(ctx: &Arc<AppContext>, source: &'static str) -> Attention {
    let c = Arc::downgrade(ctx);
    Arc::new(move |asking| {
        let Some(ctx) = c.upgrade() else { return };
        let Some(os) = ctx.os.get() else { return };
        let (cell, name) = match asking {
            Asking::Open(count) => {
                return os.taskbar.set_extra_attention(source, u32::try_from(count).unwrap_or(u32::MAX));
            }
            Asking::New { cell, name } => (cell, name),
        };
        if let Some(window) = ctx.app().and_then(|app| tauri::Manager::get_webview_window(app, crate::windows::MAIN)) {
            if ctx.overrides.offscreen {
                if !ctx.background.is_away() {
                    crate::windows::show_offscreen(&window);
                }
            } else if window.is_focused().unwrap_or(false) {
                return;
            }
        }
        let state = ctx.state.get();
        let is_muted = |cell| model::find(&state, cell).is_some_and(|(_, _, cell)| cell["muted"] == true);
        if cell.is_some_and(is_muted) {
            return;
        }
        let t = |key, params: &[(&str, &str)]| translate(&language(&state), key, params);
        os.notice_by_rules(
            NoticeKind::NeedsYou,
            NoticeTarget::Window,
            &t(QUESTION, &[]),
            &t(WAITS_FOR_ANSWER, &[("name", name)]),
        );
    })
}

/// What a group handler answers for an action of the registry it has no handler for (every_core_ssh_action_has_a_handler
/// and the TS registry test keep that from happening).
pub fn not_implemented() -> OpError {
    OpError::message(NOT_IMPLEMENTED)
}

/// The app's [`AppActions`].
pub struct AppBridge {
    me: Weak<AppBridge>,
    ctx: Weak<AppContext>,
    /// The automation service: late outcomes go to the cell's MCP inbox through it.
    automation: Option<Weak<AutomationService>>,
    /// Events to the main window.
    emit: Emit,
    pub window: window::WindowRunner,
    pub dialogs: confirm::Dialogs,
    /// The agents that agents started.
    pub spawns: spawn_ledger::SpawnLedger,
    /// The messages that agents sent to each other.
    pub messages: spawn_ledger::SpawnLedger,
    /// Held while the caps of an `agents start` are checked and the thread is made.
    pub starts: tokio::sync::Mutex<()>,
    promised: Mutex<Vec<Promised>>,
    /// The teams of cells that the user said no to.
    refused_teams: agents::RefusedTeams,
}

impl Promised {
    fn is_about(&self, actor: &str, group: &str, args: &Value) -> bool {
        self.actor == actor && self.group == group && self.args == *args
    }

    fn is_late(&self) -> bool {
        self.at.elapsed() >= PROMISE_KEPT
    }
}

impl AppBridge {
    pub fn new(
        ctx: &Arc<AppContext>,
        automation: Option<&Arc<AutomationService>>,
        emit: Emit,
        attention: Attention,
    ) -> Arc<Self> {
        let (c, team) = (Arc::downgrade(ctx), automation.map(Arc::downgrade));
        ctx.state.on_change(move |change| {
            if let Some(ctx) = c.upgrade() {
                let team = team.as_ref().and_then(Weak::upgrade);
                ctx.pauses.follow(change.previous, &change.snapshot.state, team.as_deref());
            }
        });
        Arc::new_cyclic(|me| Self {
            me: me.clone(),
            ctx: Arc::downgrade(ctx),
            automation: automation.map(Arc::downgrade),
            window: window::WindowRunner::new(emit.clone()),
            dialogs: confirm::Dialogs::new(emit.clone(), attention),
            emit,
            spawns: spawn_ledger::SpawnLedger::default(),
            messages: spawn_ledger::SpawnLedger::default(),
            starts: tokio::sync::Mutex::new(()),
            promised: Mutex::default(),
            refused_teams: Default::default(),
        })
    }

    /// The app's bridge: events to the main window, whose dialogs the user hears of.
    pub fn for_app(ctx: &Arc<AppContext>, automation: &Arc<AutomationService>) -> Arc<Self> {
        let events = ctx.events.clone();
        let emit: Emit = Arc::new(move |event, payload| events.emit(Scope::Main, event, vec![payload]));
        Self::new(ctx, Some(automation), emit, ask_user(ctx, "questions"))
    }

    /// The automation service (None in tests without one).
    pub fn automation(&self) -> Option<Arc<AutomationService>> {
        self.automation.as_ref().and_then(Weak::upgrade)
    }

    pub fn arc(&self) -> Arc<Self> {
        self.me.upgrade().expect("the bridge lives while it runs")
    }

    pub(crate) fn ctx(&self) -> Result<Arc<AppContext>, OpError> {
        self.ctx.upgrade().ok_or_else(|| OpError::message("unimux is closing."))
    }

    /// Unimux will ask about this call of the thread, so Claude does not: the call asks then, whatever changed before it came.
    /// False when unimux cannot keep one more such promise: then Claude has to ask.
    pub fn promise_question(&self, thread: &str, own: &OwnCall) -> bool {
        let promise = Promised { actor: thread_key(thread), group: own.tool.clone(), args: own.args.clone(), at: Instant::now() };
        let mut promised = self.promised.lock();
        let of_thread = |p: &Promised, is_late: bool| p.actor == promise.actor && p.is_late() == is_late;
        while promised.iter().filter(|p| of_thread(p, true)).count() > PROMISES_MOST {
            // The oldest comes first.
            let oldest = promised.iter().position(|p| of_thread(p, true));
            oldest.map(|at| promised.remove(at));
        }
        let has_room = promised.iter().filter(|p| of_thread(p, false)).count() < PROMISES_MOST;
        if has_room {
            promised.push(promise);
        }
        has_room
    }

    /// The thread has no way to call unimux any more.
    pub fn forget_promises(&self, thread: &str) {
        let actor = thread_key(thread);
        self.promised.lock().retain(|p| p.actor != actor);
    }

    /// Claude asks about this call of the thread itself, so an old promise about the same words is of a call that never came.
    pub fn forget_late_promises(&self, thread: &str, own: &OwnCall) {
        let actor = thread_key(thread);
        self.promised.lock().retain(|p| !(p.is_late() && p.is_about(&actor, &own.tool, &own.args)));
    }

    /// The current state (read fresh for every use).
    pub fn state(&self) -> Arc<Value> {
        self.ctx.upgrade().map(|c| c.state.get()).unwrap_or_else(|| Arc::new(Value::Null))
    }

    /// Runs a registered IPC command the way the main window calls it (`window.mc.<x>(...args)`): its JSON answer, or its
    /// error message.
    pub async fn core(&self, channel: &str, args: Vec<Value>) -> Result<Value, OpError> {
        let ctx = self.ctx()?;
        let Some(router) = ctx.router.get().cloned() else { return Err(OpError::message("unimux is still starting.")) };
        match router.invoke(Call::new(channel, Caller::new("main", MAIN_URL), args)).await {
            Ok(Reply::Json(v)) => Ok(v),
            Ok(_) => Err(OpError::message(format!("{channel} answered with binary data."))),
            Err(e) => Err(OpError::message(e.to_string())),
        }
    }

    /// Runs a window action in the main window (with the caller's project as its default). A call that still owes a question
    /// asks it here at the latest.
    pub async fn window(&self, call: &AppCall) -> Result<Value, OpError> {
        if !self.ask_if(call, Gate::Confirm, None).await? {
            return Ok(json!({ "denied": true }));
        }
        let project = caller::caller_of(self, &call.cell).await.and_then(|c| c.project_id);
        self.window.run(call, project).await
    }

    /// For a handler whose need to ask depends on its arguments or on what it found (a query that writes, checkout with
    /// local changes, clone into a non-empty folder, git trust): Ok(true) to go on, Ok(false) when the user denied (answer
    /// `{"denied": true}` then; a question that nobody answered is marked in [`AppCall::unanswered`]). [`Gate::Confirm`] asks
    /// only while Settings > Agents asks before removing, pushing and writing to servers; [`Gate::AlwaysConfirm`] always.
    pub async fn ask_text(&self, call: &AppCall, gate: Gate, text: ConfirmText) -> Result<bool, OpError> {
        self.ask_all(call, gate, vec![text]).await
    }

    /// [`Self::ask_text`] for an act that needs a question only sometimes, called right before the act also without one: a call
    /// that owes a question ([`AppCall::owed`]) then asks about itself.
    pub async fn ask_if(&self, call: &AppCall, gate: Gate, text: Option<ConfirmText>) -> Result<bool, OpError> {
        self.ask_all(call, gate, text.into_iter().collect()).await
    }

    /// The user's own answer to a question that the settings do not touch.
    pub async fn user_says(&self, call: &AppCall, text: ConfirmText) -> Said {
        self.user_says_all(call, vec![text]).await
    }

    /// [`Self::ask_text`] about everything one act needs to be asked about: a chat has it all in one card, a cell in one dialog
    /// after the other. Without a question nobody is asked, unless the call owes one.
    pub async fn ask_all(&self, call: &AppCall, gate: Gate, texts: Vec<ConfirmText>) -> Result<bool, OpError> {
        let owed = call.owed.load(SeqCst);
        if (texts.is_empty() || gate == Gate::Read) && !owed {
            return Ok(true);
        }
        // Nobody is there to ask, and with the questions turned off nobody would know.
        if model::paused(&self.state()) && !pause::is_attended(self, &call.cell).await {
            return Err(OpError::message(PAUSED));
        }
        if !owed && !asks(gate, &self.state()) {
            return Ok(true);
        }
        let texts = if texts.is_empty() { vec![self.plain_question(call).await] } else { texts };
        let yes = self.user_says_all(call, texts).await == Said::Yes;
        call.owed.store(false, SeqCst);
        Ok(yes)
    }

    /// The question about a call that has none of its own by now.
    async fn plain_question(&self, call: &AppCall) -> ConfirmText {
        let name = format!("{} {}", call.group, call.action);
        let Some(def) = find(&call.group, &call.action) else { return ConfirmText::new(CONFIRM_ANY, "").with("name", name) };
        let text = ConfirmText::new(CONFIRM_ANY, target_of(&self.state(), &call.cell, def, &call.args));
        let named = self.describe(call, def, text.clone()).await.unwrap_or(text);
        ConfirmText::new(CONFIRM_ANY, named.target).with("name", name)
    }

    async fn user_says_all(&self, call: &AppCall, texts: Vec<ConfirmText>) -> Said {
        let def = find(&call.group, &call.action);
        let texts = texts.into_iter().map(|text| {
            let text = if text.agents.is_empty() { text.with_input(call.args.clone()) } else { text };
            match def {
                Some(def) => text.of(def),
                None => text,
            }
        });
        let texts = texts.collect();
        let said = tokio::select! {
            biased;
            said = self.confirm_texts(&call.cell, texts) => said,
            () = call.gone.cancelled() => Said::Nothing,
        };
        match &said {
            Said::Nothing => call.unanswered.store(true, SeqCst),
            Said::Refused(reason) => *call.refusal.lock() = Some(reason.clone()),
            Said::Yes | Said::YesForTurn | Said::No => {}
        }
        said
    }

    /// Asks the user for a password, passphrase or host key decision for a cell's action: `prompt` has the shape of today's
    /// `ssh:prompt` / `db:prompt` payloads, `target` names the host or connection. The answer (the prompt reply) goes to the
    /// caller only: never logged, never returned through MCP. `Ok(None)`: cancelled. `Err`: no answer in 5 minutes.
    pub async fn secret(&self, cell: &str, target: &str, prompt: Value) -> Result<Option<Value>, Unanswered> {
        let mut request = self.asker(cell).await;
        request.insert("target".into(), json!(target));
        request.insert("prompt".into(), prompt);
        self.dialogs.secret(Value::Object(request)).await
    }

    /// `{cell, cellName, cellColor?}` of the asking cell or thread. The name is the cell's own, else its profile's (the
    /// window shows the cell header's label, conversation title included), or the thread's title; the ID only for one that
    /// is gone.
    async fn asker(&self, cell: &str) -> serde_json::Map<String, Value> {
        let found = caller::caller_of(self, cell).await;
        let (name, color) = found.map_or_else(|| (cell.to_string(), None), |c| (c.name, c.color));
        let mut m = serde_json::Map::new();
        m.insert("cell".into(), json!(cell));
        m.insert("cellName".into(), json!(name));
        if let Some(color) = color {
            m.insert("cellColor".into(), json!(color));
        }
        m
    }

    /// The first answer that is no yes, else yes.
    async fn confirm_texts(&self, actor: &str, texts: Vec<ConfirmText>) -> Said {
        if let Some(thread) = thread_of(actor) {
            return in_chat::ask(self, thread, texts).await;
        }
        for text in texts {
            let said = self.confirm_text(actor, text).await;
            if said != Said::Yes {
                return said;
            }
        }
        Said::Yes
    }

    /// The dialog about a terminal cell.
    async fn confirm_text(&self, cell: &str, text: ConfirmText) -> Said {
        // The dialog has no place for it, and nobody agrees to what they do not see.
        if text.picture.is_some() {
            return Said::Nothing;
        }
        let mut request = self.asker(cell).await;
        request.insert("actionKey".into(), json!(text.action_key));
        request.insert("target".into(), json!(text.target));
        if !text.params.is_empty() {
            let params: serde_json::Map<String, Value> =
                text.params.into_iter().map(|(k, v)| (k.to_string(), json!(v))).collect();
            request.insert("params".into(), Value::Object(params));
        }
        if let Some(diff) = text.diff {
            request.insert("diff".into(), json!(diff));
        }
        if let Some(prompt) = text.prompt {
            request.insert("prompt".into(), json!(prompt));
        }
        if text.input.is_object() {
            request.insert("input".into(), text.input);
        }
        if !text.agents.is_empty() {
            request.insert("agents".into(), json!(text.agents));
        }
        if let Some((yes, no)) = text.buttons {
            request.insert("buttons".into(), json!({ "allow": yes, "deny": no }));
        }
        if !text.notes.is_empty() {
            let params =
                |params: Vec<(&str, String)>| params.into_iter().map(|(k, v)| (k.to_string(), v)).collect::<BTreeMap<_, _>>();
            let notes = text.notes.into_iter().map(|(key, values)| json!({ "key": key, "params": params(values) }));
            request.insert("notes".into(), notes.collect());
        }
        self.dialogs.confirm(Value::Object(request)).await
    }

    /// The main window listens (again): window actions may go, open dialogs are shown again.
    pub fn window_ready(&self) {
        self.window.set_ready(true);
        self.dialogs.replay();
        if let Some(dashboard) = self.ctx.upgrade().and_then(|ctx| ctx.dashboard.get().cloned()) {
            dashboard.replay_consents();
        }
    }
}

impl AppBridge {
    /// The question of `projects remove`, with the agents that end with the project.
    fn names_what_works(&self, project: &str, text: ConfirmText) -> ConfirmText {
        let state = self.state();
        let mut names = Vec::new();
        if let Some(automation) = self.automation() {
            let found = model::list(&state, "projects").iter().filter(|p| model::id(p) == project);
            let cells = found.flat_map(|p| model::list(p, "tabs")).flat_map(|tab| model::list(tab, "cells")).map(model::id);
            let working = cells.filter(|cell| automation.statuses.get(cell).as_deref() == Some("working"));
            names.extend(working.filter_map(|cell| caller::cell_name(&state, cell)));
        }
        if let Some(ctx) = self.ctx.upgrade() {
            names.extend(crate::agent_work::collect(&ctx).names_in(project));
        }
        if names.is_empty() {
            return text;
        }
        ConfirmText { action_key: CONFIRM_PROJECT_REMOVE_WORKING, ..text }.with("names", names.join(", "))
    }
}

impl AppActions for AppBridge {
    fn run(&self, call: AppCall, def: &'static ActionDef) -> BoxFuture<'static, Result<Value, OpError>> {
        let (me, unanswered, refusal) = (self.arc(), call.unanswered.clone(), call.refusal.clone());
        Box::pin(async move {
            let result = match def.runs {
                Runs::Window => guard::window(me, call).await,
                Runs::Core => match (call.group.as_str(), call.action.as_str()) {
                    ("ssh", "test" | "installKey") => ssh_probe::run(me, call).await,
                    ("ssh", _) => ssh::run(me, call).await,
                    ("databases", "query") => db_query::run(me, call).await,
                    ("databases", _) => db::run(me, call).await,
                    ("git", _) => git::run(me, call).await,
                    ("usage", _) => usage::run(me, call).await,
                    ("threads", _) => threads::run(me, call).await,
                    ("skills", _) => skills::run(me, call).await,
                    ("mcpServers", _) => mcp_servers::run(me, call).await,
                    ("agents", _) => agents::run(me, call).await,
                    ("dashboard", _) => dashboard::run(me, call).await,
                    ("routines", _) => routines::run(me, call).await,
                    ("workflows", _) => workflows::run(me, call).await,
                    ("waits", _) => waits::run(me, call).await,
                    ("chat", _) => chat::run(me, call).await,
                    (COMPUTER_GROUP, _) => computer::run(me, call).await,
                    (BROWSER_GROUP, _) => browser::run(me, call).await,
                    _ => Err(not_implemented()),
                },
            };
            // The handlers only know that the user did not allow it.
            match result {
                Ok(mut v) if v["denied"] == true => {
                    let refused = refusal.lock().take().map(Said::Refused);
                    if let Some(said) = refused.or_else(|| unanswered.load(SeqCst).then_some(Said::Nothing)) {
                        v["reason"] = denial(said)["reason"].take();
                    }
                    Ok(v)
                }
                result => result,
            }
        })
    }

    fn owes_question(&self, call: &AppCall) -> Result<bool, OpError> {
        let mut promised = self.promised.lock();
        // The newest: an older one may be of a call that never came.
        let found = promised.iter().rposition(|p| p.is_about(&call.cell, &call.group, &call.args));
        match found.map(|at| promised.remove(at)) {
            Some(promise) if promise.is_late() => Err(OpError::message(TOO_LATE)),
            found => Ok(found.is_some()),
        }
    }

    fn changes(&self, def: &'static ActionDef, args: &Value) -> bool {
        match (def.group, def.action) {
            ("databases", "query") => db_query::changes(&self.state(), args),
            ("dashboard", action) => dashboard::changes(action, args),
            _ => false,
        }
    }

    fn resume(&self, call: &AppCall) -> BoxFuture<'static, Result<(), OpError>> {
        let (me, call) = (self.arc(), call.clone());
        Box::pin(async move {
            let is_start = call.group == "agents" && matches!(call.action.as_str(), "start" | "send");
            if is_start {
                agents::check_start(&me, &call).await?;
            }
            let goes_on = pause::resume(&me, &call, pause::Needs::Start).await;
            if goes_on.is_err() && is_start {
                agents::log_held(&me, &call).await;
            }
            goes_on
        })
    }

    fn is_unattended(&self, actor: &str) -> BoxFuture<'static, bool> {
        let (me, actor) = (self.arc(), actor.to_string());
        Box::pin(async move { !pause::is_attended(&me, &actor).await })
    }

    fn profile_text(&self, state: &Value, profile_id: &str) -> String {
        routines::profile_text(state, profile_id)
    }

    fn about_receiver(&self, from: &str, to: &str, question: ConfirmText) -> BoxFuture<'static, (Gate, ConfirmText)> {
        let (me, from, to) = (self.arc(), from.to_string(), to.to_string());
        Box::pin(async move { guard::about_receiver(&me, &from, &to, question).await })
    }

    /// A thread is in no grid: its project comes from the chat service (which runs when one of its agents calls).
    fn thread_project(&self, actor: &str) -> Option<String> {
        let (id, ctx) = (thread_of(actor)?, self.ctx.upgrade()?);
        let all = ThreadFilter { include_archived: true, ..ThreadFilter::default() };
        let threads = crate::chat_wiring::chat_if_running(&ctx)?.list(&all);
        threads.into_iter().find(|t| t.id.0 == id).map(|t| t.project_id)
    }

    /// Names what the state cannot: a key by its label and fingerprint, a known host by its address, the server of
    /// `installKey` by its address and user; a skill, an MCP server, an agent, a dashboard card or page, a routine, a workflow, a wait by their names; git's asking actions by the place they
    /// act on ([`git::describe`], which refuses arguments naming two places).
    fn describe(
        &self,
        call: &AppCall,
        _def: &'static ActionDef,
        text: ConfirmText,
    ) -> BoxFuture<'static, Result<ConfirmText, OpError>> {
        let (me, call) = (self.arc(), call.clone());
        Box::pin(async move {
            let arg = |k: &str| call.args.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
            let found = |list: Vec<Value>, id: String, f: &dyn Fn(&Value) -> Option<String>| {
                list.iter().find(|x| x.get("id").and_then(Value::as_str) == Some(id.as_str())).and_then(f)
            };
            let named = match (call.group.as_str(), call.action.as_str()) {
                ("ssh", "removeKey") => ssh::key_name(&me, &arg("keyId")).await,
                // The passwords that would go out with it stand in the same question.
                ("ssh", "removeIdentity") => {
                    let asked_by_run = !guard::host_questions(&me, &call).await.is_empty();
                    return Ok(ConfirmText { asked_by_run, pinned: json!({ "askedByRun": asked_by_run }), ..text });
                }
                ("ssh", "forgetKnownHost") => {
                    let list =
                        me.core("ssh:knownHosts:list", vec![]).await.ok().and_then(|v| v.as_array().cloned()).unwrap_or_default();
                    found(list, arg("knownHostId"), &|k| k.get("display")?.as_str().map(str::to_string))
                }
                ("ssh", "installKey") => {
                    let state = me.state();
                    let host = unimux_ssh::session::find_host(&state, &arg("hostId"));
                    let target = host.map_or(text.target.clone(), |h| ssh_probe::endpoint_name(h, &state));
                    let key = ssh::key_name(&me, &arg("keyId")).await.unwrap_or_else(|| arg("keyId"));
                    let pin = ssh_probe::install_pin_of(&me, &call).await?;
                    return Ok(ConfirmText { target, ..text }.with("key", key).pin(pin));
                }
                ("skills", "update" | "enable" | "disable" | "delete") => Some(skills::named(&me, &arg("skillRef")).await?),
                ("mcpServers", _) => return mcp_servers::describe(&me, &call, text),
                ("agents", _) => return agents::describe(&me, &call, text).await,
                ("dashboard", _) => dashboard::named(&me, &call).await,
                ("routines", _) => return routines::describe(&me, &call, text).await,
                ("workflows", _) => return workflows::describe(&me, &call, text).await,
                ("waits", "close") => waits::named(&me, &call).await,
                ("chat", _) => Some(chat::named(&call)),
                ("git", _) => return git::describe(&me, &call, text).await,
                ("library", "send") => {
                    guard::check_send(&me, &call).await?;
                    None
                }
                ("projects", "remove") => return Ok(me.names_what_works(&arg("projectId"), text)),
                _ => None,
            };
            Ok(match named {
                Some(target) => ConfirmText { target, ..text },
                None => text,
            })
        })
    }

    fn confirm(&self, cell: &str, text: ConfirmText) -> BoxFuture<'static, Said> {
        let (me, cell) = (self.arc(), cell.to_string());
        Box::pin(async move { me.confirm_texts(&cell, vec![text]).await })
    }

    fn record(&self, cell: &str, group: &str, action: &str, target: &str, outcome: &str) {
        let Some(ctx) = self.ctx.upgrade() else { return };
        let project = self.thread_project(cell);
        activity::record(&ctx.state, cell, project.as_deref(), group, action, target, outcome);
    }

    fn thread_info(&self, thread: &str) -> BoxFuture<'static, Option<Value>> {
        let (me, actor) = (self.arc(), thread_key(thread));
        Box::pin(async move {
            let c = caller::caller_of(&me, &actor).await?;
            let cwd = c.worktree.or(c.dir);
            let mut info = serde_json::Map::new();
            for (key, value) in [
                ("name", Some(c.name)),
                ("projectId", c.project_id),
                ("cwd", cwd),
                ("provider", c.provider),
                ("agent", c.agent_ref),
            ] {
                if let Some(value) = value {
                    info.insert(key.into(), json!(value));
                }
            }
            Some(Value::Object(info))
        })
    }

    /// The agent's client gave up before a change finished: the outcome goes to its MCP inbox (a team cell; a cell without a
    /// role has no inbox and finds it in Activity).
    fn late(&self, cell: &str, group: &str, action: &str, target: &str, outcome: &Result<Value, OpError>) {
        let Some(automation) = self.automation.as_ref().and_then(Weak::upgrade) else { return };
        let what = match outcome {
            Ok(v) => unimux_core::utf16::slice(&unimux_core::js_json::stringify(v), 0, 2000).to_string(),
            Err(e) => e.describe(),
        };
        let text = format!("unimux: {group} {action} ({target}) finished after your call ended: {what}");
        let args = json!({ "toCellId": cell, "text": text });
        tokio::spawn(async move {
            let _ = automation.execute_op("send_message", args, None, None).await;
        });
    }
}
