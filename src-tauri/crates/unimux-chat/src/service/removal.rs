//! Removing an agent or a chat with everything that belongs to it, as far as the chats go. The app puts the rest around it and
//! keeps the list on the disk while it is carried out (`unimux-app/src/removal`). In order: [`ChatService::hold_for_removal`],
//! [`ChatService::plan_removal`], [`ChatService::halt_chats`], [`ChatService::erase_chats`]. Only the last one deletes, and only
//! what its list names; doing it again does no harm.
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use unimux_providers::{AgentTransport, ProviderId};

use crate::actor::Cmd;
use crate::adapter::{ChatError, ChatErrorCode};
use crate::claude::history::{self, Found, Span, is_session_id};
use crate::erase::Eraser;
use crate::event::ThreadEvent;
use crate::files::store::FilesFile;
use crate::handoff::PendingBranch;
use crate::ids::ThreadId;
use crate::notices;
use crate::removal::kinds::places_of;
use crate::removal::{ChatPlan, HistoryEnd, LeftKind, PlannedChat, PlannedSession, PlannedWorktree, RemovalLeft, RemovalTarget};
use crate::service::{ChatService, Shared, WorktreeRemoval, read_store, unknown_thread};
use crate::store::ChatDirs;
use crate::store::queue::SavedQueue;
use crate::thread::{ChatThread, PersistedEvent, ThreadStatus};

/// What is being removed: nothing new begins there.
#[derive(Default)]
pub(crate) struct Leaving {
    agents: HashSet<String>,
    chats: HashSet<ThreadId>,
}

/// Ends the hold when it is dropped.
pub struct RemovalHold {
    shared: Arc<Shared>,
    target: RemovalTarget,
}

impl Drop for RemovalHold {
    fn drop(&mut self) {
        let mut leaving = self.shared.leaving.lock();
        match &self.target {
            RemovalTarget::AgentRef(agent) => leaving.agents.remove(agent),
            RemovalTarget::ThreadId(chat) => leaving.chats.remove(chat),
        };
        drop(leaving);
        // One of them may have waited for a free session, and stays.
        self.shared.live_changed.notify_waiters();
    }
}

fn being_removed() -> ChatError {
    ChatError::new(ChatErrorCode::Refused, notices::BEING_REMOVED).with_key(notices::BEING_REMOVED)
}

impl Shared {
    /// `Err` while the agent is removed.
    pub(crate) fn check_agent_stays(&self, agent_ref: &str) -> Result<(), ChatError> {
        if self.leaving.lock().agents.contains(agent_ref) { Err(being_removed()) } else { Ok(()) }
    }

    /// `Err` while the chat or its agent is removed.
    pub(crate) fn check_stays(&self, thread: &ThreadId) -> Result<(), ChatError> {
        let leaving = self.leaving.lock();
        let has_agent = || self.index.get(thread).is_some_and(|t| leaving.agents.contains(&t.agent_ref));
        if leaving.chats.contains(thread) || !leaving.agents.is_empty() && has_agent() { Err(being_removed()) } else { Ok(()) }
    }
}

/// What of one chat only its files say.
struct OnDisk {
    chat: PlannedChat,
    /// Every session it had, the last one too, with the time of the last thing the chat heard while it had it.
    sessions: BTreeMap<String, Option<i64>>,
}

fn is_working(status: ThreadStatus) -> bool {
    matches!(status, ThreadStatus::Starting | ThreadStatus::Resuming | ThreadStatus::Working)
}

