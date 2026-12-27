//! The team operations of automation.ts: create_grid / add_agents (`createGrid`), close_grid (`closeGrid`) and update_agent
//! (`updateAgent`), with the cell and layout checks they share with save_preset.
//!
//! 1.2.8: with the app tools' scope (the MCP host's `app` marker) every agent cell may
//! create, rename and close grids in any project. A non-coordinator's team cells (a role or a prompt) count against
//! Settings > Agents "most agents at once" (all such cells together) and need the user's OK (the service answers
//! [`TEAM_NEEDS_CONFIRM`], the host asks and calls again with "confirmed"); they never have the coordinator role. Closing a
//! grid whose cells still run asks the same way. Cells may name an SSH host (`sshHostId`) and
//! a folder inside the project (`dir`).
//!
//! 1.3.0: a cell without a role that starts agents with something to do in its own project leads them from then on
//! ([`raise_to_lead`]): the user's yes to the agents is a yes to that too, and nothing else makes an agent a lead. Whoever
//! leads or would lead is asked about every agent, whatever the settings say ([`LEAD_NEEDS_CONFIRM`]), and so is a lead about
//! every agent it starts again.
//!
//! 1.3.0: everything here is about terminal cells, so its checks look agents up in the grids only ([`Members::Cells`]); the
//! service refuses a thread before it comes here ([`super::THREADS_NO_GRID`]).

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Weak};

use serde_json::{Map, Value, json};
use tokio_util::sync::CancellationToken;
use unimux_state::normalize::js::{self, truthy};

use super::model::{self, id, list, text};
use super::spawn_log::{self, SpawnOutcome, SpawnRecord};
use super::{
    AutomationService, Book, CLOSE_NEEDS_CONFIRM, COORDINATOR_ONLY, LEAD_KEEPS_ITSELF, LEAD_KEEPS_LAUNCH, LEAD_NEEDS_CONFIRM,
    LEADS_NOW, Members, NO_CONFIRMED_SESSION, OUTSIDE_DIR, RESTART_STARTS, RESTART_STOPS, Restart, STARTED_NEVER_LEADS, Stand,
    TEAM_NEEDS_CONFIRM, actor_in, coordinator_in, fail, grid_in, leads_in, project_in, put,
};
use crate::apptools::confirm_on;
use crate::automation::{AppScope, OpError};
use crate::catalog::Delegation;
use crate::tools::BoxFuture;

/// 1.2.8: a cell that is not a coordinator starts no coordinator (whose agent would start more teams).
pub(crate) const NO_COORDINATOR_CELLS: &str =
    "Only the user or a coordinator can start a coordinator agent: give these cells the role worker, or none.";
/// The same for `grids restore` of an archived grid with a coordinator cell.
pub const NO_COORDINATOR_RESTORE: &str =
    "This archived grid has a coordinator agent: only the user or a coordinator can restore it.";

/// 1.2.8: agent slots of Settings > Agents "most agents at once" held for a non-coordinator's team cells from the limit
/// check until the cells count as its own ([`Self::commit`]). Calls that run meanwhile count them: another `grids restore`
/// whose question is open, a create_grid while this one makes its worktrees. Dropped without a commit (denied, failed, a
/// question still to ask), they are free again.
#[derive(Debug)]
pub struct TeamSlots {
    service: Weak<AutomationService>,
    /// 0: nothing held (no team cells).
    id: u64,
    actor: String,
    /// The cells they are for, when known before they start (an archived grid's); create_grid's are made later.
    pub cells: Vec<String>,
}

impl TeamSlots {
    /// The cells started: from now on they count as the actor's while they run, in the same step that frees the slots.
    pub fn commit(self, cells: Vec<String>) {
        if let Some(service) = self.service.upgrade() {
            let mut book = service.book.lock();
            book.team_slots.remove(&self.id);
            if !cells.is_empty() {
                book.created_by.entry(self.actor.clone()).or_default().extend(cells);
            }
        }
    }
}

impl Drop for TeamSlots {
    fn drop(&mut self) {
        if self.id != 0
            && let Some(service) = self.service.upgrade()
        {
            service.book.lock().team_slots.remove(&self.id);
        }
    }
}

const CANCELLED: &str = "The request ended (the MCP client disconnected or timed out) before the grid was created; nothing was kept. Retry if it is still wanted.";

/// AutomationService.validateCells: every profile exists; a shell profile takes no startup task.
pub(super) fn validate_cells(state: &Value, cells: &[Value]) -> Result<(), OpError> {
    for cell in cells {
        let wanted = cell.get("profileId");
        let Some(profile) = list(state, "profiles").iter().find(|p| p.get("id").is_some() && p.get("id") == wanted) else {
            return fail(format!("Unknown profile: {}", js::to_string(wanted)));
        };
        if text(profile, "cli") == Some("shell") && truthy(cell.get("prompt")) {
            return fail("Startup tasks require an AI agent profile.");
        }
    }
    Ok(())
}

/// AutomationService.layout: rows (their sizes must add up to the count) or the default layout of the count.
pub(super) fn layout(count: usize, rows: Option<&Value>) -> Result<Value, OpError> {
    match rows.and_then(Value::as_array) {
        Some(rows) => {
            let sizes: Vec<i64> = rows.iter().map(|r| r.as_f64().unwrap_or(0.0) as i64).collect();
            if sizes.iter().sum::<i64>() != count as i64 {
                return fail("Row sizes must match the number of cells.");
            }
            Ok(model::layout_from_rows(&sizes))
        }
        None => Ok(model::layout_for_count(count)),
    }
}

fn num(v: &Value, key: &str) -> i64 {
    v.get(key).and_then(Value::as_f64).map_or(i64::MIN / 4, |f| f as i64)
}

/// The areas lie inside the layout, never overlap and cover it fully.
fn check_areas(layout: &Value) -> Result<(), OpError> {
    let (cols, rows) = (num(layout, "cols"), num(layout, "rows"));
    let mut covered: HashSet<(i64, i64)> = HashSet::new();
    for area in list(layout, "areas") {
        let (col, row, cs, rs) = (num(area, "col"), num(area, "row"), num(area, "colSpan"), num(area, "rowSpan"));
        if col + cs > cols || row + rs > rows {
            return fail("Grid area is outside its bounds.");
        }
        // Bounded by the checks above and the schema (60 x 4); a damaged preset cannot make this loop long.
        for r in row.max(0)..(row + rs).min(rows).max(0) {
            for c in col.max(0)..(col + cs).min(cols).max(0) {
                if !covered.insert((c, r)) {
                    return fail("Grid areas overlap.");
                }
            }
        }
    }
    if covered.len() as i64 != cols.saturating_mul(rows) {
        return fail("Grid areas must cover the full layout.");
    }
    Ok(())
}

fn project_cells(project: &Value) -> usize {
    list(project, "tabs").iter().map(|t| list(t, "cells").len()).sum()
}

// ── 1.2.8: the app tools' scope ──────────────────────────────────────────────

/// Where the parsed input of a grid operation carries the app tools' scope ("scope" or "confirmed"). Only
/// `AutomationService::execute_scoped` (the MCP host's own call) puts it there, after the operation's schema refused any
/// `app` key of the input: an agent can never pass it.
pub(super) const APP_MARK: &str = "app";

/// The call runs with the app tools' scope: an agent's call the MCP host made with it.
pub(super) fn app_scope(a: &Value, actor: Option<&str>) -> bool {
    actor.is_some() && a.get(APP_MARK).is_some_and(Value::is_string)
}

/// The user allowed what the service asked for (team cells, closing running cells).
fn confirmed(a: &Value) -> bool {
    a.get(APP_MARK).and_then(Value::as_str).is_some_and(|mark| mark != AppScope::Scope.mark())
}

