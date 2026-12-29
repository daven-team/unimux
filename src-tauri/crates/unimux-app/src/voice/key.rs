//! The key of a conversation: held in any program it speaks (`voice:key`, true and false). It is ours only while a
//! conversation runs, and never in a run off the screen.

use std::sync::Arc;

use crate::context::AppContext;

/// Takes the key for the conversation of this window: `wanted` (a `TalkKey`), else the next one that is free. None: all are
/// taken, or this run takes none.
#[allow(dead_code, reason = "until commands/voice.rs calls it when a conversation begins")]
pub fn take(_ctx: &Arc<AppContext>, _wanted: &str, _label: &str) -> Option<String> {
    None
}

/// The conversation is over.
#[allow(dead_code, reason = "until voice/session.rs calls it when the conversation ends")]
pub fn give_back(_ctx: &Arc<AppContext>) {}