fn look_at(dirs: &ChatDirs, thread: &ChatThread) -> std::io::Result<OnDisk> {
    let mut sessions: BTreeMap<String, Option<i64>> = thread.provider_session_id.iter().map(|id| (id.clone(), None)).collect();
    // The one the lines are of.
    let mut current: Option<String> = None;
    let mut log_bytes = 0;
    for path in [dirs.old_log(&thread.id), dirs.log(&thread.id)] {
        let file = match std::fs::File::open(path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            file => file?,
        };
        log_bytes += file.metadata()?.len();
        for line in BufReader::new(file).split(b'\n') {
            let line = line?;
            // Most lines are something else, and long.
            if contains(&line, b"\"sessionReady\"")
                && let Ok(PersistedEvent { event: ThreadEvent::SessionReady { provider_session_id, .. }, .. }) =
                    serde_json::from_slice(&line)
            {
                sessions.entry(provider_session_id.clone()).or_default();
                current = Some(provider_session_id);
            }
            if let (Some(last), Some(at)) = (current.as_ref().and_then(|id| sessions.get_mut(id)), written_at(&line)) {
                *last = Some(last.map_or(at, |last| last.max(at)));
            }
            // What the chat notes after that is not from the session.
            if contains(&line, b"\"sessionEnded\"") && is_end(&line) {
                current = None;
            }
        }
    }
    let (mut files, mut file_bytes) = (0, 0);
    for entry in std::fs::read_dir(dirs.media_dir().join(&thread.id.0)).into_iter().flatten().flatten() {
        let Ok(about) = entry.metadata().map(|about| (about.is_file(), about.len())) else { continue };
        let name = entry.file_name().to_string_lossy().into_owned();
        if about.0 {
            file_bytes += about.1;
            // The others say what is known of these.
            files += u32::from(name.split('.').next().is_some_and(|hash| hash.len() == 64));
        }
    }
    let queued = SavedQueue::load(dirs, &thread.id).unwrap_or_default().items.len();
    let chat = PlannedChat {
        id: thread.id.clone(),
        project_id: thread.project_id.clone(),
        is_archived: thread.archived,
        is_working: is_working(thread.status),
        is_asking: thread.status == ThreadStatus::NeedsYou || thread.open_questions > 0,
        queued: u32::try_from(queued).unwrap_or(u32::MAX),
        log_bytes,
        files,
        file_bytes,
    };
    Ok(OnDisk { chat, sessions })
}

fn contains(line: &[u8], what: &[u8]) -> bool {
    line.windows(what.len()).any(|part| part == what)
}

/// The time of a line of a log, which stands near its beginning.
fn written_at(line: &[u8]) -> Option<i64> {
    let start = String::from_utf8_lossy(&line[..line.len().min(80)]).into_owned();
    let (_, rest) = start.split_once("\"at\":")?;
    rest.split_once(',')?.0.trim().parse().ok()
}

fn is_end(line: &[u8]) -> bool {
    matches!(serde_json::from_slice(line), Ok(PersistedEvent { event: ThreadEvent::SessionEnded { .. }, .. }))
}

impl ChatService {
    /// Nothing new begins with the agent or in the chat until the answer is dropped.
    pub fn hold_for_removal(&self, target: &RemovalTarget) -> Result<RemovalHold, ChatError> {
        let mut leaving = self.shared().leaving.lock();
        let is_new = match target {
            RemovalTarget::AgentRef(agent) => leaving.agents.insert(agent.clone()),
            RemovalTarget::ThreadId(chat) => leaving.chats.insert(chat.clone()),
        };
        // The same one twice: the first goes on.
        if !is_new {
            return Err(being_removed());
        }
        Ok(RemovalHold { shared: self.shared().clone(), target: target.clone() })
    }

