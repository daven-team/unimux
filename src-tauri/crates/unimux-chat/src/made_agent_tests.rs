//! What a chat keeps of a call that made an agent, for each kind of provider: `test/fixtures/chat-events/made-agent.json`
//! holds the messages and the item they become, and `src/shared/madeAgent.ts` finds the agent in the same items.

use serde_json::Value;

use crate::acp::map::AcpMapper;
use crate::claude::map::ClaudeMapper;
use crate::codex::map::CodexMapper;
use crate::event::ThreadEvent;

#[test]
fn a_made_agent_is_in_the_part_of_the_call_that_is_kept() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../test/fixtures/chat-events/made-agent.json");
    // The instructions stand before the action, and no provider keeps so much of an input.
    let text = std::fs::read_to_string(path).unwrap().replace("<LONG>", &"Run the tests. ".repeat(300));
    let cases: Vec<Value> = serde_json::from_str(&text).unwrap();
    assert_eq!(cases.len(), 3);
    for case in cases {
        let provider = case["provider"].as_str().unwrap();
        let (mut claude, mut codex, mut acp) = (ClaudeMapper::new("/p".into()), CodexMapper::new(), AcpMapper::new());
        let map = |message: &Value| {
            let method = message["method"].as_str().unwrap_or_default();
            match provider {
                "claude" => claude.on_line(&message.to_string()),
                "codex" => codex.on_notification(method, &message["params"]),
                _ => acp.on_notification(method, &message["params"]),
            }
        };
        let events: Vec<ThreadEvent> = case["messages"].as_array().unwrap().iter().flat_map(map).collect();
        let Some(ThreadEvent::ItemCompleted { item }) = events.last() else { panic!("{provider}: {events:?}") };
        let mut body = serde_json::to_value(&item.body).unwrap();
        let input = body.as_object_mut().unwrap().remove("inputSummary").unwrap();
        assert!(!input.as_str().unwrap().contains("create"), "{provider}");
        assert_eq!(body, case["item"], "{provider}");
    }
}
