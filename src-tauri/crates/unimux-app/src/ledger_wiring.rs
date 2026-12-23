//! 1.3.0 (plan 07, US-1.7): the usage ledger in the app. [`ensure_ledger`] starts `unimux_usage::LedgerService` once (only
//! when the `usageLedger` switch is on) with [`AppLedgerDeps`]: the CLI homes of every account, the accounts hub's cards as
//! [`AccountBilling`], `settings.usagePlans`, the projects of the state and the local day. The startup starts it after the
//! first paint ([`start_after_first_paint`]: `renderer-boot` plus 3 s); a call of the
//! Usage page before that starts it at once, while `ledger:costs` (asked by every shown cell) waits for it.
//!
//! [`LateSink`] is what the conversation index and the context tracker feed: it forwards to `AppContext.ledger` once it is
//! set (until then the ledger's own transcript scan covers the lines) and remembers each cell's team role for the by-role
//! breakdown.

use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::{Arc, Weak};
use std::time::Duration;

use parking_lot::Mutex;
use serde_json::Value;
use unimux_accounts::usage::types::{ProviderUsage, Status};
use unimux_agents::sessions::normalize_project_path;
use unimux_agents::sessions::state::project_worktrees;
use unimux_core::features::FeatureId;
use unimux_core::usage::{TurnActivity, UsageObservation, UsageSink};
use unimux_ipc::Scope;
use unimux_usage::plans::{AccountBilling, Billing, PlanOverride, ledger_account_key};
use unimux_usage::scan::BackfillRoots;
use unimux_usage::{LedgerChange, LedgerDeps, LedgerService};

use crate::context::AppContext;

/// After `renderer-boot` the ledger waits this long before it starts (the first paint and the first state come first).
const AFTER_FIRST_PAINT: Duration = if cfg!(test) { Duration::from_millis(50) } else { Duration::from_secs(3) };
/// How often the startup looks for the `renderer-boot` mark.
const BOOT_POLL: Duration = Duration::from_millis(250);
/// A renderer that never reports `renderer-boot` (a crashed page) does not keep the ledger off for the whole run.
const BOOT_WAIT_MAX: Duration = Duration::from_secs(120);

/// The running ledger, started on the first call when the `usageLedger` switch is on; `None` while it is off (nothing is
/// started, nothing is read).
pub fn ensure_ledger(ctx: &Arc<AppContext>) -> Option<Arc<LedgerService>> {
    if !ctx.features.on(FeatureId::UsageLedger) {
        return None;
    }
    let mut started = false;
    let ledger = ctx
        .ledger
        .get_or_init(|| {
            started = true;
            LedgerService::start(&ctx.data_dir, Arc::new(AppLedgerDeps { ctx: Arc::downgrade(ctx) }))
        })
        .clone();
    ctx.ledger_started.open();
    if started {
        // The quit lets the files in flight be written (the next start goes on from the checkpoints). After the chat, whose
        // last turns still hand their usage in while it stops.
        let l = ledger.clone();
        ctx.lifecycle.wind_down.register(
            crate::lifecycle::wind_down::phase::BEFORE_QUIT,
            "usage ledger: stop",
            Duration::from_secs(2),
            move || async move {
                let _ = tokio::task::spawn_blocking(move || l.stop()).await;
            },
        );
    }
    Some(ledger)
}

/// Startup: once the accounts are ready, wait for the renderer's first paint (`renderer-boot`) plus 3 s, then start the
/// ledger. Nothing is registered while the switch is off.
pub fn start_after_first_paint(ctx: &Arc<AppContext>) {
    if !ctx.features.on(FeatureId::UsageLedger) {
        return;
    }
    // The history of a project that was just added (or moved) is already in the ledger, without the project.
    let weak = Arc::downgrade(ctx);
    ctx.cells.on_state_changed("usage projects", move |previous, next| {
        let before = projects_of(previous);
        if projects_of(next).iter().any(|p| !before.contains(p))
            && let Some(ledger) = weak.upgrade().and_then(|ctx| ctx.ledger.get().cloned())
        {
            ledger.catch_up();
        }
    });
    let weak = Arc::downgrade(ctx);
    ctx.startup_steps.on_accounts_ready("ledger", move || {
        let weak = weak.clone();
        tauri::async_runtime::spawn(async move {
            if let Some(ctx) = after_first_paint(&weak).await {
                let c = ctx.clone();
                let _ = tokio::task::spawn_blocking(move || ensure_ledger(&c)).await;
                // Also after a failed start: whoever waits gets an empty answer.
                ctx.ledger_started.open();
            }
        });
    });
}