    /// The chats that would go, the archived ones too, with what is theirs. Changes nothing.
    pub async fn plan_removal(&self, target: &RemovalTarget) -> Result<ChatPlan, ChatError> {
        let shared = self.shared();
        // An unknown chat may be one that was lost with the list: nobody could say what belongs to whom.
        let only_archive = !shared.index.is_sound();
        if only_archive && matches!(target, RemovalTarget::ThreadId(_)) {
            return Err(ChatError::new(ChatErrorCode::Refused, notices::LIST_WAS_DAMAGED).with_key(notices::LIST_WAS_DAMAGED));
        }
        let is_one = |t: &ChatThread| match target {
            RemovalTarget::AgentRef(agent) => t.agent_ref == *agent,
            RemovalTarget::ThreadId(chat) => t.id == *chat,
        };
        let (going, staying): (Vec<_>, Vec<_>) = shared.index.all().into_iter().partition(is_one);
        if let (RemovalTarget::ThreadId(chat), true) = (target, going.is_empty()) {
            return Err(unknown_thread(chat));
        }
        for thread in &going {
            // An actor writes its log before it answers.
            if shared.actors.lock().contains_key(&thread.id) {
                self.ask(&thread.id, |reply| Cmd::Tail { reply }).await?;
            }
        }
        let (dirs, threads) = (shared.dirs.clone(), going.clone());
        let looked = read_store(move || threads.iter().map(|t| look_at(&dirs, t)).collect::<std::io::Result<Vec<_>>>()).await?;
        let mut plan = ChatPlan { only_archive, ..ChatPlan::default() };
        let used = self.sessions_in_use(&staying).await?;
        for (thread, OnDisk { chat, sessions }) in going.iter().zip(looked) {
            plan.chats.push(chat);
            if only_archive {
                continue;
            }
            // Its process writes a few last lines when it ends.
            let is_live = shared.live.lock().entries.contains_key(&thread.id);
            for (id, last) in sessions {
                // One that began elsewhere, or that somebody else goes on with, is not of this chat.
                let is_own = !thread.adopted && !used.contains(&id) && !shared.deps.is_session_of_a_cell(&id);
                if plan.sessions.iter().any(|s| s.id == id) {
                    continue;
                }
                let is_last = thread.provider_session_id.as_ref() == Some(&id);
                let until = if is_live && is_last { last.map(|last| last.max(shared.deps.now_ms())) } else { last };
                let since = thread.branch_from_item_id.is_none().then_some(thread.created_at);
                let asked = PlannedSession {
                    provider: thread.provider.clone(),
                    id,
                    end: HistoryEnd::Stays,
                    place: None,
                    span: Span { since, until },
                };
                plan.sessions.push(self.history_of(asked, is_own).await?);
            }
        }
        for thread in going.iter().filter(|_| !only_archive) {
            let (Some(worktree), Some(root)) = (&thread.worktree, shared.deps.project_root(&thread.project_id)) else { continue };
            let is_known = plan.worktrees.iter().any(|tree| tree.worktree.path == worktree.path);
            // A branch of a chat works in its folder.
            let is_shared = |t: &ChatThread| t.cwd == thread.cwd || t.worktree.as_ref().is_some_and(|w| w.path == worktree.path);
            if is_known || staying.iter().any(is_shared) || !Path::new(&worktree.path).exists() {
                continue;
            }
            let has_work = shared.deps.worktree_has_work(&root, worktree).await;
            let project_root = root.to_string_lossy().into_owned();
            plan.worktrees.push(PlannedWorktree { project_root, worktree: worktree.clone(), has_work });
        }
        Ok(plan)
    }

    /// The sessions of chats that stay: the one each goes on with, the one a branch starts from, and all of those that share one
    /// with a terminal, which may have come there from another chat.
    async fn sessions_in_use(&self, staying: &[ChatThread]) -> Result<HashSet<String>, ChatError> {
        let (dirs, staying) = (self.shared().dirs.clone(), staying.to_vec());
        read_store(move || {
            let mut used = HashSet::new();
            for thread in &staying {
                used.extend(thread.provider_session_id.clone());
                used.extend(PendingBranch::load(&dirs, &thread.id).and_then(|branch| branch.fork_session));
                if thread.adopted {
                    used.extend(look_at(&dirs, thread)?.sessions.into_keys());
                }
            }
            Ok(used)
        })
        .await
    }

    /// Says what becomes of the history the provider keeps itself, and where it lies. Codex puts a session into its archive when it
    /// is asked to, and Claude Code has no way to: unimux deletes the files itself, those that are certainly of the chat.
    async fn history_of(&self, mut session: PlannedSession, is_own: bool) -> Result<PlannedSession, ChatError> {
        let is_own = is_own && is_session_id(&session.id);
        match self.transport(&session.provider) {
            Some(AgentTransport::CodexAppServer) if is_own && self.shared().deps.provider_binary(&session.provider).is_some() => {
                session.end = HistoryEnd::Archived;
            }
            Some(AgentTransport::ClaudeStreamJson) => {
                let Some(home) = self.claude_home(&session.provider) else { return Ok(session) };
                session.place = Some(history::place(&home));
                if is_own {
                    let (id, span) = (session.id.clone(), session.span);
                    session.end = match read_store(move || Ok(history::find(&home, &id, span))).await? {
                        Found::Own(_) => HistoryEnd::Deleted,
                        Found::Missing => HistoryEnd::Missing,
                        Found::Unsure => HistoryEnd::Stays,
                    };
                }
            }
            _ => {}
        }
        Ok(session)
    }

