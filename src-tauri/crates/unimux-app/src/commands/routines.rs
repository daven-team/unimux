//! Commands of the `routines` domain (routines:*, workflows:* and waits:*): owned by plan 10 (orchestration).

use std::collections::BTreeMap;
use std::sync::{Arc, Weak};

use serde_json::{Value, json};
use unimux_ipc::RouterBuilder;
use unimux_routines::{Routine, Workflow};

use crate::context::AppContext;
use crate::routines::workflows::has_runs;
use crate::routines::{RoutineService, shown, wire};

// Polish keys of `src/shared/orchestrationMessages.ts`.
const NOT_SAVED: &str = "Nie udało się zapisać harmonogramu.";
const WORKFLOW_NOT_SAVED: &str = "Nie udało się zapisać przepływu pracy.";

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
                match parsed.and_then(|routine| s.save_edited(routine)) {
                    Ok(routine) => json!({ "ok": true, "routine": routine.without_token() }),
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

    let weak = Arc::downgrade(ctx);
    r.invoke("routines:calendar", move |call| {
        let weak = weak.clone();
        async move {
            let (from, to): (i64, i64) = (call.arg_as(0)?, call.arg_as(1)?);
            with_service(&weak, move |s| json!(s.calendar(from, to))).await.map_err(|e| call.fail(e))
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("routines:hook", move |call| {
        let weak = weak.clone();
        async move {
            let (id, renew): (String, Option<bool>) = (call.arg_as(0)?, call.arg_as(1)?);
            let hook = move |s: &RoutineService| match s.hook(&id, renew == Some(true)) {
                Ok(at) => {
                    let mut answer =
                        json!({ "ok": true, "url": at.url, "command": at.command, "token": at.token, "port": at.port });
                    if let Some(free) = at.free_port {
                        answer["freePort"] = json!(free);
                    }
                    answer
                }
                Err(error) => json!({ "ok": false, "error": error }),
            };
            with_service(&weak, hook).await.map_err(|e| call.fail(e))
        }
    });

    register_workflows(r, ctx);
    register_waits(r, ctx);
    wire(ctx);
}

fn register_workflows(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    let weak = Arc::downgrade(ctx);
    r.invoke("workflows:list", move |call| {
        let weak = weak.clone();
        async move {
            let project: Option<String> = call.arg_as(0)?;
            let list = move |s: &RoutineService| json!(s.workflows.store.list(project.as_deref()));
            with_service(&weak, list).await.map_err(|e| call.fail(e))
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("workflows:save", move |call| {
        let weak = weak.clone();
        async move {
            let (workflow, goes_on): (Value, Option<u32>) = (call.arg_as(0)?, call.arg_as(1)?);
            let save = move |s: &RoutineService| {
                let parsed = serde_json::from_value::<Workflow>(workflow).map_err(|_| WORKFLOW_NOT_SAVED.to_string());
                let before = parsed.as_ref().ok().and_then(|workflow| s.workflows.store.get(&workflow.id));
                match parsed.and_then(|workflow| s.workflows.save_over(workflow, goes_on)) {
                    Ok(workflow) => {
                        if let Some(before) = before {
                            s.engine.name_clocks(&workflow.id, &before.name, &workflow.name);
                        }
                        json!({ "ok": true, "workflow": workflow })
                    }
                    Err(error) => json!({ "ok": false, "error": error }),
                }
            };
            with_service(&weak, save).await.map_err(|e| call.fail(e))
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("workflows:versions", move |call| {
        let weak = weak.clone();
        async move {
            let id: String = call.arg_as(0)?;
            with_service(&weak, move |s| json!(s.workflows.store.versions(&id))).await.map_err(|e| call.fail(e))
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("workflows:remove", move |call| {
        let weak = weak.clone();
        async move {
            let id: String = call.arg_as(0)?;
            let workflows = with_service(&weak, |s| s.workflows.clone()).await.map_err(|e| call.fail(e))?;
            let removed = workflows.remove(&id).await;
            if removed {
                with_service(&weak, move |s| s.remove_clocks(&id)).await.map_err(|e| call.fail(e))?;
            }
            Ok(json!({ "ok": removed }))
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("workflows:run", move |call| {
        let weak = weak.clone();
        async move {
            let id: String = call.arg_as(0)?;
            let vars: Option<BTreeMap<String, Value>> = call.arg_as(1)?;
            let run = move |s: &RoutineService| match s.workflows.run(&id, vars.unwrap_or_default()) {
                Ok(run_id) => json!({ "ok": true, "runId": run_id }),
                Err(error) => json!({ "ok": false, "error": error }),
            };
            with_service(&weak, run).await.map_err(|e| call.fail(e))
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("workflows:runs", move |call| {
        let weak = weak.clone();
        async move {
            let id: Option<String> = call.arg_as(0)?;
            // The rail asks at every start, also of a user who has no workflows.
            if weak.upgrade().is_some_and(|ctx| ctx.routines.get().is_none() && !has_runs(&ctx)) {
                return Ok(json!([]));
            }
            let runs = move |s: &RoutineService| json!(s.workflows.runner.runs(id.as_deref()));
            with_service(&weak, runs).await.map_err(|e| call.fail(e))
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("workflows:cancel", move |call| {
        let weak = weak.clone();
        async move {
            let run_id: String = call.arg_as(0)?;
            let workflows = with_service(&weak, |s| s.workflows.clone()).await.map_err(|e| call.fail(e))?;
            Ok(json!({ "ok": workflows.cancel(&run_id).await }))
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("workflows:runStep", move |call| {
        let weak = weak.clone();
        async move {
            let (id, step): (String, String) = (call.arg_as(0)?, call.arg_as(1)?);
            let vars: Option<BTreeMap<String, Value>> = call.arg_as(2)?;
            let run = move |s: &RoutineService| match s.workflows.run_step(&id, &step, vars.unwrap_or_default()) {
                Ok(run_id) => json!({ "ok": true, "runId": run_id }),
                Err(refused) if refused.missing.is_empty() => json!({ "ok": false, "error": refused.why }),
                Err(refused) => json!({ "ok": false, "missing": refused.missing, "error": refused.why }),
            };
            with_service(&weak, run).await.map_err(|e| call.fail(e))
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("workflows:retry", move |call| {
        let weak = weak.clone();
        async move {
            let run_id: String = call.arg_as(0)?;
            let retry = move |s: &RoutineService| match s.workflows.retry(&run_id) {
                Ok(()) => json!({ "ok": true }),
                Err(error) => json!({ "ok": false, "error": error }),
            };
            with_service(&weak, retry).await.map_err(|e| call.fail(e))
        }
    });

    // The only way to answer an approval: the page of the user.
    let weak = Arc::downgrade(ctx);
    r.invoke("workflows:approval", move |call| {
        let weak = weak.clone();
        async move {
            let (run_id, step_id): (String, String) = (call.arg_as(0)?, call.arg_as(1)?);
            let (approve, note): (bool, Option<String>) = (call.arg_as(2)?, call.arg_as(3)?);
            let workflows = with_service(&weak, |s| s.workflows.clone()).await.map_err(|e| call.fail(e))?;
            Ok(json!({ "ok": workflows.approve(&run_id, &step_id, approve, note).await }))
        }
    });
}

fn register_waits(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    let weak = Arc::downgrade(ctx);
    r.invoke("waits:list", move |call| {
        let weak = weak.clone();
        async move { with_service(&weak, |s| json!(s.waits.list(None))).await.map_err(|e| call.fail(e)) }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("waits:close", move |call| {
        let weak = weak.clone();
        async move {
            let id: String = call.arg_as(0)?;
            with_service(&weak, move |s| json!({ "ok": s.waits.close(&id) })).await.map_err(|e| call.fail(e))
        }
    });
}

/// Runs `f` over the service off the async workers: it reads and writes the file of the routines.
async fn with_service<T: Send + 'static>(
    ctx: &Weak<AppContext>,
    f: impl FnOnce(&RoutineService) -> T + Send + 'static,
) -> Result<T, String> {
    let ctx = ctx.upgrade().ok_or("The app is closing.")?;
    tokio::task::spawn_blocking(move || f(&RoutineService::ensure(&ctx))).await.map_err(|e| e.to_string())
}
