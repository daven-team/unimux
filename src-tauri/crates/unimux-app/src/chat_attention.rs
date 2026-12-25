//! 1.3.0: the Agent mode threads that wait for the user count in the Dock badge and the window title, next to the CLI
//! cells ([`Taskbar::set_extra_attention`], source `"chat"`).

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use parking_lot::Mutex;
use unimux_chat::attention::{Seen, ThreadState, of_thread};
use unimux_chat::{ChatService, ChatThread, ThreadId};
use unimux_platform::taskbar::Taskbar;

const SOURCE: &str = "chat";

/// The threads that need the user now, by the rule every other number of the app follows ([`unimux_chat::attention`]).
#[derive(Default)]
pub struct ChatAttention {
    /// Those that count while nobody looks at them.
    needing: HashMap<ThreadId, ThreadState>,
    /// Those a window with the focus shows.
    shown: HashSet<ThreadId>,
    told: u32,
}

impl ChatAttention {
    /// Takes in a change of the thread index; the new count when it changed. Archived threads never count.
    pub fn apply(&mut self, upserts: &[ChatThread], removed: &[String]) -> Option<u32> {
        for thread in upserts {
            let state = ThreadState::from(thread);
            if of_thread(&state, Seen::default()).counts {
                self.needing.insert(thread.id.clone(), state);
            } else {
                self.needing.remove(&thread.id);
            }
        }
        for id in removed {
            self.needing.remove(&ThreadId(id.clone()));
        }
        self.recount()
    }

    /// The user looks at `shown` now; the new count when it changed.
    pub fn look(&mut self, shown: &HashSet<ThreadId>) -> Option<u32> {
        self.shown.clone_from(shown);
        self.recount()
    }

    fn recount(&mut self) -> Option<u32> {
        let seen = |id| Seen { shown: self.shown.contains(id), ..Seen::default() };
        let now = self.needing.iter().filter(|(id, state)| of_thread(state, seen(id)).counts).count();
        let now = u32::try_from(now).unwrap_or(u32::MAX);
        (std::mem::replace(&mut self.told, now) != now).then_some(now)
    }
}

/// Keeps the taskbar's count of threads that need the user, from now until the service is gone.
pub fn wire_chat_attention(service: &Arc<ChatService>, taskbar: &Arc<Taskbar>) {
    let mut attention = ChatAttention::default();
    attention.look(&service.watched());
    let count = attention.apply(&service.list(&Default::default()), &[]).unwrap_or(0);
    taskbar.set_extra_attention(SOURCE, count);
    // Told under the lock, so the counts of two changes arrive in their order.
    let attention = Arc::new(Mutex::new(attention));
    let (of_threads, bar) = (attention.clone(), taskbar.clone());
    service.on_threads(Arc::new(move |upserts, removed| {
        let mut attention = of_threads.lock();
        if let Some(count) = attention.apply(upserts, removed) {
            bar.set_extra_attention(SOURCE, count);
        }
    }));
    let bar = taskbar.clone();
    service.on_watched(Arc::new(move |shown| {
        let mut attention = attention.lock();
        if let Some(count) = attention.look(shown) {
            bar.set_extra_attention(SOURCE, count);
        }
    }));
}

#[cfg(test)]
mod tests {
    use unimux_platform::taskbar::TaskbarDeps;
    use unimux_platform::timers::ManualScheduler;

    use super::*;

    fn thread(id: &str, needs_you: bool, archived: bool) -> ChatThread {
        serde_json::from_value(serde_json::json!({
            "id": id, "agentRef": "builtin:claude", "projectId": "p", "cwd": "C:/p", "title": id, "titleSource": "auto",
            "provider": "claude", "model": null, "permission": "ask", "status": if needs_you { "needsYou" } else { "idle" },
            "createdAt": 1, "updatedAt": 1, "archived": archived, "unread": 0, "needsYou": needs_you
        }))
        .unwrap()
    }

    fn darwin_taskbar() -> (Arc<Taskbar>, Arc<Mutex<Vec<String>>>) {
        let dock: Arc<Mutex<Vec<String>>> = Arc::default();
        let d = dock.clone();
        let taskbar = Taskbar::new(TaskbarDeps {
            platform: "darwin".into(),
            cells: Box::new(Vec::new),
            alive: Box::new(HashSet::new),
            taskbar_badge: Box::new(|| true),
            set_dock_badge: Box::new(move |t| d.lock().push(t.to_string())),
            scheduler: Arc::new(ManualScheduler::default()),
        });
        (taskbar, dock)
    }