/// Waits for the renderer's first paint (`renderer-boot`) plus 3 s; `None` when the app is gone.
pub async fn after_first_paint(ctx: &Weak<AppContext>) -> Option<Arc<AppContext>> {
    let mut waited = Duration::ZERO;
    while !ctx.upgrade()?.timer.has("renderer-boot") && waited < BOOT_WAIT_MAX {
        tokio::time::sleep(BOOT_POLL).await;
        waited += BOOT_POLL;
    }
    tokio::time::sleep(AFTER_FIRST_PAINT).await;
    ctx.upgrade()
}

/// The `LateSink` of `ctx` when the switch is on (the conversation index and the context tracker get `None` otherwise and
/// do no usage work at all).
pub fn late_sink(ctx: &Arc<AppContext>) -> Option<Arc<dyn UsageSink>> {
    ctx.features.on(FeatureId::UsageLedger).then(|| Arc::new(LateSink::new(ctx)) as Arc<dyn UsageSink>)
}

/// Forwards usage to the ledger once it runs, with the team role of each cell it saw.
pub struct LateSink {
    ctx: Weak<AppContext>,
    /// The role last noted per cell, so a role is written once per change, not per batch.
    noted: Mutex<HashMap<String, Option<String>>>,
}

impl LateSink {
    pub fn new(ctx: &Arc<AppContext>) -> Self {
        Self { ctx: Arc::downgrade(ctx), noted: Mutex::new(HashMap::new()) }
    }
}

impl UsageSink for LateSink {
    fn observe(&self, batch: Vec<UsageObservation>) {
        if batch.is_empty() {
            return;
        }
        let Some(ctx) = self.ctx.upgrade() else { return };
        let Some(ledger) = ctx.ledger.get().cloned() else { return };
        let mut cells: Vec<&str> = batch.iter().filter_map(|o| o.cell_id.as_deref()).collect();
        cells.sort_unstable();
        cells.dedup();
        if !cells.is_empty() {
            let state = ctx.state.get();
            let mut noted = self.noted.lock();
            for cell in cells {
                let role = cell_role(&state, cell);
                if noted.get(cell) != Some(&role) {
                    ledger.note_cell(cell, role.as_deref());
                    noted.insert(cell.to_string(), role);
                }
            }
        }
        ledger.observe(batch);
    }

    fn activity(&self, activity: TurnActivity) {
        if let Some(ledger) = self.ctx.upgrade().and_then(|ctx| ctx.ledger.get().cloned()) {
            ledger.activity(activity);
        }
    }
}

/// The team role of a cell in the state (`coordinator`, `worker`), `None` without one.
fn cell_role(state: &Value, cell: &str) -> Option<String> {
    unimux_agents::hooks::route::find_cell(state, cell)?.get("role")?.as_str().filter(|r| !r.is_empty()).map(str::to_string)
}

/// How an account pays, from its card: a signed-in subscription (also with a token to renew or a read that failed) is a
/// subscription; a 403 whose profile says `past_due` / `unpaid` is unpaid; a lapsed one is lapsed; an API key is an API
/// key; a sign-out or another 403 is unknown.
pub fn billing_of(usage: &ProviderUsage) -> Billing {
    match usage.status {
        Status::Ok | Status::Dormant | Status::Expired | Status::Elsewhere | Status::Error => Billing::Subscription,
        Status::Lapsed => Billing::Lapsed,
        Status::Forbidden if matches!(usage.subscription.as_deref(), Some("past_due" | "unpaid")) => Billing::Unpaid,
        Status::ApiKey => Billing::ApiKey,
        Status::Forbidden | Status::SignedOut => Billing::Unknown,
    }
}

