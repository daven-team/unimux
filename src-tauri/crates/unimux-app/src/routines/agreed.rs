//! What the user agrees to when an agent sets off something in which an agent has full access ([`Agreed`]): the routine or the
//! workflow as it is, with everyone of it who asks nobody. The question before (`mcp_app`) and the start read it here, so a
//! start that comes later sees whether that is still what the user saw. Reads the files of the agents, so not on an async
//! worker.

use std::sync::Arc;

use serde_json::Value;
use unimux_chat::policy::permission_for;
use unimux_chat::{AgentLaunchSpec, PermissionLevel};
use unimux_core::i18n::translate;
use unimux_providers::ProviderId;
use unimux_routines::{Agreed, PromptTarget, Routine, RoutineModel, RoutineTarget, Step, Workflow};

use crate::catalog_wiring::resolve_launch;
use crate::commands::os::{NoticeKind, NoticeTarget, language};
use crate::context::AppContext;
use crate::mcp_app::caller::level_of_profile;
use crate::providers::descriptor_of;

use super::starts::NO_AGENT;

/// Polish key of `src/shared/orchestrationMessages.ts`: why something that an agent set off did not start.
pub const NOT_AGREED: &str =
    "Agent nie wystartował: ma tu pełny dostęp, a Twoja zgoda tego nie obejmuje. Możesz uruchomić to ręcznie.";

/// Whether an agent or a CLI of the routine or workflow `id` may start: `full` names it when it asks nobody. `agreed` is `None`
/// when no agent set it off.
pub fn check(agreed: Option<&[Agreed]>, id: &str, version: i64, full: Option<String>) -> Result<(), String> {
    let now = Agreed { id: id.into(), version, full_access: full.into_iter().collect() };
    if agreed.is_none_or(|agreed| Agreed::allows(agreed, &now)) { Ok(()) } else { Err(NOT_AGREED.into()) }
}

/// How a session of the agent starts now, with the model of the routine when it has one, and its name when it asks nobody. A
/// start passes the provider and the level on: read again they could be others than the consent was checked for.
pub async fn launch(
    ctx: &Arc<AppContext>,
    agent_ref: &str,
    model: Option<&RoutineModel>,
) -> Result<(AgentLaunchSpec, Option<String>), String> {
    let (c, agent, model) = (ctx.clone(), agent_ref.to_string(), model.cloned());
    let read = move || {
        let spec = with_model(resolve_launch(&c, &agent, None).ok()?, model.as_ref())?;
        let full = full_name(&c, &spec, &agent);
        Some((spec, full))
    };
    tokio::task::spawn_blocking(read).await.map_err(|e| e.to_string())?.ok_or_else(|| NO_AGENT.to_string())
}

/// `None`: nobody knows the provider of the model.
fn with_model(mut spec: AgentLaunchSpec, model: Option<&RoutineModel>) -> Option<AgentLaunchSpec> {
    if let Some(chosen) = model {
        spec.provider = ProviderId::new(&chosen.provider)?;
        (spec.model, spec.effort) = (chosen.model.clone(), chosen.effort.clone());
    }
    Some(spec)
}

pub fn of_routine(ctx: &Arc<AppContext>, routine: &Routine) -> Agreed {
    let target = match &routine.target {
        RoutineTarget::Agent { agent_ref, .. } => full_agent(ctx, agent_ref, routine.model.as_ref()),
        RoutineTarget::Cell { profile_id, .. } => full_cli(ctx, profile_id),
        RoutineTarget::Workflow { workflow_id, .. } => {
            let workflow = ctx.routines.get().and_then(|service| service.workflows.store.get(workflow_id));
            let full_access = workflow.map(|workflow| of_workflow(ctx, &workflow).full_access).unwrap_or_default();
            return Agreed { id: routine.id.clone(), version: routine.updated_at, full_access };
        }
    };
    Agreed { id: routine.id.clone(), version: routine.updated_at, full_access: target.into_iter().collect() }
}

