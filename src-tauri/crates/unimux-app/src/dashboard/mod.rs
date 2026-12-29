//! 1.3.0 (plan 11): the Dashboard in the app. [`DashboardService`] is made by the first call that needs it and only with
//! the `dashboard` switch on. Every change, of an agent or of the user, goes through [`DashboardService::apply`], which
//! tells the main window the new revision.

use std::borrow::Cow;
use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Weak};
use std::time::Duration;

use serde_json::json;
use unimux_agents::cli::status::clean_env;
use unimux_agents::cli::system::process_env;
use unimux_core::crash_log::RollingLog;
use unimux_core::features::FeatureId;
use unimux_core::time::now_ms;
use unimux_dashboard::consent::{ConsentRecord, ConsentStore};
use unimux_dashboard::model::{Card, Page, RefreshSpec};
use unimux_dashboard::scripts::scrubbed_env_from;
use unimux_dashboard::{Actor, Change, Dashboard, DashboardStore, Refusal, apply_change};
use unimux_ipc::{Events, Scope};
use unimux_mcp::service::model;

use crate::context::AppContext;
use crate::lifecycle::wind_down::phase;
use crate::mcp_app::Emit;
use consent_flow::{CONSENT_WAIT, ConsentAnswer, ConsentAsker, ConsentCard, ConsentScript, ConsentSubject};

pub mod actor;
pub mod consent_flow;
pub mod scheduler;
pub mod scheme;
pub mod script_list;

/// The results of refresh scripts wait this long, so that they are saved together.
const FLUSH_AFTER: Duration = Duration::from_secs(60);
/// The budget of the quit's last write.
const FLUSH_BUDGET: Duration = Duration::from_secs(2);
const NO_CONSENTS: &str =
    "The consents file of unimux was written by a newer version or cannot be read, so no script can be allowed.";
const CLOSING: &str = "unimux is closing.";
const CHANGED_SINCE: &str = "the script changed while the user was asked, so nothing was changed: call setRefresh again";
const NO_PROJECT: &str = "the project of the script is not in unimux any more";

/// What became of a `setRefresh`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SetRefreshOutcome {
    Cleared,
    Allowed,
    /// The card has no refresh any more.
    Denied,
    /// The card has the refresh, but nothing runs before the user allows it.
    Pending,
}

/// A change of one part of a page.
pub struct PageEdit {
    pub id: String,
    pub title: Option<String>,
    pub main: Option<bool>,
    pub old: String,
    pub new: String,
}

/// `text` with `new` in place of the one `old` in it.
fn replace_once(text: &str, old: &str, new: &str) -> Result<String, Refusal> {
    let refused = |why: &str| Err(Refusal::Content(format!("replace.old {why}; the page was not changed")));
    let Some(first) = old.chars().next() else { return refused("is empty") };
    let Some(at) = text.find(old) else {
        return refused("is not in the page: copy it exactly from pages read");
    };
    // Also one that overlaps the first.
    if text[at + first.len_utf8()..].contains(old) {
        return refused("is in the page more than once: copy a longer part");
    }
    Ok([&text[..at], new, &text[at + old.len()..]].concat())
}

/// A refresh that may go on its card, before it does.
struct Looked {
    change: Change,
    /// The card with the refresh.
    card: Card,
    script: ConsentScript,
    /// The user allowed another content of the script before.
    changed: bool,
    /// What becomes of it without a question.
    settled: Option<SetRefreshOutcome>,
}

/// What a refresh put on a card needs next.
enum PutRefresh {
    Ask(Box<ConsentSubject>),
    Settled(SetRefreshOutcome),
}

/// The subject of a card's consent.
fn card_subject(id: &str) -> String {
    format!("card:{id}")
}

fn card_question(ctx: &Arc<AppContext>, card: Card, spec: &RefreshSpec, script: ConsentScript, changed: bool) -> ConsentSubject {
    ConsentSubject {
        subject: card_subject(&card.id),
        changed,
        owner_label: actor::owner_label(ctx, card.owner_kind, &card.owner_id),
        cell: actor::asking_cell(ctx, card.owner_kind, &card.owner_id),
        card: Some(ConsentCard { id: card.id, title: card.title, every_seconds: spec.every_seconds }),
        script,
    }
}

