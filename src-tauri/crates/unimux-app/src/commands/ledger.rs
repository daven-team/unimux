//! Commands of the `ledger` domain (ledger:*, the usage ledger): owned by plan 07 (usage).
//!
//! `ledger:report`, `ledger:costs`, `ledger:status`, `ledger:plans` and `ledger:reset` (contract 7.4) and the `ledger:changed`
//! broadcast ([`crate::ledger_wiring::AppLedgerDeps`]). With the `usageLedger` switch off every channel answers an empty
//! value and nothing is started; with it on the first call starts the ledger if the startup did not yet, except
//! `ledger:costs`: the cell headers ask it during the boot, so it waits for the startup's ledger ([`started_ledger`]).

use std::sync::{Arc, Weak};

use serde_json::{Value, json};
use unimux_core::features::FeatureId;
use unimux_ipc::{Call, IpcError, RouterBuilder};
use unimux_usage::days::add_days;
use unimux_usage::pricing::PriceTable;
use unimux_usage::report::{Bucket, CostSource, ReportTotals};
use unimux_usage::{CostQuery, LedgerService, ReportQuery, UsageReport};

use crate::context::AppContext;
use crate::ledger_wiring::{ensure_ledger, local_day, start_after_first_paint};

/// Above this many days the series has weekly buckets.
const WEEKLY_ABOVE_DAYS: u32 = 45;

/// The report of a ledger with no records (`EMPTY_REPORT` of usageLedger.ts): the period ending `today`, nothing summed.
pub fn empty_report(days: u32, today: &str) -> UsageReport {
    let period = ReportQuery { days, ..ReportQuery::default() }.period();
    UsageReport {
        from_day: add_days(today, -i64::from(period - 1)),
        to_day: today.to_string(),
        history_from: None,
        bucket: if period > WEEKLY_ABOVE_DAYS { Bucket::Week } else { Bucket::Day },
        totals: ReportTotals {
            api_usd: None,
            tokens: 0,
            cache_hit_rate: None,
            paid_usd: None,
            saved_usd: None,
            value_per_dollar: None,
        },
        series: Vec::new(),
        by_model: Vec::new(),
        by_provider: Vec::new(),
        by_project: Vec::new(),
        by_agent: Vec::new(),
        by_account: Vec::new(),
        by_role: Vec::new(),
        missing_usage: Vec::new(),
        unpriced: Vec::new(),
        unknown_plans: Vec::new(),
        cost_source: CostSource::None,
        prices_verified_at: PriceTable::embedded().oldest_verified(),
    }
}

/// `ledger:status` while the switch is off.
fn status_off() -> Value {
    json!({ "historyFrom": null, "backfill": { "running": false, "filesDone": 0, "filesTotal": 0 }, "readOnly": false })
}

/// The running ledger (started now when the switch is on and the startup did not yet), off the async workers: the start
/// opens the SQLite file.
async fn ledger_of(ctx: &Arc<AppContext>) -> Option<Arc<LedgerService>> {
    if let Some(l) = ctx.ledger.get() {
        return Some(l.clone());
    }
    let ctx = ctx.clone();
    tokio::task::spawn_blocking(move || ensure_ledger(&ctx)).await.ok().flatten()
}

/// The ledger once it runs, without starting it: waits for the startup step (or for a call of the Usage page) to start it.
/// `None` with the switch off. The app is not kept alive by the wait.
async fn started_ledger(ctx: &Weak<AppContext>) -> Option<Arc<LedgerService>> {
    let started = {
        let ctx = ctx.upgrade()?;
        if !ctx.features.on(FeatureId::UsageLedger) {
            return None;
        }
        ctx.ledger_started.wait()
    };
    started.await;
    ctx.upgrade()?.ledger.get().cloned()
}

