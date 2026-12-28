//! W7: the core cell bookkeeping of src/main/index.ts, the one place every domain plugs its per-cell cleanup into.
//!
//! - The state change hook (index.ts `new StateController(state, ...)`): when the projects change, the MCP tokens of cells
//!   with MCP (with a role or without) that left the grids or lost it are revoked (`mcp.revokeCell`), every cell that left the state for good (archive emptied,
//!   project removed) is forgotten (`forgetCell`, the domain parts only while no process of it runs), and the open tasks of
//!   agents the user closed or archived are cancelled after the change settled (`automation.cancelOrphans`). Every change
//!   then reaches the domains' `stateChanged` hooks (ssh / db / taskbar / limit alerts / usage).
//! - The cells whose terminal runs (`alive`, filled by the pty service, P3), read by the taskbar count, the hook routing, the
//!   detached windows and forgetCell.
//! - `cell:runtime` (a window's StatusTracker reports a cell's status): relayed to the main window for detached grids, counted
//!   by the taskbar, and handed to the observers (hookWatch H2, CLI ends P3 / M3, automation statuses M3) for cells that exist
//!   and run.
//! - The startup gates (gates.rs) and the startup steps that open them (startup.rs).
//!
//! Hooks are registered by the domains while the router is built (commands::register_all) or in setup; they run inside the
//! controller's change, so they must not change the state themselves (the settled hooks run outside it).

pub mod gates;
pub mod ownership;
pub mod startup;

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Instant;

use parking_lot::RwLock;
use serde::{Deserialize, Serialize, Serializer};
use serde_json::Value;

type CellFn = Arc<dyn Fn(&str) + Send + Sync>;
type ChangeFn = Arc<dyn Fn(&Value, &Value) + Send + Sync>;
type SettledFn = Arc<dyn Fn() + Send + Sync>;
type RuntimeFn = Arc<dyn Fn(&CellReport) + Send + Sync>;
/// Runs a settled hook after the change that queued it (queueMicrotask): on the async runtime in the app, inline in tests.
type Defer = Arc<dyn Fn(Box<dyn FnOnce() + Send>) + Send + Sync>;

/// 1.3.0: the "status" of a `cell:runtime` report that says which prompt the queue typed into the cell (its id is the reason).
pub const PROMPT_SENT: &str = "prompt-sent";

/// One `cell:runtime` report of a cell that exists and runs: what the observers hear.
#[derive(Debug, Clone, PartialEq)]
pub struct CellReport {
    pub cell: String,
    /// One of the CellStatus values (idle, working, waiting, exited) or anything the renderer sent; observers check it.
    pub status: String,
    pub reason: Option<String>,
    /// The status came from the agent's hooks (heuristics never yield "ready").
    pub hooked: bool,
    /// 1.1.3: the agent CLI ended inside a shell that still runs.
    pub cli_ended: bool,
    /// The CLI's exit code (an integer only).
    pub exit_code: Option<i64>,
    /// 1.3.0: the code of a failed turn ("rate_limit", "usage-limit" of Codex, ...).
    pub error: Option<String>,
    /// 1.3.0: what the island on the desktop says about it.
    pub ask: Option<CellAsk>,
}

/// 1.3.0: how the window calls a cell, and what the cell waits for.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct CellAsk {
    pub name: Option<String>,
    /// The kind of its `StatusDetail`: `permission`, `input`, ...
    pub need: Option<String>,
    pub tool: Option<String>,
    /// Of a dialog that may be answered from outside (`permissionToken`).
    pub token: Option<String>,
}

