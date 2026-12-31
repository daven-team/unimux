//! `routines`: the schedule of the caller's project, over the [`RoutineService`] of the Automations page. The user agrees to
//! every change with the change in front of them. A check script and full access are only the user's to give. Also the app's
//! side of the tools that end a quiet run and answer a workflow step ([`AutomationTools`]).

use std::fmt::Write;
use std::sync::{Arc, Weak};

use serde::Deserialize;
use serde_json::{Value, json};
use unimux_catalog::CatalogStore;
use unimux_chat::adapter::PermissionLevel;
use unimux_core::i18n::translate;
use unimux_mcp::apptools::registry::{
    CONFIRM_AUTOMATION_RUN_FULL, CONFIRM_ROUTINE_BOTH_FULL, CONFIRM_ROUTINE_CHANGE_FULL, CONFIRM_ROUTINE_CREATE_FULL,
    CONFIRM_ROUTINE_PROFILE_FULL, CONFIRM_ROUTINE_RUN_BOTH, CONFIRM_ROUTINE_RUN_FOLLOWED,
};
use unimux_mcp::apptools::{Gate, THREAD_ACTOR_PREFIX};
use unimux_mcp::automation_tools::AutomationToolBridge;
use unimux_mcp::tools::BoxFuture;
use unimux_mcp::{AppCall, ConfirmText, OpError};
use unimux_routines::{
    Agreed, CellMode, MissedPolicy, Routine, RoutineTarget, Schedule, Trigger, Workflow, clock_text, next_due, time_at, validate,
};

use super::caller::caller_of;
use super::pause::{self, Needs};
use super::workflows::{full_followers, names_of};
use super::{AppBridge, agents, not_implemented};
use crate::commands::os::language;
use crate::context::AppContext;
use crate::routines::{RoutineService, agreed, cli_of, routines_on, shown};

const NO_PROJECT: &str = "You have no project.";
/// Where automations are listed. It names no page: the user is asked in the chat when it matters.
pub(super) const OFF: &str = "Nothing starts by itself until the user resumes the automations.";
/// What was made or changed is there, and the user did not want to resume them now.
pub(super) const SAVED: &str = "Saved. It starts once the user resumes the automations.";
/// The key of what the question of the first automation says: allowing it lets all of them run (`WAKES` in
/// `src/renderer/src/routines/automations.ts`).
pub(super) const WAKES: &str = "unimux uruchomi agenta sam, gdy jest włączony. Zużywa to Twoją subskrypcję.";
const NOTHING: &str = "Give at least one field to change.";
const CHANGED: &str = "The routine changed meanwhile. List the routines again.";
const NOT_REMOVED: &str = "The schedule could not be saved.";
const NO_TARGET: &str = "Give agentRef or profileId.";
const TWO_TARGETS: &str = "agentRef goes without profileId and cellMode.";
const NO_PROFILE: &str = "cellMode goes with profileId.";
const QUIET_CELL: &str = "quiet goes with agentRef: a run in a cell always shows.";
const NEVER: &str = "This schedule never comes due.";
const CLOSING: &str = "unimux is closing.";
const BAD_AT: &str = "at must be like 2027-01-04T09:00, in the time zone of the routine.";

/// The kinds of a schedule with the fields each one needs.
const SCHEDULES: [(&str, &[&str]); 8] = [
    ("hourly", &["minute"]),
    ("daily", &["time"]),
    ("weekdays", &["time"]),
    ("weekly", &["day", "time"]),
    ("monthly", &["day", "time"]),
    ("interval", &["minutes"]),
    ("once", &["at"]),
    ("cron", &["cron"]),
];
/// The fields that a routine has under the same name.
const PLAIN: [&str; 8] = ["name", "prompt", "enabled", "timezone", "missedPolicy", "limitPolicy", "quiet", "maxRunsPerDay"];

