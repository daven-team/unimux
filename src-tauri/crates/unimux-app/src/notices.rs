//! The notices that wait for a page to show them ([`crate::context::AppContext::app_notice`]).

use parking_lot::Mutex;

/// At most this many notices wait.
const MAX_WAITING: usize = 50;

/// One notice and the cell it is about (`None`: the app or a thread, so the main window shows it).
type Notice = (Option<String>, String);

#[derive(Default)]
pub struct Notices(Mutex<Vec<Notice>>);

impl Notices {
    /// The same text about the same cell waits only once.
    pub fn push(&self, cell: Option<&str>, text: &str) {
        let notice = (cell.map(str::to_string), text.to_string());
        let mut waiting = self.0.lock();
        if waiting.len() < MAX_WAITING && !waiting.contains(&notice) {
            waiting.push(notice);
        }
    }

    /// The oldest `max` texts of a window, which holds the cells of `is_here`; each is handed over once, and several cells
    /// with the same text give it once.
    pub fn take(&self, max: usize, is_here: impl Fn(Option<&str>) -> bool) -> Vec<String> {
        let mut taken = Vec::new();
        self.0.lock().retain(|(cell, text)| {
            let goes = is_here(cell.as_deref()) && (taken.contains(text) || taken.len() < max);
            if goes && !taken.contains(text) {
                taken.push(text.clone());
            }
            !goes
        });
        taken
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_window_takes_its_own_as_many_as_it_shows() {
        let notices = Notices::default();
        for (cell, text) in [(None, "app"), (Some("a"), "same"), (Some("b"), "away"), (Some("c"), "same"), (Some("a"), "last")] {
            notices.push(cell, text);
            notices.push(cell, text);
        }
        let main = |cell: Option<&str>| cell != Some("b");
        assert_eq!(notices.take(2, main), ["app", "same"], "one text of two cells counts once");
        assert_eq!(notices.take(2, main), ["last"]);
        assert!(notices.take(2, main).is_empty());
        assert_eq!(notices.take(2, |cell| cell == Some("b")), ["away"]);
    }
}
