//! `workflows`: the workflows of the caller's project and their runs, over [`RoutineService`] like the Workflows page. The user
//! agrees to a new workflow with every step of it in front of them. An approval is only the user's to answer, so nothing here
//! does; the scripts of the steps ask the user themselves when they run. A run takes only the declared inputs, as data for the
//! agents of the steps, and the user agrees to one that has an agent with full access.

use std::collections::BTreeMap;
use std::sync::Arc;

use serde::Deserialize;
use serde_json::{Value, json};
use unimux_catalog::CatalogStore;
use unimux_core::i18n::translate;
use unimux_mcp::apptools::Gate;
use unimux_mcp::apptools::registry::{CONFIRM_WORKFLOW_CREATE_FULL, CONFIRM_WORKFLOW_RUN_FULL};
use unimux_mcp::{AppCall, ConfirmText, OpError};
use unimux_routines::{
    Agreed, CellMode, PromptTarget, RoutineTarget, RunState, Step, Trigger, WaitsFor, Workflow, WorkflowRunState,
    validate_workflow,
};

use super::routines::{
    OFF, arg, blocking, check_target, english, own_project, profile_name, profile_text, project_of, service_of,
};
use super::{AppBridge, not_implemented};
use crate::routines::agreed::{self, targets};
use crate::routines::workflows::BUSY;
use crate::routines::{RoutineService, routines_on, shown};

const BAD_TRIGGER: &str = "trigger must be manual, routine:<routineId> or wait:<name>.";
const INPUTS_NEED_MANUAL: &str = "inputs are only for the trigger manual: nothing gives them to the other runs.";
const PAUSE_END: &str = "The run waits until the user ends the pause of automation.";
const LIMIT_RESET: &str = "The agent of this step waits for the reset of its usage limit.";
const CHANGED: &str = "The workflow changed while the user was asked. Run it again.";
const FOLLOWERS_CHANGED: &str = "What starts with this changed while the user was asked. Do it again.";
const USERS_TURN: &str = "The run waits for the user, who answers the approval in unimux.";

pub async fn run(bridge: Arc<AppBridge>, call: AppCall) -> Result<Value, OpError> {
    let project = own_project(&bridge, &call).await?;
    let service = service_of(&bridge).await?;
    let on = routines_on(&bridge.state());
    match call.action.as_str() {
        "list" => {
            let own = service.workflows.store.list(Some(&project));
            let mut answer = json!({ "workflows": own.iter().map(|w| view(&service, w)).collect::<Vec<_>>() });
            if !on && own.iter().any(|w| w.trigger != Trigger::Manual) {
                answer["note"] = json!(OFF);
            }
            Ok(answer)
        }
        "status" => {
            let id = arg(&call, "runId").unwrap_or_default();
            let run = service.workflows.runner.run(id).filter(|run| run.project_id == project);
            let run = run.ok_or_else(|| OpError::message(format!("Run not found: {id}. Run IDs come from run and list.")))?;
            Ok(status_of(&run))
        }
        "run" => {
            let workflow = existing(&service, &call, &project)?;
            let vars = vars_of(&call, &workflow)?;
            let full = async || {
                let (ctx, workflow) = (bridge.ctx()?, workflow.clone());
                blocking(move || agreed::of_workflow(&ctx, &workflow)).await
            };
            let agreed = full().await?;
            let mut question = None;
            if !agreed.full_access.is_empty() {
                if service.workflows.runner.runs(Some(&workflow.id)).iter().any(WorkflowRunState::is_open) {
                    return Err(english(BUSY));
                }
                let values = vars.iter().flat_map(|(name, value)| value_lines(name, value.as_str().unwrap_or_default(), 0));
                let values: String = values.map(|line| line + "\n").collect();
                let mut text = ConfirmText::new(CONFIRM_WORKFLOW_RUN_FULL, workflow.name.clone());
                if !values.is_empty() {
                    text = text.with_diff(CatalogStore::text_diff("", &values));
                }
                question = Some(text);
            }
            if !bridge.ask_if(&call, Gate::AlwaysConfirm, question).await? {
                return Ok(json!({ "denied": true }));
            }
            if !agreed.full_access.is_empty() && (existing(&service, &call, &project)? != workflow || full().await? != agreed) {
                return Err(OpError::message(CHANGED));
            }
            let started = blocking(move || service.workflows.run_for_agent(&workflow.id, vars, vec![agreed])).await?;
            let run_id = started.map_err(|key| english(&key))?;
            Ok(json!({ "runId": run_id, "note": "It goes on by itself; status {runId} tells how far it is." }))
        }
        "create" => {
            let draft = drafted(&bridge, &service, &call, &project).await?;
            let saved = blocking(move || service.workflows.save(draft)).await?.map_err(|key| english(&key))?;
            let mut answer = json!({ "workflowId": saved.id });
            if !on && saved.trigger != Trigger::Manual {
                answer["note"] = json!(OFF);
            }
            Ok(answer)
        }
        _ => Err(not_implemented()),
    }
}

