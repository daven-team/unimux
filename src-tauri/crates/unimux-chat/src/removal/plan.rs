//! The chats that go, with everything of them that has a name. It is made once, shown to the user and then carried out as it is.
use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use unimux_providers::ProviderId;

use super::{HistoryEnd, ProviderHistory, RemovalFacts, RemovedWorktree};
use crate::claude::history::Span;
use crate::ids::ThreadId;
use crate::thread::WorktreeRef;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatPlan {
    /// The list of chats was damaged, so nobody can say what belongs to whom: the chats of the agent only go to the archive.
    pub only_archive: bool,
    pub chats: Vec<PlannedChat>,
    pub sessions: Vec<PlannedSession>,
    pub worktrees: Vec<PlannedWorktree>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedChat {
    pub id: ThreadId,
    pub project_id: String,
    pub is_archived: bool,
    pub is_working: bool,
    pub is_asking: bool,
    pub queued: u32,
    /// Of what was said in it.
    pub log_bytes: u64,
    pub files: u32,
    pub file_bytes: u64,
}

/// A session of a provider that one of the chats began and nobody else uses.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedSession {
    pub provider: ProviderId,
    pub id: String,
    pub end: HistoryEnd,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub place: Option<String>,
    /// When the chat had it.
    #[serde(default)]
    pub span: Span,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedWorktree {
    pub project_root: String,
    pub worktree: WorktreeRef,
    pub has_work: bool,
}

impl ChatPlan {
    /// Whether there is something the user who saw `agreed` does not know of. What went meanwhile does not count, nor what an agent
    /// said that was at work then.
    pub fn has_more_than(&self, agreed: &ChatPlan) -> bool {
        let known: BTreeMap<_, _> = agreed.chats.iter().map(|chat| (&chat.id, chat)).collect();
        let is_new = |chat: &PlannedChat| {
            let Some(before) = known.get(&chat.id) else { return true };
            let went_on = chat.is_working || chat.is_asking || chat.log_bytes > before.log_bytes;
            chat.queued > before.queued || !(before.is_working || before.is_asking) && went_on
        };
        let has_worktree = |tree: &PlannedWorktree| {
            agreed.worktrees.iter().any(|known| known.worktree.path == tree.worktree.path && known.has_work == tree.has_work)
        };
        // A history that was to stay, or that nobody was told of.
        let has_session = |session: &PlannedSession| {
            matches!(session.end, HistoryEnd::Stays | HistoryEnd::Missing)
                || agreed.sessions.iter().any(|known| (&known.id, known.end) == (&session.id, session.end))
        };
        self.chats.iter().any(is_new) || !self.sessions.iter().all(has_session) || !self.worktrees.iter().all(has_worktree)
    }

    /// Fills in what the question says of the chats.
    pub fn tell(&self, facts: &mut RemovalFacts) {
        let count = |is: fn(&PlannedChat) -> bool| to_u32(self.chats.iter().filter(|chat| is(chat)).count());
        facts.only_archive = self.only_archive;
        facts.chats = to_u32(self.chats.len());
        facts.archived = count(|chat| chat.is_archived);
        facts.working = count(|chat| chat.is_working);
        facts.asking = count(|chat| chat.is_asking);
        facts.queued = self.chats.iter().map(|chat| chat.queued).sum();
        facts.files = self.chats.iter().map(|chat| chat.files).sum();
        facts.bytes = self.chats.iter().map(|chat| chat.file_bytes).sum();
        let projects: BTreeSet<_> = self.chats.iter().map(|chat| chat.project_id.clone()).collect();
        facts.projects = projects.into_iter().collect();
        for session in &self.sessions {
            let same = |row: &&mut ProviderHistory| {
                row.provider == session.provider && row.history == session.end && row.place == session.place
            };
            match facts.providers.iter_mut().find(same) {
                Some(row) => row.sessions += 1,
                None => facts.providers.push(ProviderHistory {
                    provider: session.provider.clone(),
                    sessions: 1,
                    history: session.end,
                    place: session.place.clone(),
                }),
            }
        }
        let tree = |tree: &PlannedWorktree| RemovedWorktree { path: tree.worktree.path.clone(), has_work: tree.has_work };
        facts.worktrees = self.worktrees.iter().map(tree).collect();
    }
}

fn to_u32(count: usize) -> u32 {
    u32::try_from(count).unwrap_or(u32::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chat(id: &str) -> PlannedChat {
        PlannedChat {
            id: ThreadId(id.into()),
            project_id: "p".into(),
            is_archived: false,
            is_working: false,
            is_asking: false,
            queued: 0,
            log_bytes: 10,
            files: 2,
            file_bytes: 100,
        }
    }

    fn plan(chats: Vec<PlannedChat>) -> ChatPlan {
        ChatPlan { chats, ..ChatPlan::default() }
    }

    #[test]
    fn only_what_is_new_asks_again() {
        let agreed = plan(vec![chat("a"), PlannedChat { is_working: true, ..chat("b") }]);
        let is_new = |chats| plan(chats).has_more_than(&agreed);
        assert!(!is_new(vec![chat("a"), chat("b")]), "the turn ended");
        assert!(!is_new(vec![chat("a")]), "one went");
        assert!(!is_new(vec![PlannedChat { is_working: true, log_bytes: 900, ..chat("b") }]), "it was at work");
        assert!(is_new(vec![chat("a"), chat("c")]), "a new chat");
        assert!(is_new(vec![PlannedChat { log_bytes: 11, ..chat("a") }]), "a new message");
        assert!(is_new(vec![PlannedChat { is_working: true, ..chat("a") }]), "it works now");
        assert!(is_new(vec![PlannedChat { queued: 1, is_working: true, ..chat("b") }]), "a message waits");
    }

    #[test]
    fn a_worktree_that_got_work_asks_again() {
        let tree = |has_work| PlannedWorktree {
            project_root: "r".into(),
            worktree: WorktreeRef { path: "w".into(), branch: "b".into() },
            has_work,
        };
        let with = |trees| ChatPlan { worktrees: trees, ..ChatPlan::default() };
        assert!(with(vec![tree(true)]).has_more_than(&with(vec![tree(false)])));
        assert!(with(vec![tree(false)]).has_more_than(&with(vec![])));
        assert!(!with(vec![]).has_more_than(&with(vec![tree(false)])));
    }

    #[test]
    fn a_history_that_was_to_stay_asks_again_before_it_goes() {
        let with = |id: &str, end| ChatPlan {
            sessions: vec![PlannedSession {
                provider: ProviderId::new("claude").unwrap(),
                id: id.into(),
                end,
                place: None,
                span: Span::default(),
            }],
            ..ChatPlan::default()
        };
        let deleted = with("1", HistoryEnd::Deleted);
        assert!(deleted.has_more_than(&with("1", HistoryEnd::Stays)));
        assert!(deleted.has_more_than(&with("2", HistoryEnd::Deleted)));
        assert!(!deleted.has_more_than(&deleted));
        assert!(!with("1", HistoryEnd::Stays).has_more_than(&deleted), "less goes than they agreed to");
    }

    #[test]
    fn the_question_counts_what_is_there() {
        let session = |provider: &str, id: &str, end| PlannedSession {
            provider: ProviderId::new(provider).unwrap(),
            id: id.into(),
            end,
            place: None,
            span: Span::default(),
        };
        let plan = ChatPlan {
            only_archive: false,
            chats: vec![chat("a"), PlannedChat { is_archived: true, queued: 3, project_id: "q".into(), ..chat("b") }],
            sessions: vec![
                session("codex", "1", HistoryEnd::Archived),
                session("codex", "2", HistoryEnd::Archived),
                session("claude", "3", HistoryEnd::Stays),
            ],
            worktrees: vec![],
        };
        let mut facts = RemovalFacts::default();
        plan.tell(&mut facts);
        assert_eq!((facts.chats, facts.archived, facts.queued, facts.files, facts.bytes), (2, 1, 3, 4, 200));
        assert_eq!(facts.projects, ["p", "q"]);
        let rows: Vec<_> = facts.providers.iter().map(|p| (p.provider.as_str(), p.sessions, p.history)).collect();
        assert_eq!(rows, [("codex", 2, HistoryEnd::Archived), ("claude", 1, HistoryEnd::Stays)]);
    }
}