/// The user allowed the caller to lead the agents of this call.
fn may_lead(a: &Value) -> bool {
    a.get(APP_MARK).and_then(Value::as_str) == Some(AppScope::ConfirmedLead.mark())
}

/// Makes the cell without a role `actor` the lead of the agents this edit starts. Only [`AutomationService::create_grid`] calls
/// it, with the user's yes to those agents ([`may_lead`]). A cell that is no longer [`Stand::Free`] is refused.
fn raise_to_lead(state: &mut Value, project: &str, actor: &str, now: i64) -> Result<(), String> {
    if model::stand_in(state, actor) != Some(Stand::Free) {
        return Err(LEAD_CHANGED.into());
    }
    model::update_cell(state, actor, &[("role", Some(json!("coordinator"))), (model::TEAM, Some(json!(actor)))]);
    model::log(state, project, "role", "coordinator", Some(actor), now);
    Ok(())
}

/// The caller became a lead, a worker or a coordinator while the user was asked, or while worktrees were made.
const LEAD_CHANGED: &str =
    "Your place in the team changed while the agents were being prepared, so nothing was started. Call it again.";

/// Who may create, rename and close grids: the user, a coordinator, and with the app scope every agent cell. Ok(true) for
/// the user and a coordinator (no confirmation, the coordinator's own delegation limit). A lead asks like every other cell.
pub(super) fn grid_caller_in(state: &Value, actor: Option<&str>, scope: bool) -> Result<bool, OpError> {
    let Some(act) = actor else { return Ok(true) };
    let lead = model::stand_of(&actor_in(state, Members::Cells, act)?.cell) == Stand::Coordinator;
    if !lead && !scope {
        return fail(COORDINATOR_ONLY);
    }
    Ok(lead)
}

/// The project of a grid call: with the app scope any project (the caller's own by default), else project_in's rule.
pub(super) fn scope_project_in(state: &Value, project: Option<&str>, actor: Option<&str>, scope: bool) -> Result<Value, OpError> {
    let Some(act) = actor.filter(|_| scope) else { return project_in(state, Members::Cells, project, actor) };
    let own = actor_in(state, Members::Cells, act)?.project;
    let wanted = project.filter(|p| !p.is_empty()).unwrap_or_else(|| id(&own));
    match list(state, "projects").iter().find(|p| id(p) == wanted) {
        Some(p) => Ok(p.clone()),
        None => fail("Project not found."),
    }
}

/// A grid and its project: with the app scope in any project, else grid_in's rule. A `project` the caller named must hold it.
pub(super) fn scope_grid_in(
    state: &Value,
    grid: &str,
    actor: Option<&str>,
    scope: bool,
    project: Option<&str>,
) -> Result<(Value, Value), OpError> {
    let found = match actor.filter(|_| scope) {
        Some(act) => {
            actor_in(state, Members::Cells, act)?;
            let Some(p) = list(state, "projects").iter().find(|p| list(p, "tabs").iter().any(|t| text(t, "id") == Some(grid)))
            else {
                return fail("Grid not found.");
            };
            let tab = list(p, "tabs").iter().find(|t| text(t, "id") == Some(grid)).cloned().unwrap_or(Value::Null);
            (p.clone(), tab)
        }
        None => grid_in(state, Members::Cells, grid, actor)?,
    };
    if project.is_some_and(|p| p != id(&found.0)) {
        return fail("Grid not found in this project.");
    }
    Ok(found)
}

const ONLY_TEAM_RESTARTS: &str =
    "Only team agents (with a role) can be started again through MCP; ask the user to restart the cell.";

fn is_team(cell: &Value) -> bool {
    truthy(cell.get("role")) || truthy(cell.get("prompt"))
}

/// The coordinator of the user, whom nobody is asked about.
fn is_lead(state: &Value, actor: &str) -> bool {
    model::stand_in(state, actor) == Some(Stand::Coordinator)
}

/// 1.2.8 `grids restore` of the app tools: an archived grid with a coordinator cell is the user's or a coordinator's to
/// restore ([`NO_COORDINATOR_RESTORE`]); None when `actor` may restore it.
pub fn restore_refusal(state: &Value, actor: &str, archived_id: &str) -> Option<&'static str> {
    if is_lead(state, actor) {
        return None;
    }
    let coordinator = list(state, "projects")
        .iter()
        .flat_map(|p| list(p, "archive"))
        .find(|t| text(t, "id") == Some(archived_id))
        .is_some_and(|t| list(t, "cells").iter().any(|c| text(c, "role") == Some("coordinator")));
    coordinator.then_some(NO_COORDINATOR_RESTORE)
}

/// 1.2.8 `grids restore` of the app tools: the cells of the archived grid `archived_id` that start as agents again (a role,
/// or a startup prompt or queued prompts not sent yet) when `actor` restores it. They are team cells like create_grid's:
/// a non-coordinator needs the user's OK and the agent limit for them. None for a coordinator.
pub fn archived_team(state: &Value, actor: &str, archived_id: &str) -> Vec<String> {
    if is_lead(state, actor) {
        return Vec::new();
    }
    let told = |c: &Value| !prompts_of(c).is_empty();
    list(state, "projects")
        .iter()
        .flat_map(|p| list(p, "archive"))
        .find(|t| text(t, "id") == Some(archived_id))
        .map(|t| {
            list(t, "cells").iter().filter(|c| truthy(c.get("role")) || told(c)).map(|c| js::to_string(c.get("id"))).collect()
        })
        .unwrap_or_default()
}

/// The cells of the archived grid `archived_id` that nobody would know as started by an agent once it is restored: they are
/// told something and have neither a role nor whoever started them. A role stays with the coordinator that it works for.
pub fn told_without_role(state: &Value, archived_id: &str) -> Vec<String> {
    let grid = list(state, "projects").iter().flat_map(|p| list(p, "archive")).find(|t| text(t, "id") == Some(archived_id));
    let cells = grid.map_or(&[][..], |grid| list(grid, "cells")).iter();
    let nobodys = |c: &&Value| !truthy(c.get("role")) && model::team_of(c).is_none() && !prompts_of(c).is_empty();
    cells.filter(nobodys).map(|c| id(c).to_string()).collect()
}

/// What an agent that starts again goes on with, for the question about it: the prompts it did not get yet and its open tasks.
pub fn told_again(state: &Value, cell: &str) -> String {
    let Some((_, _, found)) = model::find(state, cell) else { return String::new() };
    let open = || model::tasks(state).iter().filter(|t| text(t, "cellId") == Some(cell) && !model::is_closed(t));
    // The startup prompt of a task is the task with the words of unimux about it. Anything else is shown as it is.
    let is_task = |prompt: &str| open().any(|t| prompt == model::task_prompt(t) || prompt == model::waiting_prompt(t));
    let own = prompts_of(&found).into_iter().filter(|prompt| !is_task(prompt)).map(str::to_string);
    let part = |t: &Value, key: &str| text(t, key).unwrap_or_default().to_string();
    let tasks = open().map(|t| format!("{}\n\n{}", part(t, "title"), part(t, "prompt")));
    own.chain(tasks).collect::<Vec<_>>().join("\n\n")
}

/// What the agent of a cell that is not running yet is told once it starts: the prompt of a cell to open or of a preset, the
/// startup prompt of an archived one and those in its queue.
fn prompts_of(cell: &Value) -> Vec<&str> {
    let queue = cell.get("promptQueue").map_or(&[][..], |queue| list(queue, "items"));
    let own = ["prompt", "startupPrompt"].into_iter().filter_map(|key| text(cell, key));
    own.chain(queue.iter().filter_map(|item| text(item, "text"))).filter(|prompt| !prompt.trim().is_empty()).collect()
}