pub async fn run(bridge: Arc<AppBridge>, call: AppCall) -> Result<Value, OpError> {
    let project = own_project(&bridge, &call).await?;
    let service = service_of(&bridge).await?;
    match call.action.as_str() {
        "list" => {
            let on = !Needs::Clock.held(&bridge.state());
            let own = service.engine.list().into_iter().filter(|routine| project_of(routine) == project);
            let mut answer = json!({ "on": on, "routines": own.map(|r| view(&service, &r, on)).collect::<Vec<_>>() });
            if !on {
                answer["note"] = json!(OFF);
            }
            Ok(answer)
        }
        "create" | "update" => {
            let before = named_routine(&service, &call, &project)?;
            if before.as_ref().is_some_and(|before| !call.pinned.is_null() && call.pinned != json!(before.updated_at)) {
                return Err(OpError::message(CHANGED));
            }
            let draft = drafted(&bridge, &service, &call, &project, before.as_ref()).await?;
            let wakes = before.is_none() && draft.enabled && agreed_to_wake(&bridge, &call, &service);
            let s = service.clone();
            let saved = blocking(move || s.save(draft)).await?.map_err(|key| english(&key))?;
            if before.is_none() {
                tell_made(&bridge, &call, &saved.id);
            }
            if wakes {
                wake(&bridge)?;
            }
            let mut answer = json!({ "routineId": saved.id, "schedule": schedule_text(&saved) });
            // It is saved, whatever becomes of the question.
            if saved.enabled && pause::resume(&bridge, &call, Needs::Clock).await.is_err() {
                answer["note"] = json!(SAVED);
            } else if let Some(at) = next_due(&saved, service.now()) {
                answer["nextRun"] = json!(clock_text(&saved.timezone, at));
            }
            Ok(answer)
        }
        "delete" => {
            let id = existing(&service, &call, &project)?.id;
            let (s, gone) = (service.clone(), id.clone());
            if !blocking(move || s.remove(&gone)).await? {
                return Err(OpError::message(NOT_REMOVED));
            }
            Ok(json!({ "deleted": true, "routineId": id }))
        }
        "runNow" => {
            let routine = existing(&service, &call, &project)?;
            let Some(agreed) = agreed_to_run(&bridge, &call, &service, &routine).await? else {
                return Ok(json!({ "denied": true }));
            };
            if existing(&service, &call, &project)? != routine {
                return Err(OpError::message(CHANGED));
            }
            let id = routine.id;
            let run_id = service.engine.run_now_for_agent(&id, agreed).await.map_err(|reason| english(&reason))?;
            let run = service.engine.history(&id).into_iter().find(|run| run.id == run_id);
            let mut answer = json!({ "runId": run_id });
            if let Some(run) = run.map(|run| json!(run)) {
                for key in ["status", "threadId", "cellId"].into_iter().filter(|key| !run[*key].is_null()) {
                    answer[key] = run[key].clone();
                }
            }
            Ok(answer)
        }
        _ => Err(not_implemented()),
    }
}

/// The question and the Activity entry name the routine; the question shows what changes. What cannot be saved is refused
/// before the user is asked.
pub async fn describe(bridge: &AppBridge, call: &AppCall, text: ConfirmText) -> Result<ConfirmText, OpError> {
    let project = own_project(bridge, call).await?;
    let service = service_of(bridge).await?;
    let before = named_routine(&service, call, &project)?;
    // Said before the user ends a pause for it.
    if call.action == "runNow"
        && let Some(refused) = before.as_ref().and_then(|routine| service.engine.refusal(&routine.id))
    {
        return Err(english(refused));
    }
    if !matches!(call.action.as_str(), "create" | "update") {
        return Ok(ConfirmText { target: before.map_or(text.target, |routine| routine.name), ..text });
    }
    let after = drafted(bridge, &service, call, &project, before.as_ref()).await?;
    let state = bridge.state();
    let text_of = |routine: &Routine| whole_text(&state, routine);
    let diff = CatalogStore::text_diff(&before.as_ref().map(text_of).unwrap_or_default(), &text_of(&after));
    let profile = match &after.target {
        RoutineTarget::Cell { profile_id, .. } if agreed::has_full_access(&state, profile_id) => {
            Some(profile_name(&state, profile_id))
        }
        _ => None,
    };
    let wakes = before.is_none() && after.enabled && would_wake(&state, &service);
    let pinned = before.as_ref().map_or(Value::Null, |routine| json!(routine.updated_at));
    // A new routine has none yet.
    let followers = match &before {
        Some(routine) => full_followers(bridge, &service, &project, &Trigger::Routine(routine.id.clone())).await?,
        None => Vec::new(),
    };
    let is_new = before.is_none();
    let target = before.map_or(after.name, |routine| routine.name);
    let mut question = ConfirmText { target, ..text }.with_diff(diff).pin(pinned);
    question.action_key = match (&profile, followers.is_empty()) {
        (None, true) => question.action_key,
        (None, false) => CONFIRM_ROUTINE_CHANGE_FULL,
        (Some(_), true) if is_new => CONFIRM_ROUTINE_CREATE_FULL,
        (Some(_), true) => CONFIRM_ROUTINE_PROFILE_FULL,
        (Some(_), false) => CONFIRM_ROUTINE_BOTH_FULL,
    };
    if let Some(profile) = profile {
        question = question.with("profile", profile);
    }
    if !followers.is_empty() {
        question = question.with("workflows", names_of(bridge, &followers, &project));
    }
    Ok(if wakes { says_it_wakes(question) } else { question })
}