/// The whole environment of a script.
struct ScriptVars {
    vars: Vec<(OsString, OsString)>,
    /// The user's login shell is slow and its part of the PATH still missing (`CliDetector::script_env`).
    late: bool,
}

/// May wait for the user's login shell.
type ScriptEnv = Box<dyn Fn() -> ScriptVars + Send + Sync>;

/// The environment in which a script finds the programs a cell finds.
fn script_env(ctx: &Arc<AppContext>) -> ScriptEnv {
    let detector = crate::commands::agents::cli_detector(ctx);
    Box::new(move || {
        let env = detector.script_env(clean_env(&process_env()));
        let (env, whole) = crate::chat_wiring::blocking(|| tauri::async_runtime::block_on(env));
        let vars = scrubbed_env_from(env.into_iter().map(|(name, value)| (name.into(), value.into())));
        ScriptVars { vars, late: !whole }
    })
}

/// Also from a thread outside the runtime (a change of the state).
fn spawn(task: impl Future<Output = ()> + Send + 'static) {
    match tokio::runtime::Handle::try_current() {
        Ok(runtime) => drop(runtime.spawn(task)),
        Err(_) => drop(tauri::async_runtime::spawn(task)),
    }
}

pub struct DashboardService {
    me: Weak<DashboardService>,
    ctx: Weak<AppContext>,
    store: DashboardStore,
    /// The questions about scripts and the consents given.
    consents: ConsentAsker,
    scheduler: scheduler::Scheduler,
    script_env: ScriptEnv,
    events: Arc<Events>,
    crash: Arc<RollingLog>,
    /// A task that will flush the store is waiting.
    flush_waits: AtomicBool,
    /// The HTML pages the user let run.
    run_nonces: scheme::RunNonces,
}

impl DashboardService {
    /// The service of this run, made on the first call; `None` while the `dashboard` switch is off (then nothing is read).
    /// The first call reads the dashboard file, so not on the main thread.
    pub fn get_or_start(ctx: &Arc<AppContext>) -> Option<Arc<DashboardService>> {
        if !ctx.features.on(FeatureId::Dashboard) {
            return None;
        }
        let service = ctx.dashboard.get_or_init(|| {
            let service = Self::new(ctx, ctx.events.clone(), script_env(ctx));
            let flushed = service.clone();
            ctx.lifecycle.wind_down.register(phase::STOP_SERVICES, "dashboard flush", FLUSH_BUDGET, move || async move {
                flushed.stop_scheduler();
                let _ = tokio::task::spawn_blocking(move || flushed.flush()).await;
            });
            // Where no job ends a script with the app (macOS), nobody would stop one that hangs.
            ctx.lifecycle.on_exit(unimux_exec::kill_running);
            service
        });
        Some(service.clone())
    }

    fn new(ctx: &Arc<AppContext>, events: Arc<Events>, script_env: ScriptEnv) -> Arc<DashboardService> {
        let (dir, crash) = (ctx.data_dir.join("dashboard"), ctx.crash.clone());
        let store = DashboardStore::open(&dir);
        if let Some(cause) = store.read_only() {
            crash.warn(&format!("dashboard: {cause}"));
        } else if store.damaged() {
            crash.warn("dashboard: the file is damaged, an empty dashboard is shown (the file is kept as a backup)");
        }
        let to_window = events.clone();
        let emit: Emit = Arc::new(move |event, payload| to_window.emit(Scope::Main, event, vec![payload]));
        let attention = crate::mcp_app::ask_user(ctx, "scripts");
        let service = Arc::new_cyclic(|me: &Weak<DashboardService>| {
            let service = me.clone();
            let on_deny = Box::new(move |denied: &ConsentRecord| {
                if let Some(service) = service.upgrade() {
                    service.script_denied(denied);
                }
            });
            DashboardService {
                me: me.clone(),
                ctx: Arc::downgrade(ctx),
                store,
                consents: ConsentAsker::new(emit, attention, ConsentStore::open(&dir), on_deny),
                scheduler: scheduler::Scheduler::default(),
                script_env,
                events,
                crash,
                flush_waits: AtomicBool::new(false),
                run_nonces: scheme::RunNonces::default(),
            }
        });
        let me = Arc::downgrade(&service);
        ctx.state.on_change(move |change| {
            if model::paused(change.previous) != model::paused(&change.snapshot.state)
                && let Some(service) = me.upgrade()
            {
                service.pause_changed();
            }
        });
        // The cards of the last run of unimux.
        service.wake_scheduler();
        service
    }