/// 1.3.0: what is known of the CLI that runs in a cell (`CellSignals` of src/shared/status.ts). It says none of it twice, so a
/// window that takes the terminal of the cell over, or a page that is loaded again, asks for it (`cell:signals`).
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CellSignals {
    /// A hook of the CLI arrived, at the latest that of its start.
    up: bool,
    /// It was started with a prompt, and that turn did not end.
    prompted: bool,
    /// `prompted`: in a conversation that it resumed.
    resumed: bool,
    /// The user typed something and did not press Enter.
    draft: bool,
    /// The last report of its status.
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
    hooked: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    /// Claude's last turn ended while background work still ran.
    #[serde(skip_serializing_if = "Option::is_none")]
    background: Option<Background>,
    /// The CLI ended and its shell is back.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    ended: bool,
    /// What the CLI said while no page followed the cell, oldest first. The page that takes the terminal over applies it.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    missed: Vec<MissedHook>,
    /// No page follows the cell: its window moved, was loaded again or crashed, and nobody asked for the signals since.
    #[serde(skip)]
    away: bool,
    /// The next report of the page that took the terminal over only repeats the status it was given.
    #[serde(skip)]
    repeats: bool,
    /// The provider was not available, so the cell started its plain shell.
    #[serde(skip)]
    plain: bool,
}

impl CellSignals {
    /// For a page that only looks: who takes the terminal over hears it.
    pub fn without_missed(self) -> Self {
        Self { missed: Vec::new(), ..self }
    }
}

/// A `cell:hook` that no page heard.
#[derive(Debug, Clone, PartialEq, Serialize)]
struct MissedHook {
    event: String,
    #[serde(skip_serializing_if = "Value::is_null")]
    info: Value,
}

/// More than this many are not kept. Tool activity goes first: the hooks that begin and end turns say more.
const MISSED_HOOKS: usize = 64;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Background {
    /// A dynamic workflow is part of it: it may be silent for hours.
    workflow: bool,
    #[serde(rename = "forMs", serialize_with = "elapsed_ms")]
    since: Instant,
}

fn elapsed_ms<S: Serializer>(since: &Instant, s: S) -> Result<S::Ok, S::Error> {
    s.serialize_u64(u64::try_from(since.elapsed().as_millis()).unwrap_or(u64::MAX))
}

