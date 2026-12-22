//! 1.3.0: the Agent mode threads that wait for the user count in the Dock badge and the window title, next to the CLI
//! cells ([`Taskbar::set_extra_attention`], source `"chat"`).

use std::collections::HashSet;
use std::sync::Arc;

use parking_lot::Mutex;
use unimux_chat::{ChatService, ChatThread};
use unimux_platform::taskbar::Taskbar;

const SOURCE: &str = "chat";

/// The threads that need the user now.
#[derive(Default)]
pub struct ChatAttention {
    needing: HashSet<String>,
}

impl ChatAttention {
    /// Takes in a change of the thread index; the new count when it changed. Archived threads never count.
    pub fn apply(&mut self, upserts: &[ChatThread], removed: &[String]) -> Option<u32> {
        let before = self.needing.len();
        for thread in upserts {
            if thread.needs_you && !thread.archived {
                self.needing.insert(thread.id.0.clone());
            } else {
                self.needing.remove(&thread.id.0);
            }
        }
        for id in removed {
            self.needing.remove(id);
        }
        let now = self.needing.len();
        (now != before).then(|| u32::try_from(now).unwrap_or(u32::MAX))
    }
}

/// Keeps the taskbar's count of threads that need the user, from now until the service is gone.
pub fn wire_chat_attention(service: &Arc<ChatService>, taskbar: &Arc<Taskbar>) {
    let mut attention = ChatAttention::default();
    let count = attention.apply(&service.list(&Default::default()), &[]).unwrap_or(0);
    taskbar.set_extra_attention(SOURCE, count);
    let (attention, taskbar) = (Mutex::new(attention), taskbar.clone());
    service.on_threads(Arc::new(move |upserts, removed| {
        // Told under the lock, so the counts of two changes arrive in their order.
        let mut attention = attention.lock();
        if let Some(count) = attention.apply(upserts, removed) {
            taskbar.set_extra_attention(SOURCE, count);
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
}
