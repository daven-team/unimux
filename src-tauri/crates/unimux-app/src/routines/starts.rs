//! What routines and workflows start: a thread of an agent, or a prompt for a CLI in a cell of the project.

use std::sync::Arc;

use serde_json::{Value, json};
use unimux_accounts::localtime::local_fields;
use unimux_chat::{
    AgentLaunchSpec, AutomationOrigin, ChatError, ChatErrorCode, ChatService, ChatThread, ModelChoice, SendMode,
    StartThreadRequest, ThreadFilter, ThreadId, TurnOrigin, UserInput,
};
use unimux_core::features::FeatureId;
use unimux_core::i18n::{LANGUAGES, translate};
use unimux_core::utf16;
use unimux_mcp::service::{self, AutomationService, model};
use unimux_routines::{Agreed, Routine};

use super::agreed;
use super::workflows::at_rest;
use crate::chat_wiring::ensure_chat;
use crate::commands::os::language;
use crate::commands::pty::pty_provider::{ProviderLaunch, launch_plan};
use crate::context::AppContext;

/// The reason in the history of a run; [`shown`] has the key of its text.
const AGENT_MODE_OFF: &str = "Agent mode is off.";
pub(super) const CLOSING: &str = "The app is closing.";

// Polish keys of `src/shared/orchestrationMessages.ts`.
const AGENT_MODE_OFF_KEY: &str = "Tryb Agent jest wyłączony.";
pub(super) const NO_AGENT: &str = "Agent tego zadania już nie istnieje.";
pub(super) const NO_PROJECT: &str = "Projekt tego zadania już nie istnieje.";
pub(super) const NO_PROFILE: &str = "Profil tego zadania już nie istnieje.";
const NOT_INSTALLED: &str = "Dostawca nie jest zainstalowany";
const PROVIDER_OFF: &str = "Dostawca tego profilu jest wyłączony, więc agent nie dostał polecenia.";
const QUEUE_FULL: &str = "Kolejka poleceń tej komórki jest pełna.";
const TOO_LONG: &str = "Polecenie jest za długie dla kolejki komórki (najwyżej 20 000 znaków).";
/// The name of the grid for the cells of automations, in the language of the user.
const GRID_NAME: &str = "Automatyzacje";
/// What it was called before 1.3.0 was out: such a grid keeps its name and its cells.
const OLD_GRID_NAMES: [&str; 2] = ["Harmonogram", "Przepływy"];

/// The limits of the team service.
const CELLS_PER_GRID: usize = 20;
const CELL_NAME_UNITS: usize = 140;

/// The threads of a routine that stay open, and the runs of a workflow whose threads do. The history opens the archived ones.
pub(super) const KEPT_OPEN: usize = 10;

/// The message key for why a run did not start.
pub fn shown(reason: &str) -> &str {
    if reason == AGENT_MODE_OFF { AGENT_MODE_OFF_KEY } else { reason }
}

/// The run a start belongs to.
pub struct StartedRun {
    pub routine: Routine,
    pub run_id: String,
    /// What the user agreed to when an agent started it.
    pub agreed: Option<Vec<Agreed>>,
}

impl StartedRun {
    /// It may have waited for the reset of a limit since the user agreed: whether that covers who starts now.
    pub fn check(&self, full: Option<String>) -> Result<(), String> {
        agreed::check(self.agreed.as_deref(), &self.routine.id, self.routine.updated_at, full)
    }

    /// `origin` is `routine:<routineId>:<runId>`.
    pub fn of(ctx: &AppContext, origin: &str) -> Option<StartedRun> {
        let (routine_id, run_id) = origin.strip_prefix("routine:")?.rsplit_once(':')?;
        let engine = &ctx.routines.get()?.engine;
        let routine = engine.list().into_iter().find(|routine| routine.id == routine_id)?;
        let agreed = engine.history(routine_id).into_iter().find(|run| run.id == run_id)?.agreed;
        Some(StartedRun { routine, run_id: run_id.into(), agreed })
    }
}