/// Whether saving an automation that starts by itself lets them all run: they are off and no other one would wake with it.
/// The page has the same rule (`wakesWith` in `src/renderer/src/routines/automations.ts`).
pub(super) fn would_wake(state: &Value, service: &RoutineService) -> bool {
    !routines_on(state)
        && !service.engine.list().iter().any(|routine| routine.enabled)
        && service.workflows.store.list(None).iter().all(|workflow| workflow.trigger == Trigger::Manual)
}

/// The question of an automation that [`would_wake`] says so, and the run looks for that promise.
pub(super) fn says_it_wakes(question: ConfirmText) -> ConfirmText {
    question.note(WAKES, []).pin(json!(WAKES))
}

/// The user allowed a question that said it, and it still holds: an agent alone wakes nothing.
pub(super) fn agreed_to_wake(bridge: &AppBridge, call: &AppCall, service: &RoutineService) -> bool {
    call.pinned == json!(WAKES) && would_wake(&bridge.state(), service)
}

/// Tells the page which chat made the automation `id`, so that it knows whose request is done.
pub(super) fn tell_made(bridge: &AppBridge, call: &AppCall, id: &str) {
    if let Some(thread) = call.cell.strip_prefix(THREAD_ACTOR_PREFIX) {
        (bridge.emit)("routines:changed", json!({ "id": id, "threadId": thread }));
    }
}

/// Turns the automations on; true when that is done.
pub(super) fn wake(bridge: &AppBridge) -> Result<bool, OpError> {
    let on = |state: &Value| {
        let mut next = state.clone();
        let settings = next.get_mut("settings").and_then(Value::as_object_mut).ok_or("unchanged")?;
        settings.insert("routinesEnabled".into(), json!(true));
        Ok(next)
    };
    Ok(bridge.ctx()?.state.change(on, None, false).is_ok())
}

/// Whether a `runNow` asks the user, see [`agreed_to_run`].
pub(super) async fn run_asks(bridge: &AppBridge, call: &AppCall) -> Result<bool, OpError> {
    let project = own_project(bridge, call).await?;
    let service = service_of(bridge).await?;
    let Some(routine) = named_routine(&service, call, &project)? else { return Ok(false) };
    let (own, followers) = set_off(bridge, &service, &routine).await?;
    Ok(!own.full_access.is_empty() || !followers.is_empty())
}

/// What a run of the routine sets off: the routine itself, and the workflows with full access that start after it.
async fn set_off(
    bridge: &AppBridge,
    service: &Arc<RoutineService>,
    routine: &Routine,
) -> Result<(Agreed, Vec<(Agreed, Workflow)>), OpError> {
    let (ctx, own) = (bridge.ctx()?, routine.clone());
    let own = blocking(move || agreed::of_routine(&ctx, &own)).await?;
    let mut followers = full_followers(bridge, service, project_of(routine), &Trigger::Routine(routine.id.clone())).await?;
    if let RoutineTarget::Workflow { workflow_id, .. } = &routine.target
        && let Some(workflow) = service.workflows.store.get(workflow_id)
    {
        // The one it starts itself: its steps ask for the consent of the workflow.
        let (ctx, its) = (bridge.ctx()?, workflow.clone());
        let agreed = blocking(move || agreed::of_workflow(&ctx, &its)).await?;
        if !agreed.full_access.is_empty() && followers.iter().all(|(_, known)| known.id != workflow.id) {
            followers.push((agreed, workflow));
        }
    }
    Ok((own, followers))
}

