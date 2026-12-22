//! Commands of the `dashboard` domain (dashboard:*): owned by plan 11 (dashboard).
//!
//! With the `dashboard` switch off `dashboard:get` answers an empty read-only dashboard, every change is refused, no page
//! has an address and nothing is started. What the user may change is decided by `apply_change`, not here.

use std::sync::{Arc, Weak};

use serde_json::{Value, json};
use unimux_core::features::FeatureId;
use unimux_dashboard::model::empty_dashboard;
use unimux_dashboard::{Actor, Change, Dashboard, ReadOnlyCause, Refusal};
use unimux_ipc::{Call, IpcError, RouterBuilder};

use crate::context::AppContext;
use crate::dashboard::DashboardService;

/// Runs `f` with the dashboard service (`None` with the switch off) on the blocking pool: it reads and writes files.
async fn run<T: Send + 'static>(
    ctx: &Weak<AppContext>,
    call: &Call,
    f: impl FnOnce(Option<Arc<DashboardService>>) -> T + Send + 'static,
) -> Result<T, IpcError> {
    let ctx = ctx.upgrade().ok_or_else(|| call.fail("The app is closing."))?;
    let done = tokio::task::spawn_blocking(move || f(DashboardService::get_or_start(&ctx))).await;
    done.map_err(|_| call.fail("the dashboard stopped"))
}

/// The `ApplyResult` of dashboard.ts.
fn answer(result: Result<Dashboard, Refusal>) -> Value {
    match result {
        Ok(dashboard) => json!({ "ok": true, "dashboard": dashboard }),
        Err(refusal) => json!({ "ok": false, "refusal": refusal }),
    }
}

pub fn register(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    let weak = Arc::downgrade(ctx);
    r.invoke("dashboard:get", move |call| {
        let weak = weak.clone();
        async move {
            run(&weak, &call, |service| match service {
                Some(service) => json!(service.snapshot()),
                None => json!(Dashboard { read_only: true, read_only_cause: Some(ReadOnlyCause::Off), ..empty_dashboard() }),
            })
            .await
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("dashboard:change", move |call| {
        let weak = weak.clone();
        async move {
            let change: Change = call.arg_as(0)?;
            run(&weak, &call, |service| match service {
                Some(service) => answer(service.apply(change, &Actor::user())),
                None => answer(Err(Refusal::ReadOnly(ReadOnlyCause::Off))),
            })
            .await
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("dashboard:consent:answer", move |call| {
        let weak = weak.clone();
        async move {
            let id: String = call.arg_as(0)?;
            // The questions are shown in the main window only.
            if !call.caller.is_main() {
                return Ok(Value::Null);
            }
            let allow = call.arg(1) == &Value::Bool(true);
            let answered = run(&weak, &call, move |service| service.map(|s| s.answer_consent(&id, allow)).transpose()).await?;
            answered.map(|_| Value::Null).map_err(|e| call.fail(format!("the consent could not be saved: {e}")))
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("dashboard:pageUrl", move |call| {
        let weak = weak.clone();
        async move {
            let (page_id, run_scripts): (String, bool) = (call.arg_as(0)?, call.arg_as(1)?);
            let on = weak.upgrade().is_some_and(|ctx| ctx.features.on(FeatureId::HtmlPages));
            run(&weak, &call, move |service| json!(service.filter(|_| on).and_then(|s| s.page_url(&page_id, run_scripts)))).await
        }
    });
}