    pub fn snapshot(&self) -> Dashboard {
        self.store.snapshot()
    }

    /// See [`DashboardStore::read`].
    pub fn read<T>(&self, f: impl FnOnce(&Dashboard) -> T) -> T {
        self.store.read(f)
    }

    /// Makes a change and tells the main window its revision. Writes the file, so not on an async worker.
    pub fn apply(&self, change: Change, actor: &Actor) -> Result<Dashboard, Refusal> {
        self.apply_and(change, actor, || {})
    }

    /// [`Self::apply`] with something to do before anybody hears of the change.
    fn apply_and(&self, change: Change, actor: &Actor, then: impl FnOnce()) -> Result<Dashboard, Refusal> {
        let command = match &change {
            Change::SetRefresh { id, .. } | Change::Remove { id } => {
                command_of(&self.store.snapshot(), id).map(|c| (id.clone(), c))
            }
            _ => None,
        };
        let dashboard = self.store.apply(&change, actor, now_ms())?;
        // A consent is for one command and interval of one card.
        if let Some((id, before)) = command
            && command_of(&dashboard, &id).as_ref() != Some(&before)
            && let Err(e) = self.consents.forget(&card_subject(&id))
        {
            self.crash.warn(&format!("dashboard: could not save that a consent ended: {e}"));
        }
        then();
        self.changed(&dashboard);
        Ok(dashboard)
    }

    /// Changes a page and puts `new` in place of the one `old` in its text. Writes the file, so not on an async worker.
    pub fn replace_in_page(&self, edit: PageEdit, actor: &Actor) -> Result<Dashboard, Refusal> {
        let PageEdit { id, title, main, old, new } = edit;
        let is_own = |page: &&Page| page.id == id && (page.owner_kind, &page.owner_id) == (actor.owner_kind, &actor.owner_id);
        let change = |dashboard: &Dashboard| -> Result<_, Refusal> {
            // Without the text the change itself refuses a page that is gone or of another agent.
            let content = dashboard.pages.iter().find(is_own).map(|page| replace_once(&page.content, &old, &new)).transpose()?;
            Ok(Cow::Owned(Change::PageUpdate { id: id.clone(), title, content, main }))
        };
        let dashboard = self.store.apply_with(change, actor, now_ms())?;
        self.changed(&dashboard);
        Ok(dashboard)
    }

    fn changed(&self, dashboard: &Dashboard) {
        self.flush_later();
        self.events.emit(Scope::Main, "dashboard:changed", vec![json!(dashboard.revision)]);
        self.wake_scheduler();
    }

    /// Gives a card a refresh script, or takes it away (`None`). The user is asked about a script they have not allowed for this
    /// card yet; every refusal comes before that question.
    pub async fn set_refresh(
        &self,
        card_id: &str,
        spec: Option<RefreshSpec>,
        actor: &Actor,
    ) -> Result<SetRefreshOutcome, Refusal> {
        self.set_refresh_within(card_id, spec, actor, CONSENT_WAIT).await
    }

    async fn set_refresh_within(
        &self,
        card_id: &str,
        spec: Option<RefreshSpec>,
        actor: &Actor,
        wait: Duration,
    ) -> Result<SetRefreshOutcome, Refusal> {
        let closing = || Refusal::Refresh(CLOSING.into());
        let service = self.me.upgrade().ok_or_else(closing)?;
        let (id, actor) = (card_id.to_owned(), actor.clone());
        let question = match spec {
            Some(spec) => tokio::task::spawn_blocking(move || service.put_refresh(&id, spec, &actor)),
            None => tokio::task::spawn_blocking(move || {
                let cleared = service.apply(Change::SetRefresh { id, refresh: None }, &actor);
                cleared.map(|_| PutRefresh::Settled(SetRefreshOutcome::Cleared))
            }),
        };
        let question = match question.await.map_err(|_| closing())?? {
            PutRefresh::Ask(question) => *question,
            PutRefresh::Settled(outcome) => return Ok(outcome),
        };
        Ok(match self.consents.ask(question, wait).await {
            ConsentAnswer::Allowed => SetRefreshOutcome::Allowed,
            ConsentAnswer::Denied => SetRefreshOutcome::Denied,
            ConsentAnswer::Pending => SetRefreshOutcome::Pending,
        })
    }

