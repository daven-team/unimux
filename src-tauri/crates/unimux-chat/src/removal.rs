//! What goes with an agent or a chat that the user removes for good, and what is left of it. The shapes are mirrored in
//! `src/shared/agentRemoval.ts`. Every kind of data says in [`kinds`] what becomes of it.
pub mod kinds;
mod plan;

use serde::{Deserialize, Serialize};
use unimux_providers::ProviderId;

use crate::ids::ThreadId;

pub use plan::{ChatPlan, PlannedChat, PlannedSession, PlannedWorktree};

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
    /// The name of the list these facts tell about: what the user agreed to is carried out by it.
    pub plan: String,
    /// The file of the agent, which goes to the bin.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    /// The list of chats was damaged: nothing of the chats is deleted, they go to the archive.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub only_archive: bool,
    pub chats: u32,
    /// Of them: in the archive.
    pub archived: u32,
    /// Of them: an agent works there now.
    pub working: u32,
    /// Of them: a question waits for the user.
    pub asking: u32,
    /// Messages that wait in their queues.
    pub queued: u32,
    pub files: u32,
    pub bytes: u64,
    /// The projects the chats are in, by their ids.
    pub projects: Vec<String>,
    /// They only start this agent, so they go.
    pub routines: Vec<NamedRow>,
    /// They have a step for it and stay.
    pub workflows: Vec<NamedRow>,
    /// The routines that start such a workflow: they stay, turned off.
    pub paused: Vec<NamedRow>,
    /// What its chats wait for.
    pub waits: u32,
    /// Its cards on the dashboard; they stay.
    pub cards: u32,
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
    /// Where the history that stays lies, when that is known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub place: Option<String>,
}

/// What becomes of the history a provider keeps itself.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HistoryEnd {
    /// unimux deletes its files.
    Deleted,
    /// The provider puts it into its archive.
    Archived,
    /// It is not where the provider keeps it now, so nothing is deleted.
    Missing,
    /// It may be of somebody else, or the provider has no way to delete it.
    Stays,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemovedWorktree {
    pub path: String,
    /// It has work that is nowhere else, so it stays.
    pub has_work: bool,
}

/// What the user agreed to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemovalChoice {
    /// [`RemovalFacts::plan`].
    pub plan: String,
    /// The chats go to the archive and keep all that is theirs.
    #[serde(default)]
    pub keep_chats: bool,
    /// The bin does not take the file, and the user wants it gone all the same.
    #[serde(default)]
    pub is_for_good: bool,
}

/// How a removal ended.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RemovalAnswer {
    /// It is gone, but for this.
    Left(Vec<RemovalLeft>),
    /// Nothing was removed: there is more than the user agreed to.
    Changed(Box<RemovalFacts>),
    /// Nothing was removed: the bin does not take this file.
    NoBin(String),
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
            "plan": "p", "file": "D:\\a.md", "chats": 2, "archived": 1, "working": 1, "asking": 0, "queued": 0, "files": 3, "bytes": 4096,
            "projects": ["p1"], "routines": [{ "id": "r", "name": "R" }], "workflows": [], "paused": [], "waits": 1, "cards": 0,
            "groups": ["G"], "providers": [{ "provider": "codex", "sessions": 2, "history": "archived" }],
            "worktrees": [{ "path": "D:\\w", "hasWork": true }]
        });
        assert_eq!(serde_json::to_value(serde_json::from_value::<RemovalFacts>(facts.clone()).unwrap()).unwrap(), facts);
        let choice: RemovalChoice = serde_json::from_value(json!({ "plan": "p" })).unwrap();
        assert_eq!(choice, RemovalChoice { plan: "p".into(), keep_chats: false, is_for_good: false });
        assert_eq!(serde_json::to_value(RemovalAnswer::Left(vec![])).unwrap(), json!({ "left": [] }));
        assert_eq!(serde_json::to_value(RemovalAnswer::NoBin("f".into())).unwrap(), json!({ "noBin": "f" }));
        let left = RemovalLeft { kind: LeftKind::Worktree, what: "D:\\w".into() };
        assert_eq!(serde_json::to_value(&left).unwrap(), json!({ "kind": "worktree", "what": "D:\\w" }));
    }
}
