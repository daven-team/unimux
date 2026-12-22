//! What the user agrees to when an agent sets off something in which an agent has full access ([`Agreed`]): the routine or the
//! workflow as it is, with everyone of it who asks nobody. The question before (`mcp_app`) and the start read it here, so a
//! start that comes later sees whether that is still what the user saw. Reads the files of the agents, so not on an async
//! worker.

use std::sync::Arc;

use serde_json::Value;
use unimux_chat::PermissionLevel;
use unimux_chat::policy::permission_for;
use unimux_core::i18n::translate;
use unimux_routines::{Agreed, PromptTarget, Routine, RoutineTarget, Step, Workflow};

use crate::catalog_wiring::resolve_launch;
use crate::commands::os::language;
use crate::context::AppContext;
use crate::mcp_app::caller::level_of_profile;
use crate::providers::descriptor_of;

/// Polish key of `src/shared/orchestrationMessages.ts`: why something that an agent set off did not start.
pub const NOT_AGREED: &str =
    "Nic nie wystartowało: agent ma tu pełny dostęp, a Twoja zgoda tego nie obejmuje. Możesz uruchomić to ręcznie.";

pub fn of_routine(ctx: &Arc<AppContext>, routine: &Routine) -> Agreed {
    let target = match &routine.target {
        RoutineTarget::Agent { agent_ref, .. } => full_agent(ctx, agent_ref),
        RoutineTarget::Cell { profile_id, .. } => full_cli(ctx, profile_id),
    };
    Agreed { id: routine.id.clone(), version: routine.updated_at, full_access: target.into_iter().collect() }
}

pub fn of_workflow(ctx: &Arc<AppContext>, workflow: &Workflow) -> Agreed {
    let full = targets(&workflow.steps).into_iter().filter_map(|target| match target {
        PromptTarget::Agent { agent_ref } => full_agent(ctx, agent_ref),
        PromptTarget::Cell { profile_id } => full_cli(ctx, profile_id),
    });
    let mut full_access: Vec<String> = full.collect();
    full_access.sort_unstable();
    full_access.dedup();
    Agreed { id: workflow.id.clone(), version: workflow.version.into(), full_access }
}

/// Tells the user that `name` did not start.
pub(super) fn notify_not_started(ctx: &AppContext, name: &str) {
    if let Some(os) = ctx.os.get() {
        os.notice(name, &translate(&language(&ctx.state.get()), NOT_AGREED, &[]), Vec::new(), None, None);
    }
}

/// The agent when it asks nobody. One that is not there does not start.
fn full_agent(ctx: &Arc<AppContext>, agent_ref: &str) -> Option<String> {
    let spec = resolve_launch(ctx, agent_ref).ok()?;
    is_full(&ctx.state.get(), spec.provider.as_str(), spec.permission).then(|| format!("agent:{agent_ref}"))
}

/// The CLI of the profile when it asks nobody.
fn full_cli(ctx: &AppContext, profile_id: &str) -> Option<String> {
    let state = ctx.state.get();
    let profile = state.get("profiles")?.as_array()?.iter().find(|profile| profile["id"] == *profile_id)?;
    let level = level_of_profile(profile).unwrap_or(PermissionLevel::Ask);
    is_full(&state, profile["cli"].as_str().unwrap_or_default(), level).then(|| format!("cell:{profile_id}"))
}

/// Some providers never ask, whatever the level says.
fn is_full(state: &Value, provider: &str, level: PermissionLevel) -> bool {
    let transport = descriptor_of(state, provider).and_then(|d| d.agent).map(|a| a.transport);
    permission_for(transport, level) == PermissionLevel::Full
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