/// A folder whose work belongs to a project.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProjectFolder {
    pub project_id: String,
    pub path: String,
    /// A worktree of the project (a cell's), not the project folder itself.
    pub worktree: bool,
}

/// The project `cwd` belongs to: the one with the longest matching folder. Folders match when `cwd` is them or is inside:
/// a project folder, a known worktree, and a sibling named `<project folder>-wt-<name>` the way unimux names worktrees, so
/// removed ones count too (a project in that very folder comes first). Paths are compared as `normalize_project_path`
/// gives them: separators unified, Windows drive and UNC paths case-insensitive.
pub fn project_of(folders: &[ProjectFolder], cwd: &str) -> Option<String> {
    let cwd = normalize_project_path(cwd);
    let ends_at = |len: usize| cwd.len() == len || cwd.as_bytes().get(len) == Some(&b'/');
    folders
        .iter()
        .filter_map(|folder| {
            let path = normalize_project_path(&folder.path);
            let rest = cwd.strip_prefix(&path).filter(|_| !path.is_empty())?;
            if ends_at(path.len()) {
                return Some((path.len(), !folder.worktree, path.len(), &folder.project_id));
            }
            let name = rest.strip_prefix("-wt-").filter(|_| !folder.worktree)?;
            let name = name.split('/').next().filter(|n| !n.is_empty())?;
            // Of two projects the name could come from, the one with the longer folder made it.
            Some((path.len() + "-wt-".len() + name.len(), false, path.len(), &folder.project_id))
        })
        .max_by_key(|(len, own, project, _)| (*len, *own, *project))
        .map(|(.., id)| id.clone())
}

/// The folder of every project of the state and the worktrees of its cells.
fn project_folders(state: &Value) -> Vec<ProjectFolder> {
    projects_of(state)
        .into_iter()
        .flat_map(|(project_id, path)| {
            let mut folders: Vec<ProjectFolder> = project_worktrees(state, &path)
                .into_iter()
                .map(|w| ProjectFolder { project_id: project_id.clone(), path: w.path, worktree: true })
                .collect();
            folders.push(ProjectFolder { project_id, path, worktree: false });
            folders
        })
        .collect()
}

/// `(id, path)` of every project of the state.
fn projects_of(state: &Value) -> Vec<(String, String)> {
    state
        .get("projects")
        .and_then(Value::as_array)
        .map(|projects| {
            projects
                .iter()
                .filter_map(|p| Some((p.get("id")?.as_str()?.to_string(), p.get("path")?.as_str()?.to_string())))
                .collect()
        })
        .unwrap_or_default()
}

/// The local calendar day (`YYYY-MM-DD`) of a Unix time in ms.
pub fn local_day(ms: i64) -> String {
    let t = unimux_accounts::localtime::local_fields(ms as f64);
    format!("{:04}-{:02}-{:02}", t.year, t.month, t.day)
}

/// `process.env.X?.trim() || fallback`.
fn env_dir(var: &str, fallback: impl FnOnce() -> PathBuf) -> PathBuf {
    match std::env::var(var) {
        Ok(v) if !v.trim().is_empty() => PathBuf::from(v.trim()),
        _ => fallback(),
    }
}

/// Claude's config folder and Codex's home of the user (CLAUDE_CONFIG_DIR / CODEX_HOME or the home folders). Tests read
/// scratch folders under the data dir instead, never the user's.
pub fn cli_homes(ctx: &AppContext) -> (PathBuf, PathBuf) {
    if cfg!(test) {
        let home = ctx.data_dir.join("test-home");
        return (home.join(".claude"), home.join(".codex"));
    }
    let home = unimux_core::home::home_dir();
    (env_dir("CLAUDE_CONFIG_DIR", || home.join(".claude")), env_dir("CODEX_HOME", || home.join(".codex")))
}