/// The agents of `cells`, each with its profile as `profile` writes it ([`crate::AppActions::profile_text`]), and everything
/// they are told, for the question about starting them: whoever wrote the prompts was not asked about them.
pub fn told_to(cells: &[Value], profile: impl Fn(&str) -> String) -> String {
    let agents = cells.iter().filter(|cell| truthy(cell.get("role")) || !prompts_of(cell).is_empty());
    let told = agents.enumerate().map(|(n, cell)| {
        // On one line, so that no name can pass for another agent.
        let name = text(cell, "name").unwrap_or_default().split_whitespace().collect::<Vec<_>>().join(" ");
        let profile = profile(text(cell, "profileId").unwrap_or_default());
        // An agent that was given something to do is what everybody sees; one that leads others is worth a word.
        let role = text(cell, "role").filter(|role| *role == "coordinator");
        let head = match (name.is_empty(), role) {
            (true, None) => profile,
            (true, Some(role)) => format!("{profile} ({role})"),
            (false, None) => format!("{name} ({profile})"),
            (false, Some(role)) => format!("{name} ({profile}, {role})"),
        };
        let head = format!("{}. {head}", n + 1);
        std::iter::once(head.as_str()).chain(prompts_of(cell)).collect::<Vec<_>>().join("\n\n")
    });
    told.collect::<Vec<_>>().join("\n\n")
}

/// The profile SSH cells use: the first shell profile (as ensureShellProfile finds it).
fn shell_profile(state: &Value) -> Result<Value, OpError> {
    match list(state, "profiles").iter().find(|p| text(p, "cli") == Some("shell")).and_then(|p| p.get("id")) {
        Some(found) => Ok(found.clone()),
        None => fail("SSH cells need a shell profile; ask the user to add one in Settings."),
    }
}

fn host_exists(state: &Value, host: &str) -> bool {
    list(state, "sshHosts").iter().any(|h| id(h) == host)
}

/// A cell that names an SSH host: the host must exist; it runs in the shell profile and takes nothing an agent would.
fn ssh_cell(state: &Value, cell: &Value) -> Result<Value, OpError> {
    let host = text(cell, "sshHostId").unwrap_or_default();
    if !host_exists(state, host) {
        return fail(format!("SSH host not found: {host}. Host IDs come from ssh hosts."));
    }
    if ["role", "prompt", "model", "dir"].iter().any(|k| truthy(cell.get(*k)))
        || cell.get("worktree") == Some(&json!(true))
        || !list(cell, "after").is_empty()
    {
        return fail("An SSH cell (sshHostId) takes no role, prompt, model, worktree, after or dir.");
    }
    let mut c = cell.as_object().cloned().unwrap_or_default();
    c.insert("profileId".into(), shell_profile(state)?);
    Ok(Value::Object(c))
}

/// A cell of a preset opened by presetId: a saved host's cell connects to it (a deleted host gives a local shell, as in the UI).
fn preset_cell(state: &Value, cell: &Value) -> Value {
    let Some(host) = text(cell, "sshHostId") else { return cell.clone() };
    let mut c = cell.as_object().cloned().unwrap_or_default();
    match shell_profile(state).ok().filter(|_| host_exists(state, host)) {
        Some(shell) => {
            for k in ["role", "prompt", "model", "dir", "after"] {
                c.shift_remove(k);
            }
            c.insert("worktree".into(), json!(false));
            c.insert("profileId".into(), shell);
        }
        None => {
            c.shift_remove("sshHostId");
        }
    }
    Value::Object(c)
}

/// A path's root ("C:", "//" for a UNC share, "/") and its folders with `.` and `..` resolved; None for a relative path or
/// a `..` above the root.
fn split_absolute(path: &str) -> Option<(String, Vec<String>)> {
    let b = path.as_bytes();
    let (root, rest) =
        if b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b.len() == 2 || matches!(b[2], b'/' | b'\\')) {
            (path[..2].to_ascii_uppercase(), &path[2..])
        } else if path.starts_with("\\\\") || path.starts_with("//") {
            ("//".to_string(), &path[2..])
        } else if path.starts_with(['/', '\\']) {
            ("/".to_string(), &path[1..])
        } else {
            return None;
        };
    Some((root, resolve(Vec::new(), rest)?))
}

fn resolve(mut parts: Vec<String>, rel: &str) -> Option<Vec<String>> {
    for part in rel.split(['/', '\\']) {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            // A drive or stream marker never names a folder below the project.
            p if p.contains(':') || p.contains('\0') => return None,
            p => parts.push(p.to_string()),
        }
    }
    Some(parts)
}

/// An agent's cell folder (1.2.8): relative to the project root, or absolute inside it. Answers the folders below the root
/// (empty: the root itself); None outside the project. Windows paths (a drive, a share, backslashes) compare without case.
pub(super) fn dir_below(project_path: &str, dir: &str) -> Option<Vec<String>> {
    let (root, base) = split_absolute(project_path.trim())?;
    let dir = dir.trim();
    let (dir_root, parts) = match split_absolute(dir) {
        Some(found) => found,
        None => (root.clone(), resolve(base.clone(), dir)?),
    };
    let fold = root != "/" || project_path.contains('\\');
    let same = |x: &str, y: &str| if fold { x.eq_ignore_ascii_case(y) } else { x == y };
    if !same(&root, &dir_root) || parts.len() < base.len() || !base.iter().zip(&parts).all(|(x, y)| same(x, y)) {
        return None;
    }
    Some(parts[base.len()..].to_vec())
}

/// The cells an agent passes to create_grid (absolute folders) or save_preset (`relative`: folders relative to the project
/// root with "/", as a template stores them): SSH host cells get the shell profile, folders must lie inside the project (the
/// root itself: no folder). The user's own cells keep their folders as they are.
pub(super) fn agent_cells(
    state: &Value,
    project: &Value,
    cells: Vec<Value>,
    agent: bool,
    relative: bool,
) -> Result<Vec<Value>, OpError> {
    let path = js::to_string(project.get("path"));
    cells
        .into_iter()
        .map(|cell| {
            let mut cell = if truthy(cell.get("sshHostId")) { ssh_cell(state, &cell)? } else { cell };
            if let Some(dir) = text(&cell, "dir").filter(|_| agent).map(str::to_string) {
                let below = dir_below(&path, &dir).ok_or_else(|| OpError::message(OUTSIDE_DIR))?;
                let sep = if path.contains('\\') { "\\" } else { "/" };
                let value = if relative {
                    below.join("/")
                } else {
                    format!("{}{sep}{}", path.trim_end_matches(['/', '\\']), below.join(sep))
                };
                if let Some(m) = cell.as_object_mut() {
                    if below.is_empty() {
                        m.shift_remove("dir");
                    } else {
                        m.insert("dir".into(), json!(value));
                    }
                }
            }
            Ok(cell)
        })
        .collect()
}

/// save_preset of an agent: [`agent_cells`] with template folders.
pub(super) fn preset_cells(state: &Value, project: &Value, cells: Vec<Value>) -> Result<Vec<Value>, OpError> {
    agent_cells(state, project, cells, true, true)
}

/// Whose agents a call makes.
struct Team {
    /// The lead they work for; None when nobody leads them (or a coordinator of the user does).
    of: Option<String>,
    /// What the caller was when the user was asked.
    stand: Option<Stand>,
}

impl Team {
    /// The caller may still start them. Whoever was allowed to lead may have become a lead meanwhile, by another call.
    fn may_start(&self, now: Option<Stand>) -> bool {
        match self.of {
            Some(_) => matches!(now, Some(Stand::Free | Stand::Lead)),
            None => now == self.stand,
        }
    }
}

