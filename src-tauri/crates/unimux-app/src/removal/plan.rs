//! The list of everything that goes with an agent or a chat and of what it touches, each thing by its id.
use std::path::PathBuf;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use unimux_catalog::CatalogErrorCode;
use unimux_chat::{ChatError, ChatErrorCode, ChatPlan, ChatService, NamedRow, RemovalFacts, RemovalTarget, ThreadId};
use unimux_dashboard::model::OwnerKind;
use unimux_routines::{PromptTarget, RoutineTarget, Step, WaitOwner, WaitStatus};

use super::{failed, is_removable, on_disk, row};
use crate::catalog_wiring::ensure_catalog;
use crate::commands::chat::channel_store;
use crate::context::AppContext;
use crate::dashboard::DashboardService;
use crate::dashboard::actor::routine_of;
use crate::routines::RoutineService;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub target: RemovalTarget,
    #[serde(default)]
    pub file: Option<AgentFile>,
    #[serde(default)]
    pub chats: ChatPlan,
    #[serde(default)]
    pub rest: Rest,
}

/// The file of an agent as it was when the user was asked.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentFile {
    pub path: PathBuf,
    pub hash: String,
}

/// What of the rest of unimux names the agent or its chats.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Rest {
    /// They go.
    pub routines: Vec<NamedRow>,
    /// They stay, with a step nobody can do.
    pub workflows: Vec<NamedRow>,
    /// The routines that start those: turned off.
    pub paused: Vec<NamedRow>,
    /// The ids of the open waits of the chats: they go with the chats.
    pub waits: Vec<String>,
    /// They stay.
    pub cards: u32,
    /// The agent leaves them.
    pub groups: Vec<NamedRow>,
}

impl Plan {
    pub async fn make(ctx: &Arc<AppContext>, chat: &ChatService, target: &RemovalTarget) -> Result<Plan, ChatError> {
        let agent = match target {
            RemovalTarget::AgentRef(agent) if !is_removable(agent) => {
                return Err(ChatError::new(ChatErrorCode::Refused, "a built-in agent cannot be removed"));
            }
            RemovalTarget::AgentRef(agent) => Some(agent.clone()),
            RemovalTarget::ThreadId(_) => None,
        };
        let chats = chat.plan_removal(target).await?;
        let ids: Vec<ThreadId> = chats.chats.iter().map(|chat| chat.id.clone()).collect();
        let (file, rest) = on_disk(ctx, move |ctx| {
            let file = agent.as_deref().map_or(Ok(None), |agent| file_of(ctx, agent))?;
            Ok::<_, ChatError>((file, rest_of(ctx, agent.as_deref(), &ids)))
        })
        .await??;
        Ok(Plan { target: target.clone(), file, chats, rest })
    }

    /// Whether there is something the user who saw `agreed` does not know of, or the file says something else now.
    pub fn has_more_than(&self, agreed: &Plan) -> bool {
        let is_new = |now: &[NamedRow], then: &[NamedRow]| now.iter().any(|row| !then.iter().any(|known| known.id == row.id));
        let (now, then) = (&self.rest, &agreed.rest);
        self.file.is_some() && self.file != agreed.file
            || self.chats.has_more_than(&agreed.chats)
            || is_new(&now.routines, &then.routines)
            || is_new(&now.workflows, &then.workflows)
            || is_new(&now.paused, &then.paused)
            || is_new(&now.groups, &then.groups)
            || now.waits.iter().any(|id| !then.waits.contains(id))
    }

    /// What the question tells, without the name of the list.
    pub fn facts(&self) -> RemovalFacts {
        let rest = &self.rest;
        let mut facts = RemovalFacts {
            file: self.file.as_ref().map(|file| file.path.to_string_lossy().into_owned()),
            routines: rest.routines.clone(),
            workflows: rest.workflows.clone(),
            paused: rest.paused.clone(),
            waits: u32::try_from(rest.waits.len()).unwrap_or(u32::MAX),
            cards: rest.cards,
            groups: rest.groups.iter().map(|group| group.name.clone()).collect(),
            ..RemovalFacts::default()
        };
        self.chats.tell(&mut facts);
        facts
    }
}

