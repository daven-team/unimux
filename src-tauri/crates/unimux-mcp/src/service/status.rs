//! automation.ts `StatusMap`: the runtime statuses of the cells (starting, working, ready, needs_attention, unknown, exited)
//! with the moment each cell entered its status. Every real change bumps a revision (wait_for wakes on it) and calls the
//! change hook (the app pushes `automation:statuses` to the windows, at most every 250 ms).

use std::collections::HashMap;
use std::sync::Arc;

use parking_lot::{Mutex, RwLock};
use serde_json::{Map, Value};
use tokio::sync::watch;

use super::Clock;

#[derive(Default)]
struct Inner {
    /// In insertion order, like a JavaScript Map (`Object.fromEntries` keeps it).
    map: Map<String, Value>,
    since: HashMap<String, i64>,
    reports: HashMap<String, Report>,
    /// The last prompt of its queue that was typed into the cell.
    sent: HashMap<String, String>,
    /// How often the agent of a cell came to rest: the same number twice is the same turn.
    rests: HashMap<String, u64>,
}

/// What the report behind a status said beyond it; a status set without one has none.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Report {
    /// "done", "attention" or "error", as in `src/shared/status.ts`.
    pub reason: Option<String>,
    /// The signals of the agent itself said so, not the silence of its terminal.
    pub hooked: bool,
    /// The code of an "error", like "rate_limit".
    pub error: Option<String>,
}

pub struct StatusMap {
    inner: Mutex<Inner>,
    tx: watch::Sender<u64>,
    on_change: RwLock<Option<Arc<dyn Fn() + Send + Sync>>>,
    clock: Clock,
}

impl StatusMap {
    pub fn new(clock: Clock) -> Self {
        Self { inner: Mutex::default(), tx: watch::channel(0).0, on_change: RwLock::new(None), clock }
    }

    pub fn get(&self, cell: &str) -> Option<String> {
        self.inner.lock().map.get(cell).and_then(Value::as_str).map(str::to_string)
    }

    /// When the cell entered its current status (ms since the epoch).
    pub fn since(&self, cell: &str) -> Option<i64> {
        self.inner.lock().since.get(cell).copied()
    }

    /// `statuses.set(cell, status)`: a new status restarts `since`; setting the same one changes nothing.
    pub fn set(&self, cell: &str, status: &str) {
        self.put(cell, status, None);
    }

    /// [`StatusMap::set`] with what the report says beyond the status. That wakes the waiting ones also when only it changes.
    pub fn set_reported(&self, cell: &str, status: &str, report: Report) {
        self.put(cell, status, Some(report));
    }

    pub fn report(&self, cell: &str) -> Option<Report> {
        self.inner.lock().reports.get(cell).cloned()
    }

    /// The queue of the cell typed the prompt with this id into its terminal.
    pub fn set_prompt_sent(&self, cell: &str, item_id: &str) {
        self.inner.lock().sent.insert(cell.to_string(), item_id.to_string());
        self.tx.send_modify(|n| *n += 1);
    }

    pub fn is_prompt_sent(&self, cell: &str, item_id: &str) -> bool {
        self.inner.lock().sent.get(cell).is_some_and(|sent| sent == item_id)
    }

    /// [`StatusMap::set`] with what the agent says of its task: its turn goes on.
    pub fn set_told(&self, cell: &str, status: &str) {
        let rests = self.rests(cell);
        self.put(cell, status, None);
        self.inner.lock().rests.insert(cell.to_string(), rests);
    }

    /// Changes with every turn of the agent.
    pub fn rests(&self, cell: &str) -> u64 {
        self.inner.lock().rests.get(cell).copied().unwrap_or_default()
    }

    /// The cells whose agent works now.
    pub fn working(&self) -> Vec<String> {
        self.inner.lock().map.iter().filter(|(_, status)| *status == "working").map(|(cell, _)| cell.clone()).collect()
    }

    fn put(&self, cell: &str, status: &str, report: Option<Report>) {
        // A CLI without hooks says at the end of a turn only that it needs somebody.
        let ended = |says: &Report| !says.hooked || says.reason.as_deref() == Some("error");
        let is_turn = status == "working" || status == "needs_attention" && !report.as_ref().is_some_and(ended);
        let (changed, says_more) = {
            let mut inner = self.inner.lock();
            if !is_turn {
                *inner.rests.entry(cell.to_string()).or_default() += 1;
            }
            let changed = inner.map.get(cell).and_then(Value::as_str) != Some(status);
            let says_more = report.is_some() && inner.reports.get(cell) != report.as_ref();
            match report {
                Some(report) => drop(inner.reports.insert(cell.to_string(), report)),
                None if changed => drop(inner.reports.remove(cell)),
                None => {}
            }
            if changed || !inner.since.contains_key(cell) {
                let now = (self.clock)();
                inner.since.insert(cell.to_string(), now);
            }
            inner.map.insert(cell.to_string(), Value::String(status.to_string()));
            (changed, says_more)
        };
        if changed {
            self.changed();
        } else if says_more {
            self.tx.send_modify(|n| *n += 1);
        }
    }

