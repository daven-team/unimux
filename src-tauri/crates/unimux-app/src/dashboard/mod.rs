//! 1.3.0 (plan 11): the Dashboard in the app. [`DashboardService`] is made by the first call that needs it and only with
//! the `dashboard` switch on. Every change, of an agent or of the user, goes through [`DashboardService::apply`], which
//! tells the main window the new revision.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Weak};
use std::time::Duration;

use serde_json::json;
use unimux_core::crash_log::RollingLog;
use unimux_core::features::FeatureId;
use unimux_core::time::now_ms;
use unimux_dashboard::{Actor, Change, Dashboard, DashboardStore, Refusal};
use unimux_ipc::{Events, Scope};

use crate::context::AppContext;
use crate::lifecycle::wind_down::phase;

pub mod actor;
pub mod scheme;

/// The results of refresh scripts wait this long, so that they are saved together.
const FLUSH_AFTER: Duration = if cfg!(test) { Duration::from_millis(50) } else { Duration::from_secs(60) };
/// The budget of the quit's last write.
const FLUSH_BUDGET: Duration = Duration::from_secs(2);

pub struct DashboardService {
    me: Weak<DashboardService>,
    store: DashboardStore,
    events: Arc<Events>,
    crash: Arc<RollingLog>,
    /// A task that will flush the store is waiting.
    flush_waits: AtomicBool,
    /// The HTML pages the user let run.
    run_nonces: scheme::RunNonces,
}

impl DashboardService {
    /// The service of this run, made on the first call; `None` while the `dashboard` switch is off (then nothing is read).
    /// The first call reads the dashboard file, so not on the main thread.
    pub fn get_or_start(ctx: &Arc<AppContext>) -> Option<Arc<DashboardService>> {
        if !ctx.features.on(FeatureId::Dashboard) {
            return None;
        }
        let service = ctx.dashboard.get_or_init(|| {
            let service = Self::new(&ctx.data_dir.join("dashboard"), ctx.events.clone(), ctx.crash.clone());
            let flushed = service.clone();
            ctx.lifecycle.wind_down.register(phase::STOP_SERVICES, "dashboard flush", FLUSH_BUDGET, move || async move {
                let _ = tokio::task::spawn_blocking(move || flushed.flush()).await;
            });
            service
        });
        Some(service.clone())
    }

    fn new(dir: &Path, events: Arc<Events>, crash: Arc<RollingLog>) -> Arc<DashboardService> {
        let store = DashboardStore::open(dir);
        if let Some(cause) = store.read_only() {
            crash.warn(&format!("dashboard: {cause}"));
        } else if store.damaged() {
            crash.warn("dashboard: the file is damaged, an empty dashboard is shown (the file is kept as a backup)");
        }
        Arc::new_cyclic(|me| DashboardService {
            me: me.clone(),
            store,
            events,
            crash,
            flush_waits: AtomicBool::new(false),
            run_nonces: scheme::RunNonces::default(),
        })
    }

    pub fn snapshot(&self) -> Dashboard {
        self.store.snapshot()
    }

    /// Makes a change and tells the main window its revision. Writes the file, so not on an async worker.
    pub fn apply(&self, change: Change, actor: &Actor) -> Result<Dashboard, Refusal> {
        let dashboard = self.store.apply(&change, actor, now_ms())?;
        self.flush_later();
        self.events.emit(Scope::Main, "dashboard:changed", vec![json!(dashboard.revision)]);
        Ok(dashboard)
    }

    /// Writes what still waits; after a failed write the next try follows in [`FLUSH_AFTER`].
    pub fn flush(&self) {
        if let Err(e) = self.store.flush_if_dirty() {
            self.crash.warn(&format!("dashboard: could not save the dashboard: {e}"));
        }
        self.flush_later();
    }

    /// Starts one task that flushes a dirty store after [`FLUSH_AFTER`], unless one waits already.
    fn flush_later(&self) {
        if !self.store.dirty() || self.flush_waits.swap(true, Ordering::SeqCst) {
            return;
        }
        let me = self.me.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(FLUSH_AFTER).await;
            let Some(service) = me.upgrade() else { return };
            // Before the flush: a result that comes while it runs starts the next task.
            service.flush_waits.store(false, Ordering::SeqCst);
            let _ = tokio::task::spawn_blocking(move || service.flush()).await;
        });
    }
}

#[cfg(test)]
mod tests;
