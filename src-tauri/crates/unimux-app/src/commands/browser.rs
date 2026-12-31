//! `window.mc.browser`: the panel with the browser beside a chat. The guard lets the main window through and nobody else.
//!
//! What is asked about a browser that is not there answers nothing, and does nothing: a panel may be a moment late. Only what
//! would say something wrong with that, a page that did not open and data that is still there, is an error.

use std::sync::Arc;

use serde_json::{Value, json};
use unimux_browser::BrowserError;
use unimux_ipc::{Call, IpcError, RouterBuilder};

use crate::context::AppContext;

/// The chat a call is about, always its first argument.
fn thread(call: &Call) -> Result<&str, IpcError> {
    call.arg(0).as_str().filter(|id| !id.is_empty()).ok_or_else(|| call.fail("a chat is needed"))
}

pub fn register(r: &mut RouterBuilder, _ctx: &Arc<AppContext>) {
    // No browser is open, whatever the switch says: `unimux-app/src/browser` has no pages yet.
    let nothing: [(&str, Value); 8] = [
        ("browser:view", Value::Null),
        ("browser:go", Value::Null),
        ("browser:tab", Value::Null),
        ("browser:still", Value::Null),
        ("browser:take", Value::Null),
        ("browser:giveBack", Value::Null),
        ("browser:stop", Value::Null),
        ("browser:close", Value::Null),
    ];
    for (channel, answer) in nothing.into_iter().chain([("browser:steps", json!([]))]) {
        r.invoke(channel, move |call| {
            let answer = thread(&call).map(|_| answer.clone());
            async move { answer }
        });
    }
    r.invoke("browser:open", |call| async move { Err(call.fail(thread(&call).map(|_| BrowserError::Off.for_agent())?)) });
    r.invoke("browser:clear", |call| async move { Err(call.fail(BrowserError::Off.for_agent())) });
    for channel in ["browser:place", "browser:focus"] {
        r.send(channel, |_| async {});
    }
}

#[cfg(test)]
mod tests {
    use unimux_core::dev_overrides::DevOverrides;
    use unimux_ipc::Caller;

    use super::*;

    /// With the switch and without it: there is no browser, and nobody is told that there was one.
    #[tokio::test]
    async fn a_browser_that_is_not_there_answers_nothing_and_opens_nothing() {
        for features in [None, Some("agentBrowser=on".to_string())] {
            let state = json!({ "version": 1, "projects": [] });
            let overrides = DevOverrides { features, ..Default::default() };
            let (_dir, ctx, router) = crate::cells::test_ctx_with(overrides, state);
            let call = |channel: &str, args: Vec<Value>| {
                router.invoke(Call::new(channel, Caller::new("main", "http://tauri.localhost/index.html"), args))
            };
            for channel in ["view", "go", "tab", "still", "take", "giveBack", "stop", "close"] {
                let channel = format!("browser:{channel}");
                assert_eq!(call(&channel, vec![json!("t1")]).await.unwrap(), Value::Null.into(), "{channel}");
                assert!(call(&channel, vec![]).await.is_err(), "{channel}");
            }
            assert_eq!(call("browser:steps", vec![json!("t1")]).await.unwrap(), json!([]).into());
            assert!(call("browser:open", vec![json!("t1"), json!("example.com"), json!(false)]).await.is_err());
            assert!(call("browser:clear", vec![]).await.is_err());
            ctx.saver.stop();
        }
    }
}