/// What the user agreed to for a run that an agent starts: the routine when its agent has full access and the workflows that
/// follow it, in one question. `None` when they refused.
async fn agreed_to_run(
    bridge: &AppBridge,
    call: &AppCall,
    service: &Arc<RoutineService>,
    routine: &Routine,
) -> Result<Option<Vec<Agreed>>, OpError> {
    let before = set_off(bridge, service, routine).await?;
    let (own, followers) = &before;
    let key = match (own.full_access.is_empty(), followers.is_empty()) {
        (true, true) => None,
        (false, true) => Some(CONFIRM_AUTOMATION_RUN_FULL),
        (true, false) => Some(CONFIRM_ROUTINE_RUN_FOLLOWED),
        (false, false) => Some(CONFIRM_ROUTINE_RUN_BOTH),
    };
    let question = key.map(|key| {
        let question = ConfirmText::new(key, routine.name.clone()).with_prompt(&routine.prompt);
        match followers.is_empty() {
            true => question,
            false => question.with("workflows", names_of(bridge, followers, project_of(routine))),
        }
    });
    if !bridge.ask_if(call, Gate::AlwaysConfirm, question).await? {
        return Ok(None);
    }
    if set_off(bridge, service, routine).await? != before {
        return Err(OpError::message(CHANGED));
    }
    let (own, followers) = before;
    Ok(Some(followers.into_iter().map(|(agreed, _)| agreed).chain([own]).collect()))
}

pub(super) async fn own_project(bridge: &AppBridge, call: &AppCall) -> Result<String, OpError> {
    caller_of(bridge, &call.cell).await.and_then(|caller| caller.project_id).ok_or_else(|| OpError::message(NO_PROJECT))
}

/// The routines read and write their file, so not on an async worker.
pub(super) async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, OpError> {
    tokio::task::spawn_blocking(f).await.map_err(|_| OpError::message("The routines stopped."))
}

pub(super) async fn service_of(bridge: &AppBridge) -> Result<Arc<RoutineService>, OpError> {
    let ctx = bridge.ctx()?;
    blocking(move || RoutineService::ensure(&ctx)).await
}

/// The words of the user's messages, for an agent.
pub(super) fn english(key: &str) -> OpError {
    OpError::message(translate("en", shown(key), &[]))
}

pub(super) fn arg<'a>(call: &'a AppCall, key: &str) -> Option<&'a str> {
    call.args.get(key).and_then(Value::as_str)
}

/// The routine that `routineId` names, `None` without that field.
fn named_routine(service: &RoutineService, call: &AppCall, project: &str) -> Result<Option<Routine>, OpError> {
    if arg(call, "routineId").is_none() { Ok(None) } else { existing(service, call, project).map(Some) }
}

/// A routine of another project counts as not there.
fn existing(service: &RoutineService, call: &AppCall, project: &str) -> Result<Routine, OpError> {
    let id = arg(call, "routineId").unwrap_or_default();
    let found = service.engine.list().into_iter().find(|routine| routine.id == id && project_of(routine) == project);
    found.ok_or_else(|| OpError::message(format!("Routine not found: {id}. Routine IDs come from routines list.")))
}

pub(crate) fn project_of(routine: &Routine) -> &str {
    routine.target.project_id()
}

// ---- what agents and the user read ----

