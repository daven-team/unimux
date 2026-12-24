//! The Activity entries of agents that start agents (spec 5.5.14): who started whom, how deep and on which CLI, and what was
//! refused or denied. The team service writes them for cells, the app for Agent mode threads.

use serde_json::Value;

use super::model::{self, text};

/// The event actions (AutomationPanel.tsx labels them).
pub const SPAWN: &str = "agent_spawn";
pub const SPAWN_REFUSED: &str = "agent_spawn_refused";
pub const SPAWN_DENIED: &str = "agent_spawn_denied";
pub const STOPPED_ALL: &str = "agents_stopped";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SpawnOutcome<'a> {
    Started,
    /// Not a decision of the user: the `RefuseReason` of a limit in camelCase ("projectCap", "rateMinute"), another cause, or
    /// that nobody answered the question.
    Refused(&'a str),
    /// The user said no.
    Denied,
}

#[derive(Debug, Clone, Copy)]
pub struct SpawnRecord<'a> {
    /// Where the agents start.
    pub project_id: &'a str,
    /// What the Activity calls the agent that asked.
    pub requester: &'a str,
    /// Its cell, or the actor of its thread (`thread:<id>`).
    pub requester_cell: Option<&'a str>,
    /// The depth of the new agents (1: started by an agent of the user).
    pub depth: u32,
    pub targets: &'a [String],
    /// The one CLI they all run on.
    pub provider: Option<&'a str>,
    pub outcome: SpawnOutcome<'a>,
}

/// `"Lead -> Reviewer, Tester (depth 1, claude)"`, with the limit after it when it refused.
pub fn spawn_detail(rec: &SpawnRecord) -> String {
    let provider = rec.provider.map(|p| format!(", {p}")).unwrap_or_default();
    let refused = match rec.outcome {
        SpawnOutcome::Refused(reason) => format!(": {reason}"),
        SpawnOutcome::Started | SpawnOutcome::Denied => String::new(),
    };
    format!("{} -> {} (depth {}{provider}){refused}", rec.requester, rec.targets.join(", "), rec.depth)
}

/// Adds the entry to the project the agents are for.
pub fn log_spawn(state: &mut Value, rec: &SpawnRecord, now: i64) {
    let action = match rec.outcome {
        SpawnOutcome::Started => SPAWN,
        SpawnOutcome::Refused(_) => SPAWN_REFUSED,
        SpawnOutcome::Denied => SPAWN_DENIED,
    };
    model::log(state, rec.project_id, action, &spawn_detail(rec), rec.requester_cell, now);
}

/// What the Activity calls a cell: its name, else its profile's.
pub(super) fn cell_label(state: &Value, cell: &Value) -> String {
    let shown = |v: &Value| text(v, "name").map(str::trim).filter(|n| !n.is_empty()).map(str::to_string);
    let profile = || crate::automation::profile(state, cell.get("profileId")).and_then(shown);
    shown(cell).or_else(profile).unwrap_or_else(|| model::id(cell).to_string())
}

/// The agents among `cells` (no shell, no SSH session).
#[derive(Debug, Default, PartialEq)]
pub struct SpawnedCells {
    /// All of them: one whose CLI is not installed runs once the user has installed it.
    pub ids: Vec<String>,
    /// Those that start now.
    pub names: Vec<String>,
    /// The CLI of those that start now, when it is the same for all.
    pub provider: Option<String>,
}

/// `starts` says whether the CLI of a profile is installed.
pub fn spawned_cells(state: &Value, cells: &[Value], starts: impl Fn(&str) -> bool) -> SpawnedCells {
    let agents: Vec<&Value> = cells.iter().filter(|c| model::is_agent_cell(state, c)).collect();
    let starting: Vec<&Value> = agents.iter().copied().filter(|c| starts(text(c, "profileId").unwrap_or_default())).collect();
    let mut clis: Vec<String> = starting.iter().filter_map(|c| model::profile_cli(state, c.get("profileId"))).collect();
    clis.dedup();
    SpawnedCells {
        ids: agents.iter().map(|c| model::id(c).to_string()).collect(),
        names: starting.iter().map(|c| cell_label(state, c)).collect(),
        provider: clis.pop().filter(|_| clis.is_empty()),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn detail_names_requester_targets_depth_and_provider() {
        let t = vec!["Reviewer".to_string(), "Tester".to_string()];
        let rec = SpawnRecord {
            project_id: "p",
            requester: "Lead",
            requester_cell: Some("c1"),
            depth: 1,
            targets: &t,
            provider: Some("claude"),
            outcome: SpawnOutcome::Started,
        };
        assert_eq!(spawn_detail(&rec), "Lead -> Reviewer, Tester (depth 1, claude)");
        let refused = SpawnRecord { outcome: SpawnOutcome::Refused("rateMinute"), provider: None, ..rec };
        assert_eq!(spawn_detail(&refused), "Lead -> Reviewer, Tester (depth 1): rateMinute");
    }

    #[test]
    fn log_spawn_adds_one_event_with_the_action() {
        let mut s = json!({ "automation": { "paused": false, "tasks": [], "messages": [], "events": [] } });
        let t = vec!["Dev".to_string()];
        let rec = SpawnRecord {
            project_id: "p",
            requester: "Lead",
            requester_cell: Some("c1"),
            depth: 2,
            targets: &t,
            provider: None,
            outcome: SpawnOutcome::Denied,
        };
        log_spawn(&mut s, &rec, 7);
        assert_eq!(s["automation"]["events"].as_array().unwrap().len(), 1);
        let e = &s["automation"]["events"][0];
        assert_eq!(
            (e["action"].as_str(), e["projectId"].as_str(), e["cellId"].as_str(), e["createdAt"].as_i64()),
            (Some(SPAWN_DENIED), Some("p"), Some("c1"), Some(7))
        );
    }

    #[test]
    fn spawned_cells_are_the_agents_with_their_common_cli() {
        let state = json!({ "profiles": [
            { "id": "claude", "name": "Claude", "cli": "claude" }, { "id": "codex", "name": "Codex", "cli": "codex" },
            { "id": "shell", "name": "PowerShell", "cli": "shell" }] });
        let dev = json!({ "id": "a", "profileId": "claude", "name": "Dev" });
        let plain = json!({ "id": "b", "profileId": "claude" });
        let shell = json!({ "id": "c", "profileId": "shell", "name": "Logs" });
        let ssh = json!({ "id": "d", "profileId": "shell", "ssh": { "hostId": "h" } });
        let found = spawned_cells(&state, &[dev.clone(), plain, shell.clone(), ssh], |_| true);
        assert_eq!((found.ids, found.names), (vec!["a".into(), "b".into()], vec!["Dev".into(), "Claude".into()]));
        assert_eq!(found.provider.as_deref(), Some("claude"));
        let codex = json!({ "id": "e", "profileId": "codex" });
        assert_eq!(spawned_cells(&state, &[dev.clone(), codex.clone()], |_| true).provider, None);
        assert_eq!(spawned_cells(&state, &[shell], |_| true), SpawnedCells::default());
        // Without the Codex CLI only the other one starts.
        let found = spawned_cells(&state, &[dev, codex], |profile| profile != "codex");
        assert_eq!((found.ids, found.names), (vec!["a".into(), "e".into()], vec!["Dev".into()]));
        assert_eq!(found.provider.as_deref(), Some("claude"));
    }
}