impl AutomationService {
    /// createGrid: `a` is the parsed create_grid input, or add_agents' with `name: ''` and its `gridId`.
    pub(super) async fn create_grid(
        self: Arc<Self>,
        a: Value,
        actor: Option<String>,
        signal: Option<CancellationToken>,
    ) -> Result<Value, OpError> {
        let actor = actor.as_deref();
        let state = self.state.get();
        let scope = app_scope(&a, actor);
        let lead = grid_caller_in(&state, actor, scope)?;
        let wanted_project = a.get("projectId").and_then(Value::as_str);
        let existing = match a.get("gridId").and_then(Value::as_str) {
            Some(grid) => Some(scope_grid_in(&state, grid, actor, scope, wanted_project)?),
            None => None,
        };
        let project = match &existing {
            Some((p, _)) => p.clone(),
            None => scope_project_in(&state, wanted_project, actor, scope)?,
        };
        let pid = id(&project).to_string();
        let preset = a.get("presetId").and_then(|wanted| {
            list(&state, "presets").iter().find(|p| {
                p.get("id") == Some(wanted) && (!truthy(p.get("projectId")) || text(p, "projectId") == Some(pid.as_str()))
            })
        });
        if a.get("presetId").is_some() && preset.is_none() {
            return fail("Preset not found in this project.");
        }
        if a.get("presetId").is_some() && a.get("cells").is_some() {
            return fail("Specify either cells or presetId.");
        }
        let mut cells: Vec<Value> = match a.get("cells") {
            Some(c) => agent_cells(&state, &project, list_of(c), actor.is_some(), false)?,
            None => preset.map(|p| list(p, "cells").iter().map(|c| preset_cell(&state, c)).collect()).unwrap_or_default(),
        };
        if cells.is_empty() || cells.len() > 20 {
            return fail("Specify 1 to 20 cells or a presetId.");
        }
        validate_cells(&state, &cells)?;
        // A non-coordinator's cells (create_grid, add_agents, a preset it opens) never start a coordinator.
        if !lead && cells.iter().any(|c| text(c, "role") == Some("coordinator")) {
            return fail(NO_COORDINATOR_CELLS);
        }
        let team = cells.iter().filter(|c| is_team(c)).count();
        let stand = actor.and_then(|act| model::stand_in(&state, act));
        if team > 0 && stand == Some(Stand::Started) {
            return fail(STARTED_NEVER_LEADS);
        }
        let own_project = match actor {
            Some(act) => id(&actor_in(&state, Members::Cells, act)?.project) == pid,
            None => false,
        };
        // Its agents work for it: whoever has something to do has a role, so that it can report.
        let leads = team > 0 && own_project && matches!(stand, Some(Stand::Free | Stand::Lead));
        if leads {
            for cell in cells.iter_mut().filter(|cell| truthy(cell.get("prompt")) && !truthy(cell.get("role"))) {
                cell["role"] = json!("worker");
            }
        }
        let after_of =
            |i: usize| -> Vec<i64> { list(&cells[i], "after").iter().filter_map(Value::as_f64).map(|f| f as i64).collect() };
        let tracked = |i: usize| truthy(cells[i].get("prompt")) && truthy(cells[i].get("role"));
        for i in 0..cells.len() {
            for j in after_of(i) {
                if j >= i as i64 {
                    return fail(format!("Cell {i}: after must reference earlier cells (got {j})."));
                }
                if !tracked(i) || !tracked(j as usize) {
                    return fail(format!("Cell {i}: after needs a role and prompt on both cells ({i} and {j})."));
                }
            }
        }
        if a.get("rows").is_some() && a.get("layout").is_some() {
            return fail("Specify rows or layout, not both.");
        }
        let existing_len = existing.as_ref().map_or(0, |(_, t)| list(t, "cells").len());
        let count = existing_len + cells.len();
        if count > 20 {
            return fail("Grid cell limit reached (20).");
        }
        let layout = match (a.get("layout"), a.get("rows"), preset) {
            (Some(l), _, _) => l.clone(),
            (None, None, Some(p)) => p.get("layout").cloned().unwrap_or(Value::Null),
            (None, rows, _) => layout(count, rows)?,
        };
        if list(&layout, "areas").len() != count {
            return fail("Preset layout must match its cells.");
        }
        check_areas(&layout)?;
        if actor.is_some() && project_cells(&project) + cells.len() > 100 {
            return fail("Agent-created grids are limited to 100 project cells.");
        }
        if let Some(act) = actor.filter(|_| lead)
            && let Some(refusal) = model::delegation_refusal(&state, act, cells.len(), None)
        {
            return fail(refusal);
        }
        // Held until the cells are recorded (or this call ends): the worktrees and the user's question take time.
        let slots = match actor.filter(|_| !lead && team > 0) {
            Some(act) => Some(self.reserve_team(&state, act, team, Vec::new())?),
            None => None,
        };
        let new_tasks = cells.iter().filter(|c| truthy(c.get("prompt")) && truthy(c.get("role"))).count();
        if new_tasks > 0 {
            let mut room = (*state).clone();
            model::make_room(&mut room, self.now(), Some((&pid, new_tasks)), None);
            if model::project_count(model::tasks(&room), &pid) + new_tasks > model::PROJECT_ITEM_LIMIT {
                return fail(super::task_limit());
            }
            // The caller follows its tasks with get_tasks / wait_for, which see only its own project.
            if actor.is_some() && !own_project {
                return fail(
                    "Tracked tasks (cells with a role and a prompt) start only in your own project; leave out role or prompt in another project.",
                );
            }
        }
        // Last, so the user is only asked about a grid that can be made; first about the pause, which would stop it anyway.
        if actor.is_some() && team > 0 && model::paused(&state) {
            return fail(super::PAUSED);
        }
        if leads && !may_lead(&a) {
            return fail(LEAD_NEEDS_CONFIRM);
        }
        if !leads && may_lead(&a) {
            return fail(LEAD_CHANGED);
        }
        // The questions turned off speak for the workers of the user only. A cell without a role has no question of its CLI
        // before this one either (`catalog::quiet`).
        let asks = confirm_on(&state) || stand != Some(Stand::Worker);
        if !lead && team > 0 && asks && !confirmed(&a) {
            return fail(TEAM_NEEDS_CONFIRM);
        }
        let project_path = js::to_string(project.get("path"));
        let base_name = match a.get("name").and_then(Value::as_str).filter(|n| !n.is_empty()) {
            Some(n) => n.to_string(),
            None => existing.as_ref().map_or_else(|| "undefined".into(), |(_, t)| js::to_string(t.get("name"))),
        };
        let team = Team { of: actor.filter(|_| leads).map(str::to_string), stand };
        let mut created: Vec<Value> = Vec::new();
        let result = self
            .create_grid_inner(
                &a,
                actor,
                &signal,
                &project,
                &cells,
                &layout,
                existing.as_ref().map(|(_, t)| t),
                &base_name,
                new_tasks,
                slots,
                &team,
                &mut created,
            )
            .await;
        if result.is_err() {
            for worktree in created.iter().rev() {
                let _ = self.deps.remove_worktree(&project_path, worktree).await;
            }
        }
        result
    }

