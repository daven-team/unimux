//! What goes on between the pages and the app, for the one line crash.log gets when a page hangs: the last commands of the
//! pages, the ones that still run, and the events a silent main page has not taken. Names only, never what is in them.

use std::collections::{BTreeMap, VecDeque};

use parking_lot::Mutex;

/// The finished commands that are remembered.
const LAST: usize = 6;
/// The names one part of the line has at most.
const NAMES: usize = 5;
/// A command this young is only on its way.
const RUNS_LONG_MS: u64 = 1000;

#[derive(Default)]
struct Notes {
    next: u64,
    /// By id: the name and when it came.
    running: BTreeMap<u64, (String, u64)>,
    last: VecDeque<(String, u64)>,
    /// The events since the main page answered last.
    events: BTreeMap<String, u64>,
}

#[derive(Default)]
pub struct Activity(Mutex<Notes>);

/// A command that runs; it is over when this goes, also when nobody waits for its answer any more.
pub struct Running<'a> {
    of: &'a Activity,
    id: u64,
}

impl Drop for Running<'_> {
    fn drop(&mut self) {
        let mut notes = self.of.0.lock();
        if let Some(done) = notes.running.remove(&self.id) {
            notes.remember(done);
        }
    }
}

impl Notes {
    fn remember(&mut self, command: (String, u64)) {
        if self.last.len() == LAST {
            self.last.pop_front();
        }
        self.last.push_back(command);
    }
}

impl Activity {
    /// A command came at `now` (ms of a monotonic clock) and has an answer.
    pub fn runs(&self, command: &str, now: u64) -> Running<'_> {
        let mut notes = self.0.lock();
        notes.next += 1;
        let id = notes.next;
        notes.running.insert(id, (command.to_string(), now));
        Running { of: self, id }
    }

    /// A command without an answer came.
    pub fn came(&self, command: &str, now: u64) {
        self.0.lock().remember((command.to_string(), now));
    }

    /// An event left for the pages.
    pub fn event(&self, name: &str) {
        let mut notes = self.0.lock();
        match notes.events.get_mut(name) {
            Some(count) => *count += 1,
            None => {
                notes.events.insert(name.to_string(), 1);
            }
        }
    }

    /// The main page answered, so it has taken the events before.
    pub fn page_answered(&self) {
        self.0.lock().events.clear();
    }

    /// `last commands: a 26 s ago; still running: b for 40 s; events since the last answer: 812 (c 700, d 112)`.
    pub fn line(&self, now: u64) -> String {
        let notes = self.0.lock();
        let ago = |at: u64| now.saturating_sub(at) / 1000;
        let list = |names: Vec<String>| if names.is_empty() { "none".to_string() } else { names.join(", ") };
        let last = notes.last.iter().rev().take(NAMES).map(|(name, at)| format!("{name} {} s ago", ago(*at)));
        let long = notes.running.values().filter(|(_, at)| now.saturating_sub(*at) >= RUNS_LONG_MS);
        let long = long.take(NAMES).map(|(name, at)| format!("{name} for {} s", ago(*at)));
        let mut events: Vec<_> = notes.events.iter().collect();
        events.sort_by(|a, b| b.1.cmp(a.1));
        let total: u64 = events.iter().map(|(_, count)| **count).sum();
        let events = list(events.into_iter().take(NAMES).map(|(name, count)| format!("{name} {count}")).collect());
        format!(
            "last commands: {}; still running: {}; events since the last answer: {total} ({events})",
            list(last.collect()),
            list(long.collect())
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_line_names_what_was_going_on() {
        let activity = Activity::default();
        assert_eq!(activity.line(0), "last commands: none; still running: none; events since the last answer: 0 (none)");
        activity.event("before");
        activity.page_answered();
        let slow = activity.runs("git:status", 1000);
        drop(activity.runs("chat:open", 5000));
        activity.came("state:edit", 6000);
        let _young = activity.runs("db:query", 30_500);
        for _ in 0..3 {
            activity.event("status");
        }
        activity.event("chat:threads");
        assert_eq!(
            activity.line(31_000),
            "last commands: state:edit 25 s ago, chat:open 26 s ago; still running: git:status for 30 s; \
             events since the last answer: 4 (status 3, chat:threads 1)"
        );
        drop(slow);
        assert!(activity.line(31_000).contains("last commands: git:status 30 s ago"));
    }

    #[test]
    fn it_stays_small() {
        let activity = Activity::default();
        for i in 0..1000 {
            activity.came(&format!("c{i}"), i);
        }
        assert_eq!(activity.0.lock().last.len(), LAST);
        assert!(activity.line(1000).starts_with("last commands: c999 0 s ago, c998"));
    }
}
