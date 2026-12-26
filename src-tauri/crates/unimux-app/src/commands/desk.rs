//! Commands of the desktop: what the user chose for this computer (`behaviour:*`, `<data>/desk.json`), and what the small chat
//! reads and opens (`desk:*`). The store works on every platform, the windows only on Windows.

use std::sync::Arc;

use serde_json::Value;
use unimux_ipc::{IpcError, RouterBuilder};

use crate::commands::os::NoticeTarget;
use crate::context::AppContext;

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
    let weak = Arc::downgrade(ctx);
    r.invoke("desk:toggleDock", move |call| {
        let ctx = weak.upgrade();
        async move {
            let ctx = ctx.ok_or_else(|| call.fail("app is closing"))?;
            let done = blocking("desk:toggleDock", move || crate::desk::service::toggle_dock(&ctx)).await?;
            done.map(Value::from).map_err(|why| call.fail(why))
        }
    });
}

#[cfg(test)]
mod tests {
    use serde_json::json;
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
        let os = ctx.os.get().expect("the notifications");
        let cell = NoticeTarget::Cell { cell_id: "c".into() };
        assert_eq!(*os.opened.lock(), [NoticeTarget::Thread { thread_id: "t".into() }, cell, NoticeTarget::Window]);
    }
}