    #[allow(clippy::too_many_arguments)]
    async fn create_grid_inner(
        &self,
        a: &Value,
        actor: Option<&str>,
        signal: &Option<CancellationToken>,
        project: &Value,
        cells: &[Value],
        layout: &Value,
        existing: Option<&Value>,
        base_name: &str,
        new_tasks: usize,
        slots: Option<TeamSlots>,
        team: &Team,
        created: &mut Vec<Value>,
    ) -> Result<Value, OpError> {
        let aborted = || signal.as_ref().is_some_and(CancellationToken::is_cancelled);
        let pid = id(project).to_string();
        let project_path = js::to_string(project.get("path"));
        let existing_len = existing.map_or(0, |t| list(t, "cells").len());
        let own_cells = a.get("cells").is_some();
        let mut specs: Vec<Value> = Vec::with_capacity(cells.len());
        for (i, cell) in cells.iter().enumerate() {
            let worktree = if truthy(cell.get("worktree")) {
                let name = format!("{base_name}-{}-{}", &model::uid()[..8], i + 1);
                let wt = self.deps.create_worktree(&project_path, &name).await.map_err(OpError::Message)?;
                created.push(wt.clone());
                Some(wt)
            } else {
                None
            };
            if aborted() {
                return fail(CANCELLED);
            }
            // A template's folder (resolved and absolute; only the user's own cells) and muted flag (1.1.1). A presetId keeps
            // the template's relative form, so its folders are not used here.
            let dir = if own_cells { unimux_state::normalize::grid::normalize_cell_dir(cell.get("dir")) } else { None };
            let mut spec = Map::new();
            spec.insert("profileId".into(), cell.get("profileId").cloned().unwrap_or(Value::Null));
            put(&mut spec, "role", cell.get("role").cloned());
            // Who starts an agent with something to do is kept with it: it never leads a team of its own.
            let started_by = team.of.as_deref().or(actor.filter(|_| !truthy(cell.get("role"))));
            put(&mut spec, model::TEAM, started_by.filter(|_| is_team(cell)).map(|by| json!(by)));
            put(&mut spec, "name", cell.get("name").cloned());
            let color = cell
                .get("color")
                .filter(|c| !c.is_null())
                .cloned()
                .or_else(|| actor.map(|_| json!(model::CELL_COLORS[(existing_len + i) % model::CELL_COLORS.len()])));
            put(&mut spec, "color", color);
            put(&mut spec, "model", cell.get("model").cloned());
            put(&mut spec, "worktree", worktree);
            put(&mut spec, "dir", dir.map(Value::String));
            put(&mut spec, "ssh", cell.get("sshHostId").filter(|h| truthy(Some(h))).map(|h| json!({ "hostId": h })));
            if truthy(cell.get("muted")) {
                spec.insert("muted".into(), json!(true));
            }
            specs.push(Value::Object(spec));
        }
        if aborted() {
            return fail(CANCELLED);
        }
        let now = self.now();
        let mut grid_id = String::new();
        let mut cell_ids: Vec<String> = Vec::new();
        let mut task_by_cell = Map::new();
        let grid_name = a.get("name").and_then(Value::as_str).unwrap_or_default().to_string();
        let depth = actor.map_or(0, |act| self.spawn_depth(act));
        let mut agents: Vec<String> = Vec::new();
        let mut raised = false;
        // Asked before the edit, which holds the state.
        let missing: Vec<Option<String>> = cells.iter().map(|c| self.missing_cli(&js::to_string(c.get("profileId")))).collect();
        self.edit(false, |s| {
            // Recheck permissions and project after asynchronous git operations.
            let e = |e: OpError| e.describe();
            let scope = app_scope(a, actor);
            grid_caller_in(s, actor, scope).map_err(e)?;
            let stand = actor.and_then(|act| model::stand_in(s, act));
            if !team.may_start(stand) {
                return Err(LEAD_CHANGED.into());
            }
            let latest = scope_project_in(s, Some(&pid), actor, scope).map_err(e)?;
            validate_cells(s, cells).map_err(e)?;
            if model::paused(s) && actor.is_some() && cells.iter().any(is_team) {
                return Err(super::PAUSED_MEANWHILE.into());
            }
            if latest.get("path") != project.get("path") {
                return Err("Project folder changed while creating worktrees.".into());
            }
            if actor.is_some() && project_cells(&latest) + cells.len() > 100 {
                return Err("Project cell limit reached.".into());
            }
            if new_tasks > 0 {
                model::make_room(s, now, Some((&pid, new_tasks)), None);
                if model::project_count(model::tasks(s), &pid) + new_tasks > model::PROJECT_ITEM_LIMIT {
                    return Err(super::task_limit());
                }
            }
            raised = team.of.is_some() && stand == Some(Stand::Free);
            if let Some(act) = actor.filter(|_| raised) {
                raise_to_lead(s, &pid, act, now)?;
            }
            let grid: Value = if let Some(existing) = existing {
                let current = list(&latest, "tabs").iter().find(|t| t.get("id") == existing.get("id"));
                let unchanged = current.is_some_and(|c| {
                    let (now_cells, then_cells) = (list(c, "cells"), list(existing, "cells"));
                    now_cells.len() == then_cells.len()
                        && now_cells.iter().zip(then_cells).all(|(x, y)| x.get("id") == y.get("id"))
                });
                let Some(current) = current.filter(|_| unchanged) else {
                    return Err("Grid changed while preparing agents; retry with the latest grid.".into());
                };
                let mut grid = current.clone();
                grid["layout"] = layout.clone();
                let mut all = list(current, "cells").to_vec();
                for spec in &specs {
                    let mut c = spec.as_object().cloned().unwrap_or_default();
                    c.insert("id".into(), json!(model::uid()));
                    all.push(Value::Object(c));
                }
                grid["cells"] = Value::Array(all);
                for p in s.get_mut("projects").and_then(Value::as_array_mut).into_iter().flatten() {
                    if id(p) == pid {
                        for t in p.get_mut("tabs").and_then(Value::as_array_mut).into_iter().flatten() {
                            if t.get("id") == grid.get("id") {
                                *t = grid.clone();
                            }
                        }
                    }
                }
                grid
            } else {
                let color = a.get("color").and_then(Value::as_str).map(str::to_string).or_else(|| {
                    actor.map(|_| model::CELL_COLORS[list(&latest, "tabs").len() % model::CELL_COLORS.len()].to_string())
                });
                let tab = model::add_tab(s, &pid, Some(&grid_name), color.as_deref(), layout.clone(), &specs)
                    .ok_or_else(|| "Project not found.".to_string())?;
                list(s, "projects")
                    .iter()
                    .find(|p| id(p) == pid)
                    .and_then(|p| list(p, "tabs").iter().find(|t| id(t) == tab))
                    .cloned()
                    .unwrap_or(Value::Null)
            };
            grid_id = id(&grid).to_string();
            let label = if grid_name.is_empty() { js::to_string(grid.get("name")) } else { grid_name.clone() };
            let mut task_ids: HashMap<usize, String> = HashMap::new();
            let mut tasks: Vec<Value> = Vec::new();
            for (i, spec) in cells.iter().enumerate() {
                let cell = list(&grid, "cells").get(existing_len + i).cloned().unwrap_or(Value::Null);
                let cid = id(&cell).to_string();
                cell_ids.push(cid.clone());
                let Some(prompt) = spec.get("prompt").filter(|p| truthy(Some(p))) else { continue };
                if !truthy(cell.get("role")) {
                    model::update_cell(s, &cid, &[("startupPrompt", Some(prompt.clone()))]);
                    continue;
                }
                let mut depends: Vec<String> = Vec::new();
                for j in list(spec, "after").iter().filter_map(Value::as_f64).map(|f| f as usize) {
                    if let Some(t) = task_ids.get(&j)
                        && !depends.contains(t)
                    {
                        depends.push(t.clone());
                    }
                }
                let task_id = model::uid();
                let mut task = Map::new();
                task.insert("id".into(), json!(task_id));
                task.insert("projectId".into(), json!(pid));
                task.insert("cellId".into(), json!(cid));
                put(&mut task, "fromCellId", actor.map(|x| json!(x)));
                let title =
                    spec.get("name").filter(|n| !n.is_null()).cloned().unwrap_or_else(|| json!(format!("{label} {}", i + 1)));
                task.insert("title".into(), title);
                task.insert("prompt".into(), prompt.clone());
                task.insert("status".into(), json!("queued"));
                task.insert("delivery".into(), json!(if depends.is_empty() { "startup" } else { "pending" }));
                task.insert("createdAt".into(), json!(now));
                task.insert("updatedAt".into(), json!(now));
                if !depends.is_empty() {
                    task.insert("dependsOn".into(), json!(depends));
                }
                let task = Value::Object(task);
                task_ids.insert(i, task_id.clone());
                task_by_cell.insert(cid.clone(), json!(task_id));
                // A task that waits for others (after) is not the startup prompt: the agent would start it at once, or poll
                // wait_for turn after turn. It starts with a short "wait to be told" prompt, and the task goes to it when its
                // prerequisites complete.
                let startup = if depends.is_empty() { model::task_prompt(&task) } else { model::waiting_prompt(&task) };
                model::update_cell(s, &cid, &[("startupPrompt", Some(json!(startup)))]);
                tasks.push(task);
            }
            model::items_mut(s, "tasks").extend(tasks);
            // Automation must preserve the user's active project/tab and keyboard focus.
            let active = latest.get("activeTabId").filter(|v| truthy(Some(v))).cloned().unwrap_or(Value::Null);
            model::set_active_tab(s, &pid, active);
            if let Some(act) = actor {
                let spawned = list(&grid, "cells").get(existing_len..).unwrap_or_default();
                let lacks = |p: &str| cells.iter().zip(&missing).any(|(c, m)| m.is_some() && text(c, "profileId") == Some(p));
                let spawned = spawn_log::spawned_cells(s, spawned, |profile| !lacks(profile));
                if !spawned.names.is_empty() {
                    let requester = model::find(s, act).map(|(_, _, c)| spawn_log::cell_label(s, &c));
                    let rec = SpawnRecord {
                        project_id: &pid,
                        requester: requester.as_deref().unwrap_or(act),
                        requester_cell: Some(act),
                        depth,
                        targets: &spawned.names,
                        provider: spawned.provider.as_deref(),
                        outcome: SpawnOutcome::Started,
                    };
                    spawn_log::log_spawn(s, &rec, now);
                }
                agents = spawned.ids;
            }
            let action = if existing.is_some() { "agents_added" } else { "grid_created" };
            model::log(s, &pid, action, &label, actor, now);
            Ok(())
        })?;
        if let Some(slots) = slots {
            let team: Vec<String> = cell_ids.iter().zip(cells).filter(|(_, c)| is_team(c)).map(|(cid, _)| cid.clone()).collect();
            slots.commit(team);
        }
        self.note_agent_started(agents);
        self.deps.start_cells(&cell_ids);
        // Cells whose CLI is not installed show an install prompt instead of starting; say so per cell.
        let mut unavailable = Vec::new();
        for (i, cid) in cell_ids.iter().enumerate() {
            let Some(cli) = &missing[i] else { continue };
            self.statuses.set(cid, "exited");
            let name = model::cli_name(cli);
            unavailable.push(json!({ "cellId": cid, "cli": cli, "error": format!(
                "{name} is not installed on this computer, so this cell did not start an agent. It shows an install prompt; ask the user to install {name} or switch the profile."
            ) }));
        }
        let mut out = Map::new();
        out.insert("gridId".into(), json!(grid_id));
        out.insert("cellIds".into(), json!(cell_ids));
        if !task_by_cell.is_empty() {
            out.insert("tasks".into(), Value::Object(task_by_cell));
        }
        if !unavailable.is_empty() {
            out.insert("unavailable".into(), Value::Array(unavailable));
        }
        if raised {
            out.insert("note".into(), json!(LEADS_NOW));
        }
        Ok(Value::Object(out))
    }

