//! What of the rest of unimux names a removed agent or its chats, each part by itself. Doing one again does no harm: it goes by the
//! ids of the list, and an id is never given twice.
use std::sync::Arc;

use serde_json::Value;
use unimux_catalog::CatalogErrorCode;
use unimux_chat::removal::LeftKind;
use unimux_chat::{ChatErrorCode, ChatService, ConductorChannel, RemovalLeft, RemovalTarget, ThreadFilter};

use super::on_disk;
use super::plan::{Plan, has_automations};
use crate::catalog_wiring::{ensure_catalog, resolve_launch};
use crate::commands::chat::channel_store;
use crate::context::AppContext;
use crate::orchestration::conductor::has_team_tools;
use crate::routines::RoutineService;

pub fn left_file(what: String) -> RemovalLeft {
    RemovalLeft { kind: LeftKind::File, what }
}

/// The routines that only start the agent go, those that start a workflow with a step for it are turned off, and the waits of the
/// chats end with them.
pub async fn automations(ctx: &Arc<AppContext>, plan: &Plan, keep_chats: bool, step: &(dyn Fn() + Sync)) -> Vec<RemovalLeft> {
    let (rest, chats) = (plan.rest.clone(), plan.chats.chats.clone());
    if !has_automations(ctx) {
        return Vec::new();
    }
    let done = on_disk(ctx, move |ctx| {
        let service = RoutineService::ensure(ctx);
        let mut left = Vec::new();
        for routine in &rest.routines {
            service.remove(&routine.id);
        }
        for mut routine in service.engine.list() {
            if rest.routines.iter().any(|going| going.id == routine.id) {
                left.push(left_file(routine.name));
            } else if routine.enabled && rest.paused.iter().any(|paused| paused.id == routine.id) {
                routine.enabled = false;
                if let Err(e) = service.save(routine) {
                    ctx.crash.warn(&format!("removal: a routine was not turned off: {e}"));
                }
            }
        }
        if !keep_chats && !service.waits.forget_threads(|id| chats.iter().any(|chat| chat.id.0 == id)) {
            left.push(left_file("waits.json".into()));
        }
        left
    });
    let left = done.await.unwrap_or_default();
    step();
    left
}

/// The agent leaves its groups. Another one leads a group whose lead went; when none can, the group keeps the name of the one that
/// is gone and asks for another. A group nobody is left in goes.
pub async fn leave_groups(ctx: &Arc<AppContext>, chat: &ChatService, plan: &Plan, step: &(dyn Fn() + Sync)) -> Vec<RemovalLeft> {
    let RemovalTarget::AgentRef(agent) = &plan.target else { return Vec::new() };
    let mut left = Vec::new();
    for group in &plan.rest.groups {
        let (id, agent) = (group.id.clone(), agent.clone());
        let done = on_disk(ctx, move |ctx| {
            let Some(channel) = channel_store(ctx).get(&id) else { return Ok(None) };
            let can_lead = |member: &str| {
                let provider = member.strip_prefix("builtin:").map(str::to_string);
                let provider = provider.or_else(|| Some(resolve_launch(ctx, member, None).ok()?.provider.as_str().to_string()));
                provider.is_some_and(|provider| has_team_tools(&ctx.state.get(), &provider))
            };
            match without(channel, &agent, can_lead) {
                Some(channel) => channel_store(ctx).save(channel).map(|_| None),
                None => channel_store(ctx).remove(&id).map(|()| Some(id)),
            }
        });
        match done.await.and_then(|done| done) {
            Ok(None) => {}
            Ok(Some(id)) => close_group(ctx, chat, plan, &id).await,
            Err(e) => {
                if e.code != ChatErrorCode::Refused {
                    ctx.crash.warn(&format!("removal: a group was not saved: {}", e.message));
                }
                left.push(left_file(format!("{} (channels.json)", group.name)));
            }
        }
        step();
    }
    if let Some(conductor) = ctx.conductor.get().filter(|_| !plan.rest.groups.is_empty()) {
        // What the agent was to do there is not waited for any more.
        conductor.tasks_changed().await;
    }
    left
}

/// The group as it is without the agent; `None`: nobody is left.
fn without(mut channel: ConductorChannel, agent: &str, can_lead: impl Fn(&str) -> bool) -> Option<ConductorChannel> {
    channel.member_agent_refs.retain(|member| member != agent);
    if channel.lead_agent_ref != agent {
        return Some(channel);
    }
    if channel.member_agent_refs.is_empty() {
        return None;
    }
    if let Some(at) = channel.member_agent_refs.iter().position(|member| can_lead(member)) {
        channel.lead_agent_ref = channel.member_agent_refs.remove(at);
    }
    Some(channel)
}