/// Answers the id of the thread: a new one, or the one of a routine that has only one. Its session starts on its own; `RunObserver` hears how the turn ends.
pub async fn start_thread(
    ctx: &Arc<AppContext>,
    agent_ref: String,
    project_id: String,
    prompt: String,
    run: &StartedRun,
    now: i64,
) -> Result<String, String> {
    let chat = chat_for(ctx, &agent_ref, &project_id).await?;
    let routine = &run.routine;
    let (spec, full) = agreed::launch(ctx, &agent_ref, routine.model.as_ref()).await?;
    if let Some(thread) = own_thread(&chat, routine, &agent_ref, &project_id, &spec) {
        go_on_in(ctx, &chat, &thread, prompt, run, &spec).await?;
        return Ok(thread.id.0);
    }
    run.check(full)?;
    still_open(ctx)?;
    // The name of a thread for all the runs says no time.
    let title = if routine.one_thread { routine.name.trim().to_string() } else { title_at(&routine.name, now) };
    let request = StartThreadRequest {
        agent_ref: Some(agent_ref),
        provider: Some(spec.provider),
        model: spec.model,
        effort: spec.effort,
        permission: Some(spec.permission),
        project_id,
        title: Some(title),
        origin: Some(TurnOrigin::Routine),
        automation: Some(AutomationOrigin::Routine { routine_id: run.routine.id.clone(), run_id: run.run_id.clone() }),
        initial_message: Some(UserInput { text: prompt, attachments: Vec::new() }),
        ..StartThreadRequest::default()
    };
    let thread = chat.start(request).await.map_err(|error| why(&error))?;
    let id = run.routine.id.clone();
    let its = move |of: &AutomationOrigin| matches!(of, AutomationOrigin::Routine { routine_id, .. } if *routine_id == id);
    archive_later(ctx, chat, KEPT_OPEN, its);
    Ok(thread.id.0)
}

/// The thread of a routine that has only one. A new one starts when the user archived or removed it, or when the routine has
/// another agent, project or provider by now: a conversation cannot change these.
fn own_thread(
    chat: &ChatService,
    routine: &Routine,
    agent_ref: &str,
    project_id: &str,
    spec: &AgentLaunchSpec,
) -> Option<ChatThread> {
    let id = routine.thread_id.clone().filter(|_| routine.one_thread)?;
    chat.thread(&ThreadId(id)).filter(|thread| {
        !thread.archived && thread.agent_ref == agent_ref && thread.project_id == project_id && thread.provider == spec.provider
    })
}

/// The next run in the thread of its routine, after what is said there right now. The user may have given the thread another
/// level, which it keeps, and another model, which the one of the routine replaces.
async fn go_on_in(
    ctx: &Arc<AppContext>,
    chat: &ChatService,
    thread: &ChatThread,
    prompt: String,
    run: &StartedRun,
    spec: &AgentLaunchSpec,
) -> Result<(), String> {
    run.check(agreed::full_thread(ctx, thread.provider.as_str(), thread.permission, &thread.agent_ref))?;
    still_open(ctx)?;
    if run.routine.model.is_some() && (&thread.model, &thread.effort) != (&spec.model, &spec.effort) {
        let choice = ModelChoice { model: spec.model.clone(), effort: spec.effort.clone() };
        chat.set_model(&thread.id, choice).await.map_err(|error| why(&error))?;
    }
    let input = UserInput { text: prompt, attachments: Vec::new() };
    chat.send_as(&thread.id, input, SendMode::Queue, TurnOrigin::Routine).await.map_err(|error| why(&error))
}