/// The accounts hub once it was made. Tests never read it: its cards come from the user's real CLI logins.
fn hub() -> Option<Arc<crate::commands::accounts::usage::Hub>> {
    if cfg!(test) { None } else { crate::commands::accounts::usage::existing() }
}

/// The ledger key of the account the cells of `provider` run on: the live (main) account, whose CLI home is the user's.
pub fn main_account_key(provider: &str) -> Option<String> {
    let hub = hub()?;
    hub.refs()
        .into_iter()
        .find(|r| r.provider == provider && r.config_dir.is_none())
        .and_then(|r| r.key)
        .map(|key| ledger_account_key(&key))
}

/// The card's shown name: the email, else the provider's name.
fn card_label(usage: &ProviderUsage) -> String {
    match usage.email.as_deref().filter(|e| !e.is_empty()) {
        Some(email) => email.to_string(),
        None => match usage.provider.as_str() {
            "claude" => "Claude".to_string(),
            "codex" => "Codex".to_string(),
            other => other.to_string(),
        },
    }
}

/// What the ledger service reads from the app.
pub struct AppLedgerDeps {
    ctx: Weak<AppContext>,
}

impl LedgerDeps for AppLedgerDeps {
    fn roots(&self) -> BackfillRoots {
        let Some(ctx) = self.ctx.upgrade() else { return BackfillRoots::default() };
        let (claude_home, codex_home) = cli_homes(&ctx);
        let mut roots = BackfillRoots { claude: vec![claude_home], codex: vec![codex_home] };
        if let Some(hub) = hub() {
            for r in hub.refs() {
                let Some(dir) = r.config_dir else { continue };
                let list = match r.provider.as_str() {
                    "claude" => &mut roots.claude,
                    "codex" => &mut roots.codex,
                    _ => continue,
                };
                if !list.contains(&dir) {
                    list.push(dir);
                }
            }
        }
        roots
    }

    fn accounts(&self) -> Vec<AccountBilling> {
        let Some(hub) = hub() else { return Vec::new() };
        let refs = hub.refs();
        hub.usage
            .state()
            .providers
            .iter()
            .filter_map(|u| {
                let identity = refs.iter().find(|r| r.id == u.account_id)?.key.as_deref()?;
                Some(AccountBilling {
                    account_key: ledger_account_key(identity),
                    account_id: u.account_id.clone(),
                    provider: u.provider.as_str().to_string(),
                    label: card_label(u),
                    plan_hint: u.plan.clone(),
                    billing: billing_of(u),
                    // SH-3's extra usage (USD only) is read here once it lands; until then it is unknown.
                    extra_paid_usd: None,
                })
            })
            .collect()
    }

    fn plan_overrides(&self) -> BTreeMap<String, PlanOverride> {
        let Some(ctx) = self.ctx.upgrade() else { return BTreeMap::new() };
        let state = ctx.state.get();
        let Some(plans) = state.get("settings").and_then(|s| s.get("usagePlans")).and_then(Value::as_object) else {
            return BTreeMap::new();
        };
        plans.iter().filter_map(|(key, v)| Some((key.clone(), serde_json::from_value::<PlanOverride>(v.clone()).ok()?))).collect()
    }

    fn project_of(&self, cwd: &str) -> Option<String> {
        let ctx = self.ctx.upgrade()?;
        project_of(&project_folders(&ctx.state.get()), cwd)
    }

    fn projects(&self) -> Vec<(String, String)> {
        self.ctx.upgrade().map(|ctx| projects_of(&ctx.state.get())).unwrap_or_default()
    }

    fn project_label(&self, project_id: &str) -> Option<String> {
        let ctx = self.ctx.upgrade()?;
        let state = ctx.state.get();
        state
            .get("projects")?
            .as_array()?
            .iter()
            .find(|p| p.get("id").and_then(Value::as_str) == Some(project_id))?
            .get("name")?
            .as_str()
            .map(str::to_string)
    }

