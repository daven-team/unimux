//! What one message of the user leads to over several agents: how much they may do for it, and how the user ends it. Everything
//! goes back to a turn of the user ([`Talk::root`](crate::talk::Talk::root)); the counts live as long as the app.
use std::collections::{BTreeMap, HashSet, VecDeque};
use std::sync::atomic::Ordering;

use futures::FutureExt as _;

use crate::actor::Cmd;
use crate::event::NoticeLevel;
use crate::ids::{ThreadId, TurnId};
use crate::notices::REQUEST_LIMIT;
use crate::service::{ChatService, Shared};
use crate::talk::{Ending, Owed, OwedState, TalkRoot};
use crate::thread::{ChatThread, ThreadStatus};

/// So many of them are remembered, the ones used last.
const KNOWN: usize = 200;
/// The user may refuse so many teams for one message; then nobody asks them again.
pub const TEAM_REFUSALS: u32 = 2;
/// An agent that is stopped may just have started or asked another one, so the tree is looked at again.
const ROUNDS: usize = 5;

#[derive(Debug, Default)]
struct Request {
    /// The tasks and messages that agents gave each other for it.
    orders: u32,
    /// The user knows that there will be no more.
    is_told: bool,
    /// The teams the user said no to.
    refused_teams: u32,
}

/// The messages of the user that agents work for.
#[derive(Debug, Default)]
pub(crate) struct Requests(VecDeque<(TalkRoot, Request)>);

impl Requests {
    fn of(&mut self, root: &TalkRoot) -> &mut Request {
        let known = self.0.iter().position(|(r, _)| r == root).and_then(|at| self.0.remove(at));
        if known.is_none() && self.0.len() >= KNOWN {
            self.0.pop_front();
        }
        self.0.push_back(known.unwrap_or_else(|| (root.clone(), Request::default())));
        &mut self.0.back_mut().expect("just put there").1
    }

    /// The user wrote into the turn that runs: a word of theirs like any other.
    pub fn begins_again(&mut self, root: &TalkRoot) {
        self.0.retain(|(r, _)| r != root);
    }
}

/// A chat below another one ([`below`]).
struct Helper {
    thread: ChatThread,
    /// The messages it works for; `None`: an agent of the tree started it, so all it does belongs there.
    messages: Option<Vec<String>>,
}

/// Who works for `top`, over every level: the agents it started or wrote to, those that these started or wrote to, and so on.
/// Of a chat that only has a message of the tree just what it asked others for the same word of the user. The same rule as
/// `helperTree` of `src/shared/helperTree.ts`, which shows them. `never`: the chat that all of them work for in the end.
fn below(top: &ThreadId, only_for: Option<Vec<Option<TalkRoot>>>, never: &ThreadId, threads: &[ChatThread]) -> Vec<Helper> {
    let mut found: Vec<Helper> = Vec::new();
    let mut open = VecDeque::from([(top.clone(), only_for)]);
    while let Some((at, roots)) = open.pop_front() {
        for thread in threads.iter().filter(|t| !t.archived && t.id != *top && t.id != *never) {
            if found.iter().any(|helper| helper.thread.id == thread.id) {
                continue;
            }
            let by = thread.spawn.as_ref().and_then(|spawn| spawn.by_thread_id.as_ref());
            let is_started = roots.is_none() && by == Some(&at.0);
            let is_it = |o: &&Owed| o.is_open() && o.to == at && roots.as_ref().is_none_or(|roots| roots.contains(&o.root));
            let owed: Vec<&Owed> = thread.talk.owed.iter().filter(is_it).collect();
            if !is_started && owed.is_empty() {
                continue;
            }
            let roots = (!is_started).then(|| owed.iter().map(|o| o.root.clone()).collect());
            open.push_back((thread.id.clone(), roots));
            let messages = (!is_started).then(|| owed.iter().map(|o| o.id.clone()).collect());
            found.push(Helper { thread: thread.clone(), messages });
        }
    }
    found
}

impl Shared {
    /// The word of the user that `thread` works for now.
    fn root_of(&self, thread: &ThreadId) -> TalkRoot {
        self.index.get(thread).and_then(|t| t.talk.root).unwrap_or_else(|| TalkRoot {
            thread_id: thread.clone(),
            turn_id: self.turns.lock().get(thread).cloned().unwrap_or_else(|| TurnId(String::new())),
        })
    }

    /// Marks what is only being started for one of `by`, or is one of them. How many.
    fn stop_starting(&self, by: &HashSet<ThreadId>) -> usize {
        let mut starting = self.starting.lock();
        let is_it =
            |s: &&mut super::Starting| !s.stopped && (by.contains(&s.id) || s.by.as_ref().is_some_and(|id| by.contains(id)));
        starting.iter_mut().filter(is_it).map(|s| s.stopped = true).count()
    }
}

impl ChatService {
    /// [`Shared::root_of`], which goes along with every message that `thread` sends to another agent. The answers find it there.
    pub fn request_of(&self, thread: &ThreadId) -> TalkRoot {
        let root = self.shared().root_of(thread);
        self.shared().change_talk(thread, |talk| talk.root = Some(root.clone()));
        root
    }

    /// Whether the agents did all that one word of the user may lead to, `most` tasks and messages.
    pub fn is_request_done(&self, thread: &ThreadId, most: u32) -> bool {
        let root = self.shared().root_of(thread);
        self.shared().requests.lock().of(&root).orders >= most
    }

