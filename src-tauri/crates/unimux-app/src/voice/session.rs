//! The one session that hears: whose window it is, and how it ends.

use std::sync::Arc;

use crate::context::AppContext;

/// Why a session ended without the page (`voice:ended`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ended {
    /// The engine broke down.
    #[expect(dead_code, reason = "the task voice-app uses it")]
    Engine,
    /// Its window is hidden or gone, or loads its page again.
    Hidden,
}

/// The session that runs now.
#[derive(Default)]
pub struct Sessions {}

/// The window hides, closes or loads its page again: the microphone is off at once and its session ends.
pub fn window_gone(_ctx: &Arc<AppContext>, _label: &str, _why: Ended) {}