fn view(service: &RoutineService, routine: &Routine, on: bool) -> Value {
    let mut view = json!({
        "routineId": routine.id,
        "name": routine.name,
        "enabled": routine.enabled,
        "prompt": routine.prompt,
        "schedule": schedule_text(routine),
        "timezone": routine.timezone,
    });
    match &routine.target {
        RoutineTarget::Agent { agent_ref, .. } => view["agentRef"] = json!(agent_ref),
        RoutineTarget::Cell { profile_id, cell_mode, .. } => {
            (view["profileId"], view["cellMode"]) = (json!(profile_id), json!(cell_mode));
        }
        RoutineTarget::Workflow { workflow_id, .. } => view["workflowId"] = json!(workflow_id),
    }
    let clock = |at: i64| json!(clock_text(&routine.timezone, at));
    if let Some(at) = next_due(routine, service.now()).filter(|_| on) {
        view["nextRun"] = clock(at);
    }
    if let Some(run) = service.engine.history(&routine.id).pop() {
        view["lastRun"] = json!({ "status": run.status, "at": clock(run.started_at.unwrap_or(run.due_at)) });
        if let Some(reason) = &run.reason {
            view["lastRun"]["reason"] = json!(translate("en", shown(reason), &[]));
        }
    }
    view
}

fn schedule_text(routine: &Routine) -> String {
    const DAYS: [&str; 7] = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    match &routine.schedule {
        Schedule::Hourly { minute } => format!("every hour at minute {minute}"),
        Schedule::Daily { time } => format!("every day at {time}"),
        Schedule::Weekdays { time } => format!("Monday to Friday at {time}"),
        Schedule::Weekly { day, time } => format!("every {} at {time}", DAYS.get(usize::from(*day)).unwrap_or(&"week")),
        Schedule::Monthly { day, time } => format!("every month on day {day} at {time}"),
        Schedule::Interval { minutes, .. } => format!("every {minutes} minutes"),
        Schedule::Once { at } => format!("once at {}", clock_text(&routine.timezone, *at)),
        Schedule::Cron { expr } => format!("cron {expr}"),
        Schedule::Webhook => "when its webhook is called".into(),
    }
}

/// A routine as the question compares it.
fn whole_text(state: &Value, routine: &Routine) -> String {
    let target = match &routine.target {
        RoutineTarget::Agent { agent_ref, .. } => format!("agentRef: {agent_ref}"),
        RoutineTarget::Cell { profile_id, cell_mode, .. } => {
            format!("profile: {} ({})", profile_text(state, profile_id), word(cell_mode))
        }
        RoutineTarget::Workflow { workflow_id, .. } => format!("workflow: {workflow_id}"),
    };
    let mut text = format!("name: {}\n{target}\nschedule: {}\n", routine.name, schedule_text(routine));
    let _ = write!(
        text,
        "timezone: {}\nenabled: {}\nmissedPolicy: {}\nlimitPolicy: {}\nquiet: {}\nmaxRunsPerDay: {}\n\n{}\n",
        routine.timezone,
        routine.enabled,
        word(&routine.missed_policy),
        word(&routine.limit_policy),
        routine.quiet,
        routine.max_runs_per_day,
        routine.prompt.trim_end(),
    );
    text
}

/// The profile by the name the user knows, with its id only where another one has the same name.
pub(super) fn profile_name(state: &Value, profile_id: &str) -> String {
    let profiles = || state["profiles"].as_array().into_iter().flatten();
    let name_of = |profile: &Value| profile["name"].as_str().unwrap_or_default().split_whitespace().collect::<Vec<_>>().join(" ");
    let name = profiles().find(|profile| profile["id"] == *profile_id).map(name_of).unwrap_or_default();
    match profiles().filter(|profile| name_of(profile) == name).count() {
        _ if name.is_empty() => profile_id.to_string(),
        1 => name,
        _ => format!("{name} ({profile_id})"),
    }
}

/// The profile in the text of a question, which says when its CLI asks nobody.
pub(super) fn profile_text(state: &Value, profile_id: &str) -> String {
    let name = profile_name(state, profile_id);
    if agreed::has_full_access(state, profile_id) {
        return format!("{name}, {}", translate(&language(state), "Pełny dostęp", &[]));
    }
    name.to_string()
}

/// The name of an enum's value in the fields of the tool.
fn word(value: &impl serde::Serialize) -> String {
    json!(value).as_str().unwrap_or_default().to_string()
}

// ---- the routine a call asks for ----

