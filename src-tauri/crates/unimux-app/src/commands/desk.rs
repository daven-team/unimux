//! Commands of the desktop: what the user chose for this computer (`behaviour:*`, `<data>/desk.json`), and what the small chat
//! reads, says and opens (`desk:*`). The store works on every platform, the windows only on Windows.

use std::sync::Arc;

use serde_json::{Value, json};
use unimux_ipc::{IpcError, RouterBuilder};

use crate::commands::os::NoticeTarget;
use crate::context::AppContext;
use crate::desk::small_chat;

async fn blocking<T: Send + 'static>(command: &str, f: impl FnOnce() -> T + Send + 'static) -> Result<T, IpcError> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| IpcError::failed(command, e.to_string()))
}

pub fn register(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    let desk = ctx.desk.clone();
    r.invoke("behaviour:get", move |_| {
        let desk = desk.clone();
        async move { blocking("behaviour:get", move || desk.store.chosen()).await }
    });
    let desk = ctx.desk.clone();
    r.invoke("behaviour:set", move |call| {
        let desk = desk.clone();
        async move {
            let patch: Value = call.arg_as(0)?;
            blocking("behaviour:set", move || desk.store.set(&patch)).await?.map_err(|why| call.fail(why))
        }
    });
    let weak = Arc::downgrade(ctx);
    r.invoke("desk:chatState", move |call| {
        let ctx = weak.upgrade();
        async move {
            let ctx = ctx.ok_or_else(|| call.fail("app is closing"))?;
            blocking("desk:chatState", move || crate::desk::chat_state::read(&ctx)).await
        }
    });
    let weak = Arc::downgrade(ctx);
    r.invoke("desk:openAttention", move |call| {
        let ctx = weak.upgrade();
        async move {
            let target: NoticeTarget = call.arg_as(0)?;
            if let Some(ctx) = ctx {
                blocking("desk:openAttention", move || crate::desk::open_attention(&ctx, &target)).await?;
            }
            Ok(Value::Null)
        }
    });
    r.invoke("desk:displays", move |_| async move { blocking("desk:displays", crate::desk::service::displays).await });
    let weak = Arc::downgrade(ctx);
    r.invoke("desk:toggleDock", move |call| {
        let ctx = weak.upgrade();
        async move {
            let ctx = ctx.ok_or_else(|| call.fail("app is closing"))?;
            let done = blocking("desk:toggleDock", move || crate::desk::service::toggle_dock(&ctx)).await?;
            done.map(Value::from).map_err(|why| call.fail(why))
        }
    });
    let desk = ctx.desk.clone();
    r.invoke("desk:isQuickKeyTaken", move |_| {
        let is_taken = desk.quick_key.is_taken();
        async move { Ok(json!(is_taken)) }
    });
    register_small_chat(r, ctx);
}

/// What the small chat and the main window say to each other and to their windows.
fn register_small_chat(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    fn channel<F>(r: &mut RouterBuilder, ctx: &Arc<AppContext>, name: &str, run: F)
    where
        F: Fn(&Arc<AppContext>, &unimux_ipc::Call) -> Result<Value, IpcError> + Send + Sync + 'static,
    {
        let weak = Arc::downgrade(ctx);
        r.invoke(name, move |call| {
            let answer = match weak.upgrade() {
                Some(ctx) => run(&ctx, &call),
                None => Err(call.fail("app is closing")),
            };
            async move { answer }
        });
    }
    channel(r, ctx, "desk:chatTarget", |ctx, _| Ok(ctx.desk.chat.told()));
    channel(r, ctx, "desk:chatSays", |ctx, call| {
        small_chat::says(ctx, call.arg_as(0)?);
        Ok(Value::Null)
    });
    channel(r, ctx, "desk:closeChat", |ctx, _| {
        small_chat::close(ctx, true);
        Ok(Value::Null)
    });
    channel(r, ctx, "desk:pinAgent", |ctx, call| {
        let (agent, on): (String, bool) = (call.arg_as(0)?, call.arg_as(1)?);
        small_chat::pin(ctx, &agent, on).map(|()| Value::Null).map_err(|why| call.fail(why))
    });
    channel(r, ctx, "desk:takeHandover", |ctx, _| Ok(json!(small_chat::take_handover(ctx))));
    let weak = Arc::downgrade(ctx);
    r.invoke("desk:openInMain", move |call| {
        let ctx = weak.upgrade();
        async move {
            let what: Value = call.arg_as(0)?;
            Ok(Value::Bool(match ctx {
                Some(ctx) => small_chat::open_in_main(&ctx, what).await,
                None => false,
            }))
        }
    });
}

