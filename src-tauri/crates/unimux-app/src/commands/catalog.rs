//! Commands of the `catalog` domain (catalog:* and skills:*): owned by plan 09 (catalog and MCP).
//!
//! AD-1.3: the agent definitions (`src/shared/catalog.ts`). Everything but `catalog:list` answers a `CatalogResult`.
//! `catalog:changed` and `skills:changed` go to every window after a change here and after one found on disk.

use std::sync::{Arc, Weak};

use serde_json::{Value, json};
use unimux_catalog::{AgentDefinition, AgentEntry, AgentScope, CatalogError, CatalogStore};
use unimux_ipc::{Call, IpcError, RouterBuilder};

use crate::catalog_wiring::{emit_changed, ensure_catalog, refresh, resolve_launch};
use crate::context::AppContext;

/// Runs `f` on the blocking pool: it reads and writes files.
async fn run(
    ctx: &Weak<AppContext>,
    call: &Call,
    f: impl FnOnce(&Arc<AppContext>) -> Value + Send + 'static,
) -> Result<Value, IpcError> {
    let ctx = ctx.upgrade().ok_or_else(|| call.fail("The app is closing."))?;
    tokio::task::spawn_blocking(move || f(&ctx)).await.map_err(|_| call.fail("the agent catalog stopped"))
}

/// A `CatalogResult` with the fields of `value`.
fn answer(result: Result<Value, CatalogError>) -> Value {
    match result {
        Ok(mut value) => {
            value["ok"] = json!(true);
            value
        }
        Err(e) if e.problems.is_empty() => json!({ "ok": false, "code": e.code }),
        Err(e) => json!({ "ok": false, "code": e.code, "problems": e.problems }),
    }
}

fn entry(entry: AgentEntry) -> Value {
    json!({ "entry": entry })
}

/// Runs `f` and tells the windows when it changed something.
fn change(ctx: &Arc<AppContext>, f: impl FnOnce(&CatalogStore) -> Result<Value, CatalogError>) -> Value {
    let result = f(&ensure_catalog(ctx));
    if result.is_ok() {
        emit_changed(ctx);
    }
    answer(result)
}

pub fn register(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    let weak = Arc::downgrade(ctx);
    r.invoke("catalog:list", move |call| {
        let weak = weak.clone();
        async move {
            let project: Option<String> = call.arg_as(0)?;
            run(&weak, &call, move |ctx| json!(refresh(ctx).list_agents(project.as_deref()))).await
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("catalog:read", move |call| {
        let weak = weak.clone();
        async move {
            let agent: String = call.arg_as(0)?;
            run(&weak, &call, move |ctx| answer(ensure_catalog(ctx).read_agent(&agent).map(entry))).await
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("catalog:save", move |call| {
        let weak = weak.clone();
        async move {
            let (agent, def, hash): (String, AgentDefinition, Option<String>) =
                (call.arg_as(0)?, call.arg_as(1)?, call.arg_as(2)?);
            run(&weak, &call, move |ctx| change(ctx, |store| store.save_agent(&agent, &def, hash.as_deref()).map(entry))).await
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("catalog:remove", move |call| {
        let weak = weak.clone();
        async move {
            let (agent, hash): (String, String) = (call.arg_as(0)?, call.arg_as(1)?);
            run(&weak, &call, move |ctx| change(ctx, |store| store.delete_agent(&agent, &hash).map(|()| json!({})))).await
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("catalog:duplicate", move |call| {
        let weak = weak.clone();
        async move {
            let (agent, name): (String, String) = (call.arg_as(0)?, call.arg_as(1)?);
            let (scope, project): (AgentScope, Option<String>) = (call.arg_as(2)?, call.arg_as(3)?);
            run(&weak, &call, move |ctx| {
                change(ctx, |store| store.duplicate_agent(&agent, &name, scope, project.as_deref()).map(entry))
            })
            .await
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("catalog:launchSpec", move |call| {
        let weak = weak.clone();
        async move {
            let agent: String = call.arg_as(0)?;
            run(&weak, &call, move |ctx| answer(resolve_launch(ctx, &agent).map(|spec| json!({ "spec": spec })))).await
        }
    });
}
