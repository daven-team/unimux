//! The unimux tools of the agents and the questions unimux asks before they remove, push or write somewhere (the same rule as
//! TS `agentToolsOf`, src/shared/agentTools.ts). The switch of the tools is gone, so they count as on; whoever had turned it
//! off (`agentTools: false`) is asked, whatever they chose about the questions.
use serde_json::Value;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AgentTools {
    pub on: bool,
    pub asks: bool,
}

/// The rule for the state's `settings`; what is not stored counts as on.
pub fn agent_tools_of(settings: &Value) -> AgentTools {
    let is_off = |key: &str| settings.get(key) == Some(&Value::Bool(false));
    AgentTools { on: true, asks: is_off("agentTools") || !is_off("agentToolsConfirm") }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_rule_is_the_one_of_the_page() {
        let cases: Vec<Value> = serde_json::from_str(include_str!("../../../../test/fixtures/agent-tools-rule.json")).unwrap();
        assert_eq!(cases.len(), 4);
        for case in cases {
            let AgentTools { on, asks } = agent_tools_of(&case["settings"]);
            assert_eq!(serde_json::json!({ "on": on, "asks": asks }), case["rule"], "{}", case["settings"]);
        }
        assert_eq!(agent_tools_of(&serde_json::json!({})), AgentTools { on: true, asks: true });
    }
}
