//! `agents team`: several new agents with one question, all of them or none.
use std::collections::{BTreeSet, HashMap};
use std::sync::atomic::Ordering::SeqCst;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde_json::{Value, json};
use unimux_catalog::{AgentDefinition, AgentScope, agent_ref, shown_text};
use unimux_chat::ThreadId;
use unimux_chat::adapter::PermissionLevel;
use unimux_mcp::apptools::registry::CONFIRM_AGENT_TEAM;
use unimux_mcp::apptools::{AskedAgent, Gate, find, schema::action_schema};
use unimux_mcp::service::model::uid;
use unimux_mcp::{AppCall, ConfirmText, OpError};

use super::super::AppBridge;
use super::super::caller::{Caller, caller_of};
use super::super::git::project_of;
use super::super::skills::project_arg;
use super::{
    DEFAULT_PROVIDER, Draft, GONE, LEVEL_LEFT_OUT, NO_PROJECT, arg, check_face, checked, drafted, entry_of, exists,
    permission_of, provider_of, send, servers_of, skills_of, tidy,
};
use crate::orchestration::conductor::has_team_tools;

const SIZE: std::ops::RangeInclusive<usize> = 2..=8;
const REFUSED: &str = "The user said no to two teams, so unimux asks about no more of them until the user writes. Go on without a new team, or ask the user in your answer what they want.";
const NO_LEAD: &str =
    "group: only an agent in a chat can lead a group. Leave group out; you can still give them work with start and send.";
const CANNOT_LEAD: &str =
    "group: an agent of your provider cannot lead a group. Leave group out; you can still give them work with start and send.";

// Polish keys of `src/shared/teamMessages.ts`.
const YES: &str = "Utwórz zespół";
const NO: &str = "Nie";
const WITH_GROUP: &str = "Powstanie też grupa {name}, którą prowadzi agent z tego czatu.";
const IN_PROJECT: &str = "Będą pracować w projekcie {project}.";

/// A cell has no messages of the user that a refusal could belong to: there it holds for a while.
const REFUSAL_HOLDS: Duration = Duration::from_secs(10 * 60);

/// When the user said no to a team of a terminal cell. A chat keeps it with the message it was for.
#[derive(Debug, Default)]
pub struct RefusedTeams(Mutex<HashMap<String, Vec<Instant>>>);

impl RefusedTeams {
    fn count(&self, cell: &str) {
        let mut all = self.0.lock();
        all.values_mut().for_each(|times| times.retain(|at| at.elapsed() < REFUSAL_HOLDS));
        all.retain(|_, times| !times.is_empty());
        all.entry(cell.to_string()).or_default().push(Instant::now());
    }

    fn are_enough(&self, cell: &str) -> bool {
        let recent = |times: &Vec<Instant>| times.iter().filter(|at| at.elapsed() < REFUSAL_HOLDS).count();
        self.0.lock().get(cell).map_or(0, recent) >= unimux_chat::service::requests::TEAM_REFUSALS as usize
    }
}

/// The agents of the call, each as the call of `create` that would make it. One that is no agent refuses them all and is named.
fn members(call: &AppCall) -> Result<Vec<AppCall>, OpError> {
    let agents = call.args["agents"].as_array().map(Vec::as_slice).unwrap_or_default();
    if !SIZE.contains(&agents.len()) {
        return Err(OpError::message(format!("agents: {} to {} of them.", SIZE.start(), SIZE.end())));
    }
    let create = find("agents", "create").expect("an action of the registry");
    let mut names = BTreeSet::new();
    let member = |(i, agent): (usize, &Value)| {
        let refused = |why: String| OpError::message(format!("agents[{i}]: {why}"));
        let mut args = agent.as_object().cloned().ok_or_else(|| refused("not an object.".into()))?;
        // They all work where the team does, and first tasks belong to one that the user picks.
        if let Some(key) = ["action", "projectId", "starters"].into_iter().find(|key| args.contains_key(*key)) {
            return Err(refused(format!("{key} is no field of an agent of a team.")));
        }
        args.insert("action".into(), json!("create"));
        let args = action_schema(create).parse(&Value::Object(args));
        let mut args = args.map_err(|issues| refused(OpError::Invalid(issues).describe()))?;
        if !names.insert(args["name"].as_str().unwrap_or_default().to_string()) {
            return Err(refused(format!("a second {}.", args["name"])));
        }
        if let Some(project) = arg(call, "projectId").filter(|id| !id.is_empty()) {
            args["projectId"] = json!(project);
        }
        let member = AppCall { action: "create".into(), args, ..call.clone() };
        check_face(&member).map_err(|why| refused(why.describe()))?;
        Ok(member)
    };
    agents.iter().enumerate().map(member).collect()
}

