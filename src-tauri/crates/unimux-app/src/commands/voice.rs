//! `window.mc.voice`. Who may call what: the main window everything, a detached one nothing, the small chat what the guard
//! lists, and there only to dictate.

use std::sync::Arc;

use serde_json::{Value, json};
use unimux_ipc::RouterBuilder;
use unimux_voice::Fault;

use crate::context::AppContext;
use crate::voice::Voice;
use crate::voice::session::{Ended, window_gone};

/// `VoiceResult` of a refusal.
fn refused(fault: Fault) -> Value {
    let mut answer = json!({ "ok": false, "fault": fault });
    if let Fault::Disk { missing } = fault {
        answer["missingBytes"] = json!(missing);
    }
    answer
}

pub fn register(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    // A page that loads again has no microphone any more.
    let weak = Arc::downgrade(ctx);
    ctx.lifecycle.on_page_gone(move |label| {
        if let Some(ctx) = weak.upgrade() {
            window_gone(&ctx, label, Ended::Hidden);
        }
    });
    Voice::end_with(ctx);
    let weak = Arc::downgrade(ctx);
    r.invoke("voice:status", move |_| {
        let ctx = weak.upgrade();
        async move { Ok(ctx.map(|ctx| json!(ctx.voice.shelf().status())).unwrap_or_default()) }
    });
    for channel in ["fetch", "remove", "prepare", "open", "feed", "hear", "say", "sample"] {
        r.invoke(&format!("voice:{channel}"), |_| async { Ok(refused(Fault::NoEngine)) });
    }
    for channel in ["cancelFetch", "forget", "hush", "close", "openMicrophoneSettings"] {
        r.invoke(&format!("voice:{channel}"), |_| async { Ok(Value::Null) });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_refusal_says_how_much_the_disk_lacks() {
        assert_eq!(refused(Fault::Disk { missing: 7 }), json!({ "ok": false, "fault": "disk", "missingBytes": 7 }));
        assert_eq!(refused(Fault::NoEngine), json!({ "ok": false, "fault": "noEngine" }));
    }
}