pub fn of_workflow(ctx: &Arc<AppContext>, workflow: &Workflow) -> Agreed {
    let full = targets(&workflow.steps).into_iter().filter_map(|target| match target {
        PromptTarget::Agent { agent_ref } => full_agent(ctx, agent_ref, None),
        PromptTarget::Cell { profile_id } => full_cli(ctx, profile_id),
    });
    let mut full_access: Vec<String> = full.collect();
    full_access.sort_unstable();
    full_access.dedup();
    Agreed { id: workflow.id.clone(), version: workflow.version.into(), full_access }
}

/// Tells the user that the workflow, or a step of its run `run_id`, did not start.
pub(super) fn notify_not_started(ctx: &AppContext, workflow: &Workflow, run_id: Option<&str>) {
    if let Some(os) = ctx.os.get() {
        let target = NoticeTarget::Workflow {
            project_id: workflow.project_id.clone(),
            workflow_id: workflow.id.clone(),
            run_id: run_id.map(str::to_string),
        };
        os.notice_by_rules(NoticeKind::Failed, target, &workflow.name, &translate(&language(&ctx.state.get()), NOT_AGREED, &[]));
    }
}

/// The agent when it asks nobody. One that is not there does not start.
fn full_agent(ctx: &Arc<AppContext>, agent_ref: &str, model: Option<&RoutineModel>) -> Option<String> {
    full_name(ctx, &with_model(resolve_launch(ctx, agent_ref, None).ok()?, model)?, agent_ref)
}

fn full_name(ctx: &AppContext, spec: &AgentLaunchSpec, agent_ref: &str) -> Option<String> {
    full_thread(ctx, spec.provider.as_str(), spec.permission, agent_ref)
}

/// The agent when its thread, which has this level by now, asks nobody.
pub fn full_thread(ctx: &AppContext, provider: &str, level: PermissionLevel, agent_ref: &str) -> Option<String> {
    is_full(&ctx.state.get(), provider, level).then(|| agent_name(agent_ref))
}

/// An agent in [`Agreed::full_access`].
pub fn agent_name(agent_ref: &str) -> String {
    format!("agent:{agent_ref}")
}

/// The CLI of the profile when it asks nobody.
pub fn full_cli(ctx: &AppContext, profile_id: &str) -> Option<String> {
    has_full_access(&ctx.state.get(), profile_id).then(|| format!("cell:{profile_id}"))
}

/// Whether the CLI of the profile asks nobody.
pub fn has_full_access(state: &Value, profile_id: &str) -> bool {
    let mut profiles = state["profiles"].as_array().into_iter().flatten();
    let Some(profile) = profiles.find(|profile| profile["id"] == *profile_id) else { return false };
    let level = level_of_profile(profile).unwrap_or(PermissionLevel::Ask);
    is_full(state, profile["cli"].as_str().unwrap_or_default(), level)
}

fn is_full(state: &Value, provider: &str, level: PermissionLevel) -> bool {
    level_of(state, provider, level) == PermissionLevel::Full
}

/// What an agent of the provider may really do with `level`: some providers never ask, whatever it says.
pub fn level_of(state: &Value, provider: &str, level: PermissionLevel) -> PermissionLevel {
    let transport = descriptor_of(state, provider).and_then(|d| d.agent).map(|a| a.transport);
    permission_for(transport, level)
}

/// Who gets the prompts of the steps, the ones inside branches too.
pub fn targets(steps: &[Step]) -> Vec<&PromptTarget> {
    let mut found = Vec::new();
    for step in steps {
        match step {
            Step::Prompt { target, .. } => found.push(target),
            Step::Branch { then_steps, else_steps, .. } => {
                found.extend(targets(then_steps));
                found.extend(targets(else_steps));
            }
            _ => {}
        }
    }
    found
}
