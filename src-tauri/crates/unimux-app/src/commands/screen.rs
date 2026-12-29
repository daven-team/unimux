//! `window.mc.takeScreen` of a chat, and `window.mc.screen` of the page that shows the picture of the screen.

use std::sync::Arc;

use serde_json::{Value, json};
use unimux_ipc::{IpcError, RouterBuilder};

use crate::context::AppContext;

pub fn register(r: &mut RouterBuilder, _ctx: &Arc<AppContext>) {
    r.invoke("screen:take", |_| async { Ok(json!({ "fault": "failed" })) });
    r.invoke("screen:image", |_| async { Err(IpcError::failed("screen:image", "no picture")) });
    for channel in ["screen:ready", "screen:done", "screen:cancel"] {
        r.invoke(channel, |_| async { Ok(Value::Null) });
    }
}
