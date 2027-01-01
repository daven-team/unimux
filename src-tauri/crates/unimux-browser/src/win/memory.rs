//! The last wall against a page that fills our memory. A request with a body is given to us whole, and what the browser needs for that
//! lies in this process before we hear of it: about 12 bytes for each one of the body, and 5 more for the text of the event. All of
//! that happens in one turn of the thread of the window, so nobody can stop it half way. But whoever looks at the memory before he asks
//! for the text can leave the rest away, and end the page.

use std::cell::RefCell;
use std::collections::VecDeque;
use std::time::Duration;

use windows::Win32::System::ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX};
use windows::Win32::System::Threading::GetCurrentProcess;

use crate::limits::GROWS;

/// So often it is looked at while a page is awake.
pub const LOOKS: Duration = Duration::from_millis(250);
/// The least of so many looks counts: what comes from many bodies one after the other grows over a few of them.
const LOOKED: usize = 8;

thread_local! {
    /// Only while the thread of the window has nothing to do: a body that is coming in is never in one of them. So what the rest of
    /// the app needs is in there after a moment, and does not count.
    static CALM: RefCell<VecDeque<usize>> = RefCell::default();
}

/// Bytes that only this process has. It takes a few microseconds.
fn now() -> usize {
    let mut counters = PROCESS_MEMORY_COUNTERS_EX { cb: size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32, ..Default::default() };
    let to = (&raw mut counters).cast::<PROCESS_MEMORY_COUNTERS>();
    // SAFETY: this process, and a room as long as it says.
    let is_known = unsafe { K32GetProcessMemoryInfo(GetCurrentProcess(), to, counters.cb) }.as_bool();
    if is_known { counters.PrivateUsage } else { 0 }
}

/// Nobody looked for a while: what was then says nothing about now.
pub fn begin() {
    CALM.take();
    look();
}

pub fn look() {
    let now = now();
    CALM.with_borrow_mut(|calm| {
        if calm.len() == LOOKED {
            calm.pop_front();
        }
        calm.push_back(now);
    });
}

/// Asked in the event of a request, before its text is there.
pub fn is_too_much() -> bool {
    CALM.with_borrow(|calm| has_grown(calm, now()))
}

fn has_grown(calm: &VecDeque<usize>, now: usize) -> bool {
    calm.iter().min().is_some_and(|before| now > before + GROWS)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_what_grows_at_once_counts() {
        assert!(!has_grown(&VecDeque::new(), usize::MAX), "nobody looked yet");
        assert!(has_grown(&[50 << 20, 90 << 20].into(), (51 << 20) + GROWS));
        // The app needed more, and that was a while ago.
        assert!(!has_grown(&[900 << 20, 910 << 20].into(), (899 << 20) + GROWS));
        begin();
        assert!(!is_too_much() && now() > 1 << 20);
    }
}