    /// closeGrid: stops the grid's agents and archives it (its worktrees stay with the archived cells).
    pub(super) async fn close_grid(self: Arc<Self>, a: Value, actor: Option<String>) -> Result<Value, OpError> {
        let actor = actor.as_deref();
        let state = self.state.get();
        let scope = app_scope(&a, actor);
        let lead = grid_caller_in(&state, actor, scope)?;
        let grid_id = js::to_string(a.get("gridId"));
        let wanted_project = a.get("projectId").and_then(Value::as_str);
        let (project, tab) = scope_grid_in(&state, &grid_id, actor, scope, wanted_project)?;
        let ids: Vec<String> = list(&tab, "cells").iter().map(|c| id(c).to_string()).collect();
        if actor.is_some_and(|act| ids.iter().any(|i| i == act)) {
            return fail(if lead { "A coordinator cannot close its own grid." } else { "An agent cannot close its own grid." });
        }
        let cancel_tasks = a["cancelTasks"] == json!(true);
        let unfinished = |s: &Value| {
            model::tasks(s).iter().any(|t| ids.iter().any(|i| Some(i.as_str()) == text(t, "cellId")) && !model::is_closed(t))
        };
        if !cancel_tasks && unfinished(&state) {
            return fail("Grid has unfinished tasks. Complete them or explicitly set cancelTasks:true.");
        }
        // 1.2.8: stopping what still runs (an agent, a shell, an SSH session) is the user's call when the host can ask (the
        // app tools' scope). A live terminal counts whatever its agent's status says: after the agent CLI ended ("exited")
        // the user may work in the shell it left (a dev server, a build).
        let running = list(&tab, "cells").iter().any(|c| self.deps.is_cell_running(id(c)).unwrap_or(true));
        if scope && running && !confirmed(&a) && confirm_on(&state) {
            return fail(CLOSE_NEEDS_CONFIRM);
        }
        let Some(stop) = self.deps.stop_cells(ids.clone()) else { return fail("Runtime grid shutdown is unavailable.") };
        stop.await;
        let state = self.state.get();
        let scope = app_scope(&a, actor);
        grid_caller_in(&state, actor, scope)?;
        let (_, latest) = scope_grid_in(&state, &grid_id, actor, scope, wanted_project)?;
        if list(&latest, "cells").iter().map(|c| id(c).to_string()).collect::<Vec<_>>() != ids {
            return fail("Grid changed during shutdown; retry after reviewing its agents.");
        }
        if !cancel_tasks && unfinished(&state) {
            return fail("Grid received new unfinished tasks during shutdown.");
        }
        let (pid, name) = (id(&project).to_string(), js::to_string(tab.get("name")));
        let now = self.now();
        self.edit(false, |s| {
            model::close_tab(s, &pid, &grid_id, now);
            if cancel_tasks {
                for t in model::items_mut(s, "tasks") {
                    if ids.iter().any(|i| Some(i.as_str()) == text(t, "cellId")) && !model::is_closed(t) && t.is_object() {
                        t["status"] = json!("cancelled");
                        t["updatedAt"] = json!(now);
                    }
                }
            }
            model::log(s, &pid, "grid_closed", &name, actor, now);
            Ok(())
        })?;
        for cell in &ids {
            self.statuses.set(cell, "exited");
            self.book.lock().pending_restart.remove(cell);
        }
        // SSH cells are closed too, but never named to MCP (spec 11).
        let ssh: HashSet<&str> = list(&tab, "cells").iter().filter(|c| truthy(c.get("ssh"))).map(id).collect();
        let stopped: Vec<&String> = ids.iter().filter(|i| !ssh.contains(i.as_str())).collect();
        Ok(json!({ "archivedGridId": id(&tab), "stoppedCellIds": stopped }))
    }