/// Archives the threads that are `its`, but for the `kept` ones that were used last. They do not count for the limit of open
/// threads, so nothing else would hold a frequent routine back. A thread that works, asks the user, is on screen, goes on by
/// itself after a limit or has [`more_to_do`] stays. One with nothing but an open question goes: the question is as old as the
/// runs that came after it.
pub(super) fn archive_later(
    ctx: &Arc<AppContext>,
    chat: Arc<ChatService>,
    kept: usize,
    its: impl Fn(&AutomationOrigin) -> bool + Send + 'static,
) {
    let ctx = ctx.clone();
    tauri::async_runtime::spawn(async move {
        let open = chat.list(&ThreadFilter::default()).into_iter();
        let older: Vec<_> = open.filter(|thread| thread.automation.as_ref().is_some_and(&its)).skip(kept).collect();
        for thread in older {
            let unused = |now: ChatThread| {
                now.updated_at == thread.updated_at
                    && at_rest(&now)
                    && now.resume_at.is_none()
                    && now.needs_you == (now.open_questions > 0)
            };
            if more_to_do(&ctx, &chat, &thread.id).await
                || ctx.lifecycle.is_quitting()
                || !chat.thread(&thread.id).is_some_and(unused)
                || chat.is_visible(&thread.id)
            {
                continue;
            }
            if let Err(error) = chat.archive(&thread.id, true).await {
                ctx.crash.warn(&format!("routines: could not archive an old thread: {error}"));
            }
        }
    });
}

/// Whether a thread at rest goes on later: a wait will wake its agent, or messages are in its queue. Archived it would work
/// where nobody sees its questions, and the archiving empties the queue.
pub(super) async fn more_to_do(ctx: &AppContext, chat: &ChatService, thread: &ThreadId) -> bool {
    ctx.routines.get().is_some_and(|service| service.waits.will_wake(thread)) || chat.has_queued(thread).await
}

/// Nothing starts once unimux quits. For the last moment before a start: what comes before it may take a while.
pub(super) fn still_open(ctx: &AppContext) -> Result<(), String> {
    if ctx.lifecycle.is_quitting() { Err(CLOSING.into()) } else { Ok(()) }
}

/// The chat service, when a thread of the agent can start in the project.
pub async fn chat_for(ctx: &Arc<AppContext>, agent_ref: &str, project_id: &str) -> Result<Arc<ChatService>, String> {
    if !ctx.features.on(FeatureId::AgentMode) {
        return Err(AGENT_MODE_OFF.into());
    }
    if project(&ctx.state.get(), project_id).is_none() {
        return Err(NO_PROJECT.into());
    }
    let (c, agent, project) = (ctx.clone(), agent_ref.to_string(), project_id.to_string());
    // Reads the definition of the agent, and the first call the index of the threads.
    let chat =
        tokio::task::spawn_blocking(move || crate::catalog_wiring::launch_spec(&c, &agent, &project).map(|_| ensure_chat(&c)));
    Ok(chat.await.map_err(|e| e.to_string())?.ok_or(NO_AGENT)?)
}

/// "<name> <YYYY-MM-DD HH:MM>", in local time.
pub(super) fn title_at(name: &str, now: i64) -> String {
    let t = local_fields(now as f64);
    format!("{} {:04}-{:02}-{:02} {:02}:{:02}", name.trim(), t.year, t.month, t.day, t.hour, t.minute)
}

/// The words of the chat page for what the user can put right, else what the service said.
pub(super) fn why(error: &ChatError) -> String {
    if let Some(key) = &error.key {
        return key.clone();
    }
    match error.code {
        ChatErrorCode::CapReached => "Osiągnięto limit aktywnych sesji",
        ChatErrorCode::VersionBlocked => "Ta wersja dostawcy jest zablokowana",
        ChatErrorCode::VersionTooOld => "Zaktualizuj dostawcę, żeby użyć trybu Agent",
        ChatErrorCode::NotInstalled => NOT_INSTALLED,
        ChatErrorCode::SignedOut => "Zaloguj się u dostawcy",
        _ => &error.message,
    }
    .to_string()
}