/// Runs a ledger call on the blocking pool (SQLite) and turns its answer into JSON.
async fn run<T: serde::Serialize + Send + 'static>(
    call: &Call,
    f: impl FnOnce() -> Result<T, unimux_usage::LedgerError> + Send + 'static,
) -> Result<Value, IpcError> {
    match tokio::task::spawn_blocking(f).await {
        Ok(Ok(v)) => Ok(serde_json::to_value(v).unwrap_or(Value::Null)),
        Ok(Err(e)) => Err(call.fail(e.to_string())),
        Err(_) => Err(call.fail("the usage ledger stopped")),
    }
}

pub fn register(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    start_after_first_paint(ctx);

    let weak = Arc::downgrade(ctx);
    r.invoke("ledger:report", move |call| {
        let weak = weak.clone();
        async move {
            let ctx = weak.upgrade().ok_or_else(|| call.fail("The app is closing."))?;
            let q: ReportQuery = call.arg_as(0)?;
            let Some(ledger) = ledger_of(&ctx).await else {
                let today = local_day(unimux_core::time::now_ms());
                return Ok(serde_json::to_value(empty_report(q.days, &today)).unwrap_or(Value::Null));
            };
            run(&call, move || ledger.report(&q)).await
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("ledger:costs", move |call| {
        let weak = weak.clone();
        async move {
            let q: CostQuery = call.arg_as(0)?;
            let Some(ledger) = started_ledger(&weak).await else { return Ok(json!({})) };
            run(&call, move || ledger.costs(&q)).await
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("ledger:status", move |call| {
        let weak = weak.clone();
        async move {
            let ctx = weak.upgrade().ok_or_else(|| call.fail("The app is closing."))?;
            let Some(ledger) = ledger_of(&ctx).await else { return Ok(status_off()) };
            run(&call, move || Ok(ledger.status())).await
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("ledger:plans", move |call| {
        let weak = weak.clone();
        async move {
            let ctx = weak.upgrade().ok_or_else(|| call.fail("The app is closing."))?;
            let Some(ledger) = ledger_of(&ctx).await else { return Ok(json!([])) };
            run(&call, move || Ok(ledger.plans())).await
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("ledger:reset", move |call| {
        let weak = weak.clone();
        async move {
            let ctx = weak.upgrade().ok_or_else(|| call.fail("The app is closing."))?;
            let Some(ledger) = ledger_of(&ctx).await else { return Ok(json!({ "ok": false })) };
            let ok = tokio::task::spawn_blocking(move || ledger.reset().is_ok()).await.unwrap_or(false);
            Ok(json!({ "ok": ok }))
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};
    use unimux_core::crash_log::RollingLog;
    use unimux_core::dev_overrides::DevOverrides;
    use unimux_core::startup_timing::{StartupLog, StartupTimer};
    use unimux_ipc::{Caller, Contract, Guard, Reply, Router, Target};

    struct Open;
    impl Guard for Open {
        fn allowed(&self, _: &Caller, _: Target<'_>) -> bool {
            true
        }
    }

    /// A context over a scratch data dir with `features` as MC_FEATURES, and a router with the ledger channels.
    fn router_with(features: Option<&str>) -> (tempfile::TempDir, Arc<AppContext>, Router) {
        let dir = tempfile::tempdir().unwrap();
        let overrides = DevOverrides { features: features.map(str::to_string), ..DevOverrides::default() };
        let ctx = AppContext::new(
            dir.path().to_path_buf(),
            overrides,
            Arc::new(RollingLog::crash_log(dir.path())),
            Arc::new(StartupTimer::new(Instant::now())),
            Arc::new(StartupLog::new(dir.path().join("startup.log"), "")),
            json!({"version": 1, "projects": []}),
        );
        let mut builder = RouterBuilder::new(Contract::embedded());
        register(&mut builder, &ctx);
        assert!(builder.errors().is_empty(), "{:?}", builder.errors());
        let router = builder.build(Arc::new(Open));
        (dir, ctx, router)
    }

    async fn invoke(router: &Router, channel: &str, args: Vec<Value>) -> Value {
        let caller = Caller::new("main", "http://tauri.localhost/index.html");
        match router.invoke(Call::new(channel, caller, args)).await.unwrap() {
            Reply::Json(v) => v,
            other => panic!("{other:?}"),
        }
    }

    #[tokio::test]
    async fn ledger_channels_are_empty_and_start_nothing_when_off() {
        let (_dir, ctx, router) = router_with(Some("usageLedger=off"));
        let v = invoke(&router, "ledger:report", vec![json!({ "days": 30 })]).await;
        assert_eq!(v["totals"]["apiUsd"], Value::Null);
        assert_eq!((v["bucket"].clone(), v["series"].clone(), v["unpriced"].clone()), (json!("day"), json!([]), json!([])));
        assert_eq!(invoke(&router, "ledger:costs", vec![json!({ "sessionIds": ["s1"] })]).await, json!({}));
        assert_eq!(invoke(&router, "ledger:status", vec![]).await, status_off());
        assert_eq!(invoke(&router, "ledger:plans", vec![]).await, json!([]));
        assert_eq!(invoke(&router, "ledger:reset", vec![]).await, json!({ "ok": false }));
        assert!(ctx.ledger.get().is_none());
        assert!(!ctx.data_dir.join("usage").exists());
        ctx.saver.stop();
    }

    #[tokio::test]
    async fn ledger_channels_answer_when_on() {
        let (_dir, ctx, router) = router_with(Some("usageLedger=on"));
        let v = invoke(&router, "ledger:status", vec![]).await;
        assert_eq!(v["readOnly"], json!(false));
        assert!(ctx.ledger.get().is_some());
        let report = invoke(&router, "ledger:report", vec![json!({ "days": 90 })]).await;
        assert_eq!((report["bucket"].clone(), report["totals"]["tokens"].clone()), (json!("week"), json!(0)));
        assert_eq!(invoke(&router, "ledger:costs", vec![json!({ "sessionIds": ["s1"] })]).await, json!({}));
        assert_eq!(invoke(&router, "ledger:plans", vec![]).await, json!([]));
        ctx.ledger.get().unwrap().stop();
        ctx.saver.stop();
    }

    /// The cell headers ask for costs during the boot: that must not start the ledger before the startup step does, and the
    /// answer comes once it runs.
    #[tokio::test]
    async fn costs_wait_for_the_startup_to_start_the_ledger() {
        let (_dir, ctx, router) = router_with(Some("usageLedger=on"));
        let query = vec![json!({ "sessionIds": ["s1"] })];
        let mut costs = std::pin::pin!(invoke(&router, "ledger:costs", query));
        let wait = Duration::from_millis(400);
        assert!(tokio::time::timeout(wait, costs.as_mut()).await.is_err(), "nothing started the ledger yet");
        crate::cells::startup::accounts(&ctx).await;
        assert!(tokio::time::timeout(wait, costs.as_mut()).await.is_err(), "the renderer has not painted yet");
        assert!(ctx.ledger.get().is_none());
        assert!(!ctx.data_dir.join("usage").exists());
        ctx.mark("renderer-boot");
        assert_eq!(tokio::time::timeout(Duration::from_secs(10), costs).await.unwrap(), json!({}));
        ctx.ledger.get().unwrap().stop();
        ctx.saver.stop();
    }

    #[test]
    fn the_empty_report_covers_the_period_ending_today() {
        let r = empty_report(7, "2026-12-21");
        assert_eq!((r.from_day.as_str(), r.to_day.as_str(), r.bucket), ("2026-12-15", "2026-12-21", Bucket::Day));
        assert_eq!(empty_report(13, "2026-12-21").from_day, "2026-11-22");
        assert_eq!(empty_report(90, "2026-12-21").bucket, Bucket::Week);
    }
}