    pub fn delete(&self, cell: &str) -> bool {
        let deleted = {
            let mut inner = self.inner.lock();
            inner.since.remove(cell);
            inner.reports.remove(cell);
            inner.sent.remove(cell);
            inner.map.shift_remove(cell).is_some()
        };
        if deleted {
            self.changed();
        }
        deleted
    }

    /// `Object.fromEntries(statuses)`.
    pub fn to_json(&self) -> Value {
        Value::Object(self.inner.lock().map.clone())
    }

    /// A receiver that wakes on every real change.
    pub fn subscribe(&self) -> watch::Receiver<u64> {
        self.tx.subscribe()
    }

    /// `statuses.onChange`.
    pub fn set_on_change(&self, hook: impl Fn() + Send + Sync + 'static) {
        *self.on_change.write() = Some(Arc::new(hook));
    }

    fn changed(&self) {
        let hook = self.on_change.read().clone();
        if let Some(hook) = hook {
            hook();
        }
        self.tx.send_modify(|n| *n += 1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicI64, AtomicUsize, Ordering};

    #[test]
    fn only_real_changes_notify_and_restart_since() {
        let now = Arc::new(AtomicI64::new(1000));
        let n = now.clone();
        let map = StatusMap::new(Arc::new(move || n.load(Ordering::SeqCst)));
        let calls = Arc::new(AtomicUsize::new(0));
        let c = calls.clone();
        map.set_on_change(move || {
            c.fetch_add(1, Ordering::SeqCst);
        });
        map.set("a", "working");
        now.store(2000, Ordering::SeqCst);
        map.set("a", "working");
        assert_eq!((calls.load(Ordering::SeqCst), map.since("a")), (1, Some(1000)));
        map.set("b", "ready");
        map.set("a", "exited");
        assert_eq!(map.since("a"), Some(2000));
        assert_eq!(serde_json::to_string(&map.to_json()).unwrap(), r#"{"a":"exited","b":"ready"}"#);
        assert!(map.delete("a") && !map.delete("a"));
        assert_eq!(calls.load(Ordering::SeqCst), 4);
        assert_eq!(map.since("a"), None);
    }

    #[test]
    fn a_report_wakes_the_waiting_ones_and_ends_with_its_status() {
        let map = StatusMap::new(Arc::new(|| 0));
        let shown = Arc::new(AtomicUsize::new(0));
        let s = shown.clone();
        map.set_on_change(move || {
            s.fetch_add(1, Ordering::SeqCst);
        });
        let mut waiting = map.subscribe();
        let failed = Report { reason: Some("error".into()), hooked: true, error: None };
        map.set("a", "needs_attention");
        waiting.borrow_and_update();
        map.set_reported("a", "needs_attention", failed.clone());
        assert!(waiting.has_changed().unwrap());
        assert_eq!(shown.load(Ordering::SeqCst), 1, "the windows see the same status");
        waiting.borrow_and_update();
        map.set_reported("a", "needs_attention", failed.clone());
        map.set("a", "needs_attention");
        assert_eq!((waiting.has_changed().unwrap(), map.report("a")), (false, Some(failed)));
        map.set("a", "working");
        assert_eq!(map.report("a"), None);
    }

    /// A question in the middle of a turn, and what the agent says of its task, are no end of it.
    #[test]
    fn the_same_turn_has_the_same_number() {
        let map = StatusMap::new(Arc::new(|| 0));
        let report = |reason: &str, hooked| Report { reason: Some(reason.into()), hooked, error: None };
        map.set("a", "working");
        let turn = map.rests("a");
        map.set("a", "needs_attention");
        map.set_reported("a", "needs_attention", report("attention", true));
        map.set_told("a", "ready");
        map.set("a", "working");
        assert_eq!((map.rests("a"), map.working()), (turn, vec!["a".to_string()]));
        for end in [("ready", None), ("exited", None), ("needs_attention", Some(report("error", true)))] {
            let before = map.rests("a");
            map.put("a", end.0, end.1);
            assert_ne!(map.rests("a"), before);
            map.set("a", "working");
        }
        // A CLI without hooks only falls silent.
        let before = map.rests("a");
        map.set_reported("a", "needs_attention", report("done", false));
        assert_ne!(map.rests("a"), before);
        assert!(map.working().is_empty());
    }
}