    fn day_of(&self, ms: i64) -> String {
        local_day(ms)
    }

    fn changed(&self, change: LedgerChange) {
        if let Some(ctx) = self.ctx.upgrade() {
            let payload = serde_json::to_value(&change).unwrap_or(Value::Null);
            ctx.events.emit(Scope::Broadcast, "ledger:changed", vec![payload]);
        }
    }

    fn now_ms(&self) -> i64 {
        unimux_core::time::now_ms()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use unimux_accounts::usage::types::{Provider, Source};

    #[test]
    fn billing_of_maps_account_states() {
        let mut u = ProviderUsage::new("claude:main", Provider::Claude, Status::Ok, 0.0, Source::Live);
        assert_eq!(billing_of(&u), Billing::Subscription);
        u.status = Status::Lapsed;
        assert_eq!(billing_of(&u), Billing::Lapsed);
        u.status = Status::Forbidden;
        u.subscription = Some("past_due".into());
        assert_eq!(billing_of(&u), Billing::Unpaid);
        u.status = Status::ApiKey;
        u.subscription = None;
        assert_eq!(billing_of(&u), Billing::ApiKey);
        u.status = Status::SignedOut;
        assert_eq!(billing_of(&u), Billing::Unknown);
    }

    fn folder(id: &str, path: &str) -> ProjectFolder {
        ProjectFolder { project_id: id.into(), path: path.into(), worktree: false }
    }

    #[test]
    fn work_in_a_worktree_belongs_to_its_project() {
        // The parent folder of the worktrees is a project too.
        let state = json!({ "projects": [
            { "id": "parent", "path": "D:\\x" },
            { "id": "app", "path": "D:\\x\\app", "tabs": [{ "cells": [{ "id": "c", "worktree": { "path": "E:\\old\\app-wt-1", "branch": "mc/1" } }] }] },
            { "id": "old", "path": "D:\\x\\app-wt-old" },
        ] });
        let folders = project_folders(&state);
        let of = |cwd: &str| project_of(&folders, cwd);
        assert_eq!(of("D:\\x\\app-wt-foo").as_deref(), Some("app"));
        assert_eq!(of("d:/x/app-wt-foo/src/lib").as_deref(), Some("app"));
        assert_eq!(of("E:\\old\\app-wt-1\\src").as_deref(), Some("app"), "a worktree of a cell, wherever it is");
        assert_eq!(of("D:\\x\\app-wt-old\\src").as_deref(), Some("old"), "a project of its own");
        assert_eq!(of("D:\\x\\app-wt-old-wt-2").as_deref(), Some("old"));
        assert_eq!(of("D:\\x\\app-wt-").as_deref(), Some("parent"));
        assert_eq!(of("D:\\x\\apple").as_deref(), Some("parent"));
        assert_eq!(of("E:\\old\\app-wt-12"), None);
    }

    #[test]
    fn project_of_takes_the_longest_matching_project_path() {
        let p = [folder("a", "D:\\Projekty"), folder("b", "D:\\Projekty\\demo")];
        assert_eq!(project_of(&p, "d:\\projekty\\demo\\src").as_deref(), Some("b"));
        assert_eq!(project_of(&p, "D:\\Projekty2").as_deref(), None);
        assert_eq!(project_of(&p, "D:/Projekty/").as_deref(), Some("a"));
        // Paths without a drive keep their case (macOS).
        let mac = [folder("m", "/Users/me/Code")];
        assert_eq!(project_of(&mac, "/Users/me/Code/app").as_deref(), Some("m"));
        assert_eq!(project_of(&mac, "/users/me/code/app").as_deref(), None);
    }

    #[test]
    fn local_days_are_calendar_days() {
        let day = local_day(unimux_core::time::now_ms());
        assert!(unimux_usage::days::is_day(&day), "{day}");
    }
}