    /// Says so in the chat where the user wrote, once.
    pub fn tell_request_done(&self, thread: &ThreadId, most: u32) {
        let root = self.shared().root_of(thread);
        if !std::mem::replace(&mut self.shared().requests.lock().of(&root).is_told, true) {
            let params = BTreeMap::from([("n".to_string(), most.to_string())]);
            self.post_notice(&root.thread_id, NoticeLevel::Info, REQUEST_LIMIT, params);
        }
    }

    /// `thread` gave another agent a task or a message.
    pub fn count_order(&self, thread: &ThreadId) {
        let root = self.shared().root_of(thread);
        self.shared().requests.lock().of(&root).orders += 1;
    }

    /// Whether the user is asked about no more teams for what they wrote last.
    pub fn is_team_refused(&self, thread: &ThreadId) -> bool {
        let root = self.shared().root_of(thread);
        self.shared().requests.lock().of(&root).refused_teams >= TEAM_REFUSALS
    }

    pub fn count_team_refusal(&self, thread: &ThreadId) {
        let root = self.shared().root_of(thread);
        self.shared().requests.lock().of(&root).refused_teams += 1;
    }

    /// Stops the agents that work for `thread`, over every level, and answers how many. The thread itself goes on, and nobody
    /// tells it of the stop: that would be its next turn. A chat of the user that only has a message from there goes on with the
    /// rest of its work. `only`: just this one of them with those below it, and the chat that waits for it hears of it.
    pub async fn stop_helpers(&self, thread: &ThreadId, only: Option<&ThreadId>) -> usize {
        let mut stopped = 0;
        let mut done: HashSet<ThreadId> = HashSet::new();
        for _ in 0..ROUNDS {
            let all = self.shared().index.all();
            let mut helpers = below(thread, None, thread, &all);
            if let Some(only) = only {
                let Some(at) = helpers.iter().position(|helper| helper.thread.id == *only) else { break };
                let one = helpers.swap_remove(at);
                let roots = one.messages.as_ref().map(|ids| {
                    one.thread.talk.owed.iter().filter(|o| ids.contains(&o.id)).map(|o| o.root.clone()).collect::<Vec<_>>()
                });
                helpers = below(only, roots, thread, &all);
                helpers.push(one);
            }
            let tree: HashSet<ThreadId> = helpers.iter().map(|helper| helper.thread.id.clone()).collect();
            // What is only being started belongs to one of them, or to the chat itself.
            let mut by = tree.clone();
            by.extend(only.is_none().then(|| thread.clone()));
            stopped += self.shared().stop_starting(&by);
            helpers.retain(|helper| done.insert(helper.thread.id.clone()));
            if helpers.is_empty() {
                break;
            }
            stopped += self.stop_these(&helpers, |to| tree.contains(to) || only.is_none() && to == thread).await;
        }
        stopped
    }

    /// `is_quiet`: that chat hears nothing of the answers it still waits for.
    async fn stop_these(&self, helpers: &[Helper], is_quiet: impl Fn(&ThreadId) -> bool) -> usize {
        let shared = self.shared();
        for Helper { thread, messages } in helpers {
            let is_it = |o: &Owed| o.is_open() && messages.as_ref().is_none_or(|ids| ids.contains(&o.id));
            for owed in thread.talk.owed.iter().filter(|o| o.state == OwedState::Sending && is_it(o)) {
                // It is on its way: without this it does not run when it gets there.
                shared.agreed.lock().remove(&owed.id);
            }
            shared.change_talk(&thread.id, |talk| {
                talk.owed.retain(|o| !(is_quiet(&o.to) && is_it(o)));
                talk.owed.iter_mut().filter(|o| is_it(o)).for_each(|o| o.ends(Ending::Stopped));
            });
            if messages.is_none() {
                // One that waits for others between two turns has none that ends interrupted.
                if thread.talk.owed.iter().any(is_it) {
                    shared.index.update(&thread.id, |t| t.stopped = true);
                    shared.index.schedule_save();
                }
                shared.forget_resume(&thread.id);
                shared.notify(|observer| observer.stop_ordered(&thread.id));
            }
        }
        // Together: while one session takes its time to stop, no other goes on and starts more agents.
        let stops = helpers.iter().filter(|helper| self.has_work(helper)).map(|Helper { thread, messages }| match messages {
            None => self.ask(&thread.id, |reply| Cmd::StopByUser { starting: false, is_told: true, reply }).boxed(),
            Some(ids) => self.ask(&thread.id, |reply| Cmd::StopMessages { ids: ids.clone(), reply }).boxed(),
        });
        let stopped = futures::future::join_all(stops).await;
        stopped.into_iter().filter(|stopped| matches!(stopped, Ok(true))).count()
    }

    /// Whether there is anything to stop: asking a chat that sleeps would only wake its actor.
    fn has_work(&self, Helper { thread, .. }: &Helper) -> bool {
        use ThreadStatus::{Resuming, Starting};
        !self.shared().shutting_down.load(Ordering::SeqCst)
            && (self.shared().actors.lock().contains_key(&thread.id) || matches!(thread.status, Starting | Resuming))
    }
}

#[cfg(test)]
#[path = "requests_tests.rs"]
mod tests;