/// Refuses a call that is wrong in itself before anything is looked up for it.
pub(super) fn check(call: &AppCall) -> Result<(), OpError> {
    members(call).map(|_| ())
}

/// The group that is made with the agents.
struct Group {
    project: String,
    lead: String,
}

async fn group_of(bridge: &AppBridge, call: &AppCall, caller: &Caller) -> Result<Option<Group>, OpError> {
    if call.args["group"] != true {
        return Ok(None);
    }
    let lead = caller.agent_ref.clone().ok_or_else(|| OpError::message(NO_LEAD))?;
    if !has_team_tools(&bridge.state(), caller.provider.as_deref().unwrap_or(DEFAULT_PROVIDER)) {
        return Err(OpError::message(CANNOT_LEAD));
    }
    let project = project_arg(bridge, call).await?.ok_or_else(|| OpError::message(NO_PROJECT))?;
    Ok(Some(Group { project, lead }))
}

/// What the question says of an agent: everything that goes into its file.
fn asked(def: &AgentDefinition) -> AskedAgent {
    let u = def.unimux.clone().unwrap_or_default();
    let is_native = provider_of(def) == DEFAULT_PROVIDER;
    AskedAgent {
        name: u.display_name.as_deref().and_then(shown_text).unwrap_or_else(|| def.name.clone()),
        file: def.name.clone(),
        title: u.title.clone(),
        description: def.description.clone(),
        provider: provider_of(def).into(),
        model: if is_native { def.model.clone() } else { u.model.clone() },
        effort: u.effort.clone(),
        permission: permission_of(def).map(str::to_string),
        skills: skills_of(def).to_vec(),
        mcp_servers: servers_of(def).to_vec(),
        tools: def.tools.clone(),
        icon: u.icon.clone(),
        color: u.color.clone(),
        instructions: tidy(&def.instructions),
    }
}

/// No agent gives another one more than it has itself; the user can, in the settings of the agent.
fn is_above(level: Option<&str>, own: PermissionLevel) -> bool {
    level.is_some_and(|level| match level {
        "ask" => false,
        "auto" => own < PermissionLevel::Auto,
        _ => true,
    })
}

/// Whether the user said no to so many teams that they are not asked again.
fn is_refused(bridge: &AppBridge, cell: &str, caller: &Caller) -> bool {
    match send::thread_of_caller(bridge, caller) {
        Some((chat, thread)) => chat.is_team_refused(&thread.id),
        None => bridge.refused_teams.are_enough(cell),
    }
}

fn count_refusal(bridge: &AppBridge, cell: &str, caller: &Caller) {
    match send::thread_of_caller(bridge, caller) {
        Some((chat, _)) => chat.count_team_refusal(&ThreadId(caller.id.clone())),
        None => bridge.refused_teams.count(cell),
    }
}

pub(super) async fn create(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let members = members(call)?;
    let caller = caller_of(bridge, &call.cell).await.ok_or_else(|| OpError::message(GONE))?;
    if is_refused(bridge, &call.cell, &caller) {
        return Err(OpError::message(REFUSED));
    }
    let group = group_of(bridge, call, &caller).await?;
    let mut team: Vec<(String, AgentDefinition)> = Vec::new();
    let mut left_out = false;
    for (i, member) in members.iter().enumerate() {
        let refused = |why: OpError| OpError::message(format!("agents[{i}]: {}", why.describe()));
        let agent = agent_ref(AgentScope::Unimux, None, arg(member, "name").unwrap_or_default());
        let Draft { def, left_out: level, .. } = drafted(bridge, member).await;
        if is_above(permission_of(&def), caller.permission) {
            return Err(refused(OpError::message("permission is more than you have yourself. Leave it out.")));
        }
        super::check(bridge, &agent, &def, &[]).await.map_err(refused)?;
        if bridge.core("catalog:read", vec![json!(agent)]).await?["code"] != "notFound" {
            return Err(refused(exists(&agent)));
        }
        left_out |= level.is_some();
        team.push((agent, def));
    }

    let name = arg(call, "name").unwrap_or_default().trim();
    let mut question = ConfirmText::new(CONFIRM_AGENT_TEAM, name);
    question.buttons = Some((YES, NO));
    question.agents = team.iter().map(|(_, def)| asked(def)).collect();
    if let Some(id) = arg(call, "projectId").filter(|id| !id.is_empty()) {
        let state = bridge.state();
        let project = project_of(&state, id).and_then(|p| p.get("name")?.as_str()).unwrap_or(id);
        question = question.note(IN_PROJECT, [("project", project.to_string())]);
    }
    if group.is_some() {
        question = question.note(WITH_GROUP, [("name", name.to_string())]);
    }
    if !bridge.ask_text(call, Gate::AlwaysConfirm, question).await? {
        if !call.unanswered.load(SeqCst) {
            count_refusal(bridge, &call.cell, &caller);
        }
        return Ok(json!({ "denied": true }));
    }

    let mut made: Vec<(String, String)> = Vec::new();
    match save_all(bridge, &team, name, group, &mut made).await {
        Ok(group) => {
            let created = team.iter().map(|(agent, def)| json!({ "agentRef": agent, "displayName": asked(def).name }));
            // The chat finds the agents at the start of the answer (`src/shared/madeAgent.ts`).
            let mut answer = json!({ "created": created.collect::<Vec<_>>() });
            if let Some(group) = group {
                answer["groupId"] = json!(group);
            }
            if left_out {
                answer["note"] = json!(format!("permission was left out: {LEVEL_LEFT_OUT}"));
            }
            Ok(answer)
        }
        Err(why) => Err(take_back(bridge, &made, why).await),
    }
}

