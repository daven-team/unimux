//! What goes with an agent or a chat that the user removes for good, and what is left of it. The shapes are mirrored in
//! `src/shared/agentRemoval.ts`.
use serde::{Deserialize, Serialize};
use unimux_providers::ProviderId;

use crate::ids::ThreadId;

/// `{ "agentRef": ... }` or `{ "threadId": ... }`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RemovalTarget {
    AgentRef(String),
    ThreadId(ThreadId),
}

/// What the question to the user says.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemovalFacts {
    pub chats: u32,
    /// Of them: an agent works there now.
    pub working: u32,
    /// Messages that wait in their queues.
    pub queued: u32,
    pub files: u32,
    pub bytes: u64,
    pub routines: Vec<NamedRow>,
    pub workflows: Vec<NamedRow>,
    /// The names of the groups the agent is in.
    pub groups: Vec<String>,
    pub providers: Vec<ProviderHistory>,
    pub worktrees: Vec<RemovedWorktree>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NamedRow {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderHistory {
    pub provider: ProviderId,
    pub sessions: u32,
    pub history: HistoryEnd,
}

/// What becomes of the history a provider keeps itself.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HistoryEnd {
    Deleted,
    Archived,
    Stays,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemovedWorktree {
    pub path: String,
    /// It has work that is nowhere else, so it stays.
    pub has_work: bool,
}

/// Something that could not be removed or was left on purpose.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemovalLeft {
    pub kind: LeftKind,
    pub what: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LeftKind {
    Worktree,
    Session,
    File,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_shapes_are_the_ones_of_the_window() {
        for (raw, target) in [
            (json!({ "agentRef": "unimux:a" }), RemovalTarget::AgentRef("unimux:a".into())),
            (json!({ "threadId": "t" }), RemovalTarget::ThreadId(ThreadId("t".into()))),
        ] {
            assert_eq!(serde_json::to_value(&target).unwrap(), raw);
            assert_eq!(serde_json::from_value::<RemovalTarget>(raw).unwrap(), target);
        }
        assert!(serde_json::from_value::<RemovalTarget>(json!({ "agentRef": "a", "threadId": "t" })).is_err());
        let facts = json!({
            "chats": 2, "working": 1, "queued": 0, "files": 3, "bytes": 4096, "routines": [{ "id": "r", "name": "R" }], "workflows": [],
            "groups": ["G"], "providers": [{ "provider": "codex", "sessions": 2, "history": "archived" }],
            "worktrees": [{ "path": "D:\\w", "hasWork": true }]
        });
        assert_eq!(serde_json::to_value(serde_json::from_value::<RemovalFacts>(facts.clone()).unwrap()).unwrap(), facts);
        let left = RemovalLeft { kind: LeftKind::Worktree, what: "D:\\w".into() };
        assert_eq!(serde_json::to_value(&left).unwrap(), json!({ "kind": "worktree", "what": "D:\\w" }));
    }
}