/// Whether a `run` asks: an agent of the workflow has full access.
pub(super) async fn run_asks(bridge: &AppBridge, call: &AppCall) -> Result<bool, OpError> {
    let project = own_project(bridge, call).await?;
    let workflow = existing(&*service_of(bridge).await?, call, &project)?;
    let ctx = bridge.ctx()?;
    blocking(move || !agreed::of_workflow(&ctx, &workflow).full_access.is_empty()).await
}

/// The question shows the whole workflow. What cannot be saved is refused before the user is asked; the Activity entry of a run
/// names the workflow.
pub async fn describe(bridge: &AppBridge, call: &AppCall, text: ConfirmText) -> Result<ConfirmText, OpError> {
    let project = own_project(bridge, call).await?;
    let service = service_of(bridge).await?;
    if call.action != "create" {
        return Ok(ConfirmText { target: existing(&service, call, &project)?.name, ..text });
    }
    let draft = drafted(bridge, &service, call, &project).await?;
    let state = bridge.state();
    let diff = CatalogStore::text_diff("", &whole_text(&state, &draft));
    let mut profiles: Vec<String> = Vec::new();
    for target in targets(&draft.steps) {
        if let PromptTarget::Cell { profile_id } = target
            && agreed::has_full_access(&state, profile_id)
            && let name = profile_name(&state, profile_id)
            && !profiles.contains(&name)
        {
            profiles.push(name);
        }
    }
    let mut question = ConfirmText { target: draft.name, ..text }.with_diff(diff);
    if !profiles.is_empty() {
        question.action_key = CONFIRM_WORKFLOW_CREATE_FULL;
        question = question.with("profiles", profiles.join(", "));
    }
    Ok(question)
}

/// A workflow of another project counts as not there.
fn existing(service: &RoutineService, call: &AppCall, project: &str) -> Result<Workflow, OpError> {
    let id = arg(call, "workflowId").unwrap_or_default();
    let found = service.workflows.store.get(id).filter(|workflow| workflow.project_id == project);
    found.ok_or_else(|| OpError::message(format!("Workflow not found: {id}. Workflow IDs come from workflows list.")))
}

/// An agent is about to set off `trigger` in `project`: the question of `run`, once for all the workflows that start with it and
/// have an agent with full access. Answers what the user agreed to, which the start compares with what is there then; `None`
/// when they refused.
pub(super) async fn agreed_to_follow(
    bridge: &AppBridge,
    call: &AppCall,
    service: &Arc<RoutineService>,
    project: &str,
    trigger: Trigger,
) -> Result<Option<Vec<Agreed>>, OpError> {
    let now = async || full_followers(bridge, service, project, &trigger).await;
    let before = now().await?;
    if before.is_empty() {
        return Ok(Some(Vec::new()));
    }
    let question = ConfirmText::new(CONFIRM_WORKFLOW_RUN_FULL, names_of(bridge, &before, project));
    if !bridge.ask_text(call, Gate::AlwaysConfirm, question).await? {
        return Ok(None);
    }
    if now().await? != before {
        return Err(OpError::message(FOLLOWERS_CHANGED));
    }
    Ok(Some(before.into_iter().map(|(agreed, _)| agreed).collect()))
}

/// The workflows that start with `trigger` in `project` and have an agent with full access.
pub(super) async fn full_followers(
    bridge: &AppBridge,
    service: &Arc<RoutineService>,
    project: &str,
    trigger: &Trigger,
) -> Result<Vec<(Agreed, Workflow)>, OpError> {
    let (ctx, service, trigger, project) = (bridge.ctx()?, service.clone(), trigger.clone(), project.to_string());
    let full = move || {
        let followers = service.followers(&trigger, &project).into_iter();
        let all = followers.map(|workflow| (agreed::of_workflow(&ctx, &workflow), workflow));
        all.filter(|(agreed, _)| !agreed.full_access.is_empty()).collect::<Vec<_>>()
    };
    blocking(full).await
}