    /// Checks the spec and its script and changes nothing.
    fn look_at(&self, id: &str, spec: &RefreshSpec, actor: &Actor) -> Result<Looked, Refusal> {
        if let Some(cause) = self.store.read_only() {
            return Err(Refusal::ReadOnly(cause));
        }
        let change = Change::SetRefresh { id: id.to_owned(), refresh: Some(spec.clone()) };
        let now = self.store.snapshot();
        let next = apply_change(&now, &change, actor, now_ms())?;
        // A consent ends with the command it was given for.
        let is_kept = command_of(&now, id) == command_of(&next, id);
        let card = next.cards.into_iter().find(|card| card.id == id);
        let card = card.ok_or_else(|| Refusal::UnknownCard(format!("card {id} not found")))?;
        if self.consents.consents().read_only() {
            return Err(Refusal::Refresh(NO_CONSENTS.into()));
        }
        let ctx = self.ctx.upgrade().ok_or_else(|| Refusal::Refresh(CLOSING.into()))?;
        let root = project_root(&ctx, card.project_id.as_deref()).ok_or_else(|| Refusal::Refresh(NO_PROJECT.into()))?;
        let ScriptVars { vars, late } = (self.script_env)();
        let script = ConsentScript::read(&spec.argv, &root, &vars).map_err(Refusal::Refresh)?;

        let subject = card_subject(id);
        let before = self.consents.consents().hash_of(&subject);
        let settled = if is_kept && before.as_ref() == Some(&script.hash) {
            Some(SetRefreshOutcome::Allowed)
        } else if is_kept && late && self.has_other_program(&subject, &script) {
            // The next run waits for the shell too, and asks when something did change.
            Some(SetRefreshOutcome::Pending)
        } else {
            None
        };
        let changed = before.is_some_and(|hash| hash != script.hash);
        Ok(Looked { change, card, script, changed, settled })
    }

    /// Puts the refresh on the card. The user is not asked again about a script they allowed.
    fn put_refresh(&self, id: &str, spec: RefreshSpec, actor: &Actor) -> Result<PutRefresh, Refusal> {
        let looked = self.look_at(id, &spec, actor)?;
        self.put_looked(id, &spec, actor, looked)
    }

    fn put_looked(&self, id: &str, spec: &RefreshSpec, actor: &Actor, looked: Looked) -> Result<PutRefresh, Refusal> {
        let Looked { change, card, script, changed, settled } = looked;
        let ctx = self.ctx.upgrade().ok_or_else(|| Refusal::Refresh(CLOSING.into()))?;
        self.apply(change, actor)?;
        if let Some(outcome) = settled {
            return Ok(PutRefresh::Settled(outcome));
        }
        // The scheduler may have asked about the same script, and the user answered, since this looked.
        let is_allowed = || self.consents.consents().allowed(&card_subject(id), &script.hash);
        self.needs_consent(&card, spec, "the user has not allowed this script yet", is_allowed);
        Ok(PutRefresh::Ask(Box::new(card_question(&ctx, card, spec, script, changed))))
    }

    /// What the user has to be asked before the card gets this refresh; `None` when they allowed it. Reads the files of the script,
    /// so not on an async worker.
    pub fn refresh_question(&self, id: &str, spec: &RefreshSpec, actor: &Actor) -> Result<Option<ConsentSubject>, Refusal> {
        let Looked { card, script, changed, settled, .. } = self.look_at(id, spec, actor)?;
        let ctx = self.ctx.upgrade().ok_or_else(|| Refusal::Refresh(CLOSING.into()))?;
        Ok(settled.is_none().then(|| card_question(&ctx, card, spec, script, changed)))
    }