/// `before` (or a new routine) with the fields of the call, checked.
async fn drafted(
    bridge: &AppBridge,
    service: &RoutineService,
    call: &AppCall,
    project: &str,
    before: Option<&Routine>,
) -> Result<Routine, OpError> {
    let now = service.now();
    let mut draft = before.map_or_else(|| json!({ "id": "", "enabled": true }), |routine| json!(routine));
    for key in PLAIN {
        if let Some(value) = call.args.get(key) {
            draft[key] = value.clone();
        }
    }
    let target = target_for(call, project, before.map(|routine| &routine.target))?;
    if matches!(target, RoutineTarget::Cell { .. }) {
        if call.args.get("quiet") == Some(&Value::Bool(true)) {
            return Err(OpError::message(QUIET_CELL));
        }
        draft["quiet"] = json!(false);
    }
    draft["target"] = json!(target);
    let timezone = draft["timezone"].as_str().unwrap_or(unimux_routines::model::LOCAL_ZONE);
    let schedule = schedule_for(call, before.map(|routine| &routine.schedule), timezone, now)?;
    // As in the form of the page: what comes once a day or less often is not lost because the computer was off.
    if before.is_none() && draft["missedPolicy"].is_null() && is_rare(&schedule) {
        draft["missedPolicy"] = json!(MissedPolicy::RunOnce);
    }
    draft["schedule"] = json!(schedule);
    let draft = Routine::deserialize(draft).map_err(|e| OpError::message(format!("Invalid arguments - {e}")))?;

    validate(&draft).map_err(|key| english(&key))?;
    let same = |part: fn(&Routine, &Routine) -> bool| before.is_some_and(|before| part(before, &draft));
    if same(|a, b| a == b) {
        return Err(OpError::message(NOTHING));
    }
    if !same(|a, b| a.schedule == b.schedule) && draft.enabled && next_due(&draft, now).is_none() {
        return Err(OpError::message(NEVER));
    }
    // Who gets which prompt. A routine whose agent is gone can still be turned off.
    if !same(|a, b| a.target == b.target && a.prompt == b.prompt) {
        check_target(bridge, &draft.target).await?;
    }
    Ok(draft)
}

/// Once a day or less often.
fn is_rare(schedule: &Schedule) -> bool {
    matches!(schedule, Schedule::Daily { .. } | Schedule::Weekdays { .. } | Schedule::Weekly { .. } | Schedule::Monthly { .. })
}

fn target_for(call: &AppCall, project: &str, before: Option<&RoutineTarget>) -> Result<RoutineTarget, OpError> {
    let mode = call.args.get("cellMode").and_then(|mode| CellMode::deserialize(mode).ok());
    let project_id = project.to_string();
    match (arg(call, "agentRef"), arg(call, "profileId")) {
        (Some(agent), None) if mode.is_none() => Ok(RoutineTarget::Agent { agent_ref: agent.into(), project_id }),
        (Some(_), _) => Err(OpError::message(TWO_TARGETS)),
        (None, None) if mode.is_none() => before.cloned().ok_or_else(|| OpError::message(NO_TARGET)),
        (None, profile) => {
            let (old_profile, old_mode) = match before {
                Some(RoutineTarget::Cell { profile_id, cell_mode, .. }) => (Some(profile_id.as_str()), Some(*cell_mode)),
                _ => (None, None),
            };
            let profile_id = profile.or(old_profile).ok_or_else(|| OpError::message(NO_PROFILE))?.into();
            Ok(RoutineTarget::Cell { project_id, profile_id, cell_mode: mode.or(old_mode).unwrap_or(CellMode::Reuse) })
        }
    }
}