#[derive(Default)]
struct Registry {
    revoke: Vec<(&'static str, CellFn)>,
    forget_always: Vec<(&'static str, CellFn)>,
    prompted: Vec<(&'static str, CellFn)>,
    forget_unless_alive: Vec<(&'static str, CellFn)>,
    settled: Vec<(&'static str, SettledFn)>,
    changed: Vec<(&'static str, ChangeFn)>,
    runtime: Vec<(&'static str, RuntimeFn)>,
}

/// The cell bookkeeping of one run (`AppContext::cells`).
pub struct Cells {
    alive: RwLock<HashSet<String>>,
    signals: RwLock<HashMap<String, CellSignals>>,
    registry: RwLock<Registry>,
    pub gates: gates::Gates,
    defer: Defer,
}

impl Default for Cells {
    fn default() -> Self {
        Self::with_defer(Arc::new(|f| {
            tauri::async_runtime::spawn(async move { f() });
        }))
    }
}

impl Cells {
    pub fn with_defer(defer: Defer) -> Self {
        Self {
            alive: RwLock::new(HashSet::new()),
            signals: RwLock::default(),
            registry: RwLock::new(Registry::default()),
            gates: Default::default(),
            defer,
        }
    }

    // ── registration (the domains) ───────────────────────────────────────────

    /// A cell with MCP (with a role or without) left the grids (closed or archived) or
    /// lost its MCP: its token goes (`mcp.revokeCell`).
    pub fn on_revoke(&self, name: &'static str, hook: impl Fn(&str) + Send + Sync + 'static) {
        self.registry.write().revoke.push((name, Arc::new(hook)));
    }

    /// A cell left the state for good: what is dropped even while its process still runs (codexHooked, verifiedCodex).
    pub fn on_forget(&self, name: &'static str, hook: impl Fn(&str) + Send + Sync + 'static) {
        self.registry.write().forget_always.push((name, Arc::new(hook)));
    }

    /// A cell left the state for good and no process of it runs: hook settings, MCP config, context tracker, taskbar,
    /// cell files, automation bookkeeping (a process that still runs keeps them; the next start prunes them).
    pub fn on_forget_unless_alive(&self, name: &'static str, hook: impl Fn(&str) + Send + Sync + 'static) {
        self.registry.write().forget_unless_alive.push((name, Arc::new(hook)));
    }

    /// A CLI starts with a prompt that unimux gives it ([`Self::cli_starts`]).
    pub fn on_prompted(&self, name: &'static str, hook: impl Fn(&str) + Send + Sync + 'static) {
        self.registry.write().prompted.push((name, Arc::new(hook)));
    }

    /// After a change of the projects settled, outside the controller (`automation.cancelOrphans`, M3).
    pub fn on_projects_settled(&self, name: &'static str, hook: impl Fn() + Send + Sync + 'static) {
        self.registry.write().settled.push((name, Arc::new(hook)));
    }

    /// Every state change, `(previous, next)` (ssh / db stateChanged, taskbar invalidate, limit alerts, usage reschedule).
    pub fn on_state_changed(&self, name: &'static str, hook: impl Fn(&Value, &Value) + Send + Sync + 'static) {
        self.registry.write().changed.push((name, Arc::new(hook)));
    }

    /// `cell:runtime` of a cell that exists in a grid and runs (hookWatch H2, CLI ends P3 / M3, automation statuses M3).
    pub fn on_runtime(&self, name: &'static str, hook: impl Fn(&CellReport) + Send + Sync + 'static) {
        self.registry.write().runtime.push((name, Arc::new(hook)));
    }

    // ── the cells whose terminal runs (P3) ───────────────────────────────────

    pub fn is_alive(&self, cell: &str) -> bool {
        self.alive.read().contains(cell)
    }

    /// The pty service started (`true`) or lost (`false`) a cell's process (index.ts `alive.add` / `alive.delete`).
    #[cfg_attr(not(test), allow(dead_code, reason = "the pty service (P3) calls it on spawn and exit"))]
    pub fn set_alive(&self, cell: &str, alive: bool) {
        let mut set = self.alive.write();
        if alive {
            set.insert(cell.to_string());
        } else {
            set.remove(cell);
        }
    }

    // ── what is known of the CLIs in them (1.3.0) ────────────────────────────

    /// A process of the cell is about to start. `prompted`: its CLI gets a prompt on the command line; `resumed`: in a
    /// conversation that goes on.
    pub fn cli_starts(&self, cell: &str, prompted: bool, resumed: bool) {
        let mut signals = self.signals.write();
        let away = signals.get(cell).is_some_and(|known| known.away);
        let new = CellSignals { prompted, resumed: prompted && resumed, away, ..CellSignals::default() };
        signals.insert(cell.to_string(), new);
        drop(signals);
        if prompted {
            let hooks = self.registry.read().prompted.clone();
            hooks.iter().for_each(|(_, hook)| hook(cell));
        }
    }

    /// The process that just started is only the shell of the cell: the provider of its profile is not available.
    pub fn starts_plain_shell(&self, cell: &str) {
        self.signals.write().entry(cell.to_string()).or_default().plain = true;
    }

    pub fn runs_plain_shell(&self, cell: &str) -> bool {
        self.signals.read().get(cell).is_some_and(|known| known.plain)
    }

    /// The page that followed these cells is gone, or another window shows them now. Until a page asks for the signals of a
    /// cell ([`Cells::take_over`]), what its CLI says is kept for it.
    pub fn page_left(&self, left: impl Fn(&str) -> bool) {
        for (cell, known) in self.signals.write().iter_mut() {
            if !known.away && left(cell) {
                known.away = true;
            }
        }
    }

    /// A `cell:hook` on its way to the windows.
    pub fn hook_sent(&self, cell: &str, event: &str, info: &Value) {
        let mut signals = self.signals.write();
        let Some(known) = signals.get_mut(cell).filter(|known| known.away && !known.ended) else { return };
        if known.missed.len() >= MISSED_HOOKS {
            let first = known.missed.iter().position(|hook| hook.event == "busy").unwrap_or(0);
            known.missed.remove(first);
        }
        known.missed.push(MissedHook { event: event.into(), info: info.clone() });
    }

    /// A hook of the CLI in the cell arrived. Which of them begin and end its background work: as `StatusTracker.hook`.
    pub fn cli_hook(&self, cell: &str, event: &str, info: Option<&Value>) {
        let mut signals = self.signals.write();
        let known = signals.entry(cell.to_string()).or_default();
        if known.ended {
            return; // a late hook of the CLI that is gone
        }
        known.up = true;
        match event {
            "stopbg" => {
                let workflow = info.and_then(|i| i.get("workflows")).and_then(Value::as_u64).is_some_and(|n| n > 0);
                let since = known.background.as_ref().map_or_else(Instant::now, |b| b.since);
                known.background = Some(Background { workflow, since });
            }
            "prompt" | "stop" | "fail" | "notify" | "session" => known.background = None,
            _ => {}
        }
    }

    /// Its shell is back.
    pub fn cli_ended(&self, cell: &str) {
        if let Some(known) = self.signals.write().get_mut(cell) {
            *known = CellSignals { ended: true, away: known.away, ..CellSignals::default() };
        }
    }

    pub fn set_draft(&self, cell: &str, draft: bool) {
        self.signals.write().entry(cell.to_string()).or_default().draft = draft;
    }

    pub fn signals(&self, cell: &str) -> Option<CellSignals> {
        self.signals.read().get(cell).filter(|_| self.is_alive(cell)).cloned()
    }

    /// [`Cells::signals`] for the page that follows the cell from now on.
    pub fn take_over(&self, cell: &str) -> Option<CellSignals> {
        if !self.is_alive(cell) {
            return None;
        }
        let mut signals = self.signals.write();
        let known = signals.get_mut(cell)?;
        let missed = std::mem::take(&mut known.missed);
        known.away = false;
        known.repeats = known.ended || matches!(known.status.as_deref(), Some("working" | "waiting"));
        Some(CellSignals { missed, ..known.clone() })
    }

    /// Notes what a page reports of a cell (`follows`: the window that shows the cell, not one that is about to let it go);
    /// false when it only repeats what it was given with the terminal.
    fn note_report(&self, report: &CellReport, follows: bool) -> bool {
        if report.cli_ended {
            let mut signals = self.signals.write();
            let known = signals.entry(report.cell.clone()).or_default();
            let news = !(known.repeats && known.ended);
            *known = CellSignals { ended: true, away: known.away, ..CellSignals::default() };
            return news;
        }
        if report.status == PROMPT_SENT {
            return true;
        }
        let mut signals = self.signals.write();
        let known = signals.entry(report.cell.clone()).or_default();
        if follows {
            known.away = false;
            known.missed.clear();
        }
        if std::mem::take(&mut known.repeats)
            && known.status.as_deref() == Some(report.status.as_str())
            && (report.status != "waiting" || (&known.reason, &known.error) == (&report.reason, &report.error))
        {
            return false;
        }
        if report.status == "waiting" && report.reason.as_deref() != Some("attention") {
            known.prompted = false;
            // What was typed before the end of a turn counts no more, as in the window. A window that took the terminal over
            // repeats the last report: that is no end.
            known.draft &= known.status.as_deref() == Some("waiting");
        }
        if report.status == "waiting" {
            known.background = None; // also when nothing but silence ended it
        }
        known.status = Some(report.status.clone());
        (known.reason, known.hooked, known.error) = (report.reason.clone(), report.hooked, report.error.clone());
        true
    }

    /// The running cells are exactly `cells` (the check build's test bridge stands in for P3 with it).
    #[cfg(feature = "test-bridge")]
    pub fn replace_alive(&self, cells: impl IntoIterator<Item = String>) {
        *self.alive.write() = cells.into_iter().collect();
    }

    /// Every running cell (the pty host crashed: none run any more).
    #[allow(dead_code, reason = "the pty host crash path (P3) clears it")]
    pub fn clear_alive(&self) {
        self.alive.write().clear();
    }

    /// The running cells now, sorted (the taskbar count, `cell:alive`, the test bridge).
    #[cfg_attr(not(feature = "test-bridge"), allow(dead_code, reason = "cell:alive (P3) answers it; the test bridge reads it"))]
    pub fn alive(&self) -> Vec<String> {
        let mut list: Vec<String> = self.alive.read().iter().cloned().collect();
        list.sort();
        list
    }

    pub fn alive_set(&self) -> HashSet<String> {
        self.alive.read().clone()
    }

    // ── what happens ─────────────────────────────────────────────────────────

    /// The controller's change hook: the per-cell bookkeeping when the projects changed, then the domains' hooks.
    pub fn state_changed(&self, previous: &Value, next: &Value) {
        let (revoke, forget_always, forget_unless_alive, settled, changed) = {
            let r = self.registry.read();
            (r.revoke.clone(), r.forget_always.clone(), r.forget_unless_alive.clone(), r.settled.clone(), r.changed.clone())
        };
        if previous.get("projects") != next.get("projects") {
            // One pass over each state (a lookup per cell was quadratic in the number of cells).
            let roles = cell_ids_of(next, true, unimux_mcp::automation::mcp_cell);
            for id in cell_ids_of(previous, true, unimux_mcp::automation::mcp_cell) {
                if !roles.contains(&id) {
                    for (_, hook) in &revoke {
                        hook(&id);
                    }
                }
            }
            let kept = cell_ids_of(next, false, |_| true);
            for id in cell_ids_of(previous, false, |_| true) {
                if !kept.contains(&id) {
                    self.forget_cell(&id, &forget_always, &forget_unless_alive);
                }
            }
            // 1.1.4: open tasks of agents the user closed or archived are cancelled ("agent closed"), after this change settled.
            if !settled.is_empty() {
                (self.defer)(Box::new(move || {
                    for (_, hook) in &settled {
                        hook();
                    }
                }));
            }
        }
        for (_, hook) in &changed {
            hook(previous, next);
        }
    }

    /// `forgetCell(id)`: a cell left the state for good.
    fn forget_cell(&self, id: &str, always: &[(&'static str, CellFn)], unless_alive: &[(&'static str, CellFn)]) {
        for (_, hook) in always {
            hook(id);
        }
        self.signals.write().remove(id);
        // A process that still runs keeps its hook settings and MCP config (Claude may read them again).
        if self.is_alive(id) {
            return;
        }
        for (_, hook) in unless_alive {
            hook(id);
        }
    }

    /// The observers of a `cell:runtime` report; called for cells that exist and run only (`findCell && alive.has`).
    pub fn runtime_report(&self, report: &CellReport, follows: bool) {
        if !self.note_report(report, follows) {
            return;
        }
        let hooks = self.registry.read().runtime.clone();
        for (_, hook) in &hooks {
            hook(report);
        }
    }

    /// What is registered, by kind (test bridge `cells`, so a real-app check sees which domains are wired).
    #[cfg_attr(not(feature = "test-bridge"), allow(dead_code, reason = "read by the test bridge"))]
    pub fn report(&self) -> Value {
        let r = self.registry.read();
        let names = |list: &[&'static str]| Value::Array(list.iter().map(|n| Value::String((*n).to_string())).collect());
        serde_json::json!({
            "alive": self.alive(),
            "gates": self.gates.report(),
            "hooks": {
                "revoke": names(&r.revoke.iter().map(|(n, _)| *n).collect::<Vec<_>>()),
                "forget": names(&r.forget_always.iter().map(|(n, _)| *n).collect::<Vec<_>>()),
                "forgetUnlessAlive": names(&r.forget_unless_alive.iter().map(|(n, _)| *n).collect::<Vec<_>>()),
                "projectsSettled": names(&r.settled.iter().map(|(n, _)| *n).collect::<Vec<_>>()),
                "stateChanged": names(&r.changed.iter().map(|(n, _)| *n).collect::<Vec<_>>()),
                "runtime": names(&r.runtime.iter().map(|(n, _)| *n).collect::<Vec<_>>()),
            },
        })
    }
}

fn list(v: Option<&Value>) -> &[Value] {
    v.and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[])
}

/// `cellIdsOf(state, tabsOnly, keep)`: ids of the cells of every project's grids (and, unless `tabs_only`, its archive), in
/// the order a JavaScript Set keeps them (first sight), without repeats.
pub fn cell_ids_of(state: &Value, tabs_only: bool, keep: impl Fn(&Value) -> bool) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut ids = Vec::new();
    for project in list(state.get("projects")) {
        let archive = if tabs_only { &[][..] } else { list(project.get("archive")) };
        for tab in list(project.get("tabs")).iter().chain(archive) {
            for cell in list(tab.get("cells")) {
                if !keep(cell) {
                    continue;
                }
                if let Some(id) = cell.get("id").and_then(Value::as_str)
                    && seen.insert(id.to_string())
                {
                    ids.push(id.to_string());
                }
            }
        }
    }
    ids
}

/// The `cell:runtime` arguments `(cellId, status, reason?, hooked?, cliEnded?, exitCode?, error?, ask?)` as the 1.1.4 handler reads them:
/// `hooked` / `cliEnded` only when `true`, the exit code only when it is an integer. None when the cell id or the status is
/// not a string.
pub fn parse_runtime(args: &[Value]) -> Option<CellReport> {
    let arg = |i: usize| args.get(i).unwrap_or(&Value::Null);
    let cell = arg(0).as_str()?.to_string();
    let status = arg(1).as_str()?.to_string();
    let exit_code = arg(5).as_f64().filter(|f| f.fract() == 0.0 && f.is_finite()).map(|f| f as i64);
    Some(CellReport {
        cell,
        status,
        reason: arg(2).as_str().map(str::to_string),
        hooked: arg(3) == &Value::Bool(true),
        cli_ended: arg(4) == &Value::Bool(true),
        exit_code,
        error: arg(6).as_str().map(str::to_string),
        ask: serde_json::from_value(arg(7).clone()).ok(),
    })
}

#[cfg(test)]
mod tests;

/// An app context on a scratch data dir with every domain registered (tests of the wiring); stop its saver at the end.
#[cfg(test)]
pub(crate) fn test_ctx(state: Value) -> (tempfile::TempDir, Arc<crate::context::AppContext>, unimux_ipc::Router) {
    test_ctx_with(unimux_core::dev_overrides::DevOverrides::default(), state)
}

/// `test_ctx` with the given development overrides (as a check build reads them).
#[cfg(test)]
pub(crate) fn test_ctx_with(
    overrides: unimux_core::dev_overrides::DevOverrides,
    state: Value,
) -> (tempfile::TempDir, Arc<crate::context::AppContext>, unimux_ipc::Router) {
    use unimux_core::crash_log::RollingLog;
    use unimux_core::startup_timing::{StartupLog, StartupTimer};
    let dir = tempfile::tempdir().unwrap();
    let ctx = crate::context::AppContext::new(
        dir.path().to_path_buf(),
        overrides,
        Arc::new(RollingLog::crash_log(dir.path())),
        Arc::new(StartupTimer::new(std::time::Instant::now())),
        Arc::new(StartupLog::new(dir.path().join("startup.log"), "header")),
        state,
    );
    let mut builder = unimux_ipc::RouterBuilder::new(unimux_ipc::Contract::embedded());
    crate::commands::register_all(&mut builder, &ctx);
    assert!(builder.errors().is_empty(), "{:?}", builder.errors());
    let router = builder.build(ctx.guard.clone());
    (dir, ctx, router)
}