    #[test]
    fn taskbar_counts_add_threads_needing_you() {
        let (taskbar, dock) = darwin_taskbar();
        let mut attention = ChatAttention::default();
        let n = attention.apply(&[thread("a", true, false), thread("b", false, false), thread("c", true, true)], &[]);
        assert_eq!(n, Some(1), "archived threads never count");
        taskbar.set_extra_attention("chat", n.unwrap());
        taskbar.flush();
        assert_eq!(taskbar.counts().attention, 1);
        assert_eq!(dock.lock().last().map(String::as_str), Some("1"));
        assert_eq!(attention.apply(&[thread("b", false, false)], &[]), None, "no change, no taskbar call");
        let n = attention.apply(&[], &["a".to_string()]);
        assert_eq!(n, Some(0));
        taskbar.set_extra_attention("chat", 0);
        taskbar.flush();
        assert_eq!(taskbar.counts().attention, 0);
    }

    #[test]
    fn an_answered_or_archived_thread_stops_counting() {
        let mut attention = ChatAttention::default();
        assert_eq!(attention.apply(&[thread("a", true, false), thread("b", true, false)], &[]), Some(2));
        assert_eq!(attention.apply(&[thread("a", false, false)], &[]), Some(1));
        assert_eq!(attention.apply(&[thread("b", true, true)], &[]), Some(0));
    }

    #[test]
    fn a_thread_in_front_of_the_user_does_not_count_until_they_look_away() {
        let mut attention = ChatAttention::default();
        let shown = |id: &str| HashSet::from([ThreadId(id.into())]);
        assert_eq!(attention.apply(&[thread("a", true, false), thread("b", true, false)], &[]), Some(2));
        assert_eq!(attention.look(&shown("a")), Some(1));
        assert_eq!(attention.apply(&[thread("a", true, false)], &[]), None);
        assert_eq!(attention.look(&shown("b")), None, "one of the two again");
        assert_eq!(attention.look(&HashSet::new()), Some(2));
    }

    #[test]
    fn what_ran_out_or_was_cut_off_counts_like_a_question() {
        let of = |id: &str, more: serde_json::Value| {
            let mut json = serde_json::to_value(thread(id, false, false)).unwrap();
            json.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            serde_json::from_value::<ChatThread>(json).unwrap()
        };
        let threads = [
            of("missed", serde_json::json!({ "missed": { "text": "npm install", "at": 1 } })),
            of("cut", serde_json::json!({ "standstill": "cut-off" })),
            of("limit", serde_json::json!({ "standstill": "limit" })),
            of("unread", serde_json::json!({ "unread": 1 })),
        ];
        assert_eq!(ChatAttention::default().apply(&threads, &[]), Some(2));
    }

    #[tokio::test(start_paused = true)]
    async fn the_taskbar_follows_the_threads_and_the_focus_of_the_windows() {
        use unimux_chat::testing::{FakeDeps, ScriptStep, ScriptedFactory, command_request};
        use unimux_chat::{AdapterCaps, SendMode, StartThreadRequest, UserInput};

        let dir = tempfile::tempdir().unwrap();
        let factory = ScriptedFactory::new(AdapterCaps::all());
        factory.push_turn(vec![ScriptStep::Approval(command_request())]);
        let chat = ChatService::with_factory(Arc::new(FakeDeps::default()), dir.path().to_path_buf(), factory);
        let (taskbar, _) = darwin_taskbar();
        wire_chat_attention(&chat, &taskbar);
        let provider = unimux_providers::ProviderId::new("claude");
        let request = StartThreadRequest { project_id: "p1".into(), provider, ..Default::default() };
        let id = chat.start(request).await.unwrap().id;
        chat.set_visible("main", Some(id.clone()));
        let message = UserInput { text: "go".into(), ..Default::default() };
        chat.send(&id, message, SendMode::Queue).await.unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        assert_eq!(taskbar.counts().attention, 1, "the window that shows it is in the background");
        chat.set_focus("main", true);
        assert_eq!(taskbar.counts().attention, 0);
        chat.set_visible("main", None);
        assert_eq!(taskbar.counts().attention, 1);
    }
}