#[cfg(test)]
mod tests {
    use unimux_ipc::{Call, Caller, Reply};

    use super::*;

    async fn ask(router: &unimux_ipc::Router, command: &str, args: Vec<Value>) -> Result<Value, String> {
        let main = Caller::new("main", "http://tauri.localhost/index.html");
        match router.invoke(Call::new(command, main, args)).await {
            Ok(Reply::Json(value)) => Ok(value),
            Ok(_) => Err("no JSON".into()),
            Err(e) => Err(e.code().to_string()),
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn what_the_user_chose_is_read_and_written() {
        let (dir, _ctx, router) = crate::cells::test_ctx_with(Default::default(), json!({ "projects": [] }));
        assert_eq!(ask(&router, "behaviour:get", vec![]).await, Ok(json!({})));
        let chosen = json!({ "keepAwake": "never", "dock": { "edge": "left" } });
        assert_eq!(ask(&router, "behaviour:set", vec![chosen.clone()]).await, Ok(chosen.clone()));
        assert_eq!(ask(&router, "behaviour:get", vec![]).await, Ok(chosen));
        assert!(ask(&router, "behaviour:set", vec![json!({ "keepAwake": 1 })]).await.is_err());
        assert!(dir.path().join("desk.json").is_file());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn what_waits_opens_in_the_main_window() {
        let (_dir, ctx, router) = crate::cells::test_ctx_with(Default::default(), json!({ "projects": [] }));
        for target in
            [json!({ "kind": "thread", "threadId": "t" }), json!({ "kind": "cell", "cellId": "c" }), json!({ "kind": "window" })]
        {
            assert_eq!(ask(&router, "desk:openAttention", vec![target.clone()]).await, Ok(Value::Null), "{target}");
        }
        assert!(ask(&router, "desk:openAttention", vec![json!({ "kind": "approve" })]).await.is_err());
        assert_eq!(ask(&router, "desk:chatTarget", vec![]).await, Ok(Value::Null), "nothing opened in the small chat");
        let os = ctx.os.get().expect("the notifications");
        let cell = NoticeTarget::Cell { cell_id: "c".into() };
        assert_eq!(*os.opened.lock(), [NoticeTarget::Thread { thread_id: "t".into() }, cell, NoticeTarget::Window]);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn the_small_chat_says_what_it_shows_and_finds_it_again_after_a_reload() {
        let (_dir, _ctx, router) = crate::cells::test_ctx_with(Default::default(), json!({ "projects": [] }));
        let shown = json!({ "kind": "thread", "threadId": "t" });
        let says = json!({ "shows": shown, "pinned": false, "busy": true });
        assert_eq!(ask(&router, "desk:chatSays", vec![says]).await, Ok(Value::Null));
        let told = json!({ "target": shown, "at": "dock", "pinned": false, "asked": 0, "quick": false });
        assert_eq!(ask(&router, "desk:chatTarget", vec![]).await, Ok(told));
        assert_eq!(ask(&router, "desk:pinAgent", vec![json!("user:a"), json!(true)]).await, Ok(Value::Null));
        assert_eq!(ask(&router, "behaviour:get", vec![]).await, Ok(json!({ "dock": { "pins": ["user:a"] } })));
        assert_eq!(ask(&router, "desk:takeHandover", vec![]).await, Ok(json!([])));
    }
}