/// The schedule of the call. Without `scheduleKind` the kind of `before` stays, and so do its values the call leaves out.
fn schedule_for(call: &AppCall, before: Option<&Schedule>, timezone: &str, now: i64) -> Result<Schedule, OpError> {
    let refuse = |text: String| Err(OpError::message(text));
    let is_given = |field: &&str| call.args.get(*field).is_some();
    // An agent cannot make one, and leaves the one of the user as it is.
    if before == Some(&Schedule::Webhook)
        && !["scheduleKind"].iter().chain(SCHEDULES.iter().flat_map(|(_, fields)| fields.iter())).any(is_given)
    {
        return Ok(Schedule::Webhook);
    }
    let old = json!(before);
    let wanted = arg(call, "scheduleKind").or(old["kind"].as_str()).unwrap_or_default();
    let Some((kind, fields)) = SCHEDULES.into_iter().find(|(kind, _)| *kind == wanted) else {
        return refuse("Give scheduleKind.".into());
    };
    let mut all = SCHEDULES.iter().flat_map(|(_, fields)| fields.iter());
    if let Some(stray) = all.find(|field| call.args.get(**field).is_some() && !fields.contains(field)) {
        return refuse(format!("{stray} does not go with scheduleKind {kind}."));
    }
    // An interval counts from its anchor, the others do not read it.
    let mut schedule = if old["kind"] == kind { old } else { json!({ "kind": kind, "anchor": now }) };
    for field in fields {
        let key = if *field == "cron" { "expr" } else { field };
        match call.args.get(*field) {
            Some(at) if *field == "at" => {
                let at = time_at(timezone, at.as_str().unwrap_or_default());
                schedule[key] = json!(at.ok_or_else(|| OpError::message(BAD_AT))?);
            }
            Some(value) => schedule[key] = value.clone(),
            None if schedule[key].is_null() => return refuse(format!("scheduleKind {kind} needs {field}.")),
            None => {}
        }
    }
    Schedule::deserialize(schedule).map_err(|e| OpError::message(format!("Invalid arguments - {e}")))
}

/// What an agent may set to work on its own: an agent that exists and asks for permissions, or a CLI that is no shell (a
/// prompt would be a command there).
pub(super) async fn check_target(bridge: &AppBridge, target: &RoutineTarget) -> Result<(), OpError> {
    match target {
        RoutineTarget::Agent { agent_ref, .. } => {
            if agents::launch_of(bridge, agent_ref, None).await?.permission == PermissionLevel::Full {
                return Err(OpError::message(agents::FULL_ACCESS));
            }
        }
        RoutineTarget::Cell { profile_id, .. } => {
            if cli_of(&bridge.state(), profile_id).is_none() {
                let text = format!("No agent profile {profile_id}. Profile IDs come from get_context {{profiles:true}}.");
                return Err(OpError::message(text));
            }
        }
        // Only the user chooses one.
        RoutineTarget::Workflow { .. } => {}
    }
    Ok(())
}

// ---- the tools of the runs ----

/// The app's side of the tools that the threads of automation have. Holds the context weakly: the MCP server is a static.
pub struct AutomationTools {
    ctx: Weak<AppContext>,
}

impl AutomationTools {
    pub fn new(ctx: &Arc<AppContext>) -> Arc<AutomationTools> {
        Arc::new(AutomationTools { ctx: Arc::downgrade(ctx) })
    }
}

impl AutomationToolBridge for AutomationTools {
    fn routine_no_update(&self, run_id: &str) -> BoxFuture<'static, Value> {
        let (ctx, run_id) = (self.ctx.clone(), run_id.to_string());
        Box::pin(async move {
            let Some(ctx) = ctx.upgrade() else { return json!({ "error": CLOSING }) };
            match blocking(move || RoutineService::ensure(&ctx).no_update(&run_id)).await {
                Ok(Ok(())) => json!({ "ok": true }),
                Ok(Err(why)) => json!({ "error": why }),
                Err(error) => json!({ "error": error.describe() }),
            }
        })
    }

    fn workflow_answer(&self, run_id: &str, step_id: &str, values: Value) -> BoxFuture<'static, Value> {
        let (ctx, run_id, step_id) = (self.ctx.clone(), run_id.to_string(), step_id.to_string());
        Box::pin(async move {
            let Some(ctx) = ctx.upgrade() else { return json!({ "error": CLOSING }) };
            let answer = blocking(move || RoutineService::ensure(&ctx).workflows.answer(&run_id, &step_id, values)).await;
            answer.unwrap_or_else(|error| json!({ "error": error.describe() }))
        })
    }
}

#[cfg(test)]
#[path = "routines_tests.rs"]
mod tests;