/// The names of the [`full_followers`] for a question.
pub(super) fn names_of(bridge: &AppBridge, followers: &[(Agreed, Workflow)], project: &str) -> String {
    let state = bridge.state();
    let name = |workflow: &Workflow| {
        // The user may not think of another project here.
        let other = super::git::project_of(&state, &workflow.project_id).filter(|_| workflow.project_id != project);
        let other = other.and_then(|other| other.get("name")?.as_str());
        other.map_or_else(|| workflow.name.clone(), |other| format!("{} ({other})", workflow.name))
    };
    followers.iter().map(|(_, workflow)| name(workflow)).collect::<Vec<_>>().join(", ")
}

/// The variables of a `run` call: one for every input of the workflow, and no others.
fn vars_of(call: &AppCall, workflow: &Workflow) -> Result<BTreeMap<String, Value>, OpError> {
    let mut vars = BTreeMap::new();
    for pair in call.args.get("vars").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
        let Some((name, value)) = pair.split_once('=').filter(|(name, _)| !name.trim().is_empty()) else {
            return Err(OpError::message(format!("vars must be like name=value, not \"{pair}\".")));
        };
        vars.insert(name.trim().to_string(), json!(value));
    }
    if let Some(stray) = vars.keys().find(|name| !workflow.inputs.contains(name)) {
        let inputs = if workflow.inputs.is_empty() { "none".to_string() } else { workflow.inputs.join(", ") };
        return Err(OpError::message(format!("The workflow has no input {stray}. Its inputs: {inputs}.")));
    }
    let missing: Vec<&str> = workflow.inputs.iter().map(String::as_str).filter(|name| !vars.contains_key(*name)).collect();
    if !missing.is_empty() {
        return Err(OpError::message(format!("Give vars for the inputs: {}.", missing.join(", "))));
    }
    Ok(vars)
}

// ---- what agents and the user read ----

fn view(service: &RoutineService, workflow: &Workflow) -> Value {
    let mut view =
        json!({ "workflowId": workflow.id, "name": workflow.name, "trigger": workflow.trigger, "inputs": workflow.inputs });
    if let Some(run) = service.workflows.runner.runs(Some(&workflow.id)).first() {
        view["lastRun"] = json!({ "runId": run.run_id, "status": run.status });
    }
    view
}

fn status_of(run: &WorkflowRunState) -> Value {
    let told = |text: &str| json!(translate("en", shown(text), &[]));
    let steps = run.log.iter().map(|record| {
        let mut step = json!({ "stepId": record.step_id, "status": record.status });
        if let Some(output) = &record.output {
            step["output"] = output.clone();
        }
        if let Some(note) = &record.note {
            step["note"] = told(note);
        }
        step
    });
    let mut status = json!({ "runId": run.run_id, "workflowId": run.workflow_id, "status": run.status,
        "steps": steps.collect::<Vec<_>>(), "vars": run.vars });
    if let Some(error) = &run.error {
        status["error"] = told(error);
    }
    match run.waits_for {
        Some(WaitsFor::PauseEnd) => status["note"] = json!(PAUSE_END),
        Some(WaitsFor::LimitReset { .. }) => status["note"] = json!(LIMIT_RESET),
        None if run.status == RunState::WaitingApproval => status["note"] = json!(USERS_TURN),
        None => {}
    }
    status
}

/// A workflow as the question shows it.
fn whole_text(state: &Value, workflow: &Workflow) -> String {
    let mut lines = vec![
        format!("name: {}", workflow.name.split_whitespace().collect::<Vec<_>>().join(" ")),
        format!("trigger: {}", String::from(workflow.trigger.clone())),
    ];
    if !workflow.inputs.is_empty() {
        lines.push(format!("inputs: {}", workflow.inputs.join(", ")));
    }
    if workflow.in_project_folder {
        lines.push("folder: always the project folder".into());
    }
    lines.extend(step_lines(state, &workflow.steps, 0));
    lines.join("\n") + "\n"
}

fn step_lines(state: &Value, steps: &[Step], depth: usize) -> Vec<String> {
    steps.iter().flat_map(|step| step_text(state, step, depth)).collect()
}