    /// The cell's terminal runs an agent that has not exited (an unknown runtime counts as running).
    fn runs(&self, cell: &str) -> bool {
        self.deps.is_cell_running(cell).unwrap_or(true) && self.statuses.get(cell).as_deref() != Some("exited")
    }

    /// 1.2.8 `grids restore`: the slots for the archived grid's team cells a non-coordinator would start ([`archived_team`],
    /// in [`TeamSlots::cells`]; none for a coordinator or a grid without them), held from now until the restore commits or
    /// ends, or the refusal of a grid with a coordinator ([`restore_refusal`]) or of Settings > Agents "most agents at once".
    pub fn restore_team(&self, actor: &str, archived_id: &str) -> Result<TeamSlots, OpError> {
        let state = self.state.get();
        if let Some(refusal) = restore_refusal(&state, actor, archived_id) {
            return fail(refusal);
        }
        let team = archived_team(&state, actor, archived_id);
        if team.is_empty() {
            return Ok(TeamSlots { service: self.me.clone(), id: 0, actor: actor.to_string(), cells: team });
        }
        self.reserve_team(&state, actor, team.len(), team)
    }

    /// 1.3.0: the depth of an agent the cell `actor` starts: 2 when an agent started that cell, else 1.
    pub fn spawn_depth(&self, actor: &str) -> u32 {
        if self.book.lock().agent_started.contains(actor) { 2 } else { 1 }
    }

    /// The CLI of the profile when it is not installed here: its cells show an install prompt instead of an agent.
    pub fn missing_cli(&self, profile_id: &str) -> Option<String> {
        self.deps.missing_cli(profile_id)
    }

    /// 1.3.0: an agent started these agent cells (create_grid, or a grid it restored).
    pub fn note_agent_started(&self, cells: Vec<String>) {
        self.set_held_back(&cells, false);
        for cell in cells {
            let running = self.runs(&cell);
            let mut book = self.book.lock();
            // The window may have started the cells of a restored grid already.
            if !(running && book.started_at.contains_key(&cell)) {
                book.unstarted.insert(cell.clone());
            }
            book.agent_started.insert(cell);
        }
    }

    /// 1.3.0: `actor` restored these cells of [`told_without_role`]: like the agents it starts with create_grid they keep who
    /// started them, so they never lead.
    pub fn note_restored(&self, actor: &str, cells: &[String]) {
        if cells.is_empty() {
            return;
        }
        let _ = self.edit(false, |s| {
            for cell in cells {
                model::update_cell(s, cell, &[(model::TEAM, Some(json!(actor)))]);
            }
            Ok(())
        });
    }

    /// 1.3.0: the cells an agent started in this run of the app whose agent still runs, in the order of the grids.
    pub fn agent_started_cells(&self) -> Vec<String> {
        let started = self.book.lock().agent_started.clone();
        self.open_cells(|c| started.contains(c) && self.runs(c))
    }

    /// 1.3.0: the cells an agent made in this run of the app whose terminal did not start yet, in the order of the grids.
    pub fn agent_unstarted_cells(&self) -> Vec<String> {
        let unstarted = self.book.lock().unstarted.clone();
        self.open_cells(|c| unstarted.contains(c) && !self.runs(c))
    }

    fn open_cells(&self, wanted: impl Fn(&str) -> bool) -> Vec<String> {
        let state = self.state.get();
        let grids = list(&state, "projects").iter().flat_map(|p| list(p, "tabs"));
        let cells = grids.flat_map(|t| list(t, "cells")).map(id);
        cells.filter(|c| wanted(c)).map(str::to_string).collect()
    }

