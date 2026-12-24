//! The notices that wait for a page to show them ([`crate::context::AppContext::app_notice`]).

use parking_lot::Mutex;
use serde::Serialize;

/// At most this many notices wait.
const MAX_WAITING: usize = 50;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Notice {
    pub text: String,
    /// About saved data that was damaged: it stays until the user closes it.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub saved_data: bool,
}

/// A notice and the cell it is about (`None`: the app or a thread, so the main window shows it).
type Waiting = (Option<String>, Notice);

#[derive(Default)]
pub struct Notices(Mutex<Vec<Waiting>>);

impl Notices {
    /// The same text about the same cell waits only once.
    pub fn push(&self, cell: Option<&str>, notice: Notice) {
        let notice = (cell.map(str::to_string), notice);
        let mut waiting = self.0.lock();
        if waiting.len() < MAX_WAITING && !waiting.contains(&notice) {
            waiting.push(notice);
        }
    }

    /// The oldest `max` notices of a window, which holds the cells of `is_here`; each is handed over once, and several cells
    /// with the same text give it once.
    pub fn take(&self, max: usize, is_here: impl Fn(Option<&str>) -> bool) -> Vec<Notice> {
        let mut taken = Vec::new();
        self.0.lock().retain(|(cell, notice)| {
            let goes = is_here(cell.as_deref()) && (taken.contains(notice) || taken.len() < max);
            if goes && !taken.contains(notice) {
                taken.push(notice.clone());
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
            for _ in 0..2 {
                notices.push(cell, Notice { text: text.into(), saved_data: false });
            }
        }
        let main = |cell: Option<&str>| cell != Some("b");
        let take = |is_here: &dyn Fn(Option<&str>) -> bool| -> Vec<String> {
            notices.take(2, is_here).into_iter().map(|notice| notice.text).collect()
        };
        assert_eq!(take(&main), ["app", "same"], "one text of two cells counts once");
        assert_eq!(take(&main), ["last"]);
        assert!(take(&main).is_empty());
        assert_eq!(take(&|cell| cell == Some("b")), ["away"]);
    }
}