/// A step with every field that decides what it does, indented by its depth.
fn step_text(state: &Value, step: &Step, depth: usize) -> Vec<String> {
    let (kind, title, fields): (_, _, Vec<(&str, String)>) = match step {
        Step::Prompt { title, target, template, outputs, .. } => {
            let target = match target {
                PromptTarget::Agent { agent_ref } => ("agentRef", agent_ref.clone()),
                PromptTarget::Cell { profile_id } => ("profile", profile_text(state, profile_id)),
            };
            ("prompt", title, vec![target, ("template", template.clone()), ("outputs", outputs.clone())])
        }
        Step::Condition { title, expr, .. } => ("condition", title, vec![("expr", expr.clone())]),
        Step::Approval { title, text, .. } => ("approval", title, vec![("text", text.clone())]),
        Step::Notify { title, text, .. } => ("notify", title, vec![("text", text.clone())]),
        Step::Script { title, script, output, .. } => {
            ("script", title, vec![("script", json!(script).to_string()), ("output", output.clone().unwrap_or_default())])
        }
        Step::Branch { title, expr, .. } => ("branch", title, vec![("expr", expr.clone())]),
    };
    let indent = "  ".repeat(depth);
    // One line for the title and an indent for every line of a value, so that none can pass for another step.
    let one_line = |text: &str| text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut lines = vec![format!("{indent}- {kind} {}: {}", one_line(step.id()), one_line(title))];
    for (name, value) in fields.iter().filter(|(_, value)| !value.trim().is_empty()) {
        lines.extend(value_lines(name, value, depth).into_iter().map(|line| format!("    {line}")));
    }
    if let Step::Branch { then_steps, else_steps, .. } = step {
        for (name, steps) in [("then", then_steps), ("else", else_steps)].into_iter().filter(|(_, steps)| !steps.is_empty()) {
            lines.push(format!("{indent}  {name}:"));
            lines.extend(step_lines(state, steps, depth + 2));
        }
    }
    lines
}

/// `name: value` with an indent for every further line of the value.
fn value_lines(name: &str, value: &str, depth: usize) -> Vec<String> {
    let indent = "  ".repeat(depth);
    let value = value.trim().lines().collect::<Vec<_>>().join(&format!("\n{indent}  "));
    format!("{indent}{name}: {value}").lines().map(str::to_string).collect()
}

// ---- the workflow a call asks for ----

/// The new workflow of a `create` call, checked.
async fn drafted(bridge: &AppBridge, service: &RoutineService, call: &AppCall, project: &str) -> Result<Workflow, OpError> {
    let trigger = Trigger::deserialize(json!(arg(call, "trigger").unwrap_or_default().trim()));
    let trigger = trigger.map_err(|_| OpError::message(BAD_TRIGGER))?;
    if let Trigger::Routine(id) = &trigger
        && !service.engine.list().iter().any(|routine| routine.id == *id && project_of(routine) == project)
    {
        return Err(OpError::message(format!("Routine not found: {id}. Routine IDs come from routines list.")));
    }
    let bad = |error: serde_json::Error| OpError::message(format!("steps are not valid: {error}. See help workflows."));
    let mut steps: Value = serde_json::from_str(arg(call, "steps").unwrap_or_default()).map_err(bad)?;
    in_project(&mut steps, project);
    let given = call.args.get("inputs").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str);
    let mut inputs: Vec<String> = Vec::new();
    for name in given.map(str::trim) {
        if !name.is_empty() && !inputs.iter().any(|known| known == name) {
            inputs.push(name.into());
        }
    }
    // Only a manual run is asked for them.
    if !inputs.is_empty() && trigger != Trigger::Manual {
        return Err(OpError::message(INPUTS_NEED_MANUAL));
    }
    let draft = Workflow {
        id: String::new(),
        name: arg(call, "name").unwrap_or_default().trim().into(),
        project_id: project.into(),
        version: 0,
        steps: Vec::<Step>::deserialize(steps).map_err(bad)?,
        trigger,
        inputs,
        in_project_folder: false,
        updated_at: 0,
    };
    validate_workflow(&draft).map_err(|key| english(&key))?;
    for target in targets(&draft.steps) {
        let project_id = project.to_string();
        let target = match target.clone() {
            PromptTarget::Agent { agent_ref } => RoutineTarget::Agent { agent_ref, project_id },
            PromptTarget::Cell { profile_id } => RoutineTarget::Cell { project_id, profile_id, cell_mode: CellMode::New },
        };
        check_target(bridge, &target).await?;
    }
    Ok(draft)
}

/// Every script runs in the project of the caller, whatever the steps say.
fn in_project(steps: &mut Value, project: &str) {
    for step in steps.as_array_mut().into_iter().flatten() {
        if let Some(script) = step.get_mut("script").and_then(Value::as_object_mut) {
            script.insert("projectId".into(), json!(project));
        }
        for block in ["thenSteps", "elseSteps"] {
            if let Some(block) = step.get_mut(block) {
                in_project(block, project);
            }
        }
    }
}

#[cfg(test)]
#[path = "workflows_tests.rs"]
mod tests;