/// Writes every agent and then the group, whose ID comes back. `made`: the refs and the hashes of the files so far.
async fn save_all(
    bridge: &AppBridge,
    team: &[(String, AgentDefinition)],
    name: &str,
    group: Option<Group>,
    made: &mut Vec<(String, String)>,
) -> Result<Option<String>, OpError> {
    for (agent, def) in team {
        let answer = bridge.core("catalog:save", vec![json!(agent), json!(def), Value::Null]).await?;
        made.push((agent.clone(), entry_of(checked(bridge, answer, agent)?["entry"].take())?.hash));
    }
    let Some(Group { project, lead }) = group else { return Ok(None) };
    let (id, members) = (uid(), team.iter().map(|(agent, _)| agent).collect::<Vec<_>>());
    let channel = json!({ "id": id, "name": name, "projectId": project, "leadAgentRef": lead, "memberAgentRefs": members });
    let answer = bridge.core("chat:channels:save", vec![channel]).await?;
    match answer["ok"] == true {
        true => Ok(Some(id)),
        false => {
            Err(OpError::message(format!("The group could not be made: {}", answer["message"].as_str().unwrap_or_default())))
        }
    }
}

/// All or none: the files of this call go again. The hash leaves one alone that somebody changed meanwhile.
async fn take_back(bridge: &AppBridge, made: &[(String, String)], why: OpError) -> OpError {
    let mut stay = Vec::new();
    for (agent, hash) in made {
        let gone = bridge.core("catalog:remove", vec![json!(agent), json!(hash)]).await;
        if !gone.is_ok_and(|answer| answer["ok"] == true) {
            stay.push(agent.as_str());
        }
    }
    OpError::message(match stay.is_empty() {
        true => format!("No agent was created. {}", why.describe()),
        false => format!("The team was not created, but these agents are there: {}. {}", stay.join(", "), why.describe()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The rest is in `team_tests.rs`, over a real catalog.
    #[test]
    fn a_team_is_two_to_eight_whole_agents_of_different_names() {
        let checked = |agents: Value| {
            let args = json!({ "action": "team", "name": "Sklep", "projectId": "p", "agents": agents });
            let schema = action_schema(find("agents", "team").unwrap());
            members(&crate::mcp_app::tests::call("agents", "team", schema.parse(&args).unwrap()))
        };
        let refusal = |agents: Value| checked(agents).err().unwrap().describe();
        let agent = |name: &str| json!({ "name": name, "description": "d", "instructions": "i" });
        let with = |key: &str, value: Value| {
            let mut agent = agent("b");
            agent[key] = value;
            json!([{ "name": "a", "description": "d", "instructions": "i" }, agent])
        };
        let whole = checked(with("effort", json!("high"))).unwrap();
        assert_eq!((whole.len(), &whole[1].args["effort"], &whole[1].args["projectId"]), (2, &json!("high"), &json!("p")));
        assert_eq!(refusal(json!([agent("a")])), "agents: 2 to 8 of them.");
        assert_eq!(refusal(json!(vec![agent("a"); 9])), "agents: 2 to 8 of them.");
        assert_eq!(refusal(json!([agent("a"), agent("a")])), "agents[1]: a second \"a\".");
        assert_eq!(refusal(json!([agent("a"), "b"])), "agents[1]: not an object.");
        assert_eq!(refusal(with("projectId", json!("p"))), "agents[1]: projectId is no field of an agent of a team.");
        for (key, value) in
            [("permission", json!("full")), ("nope", json!(1)), ("name", json!("")), ("title", json!("t".repeat(81)))]
        {
            let why = refusal(with(key, value));
            assert!(why.starts_with("agents[1]: "), "{why}");
        }
    }

    #[test]
    fn every_text_of_the_question_is_translated() {
        for key in [CONFIRM_AGENT_TEAM, YES, NO, WITH_GROUP, IN_PROJECT] {
            assert_ne!(unimux_core::i18n::translate("en", key, &[]), key);
        }
    }
}