/// A prompt for a CLI in a cell.
pub struct CellPrompt<'a> {
    pub project_id: &'a str,
    pub profile_id: &'a str,
    /// The cell to use when it is still there and works.
    pub last: Option<&'a str>,
    /// The name of a new cell.
    pub name: &'a str,
    pub prompt: &'a str,
    /// Of the prompt while it is in the queue of the cell.
    pub id: &'a str,
    /// See [`queue`].
    pub keep: bool,
    /// A pause of automation holds it: nobody asked for it right now.
    pub waits: bool,
}

/// The cell a prompt went to. It waits there until the CLI can take it.
pub struct ToCell {
    pub cell: String,
    /// Made for the prompt, so its CLI starts with it.
    pub is_new: bool,
}

/// No cell is made for a CLI that is not installed: it would only show the install prompt. Nor for a provider that is turned off:
/// the cell would start a plain shell, which is no agent, so it does not get the prompt either when it runs already.
pub async fn send_to_cell(
    ctx: &Arc<AppContext>,
    team: &Arc<AutomationService>,
    CellPrompt { project_id, profile_id, last, name, prompt, id, keep, waits }: CellPrompt<'_>,
) -> Result<ToCell, String> {
    still_open(ctx)?;
    let state = ctx.state.get();
    if waits && model::paused(&state) {
        return Err(service::PAUSED.into());
    }
    let project = project(&state, project_id).ok_or(NO_PROJECT)?;
    // The team service would take the first profile instead.
    let cli = model::text(profile(&state, profile_id).ok_or(NO_PROFILE)?, "cli").unwrap_or_default();
    if matches!(launch_plan(&state, cli, ctx.features.on(FeatureId::Providers)), ProviderLaunch::Unavailable { .. }) {
        return Err(PROVIDER_OFF.into());
    }

    let working = |cell: &&str| {
        ctx.cells.is_alive(cell) && !ctx.cells.runs_plain_shell(cell) && team.statuses.get(cell).as_deref() != Some("exited")
    };
    if let Some(cell) = last.filter(|cell| belongs(&state, cell, project_id, profile_id)).filter(working) {
        queue(ctx, cell, prompt, id, keep)?;
        return Ok(ToCell { cell: cell.into(), is_new: false });
    }

    if team.missing_cli(profile_id).is_some() {
        return Err(NOT_INSTALLED.into());
    }
    let name = utf16::slice(name.trim(), 0, CELL_NAME_UNITS);
    let cells = json!([{ "profileId": profile_id, "name": name.trim(), "prompt": prompt }]);
    let (op, args) = match free_grid(project) {
        Some(grid) => ("add_agents", json!({ "projectId": project_id, "gridId": grid, "cells": cells })),
        None => {
            let name = translate(&language(&state), GRID_NAME, &[]);
            ("create_grid", json!({ "projectId": project_id, "name": name, "cells": cells }))
        }
    };
    // No actor: the user turned the routine on or started the workflow.
    let answer = team.execute_op(op, args, None, None).await.map_err(|error| error.describe())?;
    let cell = answer.pointer("/cellIds/0").and_then(Value::as_str).ok_or("The team service made no cell.")?;
    Ok(ToCell { cell: cell.into(), is_new: true })
}