/// `None` when it is gone already.
fn file_of(ctx: &Arc<AppContext>, agent: &str) -> Result<Option<AgentFile>, ChatError> {
    match ensure_catalog(ctx).read_agent(agent) {
        Ok(entry) => Ok(entry.path.map(|path| AgentFile { path, hash: entry.hash })),
        Err(e) if e.code == CatalogErrorCode::NotFound => Ok(None),
        Err(e) => Err(failed(e.message)),
    }
}

fn rest_of(ctx: &Arc<AppContext>, agent: Option<&str>, chats: &[ThreadId]) -> Rest {
    let mut rest = Rest::default();
    let is_chat = |id: &str| chats.iter().any(|chat| chat.0 == id);
    if let Some(service) = has_automations(ctx).then(|| RoutineService::ensure(ctx)) {
        let routines = service.engine.list();
        if let Some(agent) = agent {
            for workflow in service.workflows.store.list(None).iter().filter(|w| has_step_for(&w.steps, agent)) {
                rest.workflows.push(row(&workflow.id, &workflow.name));
            }
            for routine in &routines {
                match &routine.target {
                    RoutineTarget::Agent { agent_ref, .. } if agent_ref == agent => {
                        rest.routines.push(row(&routine.id, &routine.name))
                    }
                    RoutineTarget::Workflow { workflow_id, .. }
                        if routine.enabled && rest.workflows.iter().any(|w| w.id == *workflow_id) =>
                    {
                        rest.paused.push(row(&routine.id, &routine.name));
                    }
                    _ => {}
                }
            }
        }
        let of_chat = |owner: &WaitOwner| matches!(owner, WaitOwner::Thread { thread_id } if is_chat(thread_id));
        let waits = service.waits.list(None).into_iter().filter(|wait| wait.status == WaitStatus::Open && of_chat(&wait.owner));
        rest.waits = waits.map(|wait| wait.id).collect();
    }
    if let Some(agent) = agent {
        let groups = channel_store(ctx).list(None);
        let is_in =
            |c: &&unimux_chat::ConductorChannel| c.lead_agent_ref == agent || c.member_agent_refs.iter().any(|m| m == agent);
        rest.groups = groups.iter().filter(is_in).map(|c| row(&c.id, &c.name)).collect();
    }
    if let Some(dashboard) = ctx.data_dir.join("dashboard").exists().then(|| DashboardService::get_or_start(ctx)).flatten() {
        let is_own = |kind: OwnerKind, id: &str| match (kind, routine_of(kind, id)) {
            (_, Some(routine)) => rest.routines.iter().any(|going| going.id == routine),
            (OwnerKind::Agent, _) => Some(id) == agent,
            (OwnerKind::Thread, _) => is_chat(id),
            (OwnerKind::Cell, _) => false,
        };
        let count = dashboard.read(|all| {
            all.cards.iter().filter(|card| is_own(card.owner_kind, &card.owner_id)).count()
                + all.pages.iter().filter(|page| is_own(page.owner_kind, &page.owner_id)).count()
        });
        rest.cards = u32::try_from(count).unwrap_or(u32::MAX);
    }
    rest
}

/// Whether there is an automation at all: no service is made to find none.
pub fn has_automations(ctx: &AppContext) -> bool {
    let dir = ctx.data_dir.join("automation");
    ctx.routines.get().is_some() || ["routines.json", "workflows.json", "waits.json"].iter().any(|file| dir.join(file).exists())
}

fn has_step_for(steps: &[Step], agent: &str) -> bool {
    steps.iter().any(|step| match step {
        Step::Prompt { target: PromptTarget::Agent { agent_ref }, .. } => agent_ref == agent,
        Step::Branch { then_steps, else_steps, .. } => has_step_for(then_steps, agent) || has_step_for(else_steps, agent),
        _ => false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_step_for_the_agent_is_found_in_a_branch_too() {
        let step = |agent: &str| {
            serde_json::from_value::<Step>(serde_json::json!({
                "kind": "prompt", "id": "a", "target": { "kind": "agent", "agentRef": agent }, "template": "t",
            }))
            .unwrap()
        };
        let branch = |then_steps, else_steps| Step::Branch {
            id: "b".into(),
            title: String::new(),
            expr: "x".into(),
            then_steps,
            else_steps,
        };
        assert!(has_step_for(&[step("unimux:a")], "unimux:a"));
        assert!(!has_step_for(&[step("unimux:b")], "unimux:a"));
        assert!(has_step_for(&[branch(vec![], vec![branch(vec![step("unimux:a")], vec![])])], "unimux:a"));
    }
}