    /// Puts a refresh on the card after the user answered [`Self::refresh_question`] in a chat: `agreed` is the hash they were
    /// shown. No window asks about it any more. Writes files, so not on an async worker.
    pub fn put_agreed(
        &self,
        id: &str,
        spec: &RefreshSpec,
        actor: &Actor,
        agreed: Option<&str>,
    ) -> Result<SetRefreshOutcome, Refusal> {
        let Looked { change, card, script, changed, settled } = self.look_at(id, spec, actor)?;
        if let Some(outcome) = settled {
            self.apply(change, actor)?;
            return Ok(outcome);
        }
        if agreed != Some(script.hash.as_str()) {
            return Err(Refusal::Refresh(CHANGED_SINCE.into()));
        }
        let ctx = self.ctx.upgrade().ok_or_else(|| Refusal::Refresh(CLOSING.into()))?;
        let mut granted = Ok(());
        // Before the scheduler sees the card, which would ask in the window.
        self.apply_and(change, actor, || {
            granted = self.consents.agree(card_question(&ctx, card, spec, script, changed));
        })?;
        granted.map_err(|e| Refusal::Refresh(format!("the consent could not be saved: {e}")))?;
        Ok(SetRefreshOutcome::Allowed)
    }

    /// The user's answer to a question; see [`ConsentAsker::answer`].
    pub fn answer_consent(&self, id: &str, allow: bool) -> std::io::Result<bool> {
        let answered = self.consents.answer(id, allow)?;
        if answered && allow {
            // The list of the scripts shows the consent, which is no change of the dashboard.
            self.events.emit(Scope::Main, "dashboard:changed", vec![json!(self.snapshot().revision)]);
        }
        self.wake_scheduler();
        Ok(answered)
    }

    /// The main window (re)loaded.
    pub fn replay_consents(&self) {
        self.consents.replay();
    }

    /// Takes the refresh off a card whose script the user denied, unless the card has another command by now.
    fn script_denied(&self, denied: &ConsentRecord) {
        let cards = self.store.snapshot().cards;
        let same = |card: &&Card| {
            card_subject(&card.id) == denied.subject && card.refresh.as_ref().is_some_and(|refresh| refresh.argv == denied.argv)
        };
        let Some(card) = cards.iter().find(same) else { return };
        // Only its agent may change a refresh, so this is done in its name.
        let owner = Actor::agent(card.owner_kind, &card.owner_id);
        if let Err(refusal) = self.apply(Change::SetRefresh { id: card.id.clone(), refresh: None }, &owner) {
            self.crash.warn(&format!("dashboard: could not remove a denied refresh: {refusal}"));
        }
    }

    /// The routine or workflow of a script is gone or has another one: its question closes and its consent ends.
    pub fn forget_subject(&self, subject: &str) -> std::io::Result<()> {
        self.consents.forget(subject)
    }

    /// Writes what still waits; after a failed write the next try follows in [`FLUSH_AFTER`].
    pub fn flush(&self) {
        if let Err(e) = self.store.flush_if_dirty() {
            self.crash.warn(&format!("dashboard: could not save the dashboard: {e}"));
        }
        self.flush_later();
    }

    /// Starts one task that flushes a dirty store after [`FLUSH_AFTER`], unless one waits already.
    fn flush_later(&self) {
        if !self.store.dirty() || self.flush_waits.swap(true, Ordering::SeqCst) {
            return;
        }
        let me = self.me.clone();
        spawn(async move {
            tokio::time::sleep(FLUSH_AFTER).await;
            let Some(service) = me.upgrade() else { return };
            // Before the flush: a result that comes while it runs starts the next task.
            service.flush_waits.store(false, Ordering::SeqCst);
            let _ = tokio::task::spawn_blocking(move || service.flush()).await;
        });
    }
}

/// The command and the interval of a card's refresh.
fn command_of(dashboard: &Dashboard, id: &str) -> Option<(Vec<String>, u32)> {
    let refresh = dashboard.cards.iter().find(|card| card.id == id)?.refresh.as_ref()?;
    Some((refresh.argv.clone(), refresh.every_seconds))
}

fn project_root(ctx: &AppContext, project_id: Option<&str>) -> Option<PathBuf> {
    crate::commands::git::project_path(ctx, &json!(project_id)).map(PathBuf::from)
}

#[cfg(test)]
pub(crate) mod tests;
