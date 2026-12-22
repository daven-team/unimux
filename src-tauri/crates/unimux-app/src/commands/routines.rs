//! Commands of the `routines` domain (routines:*, workflows:* and waits:*): owned by plan 10 (orchestration).

use std::sync::{Arc, Weak};

use serde_json::{Value, json};
use unimux_ipc::RouterBuilder;
use unimux_routines::Routine;

use crate::context::AppContext;
use crate::routines::{RoutineService, shown, wire};

/// Polish key of `src/shared/orchestrationMessages.ts`.
const NOT_SAVED: &str = "Nie udało się zapisać harmonogramu.";

pub fn register(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    let weak = Arc::downgrade(ctx);
    r.invoke("routines:list", move |call| {
        let weak = weak.clone();
        async move { with_service(&weak, |s| json!(s.views())).await.map_err(|e| call.fail(e)) }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("routines:save", move |call| {
        let weak = weak.clone();
        async move {
            let routine: Value = call.arg_as(0)?;
            let save = move |s: &RoutineService| {
                let parsed = serde_json::from_value::<Routine>(routine).map_err(|_| NOT_SAVED.to_string());
                match parsed.and_then(|routine| s.save(routine)) {
                    Ok(routine) => json!({ "ok": true, "routine": routine }),
                    Err(error) => json!({ "ok": false, "error": error }),
                }
            };
            with_service(&weak, save).await.map_err(|e| call.fail(e))
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("routines:remove", move |call| {
        let weak = weak.clone();
        async move {
            let id: String = call.arg_as(0)?;
            with_service(&weak, move |s| json!({ "ok": s.remove(&id) })).await.map_err(|e| call.fail(e))
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("routines:runNow", move |call| {
        let weak = weak.clone();
        async move {
            let id: String = call.arg_as(0)?;
            let engine = with_service(&weak, |s| s.engine.clone()).await.map_err(|e| call.fail(e))?;
            Ok(match engine.run_now(&id).await {
                Ok(run_id) => json!({ "ok": true, "runId": run_id }),
                Err(error) => json!({ "ok": false, "error": shown(&error) }),
            })
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("routines:history", move |call| {
        let weak = weak.clone();
        async move {
            let id: String = call.arg_as(0)?;
            with_service(&weak, move |s| json!(s.engine.history(&id))).await.map_err(|e| call.fail(e))
        }
    });

    wire(ctx);
}

/// Runs `f` over the service off the async workers: it reads and writes the file of the routines.
async fn with_service<T: Send + 'static>(
    ctx: &Weak<AppContext>,
    f: impl FnOnce(&RoutineService) -> T + Send + 'static,
) -> Result<T, String> {
    let ctx = ctx.upgrade().ok_or("The app is closing.")?;
    tokio::task::spawn_blocking(move || f(&RoutineService::ensure(&ctx))).await.map_err(|e| e.to_string())
}
