//! `window.mc.takeScreen` of a chat, and `window.mc.screen` of the page that shows the picture of the screen. The guard lets the
//! first one through for the main window and the small chat, the others for that page alone.

use std::sync::Arc;

use serde_json::{Value, json};
use unimux_ipc::{IpcError, Reply, RouterBuilder, binary};

use crate::context::AppContext;
use crate::screen::{self, Taken};

fn answer(taken: Taken) -> Reply {
    let fault = |why: &str| json!({ "fault": why }).into();
    match taken {
        Taken::Png(png) => Reply::Binary { value: json!({ "png": binary::part(0) }), parts: vec![png] },
        Taken::Cancelled => fault("cancelled"),
        Taken::Busy => fault("busy"),
        Taken::Failed => fault("failed"),
    }
}

pub fn register(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    let c = ctx.clone();
    r.invoke_reply("screen:take", move |call| {
        let ctx = c.clone();
        async move { Ok(answer(screen::take(&ctx, &call.caller.label).await)) }
    });
    r.invoke_reply("screen:image", |call| async move {
        let shot = screen::picture(&call.caller.label).ok_or_else(|| IpcError::failed("screen:image", "no picture"))?;
        let windows: Vec<Value> =
            shot.windows.iter().map(|w| json!({ "x": w.x, "y": w.y, "width": w.width, "height": w.height })).collect();
        let (width, height) = (shot.display.width, shot.display.height);
        let value = json!({ "width": width, "height": height, "rgba": binary::part(0), "windows": windows });
        Ok(Reply::Binary { value, parts: vec![shot.rgba] })
    });
    let c = ctx.clone();
    r.invoke("screen:ready", move |call| {
        let ctx = c.clone();
        async move {
            screen::ready(&ctx, &call.caller.label);
            Ok(Value::Null)
        }
    });
    r.invoke("screen:done", |call| async move {
        screen::done(&call.caller.label, call.body.unwrap_or_default());
        Ok(Value::Null)
    });
    r.invoke("screen:cancel", |_| async {
        screen::cancel();
        Ok(Value::Null)
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use unimux_core::dev_overrides::DevOverrides;
    use unimux_ipc::{Call, Caller};

    /// Without a window of Tauri there is nothing to show it in, so the call ends; it was off the screen all the time.
    #[tokio::test]
    async fn a_picture_is_asked_for_by_a_chat_and_ends_with_a_word() {
        let take = |label: &str, page: &str| {
            Call::new("screen:take", Caller::new(label, format!("http://tauri.localhost{page}")), vec![])
        };
        let state = json!({ "version": 1, "projects": [] });
        let (_dir, off, router) =
            crate::cells::test_ctx_with(DevOverrides { offscreen: true, ..Default::default() }, state.clone());
        assert_eq!(
            router.invoke(take("main", "/index.html")).await.unwrap(),
            json!({ "fault": "failed" }).into(),
            "switched off"
        );
        off.saver.stop();
        let overrides = DevOverrides { offscreen: true, features: Some("screenPicture=on".into()), ..Default::default() };
        let (_dir, ctx, router) = crate::cells::test_ctx_with(overrides, state);
        for (label, page) in [("main", "/index.html"), ("desk-chat", "/desk/desk-chat.html")] {
            let ended = router.invoke(take(label, page)).await.unwrap();
            assert!(matches!(&ended, Reply::Json(value) if value["fault"].is_string()), "{ended:?}");
        }
        assert!(router.invoke(take("detached-1", "/index.html")).await.is_err());
        assert!(router.invoke(take("screen-0", "/desk/screen.html")).await.is_err(), "the page itself asks for none");
        ctx.saver.stop();
    }

    #[test]
    fn the_picture_travels_as_it_is() {
        let Reply::Binary { value, parts } = answer(Taken::Png(vec![1, 2])) else { panic!("no bytes") };
        assert_eq!((value, parts), (json!({ "png": binary::part(0) }), vec![vec![1, 2]]));
        assert_eq!(answer(Taken::Busy), json!({ "fault": "busy" }).into());
    }

    /// Only the user takes a picture of the screen: no tool of an agent has a name of it.
    #[test]
    fn no_agent_can_ask_for_one() {
        let mut files = vec![std::path::PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/src/mcp_app"))];
        while let Some(path) = files.pop() {
            if path.is_dir() {
                files.extend(std::fs::read_dir(path).unwrap().flatten().map(|entry| entry.path()));
                continue;
            }
            let text = std::fs::read_to_string(&path).unwrap_or_default();
            for word in ["screen:take", "screen::take", "screen_picture"] {
                assert!(!text.contains(word), "{}: {word}", path.display());
            }
        }
    }
}