    /// The config folder of Claude Code, as the sessions of `provider` see it.
    fn claude_home(&self, provider: &ProviderId) -> Option<PathBuf> {
        let shared = self.shared();
        let env = shared.provider_env(shared.deps.spawn_env(provider), provider, shared.deps.descriptor(provider).as_ref());
        shared.deps.claude_home(&env)
    }

    /// Stops the turns of the chats, as the user does; what waits in their queues stays there. Nothing is lost yet.
    pub async fn halt_chats(&self, plan: &ChatPlan) {
        for chat in &plan.chats {
            if self.shared().index.get(&chat.id).is_some_and(|t| is_working(t.status) || t.status == ThreadStatus::NeedsYou) {
                let _ = self.stop_turn(&chat.id).await;
            }
        }
    }

    /// Deletes the chats of the list for good, one after another, each with its row in the list of chats as the last thing. Answers
    /// what is still there. May run again after unimux ended in the middle of it; `step` is called between any two things it does.
    pub async fn erase_chats(&self, plan: &ChatPlan, step: &(dyn Fn() + Sync)) -> Vec<RemovalLeft> {
        let shared = self.shared();
        let mut left = Vec::new();
        if plan.only_archive {
            return left;
        }
        for PlannedChat { id, .. } in &plan.chats {
            if shared.index.get(id).is_some() {
                let _ = self.ask(id, |reply| Cmd::Close { for_good: true, reply }).await;
                let _ = self.ask(id, |reply| Cmd::Leave { reply }).await;
                shared.forget_session(id);
                step();
            }
        }
        left.extend(self.archive_sessions(&plan.sessions).await);
        step();
        left.extend(self.erase_histories(plan).await);
        step();
        left.extend(self.remove_planned_worktrees(plan).await);
        for PlannedChat { id, .. } in &plan.chats {
            let (data_dir, chat) = (shared.data_dir.clone(), id.clone());
            let kept = tokio::task::spawn_blocking(move || erase_files(&data_dir, &chat)).await;
            let kept = kept.unwrap_or_else(|_| vec![id.0.clone()]);
            left.extend(kept.into_iter().map(|what| RemovalLeft { kind: LeftKind::File, what }));
            step();
            shared.forget_chat(id);
        }
        let (index, dirs, gone) = (shared.index.clone(), shared.dirs.clone(), plan.chats.clone());
        let written = tokio::task::spawn_blocking(move || {
            forget_in_files(&dirs, &gone);
            index.flush_all()
        });
        if !written.await.is_ok_and(|written| written.is_ok()) {
            left.push(RemovalLeft { kind: LeftKind::File, what: shared.dirs.threads_json().to_string_lossy().into_owned() });
        }
        left
    }

    /// Asks Codex to put the sessions away. Answers those it did not.
    async fn archive_sessions(&self, sessions: &[PlannedSession]) -> Vec<RemovalLeft> {
        let ours = |s: &&PlannedSession| s.end == HistoryEnd::Archived && is_session_id(&s.id);
        let providers: BTreeSet<_> = sessions.iter().filter(ours).map(|s| s.provider.as_str()).collect();
        let mut left = Vec::new();
        for provider in providers.into_iter().filter_map(ProviderId::new) {
            let ids: Vec<String> =
                sessions.iter().filter(ours).filter(|s| s.provider == provider).map(|s| s.id.clone()).collect();
            let kept = self.shared().archive_codex(&provider, ids).await;
            left.extend(kept.into_iter().map(|id| self.left_session(&provider, &id)));
        }
        left
    }

    fn left_session(&self, provider: &ProviderId, id: &str) -> RemovalLeft {
        let name = self.shared().deps.descriptor(provider).map_or(provider.as_str().to_string(), |d| d.display_name);
        RemovalLeft { kind: LeftKind::Session, what: format!("{name}: {id}") }
    }