    /// 1.3.0: "Stop all agents" for the cells of [`Self::agent_unstarted_cells`]: none of them starts by itself any more, and a
    /// start on its way ends. The cells keep that in the saved state, for the next start of unimux. How many.
    pub fn hold_back_unstarted_cells(&self) -> BoxFuture<'static, usize> {
        let cells = self.agent_unstarted_cells();
        // First: a start that begins now sees it.
        self.set_held_back(&cells, true);
        {
            let mut book = self.book.lock();
            for cell in &cells {
                book.unstarted.remove(cell);
            }
        }
        self.stop_these(cells)
    }

    /// The user stopped the cell before its terminal started, and did not start it since.
    pub fn is_held_back(&self, cell: &str) -> bool {
        model::is_held_back(&self.state.get(), cell)
    }

    /// Not under the lock of the book: the hooks of the state may need it.
    pub(super) fn set_held_back(&self, cells: &[String], on: bool) {
        let state = self.state.get();
        let changed: Vec<&String> = cells.iter().filter(|c| model::is_held_back(&state, c) != on).collect();
        if changed.is_empty() {
            return;
        }
        let _ = self.edit(false, |s| {
            for cell in changed {
                model::update_cell(s, cell, &[(model::HELD_BACK, on.then(|| json!(true)))]);
            }
            Ok(())
        });
    }

    /// 1.3.0: stops them; the cells stay in their grids. How many it stopped.
    pub fn stop_agent_started_cells(&self) -> BoxFuture<'static, usize> {
        let cells = self.agent_started_cells();
        {
            let mut book = self.book.lock();
            for cell in &cells {
                book.unstarted.remove(cell);
            }
        }
        self.stop_these(cells)
    }

    fn stop_these(&self, cells: Vec<String>) -> BoxFuture<'static, usize> {
        let count = cells.len();
        let stop = if cells.is_empty() { None } else { self.deps.stop_cells(cells) };
        Box::pin(async move {
            let Some(stop) = stop else { return 0 };
            stop.await;
            count
        })
    }

    /// The agents that count against Settings > Agents "most agents at once" of the cells that are no coordinator: the running
    /// ones that they started, also in an earlier run of the app, and those that hold an open task of theirs.
    fn busy_agents(&self, book: &Book, state: &Value, actor: &str) -> HashSet<String> {
        let mut starters: HashSet<String> = book.created_by.keys().cloned().collect();
        starters.insert(actor.to_string());
        let started = book.created_by.values().flatten().filter(|c| model::find(state, c).is_some()).cloned();
        let mut busy: HashSet<String> = started.collect();
        let grids = list(state, "projects").iter().flat_map(|p| list(p, "tabs"));
        for (cell, team) in grids.flat_map(|t| list(t, "cells")).filter_map(|c| Some((id(c), model::team_of(c)?))) {
            // A coordinator of the user has a limit of its own.
            if is_lead(state, team) {
                continue;
            }
            starters.insert(team.to_string());
            if cell != team {
                busy.insert(cell.to_string());
            }
        }
        busy.retain(|cell| self.runs(cell));
        for t in model::tasks(state) {
            let (cell, from) = (text(t, "cellId").unwrap_or_default(), text(t, "fromCellId").unwrap_or_default());
            if starters.contains(from) && cell != from && !model::is_closed(t) {
                busy.insert(cell.to_string());
            }
        }
        busy
    }

    /// 1.2.8: Settings > Agents "most agents at once" for `new` team cells of a non-coordinator, counted over every cell
    /// without the coordinator role together (one agent cannot multiply the limit by asking another to start more): the
    /// team cells they started that still run, the agents holding open tasks from them and the slots other calls hold, plus
    /// the new ones. Checked and held in one step, so two calls cannot both take the last slots.
    fn reserve_team(&self, state: &Value, actor: &str, new: usize, cells: Vec<String>) -> Result<TeamSlots, OpError> {
        let limit = Delegation::of_state(state).max_agents as usize;
        let mut book = self.book.lock();
        let busy = self.busy_agents(&book, state, actor);
        // An agent that starts again holds its place already when it has a task.
        let new = new.saturating_sub(cells.iter().filter(|cell| busy.contains(*cell)).count());
        let held: usize = book.team_slots.values().sum();
        if busy.len() + held + new > limit {
            let starting = if held > 0 { format!(" and {held} more are being started") } else { String::new() };
            let advice = match (busy.len() + held, limit.saturating_sub(busy.len() + held)) {
                // Nothing runs, so there is no grid to close.
                (0, room) => format!("Start at most {room}, or ask the user to raise the limit."),
                (_, room) => format!(
                    "{} started by agents still run{starting}, so there is room for {room}: start no more than that, close a grid whose agents are done (close_grid), or ask the user to raise the limit.",
                    busy.len()
                ),
            };
            return fail(format!(
                "Agent limit: at most {limit} agents at once (the user's setting {}). {advice}",
                limit_row(state)
            ));
        }
        book.next_team_slots += 1;
        let id = book.next_team_slots;
        book.team_slots.insert(id, new);
        Ok(TeamSlots { service: self.me.clone(), id, actor: actor.to_string(), cells })
    }

    /// updateAgent: name, color, launch settings (coordinators only) and a safe restart.
    pub(super) async fn update_agent(self: &Arc<Self>, a: Value, actor: Option<&str>) -> Result<Value, OpError> {
        let state = self.state.get();
        let cell = js::to_string(a.get("cellId"));
        if actor.is_some_and(|act| act != cell) {
            leads_in(&state, Members::Cells, actor, &cell, None)?;
        }
        let restart = a["restart"] == json!(true);
        let is_lead = actor.is_some_and(|act| model::stand_in(&state, act) == Some(Stand::Lead));
        if is_lead && (a.get("profileId").is_some() || a.get("model").is_some()) {
            return fail(LEAD_KEEPS_LAUNCH);
        }
        if is_lead && restart && actor == Some(cell.as_str()) {
            return fail(LEAD_KEEPS_ITSELF);
        }
        // Launch settings decide what an agent may run: a worker must not change its own profile or model, or restart itself.
        if actor.is_some() && (a.get("profileId").is_some() || a.get("model").is_some() || restart) {
            coordinator_in(&state, Members::Cells, actor)?;
        }
        let Some((project, _, found)) = model::find(&state, &cell) else { return fail(super::AGENT_NOT_FOUND) };
        if !model::is_agent_cell(&state, &found) {
            return fail(super::AGENT_NOT_FOUND);
        }
        project_in(&state, Members::Cells, Some(id(&project)), actor)?;
        if let Some(profile) = a.get("profileId") {
            let ok = list(&state, "profiles")
                .iter()
                .find(|p| p.get("id") == Some(profile))
                .is_some_and(|p| text(p, "cli") != Some("shell"));
            if !ok {
                return fail("Choose an AI agent profile.");
            }
        }
        let mut patch: Vec<(&str, Option<Value>)> = Vec::new();
        if let Some(v) = a.get("name") {
            patch.push(("name", Some(v.clone())));
        }
        if let Some(v) = a.get("color") {
            patch.push(("color", (!v.is_null()).then(|| v.clone())));
        }
        if let Some(v) = a.get("profileId") {
            patch.push(("profileId", Some(v.clone())));
            // As in the renderer (changeCellProfile): with another profile the cell is no catalog agent any more.
            if Some(v) != found.get("profileId") {
                patch.push(("agentRef", None));
            }
        }
        if let Some(v) = a.get("model") {
            patch.push(("model", (!v.is_null()).then(|| v.clone())));
        }
        let model_changed = a.get("model").is_some_and(|m| {
            let new = (!m.is_null()).then_some(m);
            !js::strict_eq(new, found.get("model"))
        });
        let launch_changed = a.get("profileId").is_some_and(|p| Some(p) != found.get("profileId")) || model_changed;
        // A terminal whose agent CLI ended (status exited) runs no agent: a restart starts it again instead.
        let running = self.runs(&cell);
        // 1.3.0: a lead starts none of its agents again without a question: the user may have ended it, and one that works loses
        // what it does. What cannot be done is said without one.
        if restart && model::paused(&state) {
            return fail(super::PAUSED);
        }
        let has_role = truthy(found.get("role"));
        let mut kept: Option<&str> = None;
        let mut _slot: Option<TeamSlots> = None;
        if let Some(act) = actor.filter(|_| is_lead && restart) {
            if running && model::confirmed_session(&state, &found).is_none() {
                kept = Some(NO_CONFIRMED_SESSION);
            } else if running || has_role {
                if !running {
                    // Held until it runs: the limit counts it like a new one.
                    _slot = Some(self.reserve_team(&state, act, 1, vec![cell.clone()])?);
                }
                if !confirmed(&a) {
                    return fail(if running { RESTART_STOPS } else { RESTART_STARTS });
                }
            }
        }
        let detail = a
            .get("name")
            .or_else(|| found.get("name").filter(|n| !n.is_null()))
            .map_or_else(|| cell.clone(), |n| js::to_string(Some(n)));
        let (pid, now) = (id(&project).to_string(), self.now());
        self.edit(false, |s| {
            model::update_cell(s, &cell, &patch);
            model::log(s, &pid, "agent_updated", &detail, actor, now);
            Ok(())
        })?;
        {
            let mut book = self.book.lock();
            if launch_changed && running {
                book.pending_restart.insert(cell.clone());
            }
            if !running {
                book.pending_restart.remove(&cell);
            }
        }
        let mut restarted = false;
        let mut reason: Option<String> = None;
        if let Some(why) = kept {
            reason = Some(why.into());
        } else if restart && running {
            match self.deps.restart_agent(&cell) {
                None => reason = Some("Safe runtime restart is unavailable.".into()),
                Some(f) => match f.await {
                    Ok(Restart { done, reason: r }) => {
                        restarted = done;
                        reason = r;
                    }
                    Err(e) => reason = Some(e),
                },
            }
        } else if restart {
            // 1.1.4: an exited team agent starts again (its new start carries its open tasks).
            if !has_role {
                reason = Some(ONLY_TEAM_RESTARTS.into());
            } else {
                match self.deps.start_agent(&cell) {
                    None => {
                        reason = Some("Starting an exited agent is unavailable here; ask the user to restart the cell.".into())
                    }
                    Some(f) => match f.await {
                        Ok(Restart { done, reason: r }) => {
                            restarted = done;
                            reason = if done { Some("The agent had exited; it was started again.".into()) } else { r };
                        }
                        Err(e) => reason = Some(e),
                    },
                }
            }
        }
        let pending = {
            let mut book = self.book.lock();
            if restarted {
                book.pending_restart.remove(&cell);
            }
            book.pending_restart.contains(&cell)
        };
        let mut out = Map::new();
        out.insert("cellId".into(), json!(cell));
        for (k, v) in patch {
            put(&mut out, k, v);
        }
        out.insert("restarted".into(), json!(restarted));
        out.insert("needsRestart".into(), json!(running && !restarted && (pending || restart)));
        put(&mut out, "restartReason", reason.map(Value::String));
        Ok(Value::Object(out))
    }
}

/// Where the user finds the limit, as the app shows it.
fn limit_row(state: &Value) -> String {
    let language = state.get("settings").and_then(|settings| text(settings, "language")).unwrap_or("en");
    let say = |key: &str| unimux_core::i18n::translate(language, key, &[]);
    format!("\"{} > {} > {}\"", say("Ustawienia"), say("Zaawansowane"), say("Najwięcej agentów naraz"))
}

fn list_of(v: &Value) -> Vec<Value> {
    v.as_array().cloned().unwrap_or_default()
}