/// Puts the prompt in the queue of the cell, which sends it when the agent is ready for it. With `keep` it is still there after
/// a restart of unimux, for a prompt that nobody sends again then.
pub(super) fn queue(ctx: &AppContext, cell: &str, prompt: &str, id: &str, keep: bool) -> Result<(), String> {
    if utf16::len(prompt) > model::QUEUE_MAX_TEXT {
        return Err(TOO_LONG.into());
    }
    let add = |state: &Value| {
        let (_, _, found) = model::find(state, cell).ok_or(QUEUE_FULL)?;
        let current = found.get("promptQueue");
        // `auto`: also sent to an agent that sits at its first prompt, as after a restart of unimux. Nobody is there to do it.
        let mut next = model::enqueue_prompt(current, prompt, id, true);
        if next.as_ref() == current {
            return Err(QUEUE_FULL.into());
        }
        let items = next.as_mut().and_then(|queue| queue["items"].as_array_mut());
        if let Some(added) = items.and_then(|items| items.last_mut()).filter(|_| keep) {
            added["keep"] = json!(true);
        }
        let mut state = state.clone();
        model::update_cell(&mut state, cell, &[("promptQueue", next)]);
        Ok(state)
    };
    ctx.state.change(add, None, false).map(drop)
}

/// The CLI of a profile whose usage has limits; none for a plain shell.
pub fn cli_of(state: &Value, profile_id: &str) -> Option<String> {
    let cli = model::text(profile(state, profile_id)?, "cli")?;
    (cli != "shell").then(|| cli.to_string())
}

fn project<'a>(state: &'a Value, id: &str) -> Option<&'a Value> {
    model::list(state, "projects").iter().find(|project| model::id(project) == id)
}

fn profile<'a>(state: &'a Value, id: &str) -> Option<&'a Value> {
    model::list(state, "profiles").iter().find(|profile| model::id(profile) == id)
}

/// The routine may have got another project or profile since, and the user may have moved the cell or closed it.
fn belongs(state: &Value, cell: &str, project_id: &str, profile_id: &str) -> bool {
    model::find(state, cell).is_some_and(|(project, _, cell)| {
        model::id(&project) == project_id && model::text(&cell, "profileId") == Some(profile_id)
    })
}

/// The grid of the automations with room for one more cell. The user may have changed the language since it was made.
fn free_grid(project: &Value) -> Option<&str> {
    let keys = [GRID_NAME].into_iter().chain(OLD_GRID_NAMES);
    let names: Vec<String> = keys.flat_map(|key| LANGUAGES.map(|language| translate(language, key, &[]))).collect();
    let grids = model::list(project, "tabs").iter();
    let mut free = grids.filter(|grid| {
        let name = model::text(grid, "name");
        names.iter().any(|known| name == Some(known)) && model::list(grid, "cells").len() < CELLS_PER_GRID
    });
    free.next().map(model::id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn grid(id: &str, name: &str, cells: usize) -> Value {
        json!({ "id": id, "name": name, "cells": vec![json!({ "id": "c", "profileId": "claude" }); cells] })
    }

    #[test]
    fn the_grid_is_found_in_any_language_and_only_with_room() {
        let free = |tabs: Value| free_grid(&json!({ "tabs": tabs })).map(str::to_string);
        assert_eq!(free(json!([grid("a", "Work", 1)])), None);
        assert_eq!(free(json!([grid("a", "Harmonogram", 20), grid("b", "Schedule", 3)])).as_deref(), Some("b"));
        assert_eq!(free(json!([grid("a", "Automatyzacje", 20)])), None);
        assert_eq!(free(json!([grid("a", "Automations", 1)])).as_deref(), Some("a"));
        assert_eq!(free(json!([grid("a", "Workflows", 1)])).as_deref(), Some("a"), "one from before");
    }

    #[test]
    fn a_title_has_the_local_time() {
        let title = title_at(" Raport ", 1_800_000_000_000);
        assert!(title.starts_with("Raport 2027-01-1"), "{title}");
        assert_eq!(title.len(), "Raport 2027-01-15 08:00".len());
    }

    #[test]
    fn a_shell_has_no_usage_limit() {
        let state = json!({ "profiles": [{ "id": "a", "cli": "codex" }, { "id": "b", "cli": "shell" }] });
        assert_eq!(cli_of(&state, "a").as_deref(), Some("codex"));
        assert_eq!((cli_of(&state, "b"), cli_of(&state, "gone")), (None, None));
    }
}