    /// Deletes the files Claude Code keeps of the sessions of the list. Answers those that stayed: also one that somebody else took
    /// up since, or whose folder is another one now.
    async fn erase_histories(&self, plan: &ChatPlan) -> Vec<RemovalLeft> {
        let shared = self.shared();
        let going: HashSet<&ThreadId> = plan.chats.iter().map(|chat| &chat.id).collect();
        let ours = |s: &&PlannedSession| {
            s.end == HistoryEnd::Deleted && self.transport(&s.provider) == Some(AgentTransport::ClaudeStreamJson)
        };
        let mut left = Vec::new();
        for session in plan.sessions.iter().filter(ours) {
            let staying: Vec<_> = shared.index.all().into_iter().filter(|t| !going.contains(&t.id)).collect();
            let is_free = self.sessions_in_use(&staying).await.is_ok_and(|used| !used.contains(&session.id))
                && !shared.deps.is_session_of_a_cell(&session.id);
            let home = self.claude_home(&session.provider).filter(|home| Some(history::place(home)) == session.place);
            let (id, span) = (session.id.clone(), session.span);
            let is_gone = match home.filter(|_| is_free) {
                Some(home) => tokio::task::spawn_blocking(move || history::erase(&home, &id, span)).await.unwrap_or(false),
                None => false,
            };
            if !is_gone {
                left.push(self.left_session(&session.provider, &session.id));
            }
        }
        left
    }

    /// Removes the worktrees in which nothing is lost, by the rule for one of a chat that goes to the archive.
    async fn remove_planned_worktrees(&self, plan: &ChatPlan) -> Vec<RemovalLeft> {
        let shared = self.shared();
        let going: HashSet<&ThreadId> = plan.chats.iter().map(|chat| &chat.id).collect();
        let mut left = Vec::new();
        for PlannedWorktree { project_root, worktree, has_work } in &plan.worktrees {
            let path = Path::new(&worktree.path);
            let is_used = |t: &ChatThread| {
                !going.contains(&t.id)
                    && (Path::new(&t.cwd) == path || t.worktree.as_ref().is_some_and(|w| w.path == worktree.path))
            };
            let is_gone = !*has_work
                && !shared.index.all().iter().any(is_used)
                && matches!(shared.deps.remove_worktree(Path::new(project_root), worktree).await, Ok(WorktreeRemoval::Removed));
            if !is_gone && path.exists() {
                left.push(RemovalLeft { kind: LeftKind::Worktree, what: worktree.path.clone() });
            }
        }
        // Git began one and did not finish: nobody worked there.
        for PlannedChat { id, project_id, .. } in &plan.chats {
            let due = shared.index.get(id).and_then(|t| t.worktree_due).and_then(|due| due.chosen);
            if let (Some(due), Some(root)) = (due, shared.deps.project_root(project_id)) {
                let _ = shared.deps.remove_unfinished_worktree(&root, &due).await;
            }
        }
        left
    }
}

/// Erases what lies on the disk under the id of the chat. Answers what stayed.
fn erase_files(data_dir: &Path, chat: &ThreadId) -> Vec<String> {
    let Ok(mut eraser) = Eraser::under(data_dir) else { return vec![data_dir.to_string_lossy().into_owned()] };
    for place in places_of(data_dir, chat) {
        eraser.erase(&place);
    }
    eraser.into_left().iter().map(|path| plain(path)).collect()
}

/// A path without the prefix Windows gives a resolved one.
fn plain(path: &Path) -> String {
    let text = path.to_string_lossy();
    text.strip_prefix(r"\\?\").filter(|rest| rest.as_bytes().get(1) == Some(&b':')).unwrap_or(&text).to_string()
}

/// Takes the files of the chats off the list of the page Files.
fn forget_in_files(dirs: &ChatDirs, gone: &[PlannedChat]) {
    let is_of = |file: &str| gone.iter().any(|chat| file.split_once('/').is_some_and(|(of, _)| of == chat.id.0));
    let mut file = FilesFile::load(dirs);
    let before = file.clone();
    file.placed.retain(|id, _| !is_of(id));
    file.hidden.retain(|id| !is_of(id));
    if file != before {
        let _ = file.save(dirs);
    }
}

impl Shared {
    /// The last step of a chat: from here on nobody knows it.
    fn forget_chat(&self, thread: &ThreadId) {
        self.new_levels.lock().remove(thread);
        self.turns.lock().remove(thread);
        self.steps.lock().remove(thread);
        self.policy.lock().forget(thread);
        // Whoever asked it something hears nothing more, and nobody writes to it.
        for other in self.index.all() {
            self.index.change_talk(&other.id, |talk| {
                talk.owed.retain(|owed| owed.to != *thread);
                talk.partners.retain(|known| known != thread);
            });
        }
        self.index.remove(thread);
        self.index.schedule_save();
    }
}

#[cfg(test)]
#[path = "removal_tests.rs"]
mod tests;