/// As when the user removes a group: its chats with others go to the archive.
async fn close_group(ctx: &Arc<AppContext>, chat: &ChatService, plan: &Plan, id: &str) {
    crate::catalog_wiring::forget_prefs(ctx, &format!("channel:{id}"));
    if let Some(conductor) = ctx.conductor.get() {
        conductor.forget_channel(id).await;
    }
    for thread in chat.list(&ThreadFilter::default()) {
        let is_going = plan.chats.chats.iter().any(|going| going.id == thread.id);
        if thread.channel_id.as_deref() == Some(id) && !is_going {
            let _ = chat.archive(&thread.id, true).await;
        }
    }
}

/// What the user chose for the agent, its place in the lists and its pin on the desktop, and the chats that were open.
pub async fn settings(ctx: &Arc<AppContext>, plan: &Plan, step: &(dyn Fn() + Sync)) {
    let plan = plan.clone();
    let _ = on_disk(ctx, move |ctx| {
        let agent = match &plan.target {
            // A new agent under the same name has its own already.
            RemovalTarget::AgentRef(agent) => {
                matches!(ensure_catalog(ctx).read_agent(agent), Err(e) if e.code == CatalogErrorCode::NotFound).then_some(agent)
            }
            RemovalTarget::ThreadId(_) => None,
        };
        let is_chat = |id: &str| plan.chats.chats.iter().any(|chat| chat.id.0 == id);
        let edit =
            |state: &Value| forgotten(state, agent.map(String::as_str), is_chat).ok_or_else(|| "nothing was chosen".to_string());
        let _ = ctx.state.change(edit, None, false);
        if let Some(agent) = agent {
            ctx.desk.agent_deleted(agent);
        }
    })
    .await;
    step();
}

/// `state` without the agent and the chats; `None` when nothing names them.
fn forgotten(state: &Value, agent: Option<&str>, is_chat: impl Fn(&str) -> bool) -> Option<Value> {
    let mut next = state.clone();
    let mode = next.pointer_mut("/settings/agentMode")?.as_object_mut()?;
    if let Some(agent) = agent {
        for by_agent in ["agents", "lastChoice"] {
            if let Some(all) = mode.get_mut(by_agent).and_then(Value::as_object_mut) {
                all.shift_remove(agent);
            }
        }
    }
    let lists = [("listOrder", true), ("listFolded", true), ("openThreads", false), ("shownThreads", false)];
    for (list, is_of_agents) in lists {
        if let Some(all) = mode.get_mut(list).and_then(Value::as_array_mut) {
            all.retain(|id| {
                let id = id.as_str().unwrap_or_default();
                if is_of_agents { Some(id) != agent } else { !is_chat(id) }
            });
        }
    }
    (next != *state).then_some(next)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn group(lead: &str, members: &[&str]) -> ConductorChannel {
        let raw = json!({ "id": "g", "name": "G", "projectId": "p", "leadAgentRef": lead, "memberAgentRefs": members });
        unimux_chat::normalize_channel(&raw).unwrap()
    }

    #[test]
    fn a_group_goes_on_without_the_agent_while_somebody_is_left() {
        let after = |lead, members: &[&str], able: &str| {
            without(group(lead, members), "a", |member| able.contains(member))
                .map(|c| (c.lead_agent_ref, c.member_agent_refs.join(",")))
        };
        let is = |lead: &str, members: &str| Some((lead.to_string(), members.to_string()));
        assert_eq!(after("b", &["a", "c"], "bc"), is("b", "c"));
        assert_eq!(after("a", &["b", "c"], "c"), is("c", "b"), "the first that can lead");
        assert_eq!(after("a", &["b"], ""), is("a", "b"), "it asks for another");
        assert_eq!(after("a", &[], ""), None);
    }

    #[test]
    fn the_settings_forget_the_agent_and_the_chats_and_nothing_else() {
        let state = json!({ "projects": [{ "id": "a" }], "settings": { "language": "pl", "agentMode": {
            "agents": { "a": { "isQuiet": true }, "b": {} }, "lastChoice": { "a": {}, "b": {} }, "listOrder": ["b", "a"], "listFolded": ["a"],
            "openThreads": ["t1", "t2"], "shownThreads": ["t1"], "caps": { "perDay": 5 },
        } } });
        let gone = forgotten(&state, Some("a"), |id| id == "t1").unwrap();
        assert_eq!(
            gone,
            json!({ "projects": [{ "id": "a" }], "settings": { "language": "pl", "agentMode": {
            "agents": { "b": {} }, "lastChoice": { "b": {} }, "listOrder": ["b"], "listFolded": [],
            "openThreads": ["t2"], "shownThreads": [], "caps": { "perDay": 5 },
        } } })
        );
        assert_eq!(forgotten(&gone, Some("a"), |id| id == "t1"), None);
        assert_eq!(forgotten(&json!({ "settings": {} }), Some("a"), |_| true), None);
    }
}
