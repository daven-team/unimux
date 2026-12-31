//! `agents team`: several new agents with one question, all of them or none.
use std::collections::BTreeSet;

use serde_json::{Value, json};
use unimux_mcp::apptools::{find, schema::action_schema};
use unimux_mcp::{AppCall, OpError};

use super::super::AppBridge;
use super::check_face;

const SIZE: std::ops::RangeInclusive<usize> = 2..=8;
const NOT_YET: &str = "unimux cannot make a team yet. Create the agents one by one.";

/// The agents of the call, each as the call of `create` that would make it. One that is no agent refuses them all and is named.
pub(super) fn members(call: &AppCall) -> Result<Vec<AppCall>, OpError> {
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
        let args = args.map_err(|issues| refused(OpError::Invalid(issues).describe()))?;
        if !names.insert(args["name"].as_str().unwrap_or_default().to_string()) {
            return Err(refused(format!("a second {}.", args["name"])));
        }
        let member = AppCall { action: "create".into(), args, ..call.clone() };
        check_face(&member).map_err(|why| refused(why.describe()))?;
        Ok(member)
    };
    agents.iter().enumerate().map(member).collect()
}

/// Refuses a call before the user is asked.
pub(super) fn check(call: &AppCall) -> Result<(), OpError> {
    members(call)?;
    Err(OpError::message(NOT_YET))
}

pub(super) async fn create(_bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    check(call)?;
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn refusal(agents: Value) -> String {
        let args = json!({ "action": "team", "name": "Sklep", "agents": agents });
        let schema = action_schema(find("agents", "team").unwrap());
        check(&crate::mcp_app::tests::call("agents", "team", schema.parse(&args).unwrap())).unwrap_err().describe()
    }

    #[test]
    fn a_team_is_two_to_eight_whole_agents_of_different_names() {
        let agent = |name: &str| json!({ "name": name, "description": "d", "instructions": "i" });
        let with = |key: &str, value: Value| {
            let mut agent = agent("b");
            agent[key] = value;
            json!([{ "name": "a", "description": "d", "instructions": "i" }, agent])
        };
        assert_eq!(refusal(with("effort", json!("high"))), NOT_YET);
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
}
