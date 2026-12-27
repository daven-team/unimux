//! The tool layer of src/main/mcpTools.ts on top of an [`Automation`]: callTool (role checks, argument schemas, the legacy
//! names), every tool's `run` (result shaping, clipping, agent names resolved to cell IDs, the close_grid confirmation,
//! wait_for progress and the task-mode long wait) and the [`ToolHost`] the server (M1) talks to.

use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use crate::apptools::{self, AppActions, AppTools, ConfirmText, Gate, THREAD_ACTOR_PREFIX, more};
use crate::automation::{ActorCard, AppScope, Automation, OpError, as_thread, find_cell, profile};
use crate::catalog::{self, CatalogVariant, Delegation, McpClientKind, Role, Who};
use crate::js::{self, Obj, truthy};
use crate::schemas;
use crate::tools::{BoxFuture, CallCtx, CallError, ToolHost};
use unimux_core::utf16;

/// Translates a text the user reads (an elicitation prompt) into the app language: (Polish key, params).
pub type Tr = Arc<dyn Fn(&str, &[(&str, String)]) -> String + Send + Sync>;

/// The MCP tools over an automation service.
pub struct McpTools<A: Automation> {
    automation: Arc<A>,
    tr: Option<Tr>,
    /// 1.2.8: the app tools (projects, ssh, databases, git, notes, files, grids), when the app provides them.
    app: Option<AppTools>,
}

impl<A: Automation> McpTools<A> {
    pub fn new(automation: Arc<A>) -> Arc<Self> {
        Arc::new(Self { automation, tr: None, app: None })
    }
    /// With the app's translation of the elicitation texts (mcp.ts `tr`; English without it).
    pub fn with_tr(automation: Arc<A>, tr: Tr) -> Arc<Self> {
        Arc::new(Self { automation, tr: Some(tr), app: None })
    }
    /// With the app tools over the app's actions (English elicitation texts).
    pub fn with_app(automation: Arc<A>, app: Arc<dyn AppActions>) -> Arc<Self> {
        Arc::new(Self { automation, tr: None, app: Some(AppTools::new(app)) })
    }
    /// With the translation and the app tools (the app's own server).
    pub fn with_tr_app(automation: Arc<A>, tr: Tr, app: Arc<dyn AppActions>) -> Arc<Self> {
        Arc::new(Self { automation, tr: Some(tr), app: Some(AppTools::new(app)) })
    }
    pub fn automation(&self) -> &Arc<A> {
        &self.automation
    }
    /// The catalog variant of a cell or thread; `None` while it has no app tools (the 1.2.8 list of its role then).
    fn variant(&self, cell: &str, client: McpClientKind) -> Option<CatalogVariant> {
        let app = self.app.as_ref()?;
        (!app.listed(&*self.automation, cell).is_empty()).then(|| CatalogVariant::of(cell, self.automation.role_of(cell), client))
    }
}

/// The agent and its project as the instructions name them.
fn who<'a>(card: &'a ActorCard, cell: &'a str) -> Who<'a> {
    Who { cell, name: card.name.as_ref(), project: card.project_name.as_ref() }
}

impl<A: Automation> ToolHost for McpTools<A> {
    fn instructions(&self, cell: &str) -> String {
        let role = self.automation.role_of(cell);
        // A thread outside the team reads about its app tools, or nothing while it has none.
        if role.is_none() && cell.starts_with(THREAD_ACTOR_PREFIX) {
            let listed = self.app.as_ref().is_some_and(|app| !app.listed(&*self.automation, cell).is_empty());
            return if listed { catalog::AGENT_SESSION_NOTE.to_string() } else { String::new() };
        }
        let state = self.automation.state();
        let card = self.automation.card(cell).unwrap_or_default();
        catalog::instructions(role, &who(&card, cell), &Delegation::of_cell(&state, cell))
    }
    fn tools(&self, cell: &str) -> Vec<Value> {
        let role = self.automation.role_of(cell);
        let mut out = catalog::tools_for_role(role).to_vec();
        let groups = self.app.as_ref().map_or(&[][..], |app| app.listed(&*self.automation, cell));
        if groups.is_empty() && role != Some(Role::Coordinator) {
            // A worker's or member's snippets are an app tool: without the app it keeps its 1.1.4 list.
            out.retain(|t| t["name"] != "snippets");
        }
        if !groups.is_empty() {
            // The team list itself stays as 1.1.4 pinned it.
            out = catalog::with_app_tools(out, groups.iter().cloned());
        }
        out
    }
    fn tools_for(&self, cell: &str, client: McpClientKind) -> Vec<Value> {
        let Some(variant) = self.variant(cell, client) else { return self.tools(cell) };
        let mut list = catalog::tools_for(variant, true).to_vec();
        if crate::service::model::is_lead_by_consent(&self.automation.state(), cell) {
            // As through `unimux_more`: its agents are what the user said yes to, and unimux asks about the rest.
            catalog::quiet(&mut list, &more::TEAM_TOOLS);
            catalog::quiet(&mut list, &["create_grid"]);
        }
        list
    }
    fn instructions_for(&self, cell: &str, client: McpClientKind) -> String {
        let Some(variant) = self.variant(cell, client) else { return self.instructions(cell) };
        let (state, card) = (self.automation.state(), self.automation.card(cell).unwrap_or_default());
        catalog::variant_instructions(variant, &who(&card, cell), &Delegation::of_cell(&state, cell), true)
    }
    fn supports_task(&self, name: &str) -> bool {
        catalog::supports_task(name)
    }
    fn call(self: Arc<Self>, name: String, args: Option<Value>, ctx: CallCtx) -> BoxFuture<'static, Result<Value, CallError>> {
        Box::pin(async move {
            let run = Run { a: &*self.automation, tr: self.tr.as_ref(), ctx: &ctx, app: self.app.as_ref() };
            match run.call_tool(&name, args.unwrap_or_else(|| json!({}))).await {
                Ok(Some(v)) => Ok(v),
                Ok(None) => Err(CallError::Unknown),
                Err(OpError::Aborted) => Err(CallError::Aborted),
                Err(e) => Err(CallError::Tool(e.describe())),
            }
        })
    }
}

type R<T> = Result<T, OpError>;

/// The grid operations belong to cells: a thread's project, its limits and its tasks' inbox are not theirs.
const NO_THREAD_GRIDS: &str = "An Agent mode chat cannot open, close or change grids: the user does it in unimux. \
grids list and show them; agents start starts an agent as a chat.";

fn fail<T>(text: impl Into<String>) -> R<T> {
    Err(OpError::Message(text.into()))
}

/// The open (not completed / cancelled) statuses.
fn is_open(status: Option<&Value>) -> bool {
    !(js::is_str(status, "completed") || js::is_str(status, "cancelled"))
}

/// `clip(text, max, hint)`: a string longer than `max` UTF-16 units is cut with a marker; anything else stays.
fn clip(text: Option<&Value>, max: usize, hint: &str) -> Option<Value> {
    match text {
        Some(Value::String(s)) => {
            let len = utf16::len(s);
            if len > max {
                Some(Value::String(format!("{}...[truncated {} chars; {hint}]", utf16::slice(s, 0, max), len - max)))
            } else {
                Some(Value::String(s.clone()))
            }
        }
        other => other.cloned(),
    }
}

/// resultView: a falsy result stays as it is; otherwise the summary is clipped and long file / test lists end in "+n more".
fn result_view(result: Option<&Value>, full: bool) -> Option<Value> {
    if !truthy(result) {
        return result.cloned();
    }
    let list = |key: &str, keep: usize| -> Option<Value> {
        let v = js::get(result, key);
        if full {
            return v.cloned();
        }
        match v {
            Some(Value::Array(items)) if items.len() > keep => {
                let mut out: Vec<Value> = items[..keep].to_vec();
                out.push(Value::String(format!("+{} more", items.len() - keep)));
                Some(Value::Array(out))
            }
            other => other.cloned(),
        }
    };
    let summary =
        if full { js::get(result, "summary").cloned() } else { clip(js::get(result, "summary"), 400, "verbose:true for all") };
    Some(
        Obj::new()
            .set("summary", summary)
            .set("files", list("files", 5))
            .set("tests", list("tests", 3))
            .set("branch", js::get(result, "branch").cloned())
            .set("commit", js::get(result, "commit").cloned())
            .compact()
            .value(),
    )
}

#[derive(Clone, Copy, Default)]
struct RowOpts {
    prompt: bool,
    full: bool,
    cell: bool,
    own: bool,
}

/// taskRow
fn task_row(t: &Value, o: RowOpts) -> Obj {
    let t = Some(t);
    let g = |k: &str| js::get(t, k).cloned();
    Obj::new()
        .set("id", g("id"))
        .set("cell", if o.cell { g("cellId") } else { None })
        .set("title", g("title"))
        .set("status", g("status"))
        .set("from", g("fromCellId"))
        .set(
            "prompt",
            if o.prompt { clip(js::get(t, "prompt"), if o.full { 32000 } else { 12000 }, "full:true for all") } else { None },
        )
        .set("dependsOn", g("dependsOn"))
        .set("blockedBy", g("blockedBy"))
        .set("blockedReason", g("blockedReason"))
        .set("result", result_view(js::get(t, "result"), o.full))
        .set("delivery", if !o.own && js::is_str(js::get(t, "delivery"), "pending") { Some(json!("pending")) } else { None })
        .set("deliveryError", if o.own { None } else { clip(js::get(t, "deliveryError"), 200, "") })
        .compact()
}

/// created: a new task or message as the model sees it (notified, startup or queued with a note).
fn created(item: &Value, blocked_by: Option<Value>) -> Value {
    if !truthy(Some(item)) {
        return item.clone();
    }
    let delivery = js::get(Some(item), "delivery");
    let shown = if js::is_str(delivery, "native") || js::is_str(delivery, "pasted") {
        "notified"
    } else if js::is_str(delivery, "startup") {
        "startup"
    } else {
        "queued"
    };
    Obj::new()
        .set("id", js::get(Some(item), "id").cloned())
        .set("status", js::get(Some(item), "status").cloned())
        .put("delivery", json!(shown))
        .set("note", if js::is_str(delivery, "pending") { Some(json!(catalog::QUEUED_NOTE)) } else { None })
        .set("blockedBy", blocked_by)
        .compact()
        .value()
}

fn tasks_of(state: &Value) -> &[Value] {
    state.get("automation").and_then(|a| a.get("tasks")).and_then(Value::as_array).map_or(&[], Vec::as_slice)
}
fn messages_of(state: &Value) -> &[Value] {
    state.get("automation").and_then(|a| a.get("messages")).and_then(Value::as_array).map_or(&[], Vec::as_slice)
}

/// Repeats cells that carry `count` (named ones get a " 1", " 2" suffix).
fn expand_cells(cells: &[Value]) -> R<Vec<Value>> {
    let mut out = Vec::new();
    for raw in cells {
        let Some(map) = raw.as_object().filter(|m| m.contains_key("count")) else {
            out.push(raw.clone());
            continue;
        };
        let count = &map["count"];
        let n = count.as_f64().filter(|f| f.fract() == 0.0 && *f >= 1.0 && *f <= 20.0);
        let Some(n) = n else { return fail("count must be an integer from 1 to 20.") };
        let n = n as usize;
        let mut cell = map.clone();
        cell.shift_remove("count");
        let name = cell.get("name").cloned();
        for i in 1..=n {
            if n > 1 && truthy(name.as_ref()) {
                let mut c = cell.clone();
                c.insert("name".into(), Value::String(format!("{} {i}", js::to_string_opt(name.as_ref()))));
                out.push(Value::Object(c));
            } else {
                out.push(Value::Object(cell.clone()));
            }
        }
        if out.len() > 20 {
            return fail("A grid has at most 20 cells.");
        }
    }
    Ok(out)
}

/// SSH host cells need no profile of the agent's: they run in the shell profile (the service checks the host).
fn with_ssh_profiles(state: &Value, cells: Vec<Value>) -> Vec<Value> {
    let shell = state
        .get("profiles")
        .and_then(Value::as_array)
        .and_then(|ps| ps.iter().find(|p| js::is_str(p.get("cli"), "shell")))
        .and_then(|p| p.get("id").cloned())
        .unwrap_or_else(|| json!("shell"));
    cells
        .into_iter()
        .map(|mut c| {
            if let Some(m) = c.as_object_mut()
                && truthy(m.get("sshHostId"))
                && !m.contains_key("profileId")
            {
                m.insert("profileId".into(), shell.clone());
            }
            c
        })
        .collect()
}

/// The cells of the preset that `presetId` names.
fn preset_cells(state: &Value, args: &Value) -> Option<Vec<Value>> {
    let wanted = args.get("presetId")?;
    let preset = state.get("presets")?.as_array()?.iter().find(|preset| js::strict_eq(preset.get("id"), Some(wanted)))?;
    preset.get("cells")?.as_array().cloned()
}

/// The cells that `create_grid` or `add_agents` makes.
fn new_cells(state: &Value, args: &Value) -> Vec<Value> {
    match args.get("cells") {
        Some(Value::Array(cells)) => cells.clone(),
        _ => preset_cells(state, args).unwrap_or_default(),
    }
}

/// The confirmation target of a non-coordinator's team: the grid's name and how many agents it starts.
fn team_target(state: &Value, args: &Value) -> String {
    let team = |cells: &[Value]| cells.iter().filter(|c| truthy(c.get("role")) || truthy(c.get("prompt"))).count();
    let cells = new_cells(state, args);
    let grid =
        args.get("gridId").and_then(|id| {
            state.get("projects")?.as_array()?.iter().find_map(|p| {
                p.get("tabs")?.as_array()?.iter().find(|t| js::strict_eq(t.get("id"), Some(id)))?.get("name").cloned()
            })
        });
    let name = args.get("name").cloned().or(grid).map(|n| js::to_string(&n)).unwrap_or_default();
    format!("{name} ({})", team(&cells))
}

/// The arguments of [`Run::create_grid`] for its question: what its text does not say, with names in place of the IDs.
fn shown_grid(state: &Value, args: &Value, cells: &[Value]) -> Value {
    let mut shown = args.as_object().cloned().unwrap_or_default();
    for key in ["name", "gridId", "presetId"] {
        shown.shift_remove(key);
    }
    let name = |cell: &Value, key: &str| {
        let id = cell.get(key).and_then(Value::as_str)?;
        let found = match key {
            "profileId" => profile(state, cell.get(key)).and_then(|found| found.get("name")?.as_str().map(str::to_string)),
            _ => apptools::name_of(state, key, id),
        };
        Some(json!(found.unwrap_or_else(|| id.to_string())))
    };
    // Whoever is told something has a role, and the text names them.
    let cells = cells.iter().map(|cell| {
        let ids = ["profileId", "sshHostId"].into_iter().fold(Obj::spread(Some(cell)), |cell_shown, key| match name(cell, key) {
            Some(name) => cell_shown.put(key, name),
            None => cell_shown,
        });
        ids.without(&["prompt", "role"]).value()
    });
    shown.insert("cells".into(), cells.collect());
    if let Some(project) = name(args, "projectId") {
        shown.insert("projectId".into(), project);
    }
    Value::Object(shown)
}

/// What a question about a text for an agent says beside the text ([`Run::ask_to_tell`]).
#[derive(Default)]
struct Beside {
    input: Value,
    /// The agent that has the task so far.
    taken_from: Option<String>,
}

/// The tasks that `task` (or the arguments of a new one) waits for, by their titles; Null without one.
fn waits_for(state: &Value, task: &Value) -> Value {
    let wanted = task.get("dependsOn").and_then(Value::as_array).map_or(&[][..], Vec::as_slice);
    let title = |wanted: &Value| {
        let found = tasks_of(state).iter().find(|t| js::strict_eq(t.get("id"), Some(wanted)));
        found.and_then(|t| t.get("title")).unwrap_or(wanted).clone()
    };
    if wanted.is_empty() { Value::Null } else { json!({ "dependsOn": wanted.iter().map(title).collect::<Vec<_>>() }) }
}

/// One call: the service, the translation, the server's call context and the app tools.
struct Run<'a, A: Automation> {
    a: &'a A,
    tr: Option<&'a Tr>,
    ctx: &'a CallCtx,
    app: Option<&'a AppTools>,
}

impl<A: Automation> Run<'_, A> {
    fn actor(&self) -> &str {
        &self.ctx.cell
    }

    async fn exec(&self, op: &str, args: Value, cancel: bool) -> R<Value> {
        let token = || cancel.then(|| self.ctx.cancel.clone());
        match self.a.execute(op, args.clone(), self.actor(), token()).await {
            Err(e) if self.may_go_on(op, &args, &e).await? => self.a.execute(op, args, self.actor(), token()).await,
            answer => answer,
        }
    }

    /// A grid operation with the app tools' scope (the host's own word, never in the arguments).
    async fn exec_app(&self, op: &str, args: Value, scope: AppScope) -> R<Value> {
        match self.a.execute_app(op, args.clone(), self.actor(), scope).await {
            Err(e) if self.may_go_on(op, &args, &e).await? => self.a.execute_app(op, args, self.actor(), scope).await,
            answer => answer,
        }
    }

    /// Whether only the pause held an operation, which did nothing yet, and the user ended it now: then it runs once more.
    async fn may_go_on(&self, op: &str, args: &Value, refusal: &OpError) -> R<bool> {
        if !crate::service::is_held(op, refusal) {
            return Ok(false);
        }
        self.resume(op, args).await.map(|()| true)
    }

    /// Asks the user to end the pause that holds `op`: `Ok` once nothing holds it any more.
    async fn resume(&self, op: &str, args: &Value) -> R<()> {
        match self.app {
            Some(app) if crate::service::model::paused(&self.a.state()) => app.resume(self.ctx, op, args).await,
            Some(_) => Ok(()),
            None => fail(crate::service::PAUSED),
        }
    }

    /// Before a question of `op` that a pause would make useless: asks the user to end it, unless `op` could not run anyway.
    async fn resume_before(&self, op: &str, args: &Value) -> R<()> {
        if !crate::service::model::paused(&self.a.state()) {
            return Ok(());
        }
        match self.a.look(op, args.clone(), self.actor()).await {
            Some(refusal) if crate::service::is_held(op, &refusal) => self.resume(op, args).await,
            Some(refusal) => Err(refusal),
            None => Ok(()),
        }
    }

    fn say(&self, key: &str, params: &[(&str, String)]) -> String {
        match self.tr {
            Some(tr) => tr(key, params),
            None => {
                let p: Vec<(&str, &str)> = params.iter().map(|(k, v)| (*k, v.as_str())).collect();
                unimux_core::i18n::translate("en", key, &p)
            }
        }
    }

    /// callTool: Ok(None) when the name is unknown.
    async fn call_tool(&self, name: &str, args: Value) -> R<Option<Value>> {
        // 1.2.8: the app tools' scope of the grid operations is the host's own (`execute_app`); an `app` key an agent sends
        // is dropped here, before every path below (the listed tools, the legacy names, the group tools), and the
        // operations' schemas refuse it as well.
        let mut args = args;
        if let Some(m) = args.as_object_mut() {
            m.shift_remove("app");
        }
        if let Some(app) = self.app {
            if apptools::is_group(name) {
                return app.call(self.a, name, args, self.ctx).await.map(Some);
            }
            // The groups this caller's list leaves out.
            if name == more::MORE_TOOL {
                if let Some((tool, args)) = more::team_call(&args) {
                    return self.team_tool(app, tool, args).await.map(Some);
                }
                let variant = CatalogVariant::of(self.actor(), self.a.role_of(self.actor()), self.ctx.client);
                return more::run_more(app, self.a, variant, args, self.ctx).await.map(Some);
            }
            // 1.2.8: the grid tools of every cell while the app is there.
            let thread = self.actor().starts_with(THREAD_ACTOR_PREFIX);
            if catalog::APP_GRID_TOOLS.contains(&name) && self.app_scope() {
                if thread {
                    return fail(NO_THREAD_GRIDS);
                }
                let parsed = schemas::tool(name).expect("every tool has a schema").parse(&args).map_err(OpError::Invalid)?;
                return self.run(name, parsed).await.map(Some);
            }
            // help {topic: "<group>"} (grids: the team text, then the app actions).
            if name == "help"
                && let Some(topic) = args.get("topic").and_then(Value::as_str)
                && let Some(text) = apptools::schema::help(topic).or_else(|| catalog::extra_help(topic))
                && !app.listed(self.a, self.actor()).is_empty()
                && args.as_object().is_some_and(|m| m.len() == 1)
            {
                let text = match catalog::help(topic) {
                    Some(team) => format!(
                        "{team}
{text}"
                    ),
                    None => text,
                };
                return Ok(Some(json!({ "topic": topic, "text": self.with_lead_help(topic, text) })));
            }
            // An Agent mode thread outside the team is no cell of the state and has no role: the rest of its list runs here.
            if thread && self.a.role_of(self.actor()).is_none() && ["help", "get_context"].contains(&name) && self.app_scope() {
                let parsed = schemas::tool(name).expect("every tool has a schema").parse(&args).map_err(OpError::Invalid)?;
                return match name {
                    "help" => self.run(name, parsed).await.map(Some),
                    _ => self.thread_context(app, &parsed).await.map(Some),
                };
            }
        }
        let tool = catalog::find(name);
        let role = self.a.role_of(self.actor());
        // A worker's or member's snippets are an app tool (see McpTools::tools).
        let app_only = name == "snippets" && role != Some(Role::Coordinator) && !self.app_scope();
        if let Some(tool) = tool
            && let Some(role) = role
            && tool.roles.contains(&role)
            && !app_only
        {
            let schema = schemas::tool(name).expect("every tool has a schema");
            let parsed = schema.parse(&args).map_err(OpError::Invalid)?;
            return self.run(name, parsed).await.map(Some);
        }
        // The legacy names are team operations of 1.1.4 prompts; a member (no team role) has none of them.
        if role != Some(Role::Member) && catalog::LEGACY_OPERATIONS.contains(&name) && schemas::operation(name).is_some() {
            // A worker's legacy save_snippet asks and is recorded like `snippets save`.
            if name == "save_snippet" && (role == Some(Role::Worker) || self.leads_by_consent()) {
                return self.save_snippet(args).await.map(Some);
            }
            if name == "apply_snippet" {
                return self.apply_snippet(args).await.map(Some);
            }
            return self.exec(name, args, true).await.map(Some);
        }
        if tool.is_some() {
            return fail(if role == Some(Role::Member) {
                self.no_team()
            } else if role.is_some() {
                "This tool requires the coordinator role."
            } else {
                "Agent MCP integration is disabled or the cell is no longer available."
            });
        }
        Ok(None)
    }

    /// The help on teams, for a cell that may lead one with how that goes.
    fn with_lead_help(&self, topic: &str, text: String) -> String {
        use crate::service::model::{Stand, stand_in};
        let leads = matches!(stand_in(&self.a.state(), self.actor()), Some(Stand::Free | Stand::Lead));
        let on_teams = ["workflow", "tasks", "grids"].contains(&topic);
        if leads && on_teams && self.app_scope() { format!("{text}\n{}", catalog::LEAD_HELP) } else { text }
    }

    /// Why this cell without a role has no team tools.
    fn no_team(&self) -> &'static str {
        let state = self.a.state();
        crate::service::no_team(find_cell(&state, self.actor()).map_or(&Value::Null, |(_, _, cell)| cell))
    }

    /// 1.3.0: whether the caller leads its agents because the user said yes to them, not as the coordinator of the project.
    fn leads_by_consent(&self) -> bool {
        crate::service::model::is_lead_by_consent(&self.a.state(), self.actor())
    }

    /// 1.3.0: a team tool through `unimux_more`. The list of a cell stays the one its CLI started with, so an agent that became
    /// a lead meanwhile has no other way to them. Whoever has them in the list calls them there: the CLI may ask about them.
    async fn team_tool(&self, app: &AppTools, name: &'static str, args: Value) -> R<Value> {
        app.access(self.a, self.actor())?;
        let role = self.a.role_of(self.actor());
        if as_thread(self.actor()).is_some() {
            return fail(if role.is_none() { more::unknown(name) } else { more::directly(name) });
        }
        if role == Some(Role::Member) {
            return fail(self.no_team());
        }
        if !self.leads_by_consent() {
            return fail(more::directly(name));
        }
        let parsed = schemas::tool(name).expect("every tool has a schema").parse(&args).map_err(OpError::Invalid)?;
        self.run(name, parsed).await
    }

    /// 1.3.0: the user's yes made the caller the lead of agents whose profiles the question named, so what it tells them is not
    /// asked about, except when one may do more than the lead itself: then with the whole text, whatever the settings say. The
    /// same for its agents among each other; what goes to the lead is a report. `Some`: the user said no, that is the answer.
    /// `args` are those of the operation `action`; `beside`: what the text does not say about it, by the names that the user knows.
    async fn ask_to_tell(
        &self,
        (action, args): (&str, &Value),
        to: Option<&Value>,
        title: &str,
        text: &str,
        beside: Beside,
    ) -> R<Option<Value>> {
        use crate::service::model::{Stand, stand_in};
        let state = self.a.state();
        let Some(to) = to.and_then(Value::as_str).filter(|to| *to != self.actor()) else { return Ok(None) };
        let in_team = matches!(stand_in(&state, self.actor()), Some(Stand::Lead | Stand::Started));
        // Whom it cannot reach the service refuses.
        if !in_team || stand_in(&state, to) != Some(Stand::Started) {
            return Ok(None);
        }
        self.resume_before(action, args).await?;
        let Some(app) = self.app else { return fail("unimux cannot ask the user to allow this right now.") };
        let target = self.name_of(to).unwrap_or_else(|| to.to_string());
        let told = [title, text].into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join("\n\n");
        let mut question =
            ConfirmText::new(apptools::registry::CONFIRM_TELL_AGENT, target).with_prompt(told).with_input(beside.input);
        if let Some(from) = beside.taken_from {
            question = question.note(apptools::registry::TELL_TAKEN_FROM, [("task", title.to_string()), ("from", from)]);
        }
        let (gate, asked) = app.about_receiver(self.actor(), to, question.clone()).await;
        if gate != Gate::AlwaysConfirm {
            return Ok(None);
        }
        if let Err(denial) = app.team_confirm(&state, self.actor(), gate, false, "team", action, asked.clone()).await {
            return Ok(Some(denial));
        }
        if app.about_receiver(self.actor(), to, question).await.1 != asked {
            return fail("The agent changed while the user was asked, so it was told nothing. Call it again.");
        }
        Ok(None)
    }

    /// The name of an agent as the user sees it; `None` once it is gone.
    fn name_of(&self, cell: &str) -> Option<String> {
        self.a.card(cell).and_then(|card| card.name).map(|name| js::to_string(&name))
    }

    async fn run(&self, name: &str, a: Value) -> R<Value> {
        match name {
            "get_context" => self.get_context(&a).await,
            "list_agents" => self.list_agents(&a).await,
            "read_inbox" => self.read_inbox(&a).await,
            "wait_for" => self.wait_for(&a).await,
            "update_task" => self.update_task(&a).await,
            "send_message" => {
                let to = self.resolve_cell_id(js::get(Some(&a), "toCellId")).await?;
                let text = js::get(Some(&a), "text").and_then(Value::as_str).unwrap_or_default();
                let args = Obj::spread(Some(&a)).set("toCellId", to.clone()).value();
                let op = ("send_message", &args);
                if let Some(denial) = self.ask_to_tell(op, to.as_ref(), "", text, Beside::default()).await? {
                    return Ok(denial);
                }
                Ok(created(&self.exec("send_message", args, false).await?, None))
            }
            "create_task" => {
                let cell = self.resolve_cell_id(js::get(Some(&a), "cellId")).await?;
                let part = |key: &str| js::get(Some(&a), key).and_then(Value::as_str).unwrap_or_default();
                let beside = Beside { input: waits_for(&self.a.state(), &a), taken_from: None };
                let args = Obj::spread(Some(&a)).set("cellId", cell.clone()).value();
                let op = ("create_task", &args);
                if let Some(denial) = self.ask_to_tell(op, cell.as_ref(), part("title"), part("prompt"), beside).await? {
                    return Ok(denial);
                }
                let t = self.exec("create_task", args, false).await?;
                let state = self.a.state();
                let open = js::get(Some(&a), "dependsOn").and_then(Value::as_array).map(|ids| {
                    let tasks = tasks_of(&state);
                    Value::Array(
                        ids.iter()
                            .filter(|id| {
                                let found = tasks.iter().find(|x| js::strict_eq(x.get("id"), Some(id)));
                                !js::is_str(found.and_then(|x| x.get("status")), "completed")
                            })
                            .cloned()
                            .collect(),
                    )
                });
                Ok(created(&t, open))
            }
            "get_tasks" => self.get_tasks(&a).await,
            "snippets" => self.snippets(&a).await,
            "update_agent" => self.update_agent(&a).await,
            "create_grid" => self.create_grid(&a).await,
            "close_grid" => self.close_grid(&a).await,
            "update_grid" => {
                let mut args = Obj::spread(Some(&a));
                if js::is_str(js::get(Some(&a), "color"), "") {
                    args = args.put("color", Value::Null);
                }
                if self.app_scope() {
                    self.exec_app("update_grid", args.value(), AppScope::Scope).await?;
                } else {
                    self.exec("update_grid", args.value(), false).await?;
                }
                Ok(Obj::new().set("gridId", js::get(Some(&a), "gridId").cloned()).value())
            }
            "save_preset" => {
                let p = self.save_preset(a).await?;
                if p.get("denied") == Some(&Value::Bool(true)) {
                    return Ok(p);
                }
                Ok(Obj::new().set("id", p.get("id").cloned()).set("name", p.get("name").cloned()).value())
            }
            "deliver" => {
                let task = js::get(Some(&a), "taskId");
                let message = js::get(Some(&a), "messageId");
                if task.is_none() == message.is_none() {
                    return fail("Pass exactly one of taskId or messageId.");
                }
                let r = match task {
                    Some(t) => self.exec("deliver_task", json!({ "taskId": t }), false).await?,
                    None => self.exec("deliver_message", json!({ "messageId": message }), false).await?,
                };
                Ok(Obj::new()
                    .set("delivery", r.get("delivery").cloned())
                    .set("deliveryError", clip(r.get("deliveryError"), 200, ""))
                    .set("blockedBy", r.get("blockedBy").cloned())
                    .compact()
                    .value())
            }
            "help" => {
                let topic = js::get(Some(&a), "topic").and_then(Value::as_str).unwrap_or("workflow").to_string();
                let text = catalog::help(&topic).map(|text| self.with_lead_help(&topic, text));
                Ok(Obj::new().put("topic", json!(topic)).set("text", text.map(Value::String)).value())
            }
            _ => unreachable!("a listed tool without a run: {name}"),
        }
    }

    fn open_count(&self, state: &Value, cell: &str) -> usize {
        tasks_of(state).iter().filter(|t| js::is_str(t.get("cellId"), cell) && is_open(t.get("status"))).count()
    }

    async fn get_context(&self, a: &Value) -> R<Value> {
        let c = self.exec("get_context", json!({}), false).await?;
        let state = self.a.state();
        let actor = self.actor();
        let g = |k: &str| c.get(k).cloned();
        let unread =
            messages_of(&state).iter().filter(|m| js::is_str(m.get("toCellId"), actor) && !truthy(m.get("readAt"))).count();
        Ok(Obj::new()
            .set("cellId", g("cellId"))
            .set("name", self.a.card(actor).and_then(|card| card.name))
            .set("role", g("role"))
            .put("project", Obj::new().set("id", g("projectId")).set("name", g("projectName")).value())
            .set("gridId", g("gridId"))
            .set("cwd", g("cwd"))
            .set("profile", g("profileId"))
            .set("model", g("model"))
            // Only a team waits for the end of a pause. For all others it holds nothing that unimux does not ask about itself.
            .set("paused", js::or_undefined(c.get("paused")).filter(|_| !js::is_str(c.get("role"), "member")))
            .put("inbox", json!({ "openTasks": self.open_count(&state, actor), "unreadMessages": unread }))
            .set("profiles", if truthy(js::get(Some(a), "profiles")) { g("profiles") } else { None })
            .compact()
            .value())
    }

    /// get_context of an Agent mode thread: the app knows the thread, the state its project.
    async fn thread_context(&self, app: &AppTools, a: &Value) -> R<Value> {
        let Some(info) = app.thread_info(self.actor()).await else { return fail(apptools::DISABLED) };
        let state = self.a.state();
        let find = |list: &str, id: Option<&Value>| {
            state.get(list).and_then(Value::as_array).and_then(|l| l.iter().find(|x| js::strict_eq(x.get("id"), id))).cloned()
        };
        let g = |k: &str| info.get(k).cloned();
        let project = g("projectId").map(|id| {
            let name = find("projects", Some(&id)).and_then(|p| p.get("name").cloned());
            Obj::new().put("id", id).set("name", name).value()
        });
        let profiles = truthy(js::get(Some(a), "profiles")).then(|| {
            let rows = state.get("profiles").and_then(Value::as_array).into_iter().flatten();
            let row = |p: &Value| {
                let f = |k: &str| p.get(k).cloned();
                Obj::new().set("id", f("id")).set("name", f("name")).set("cli", f("cli")).value()
            };
            Value::Array(rows.map(row).collect())
        });
        Ok(Obj::new()
            .put("threadId", json!(self.actor().strip_prefix(THREAD_ACTOR_PREFIX)))
            .set("name", g("name"))
            .set("project", project)
            .set("cwd", g("cwd"))
            .set("provider", g("provider"))
            .set("agent", g("agent"))
            .set("profiles", profiles)
            .compact()
            .value())
    }

    async fn list_agents(&self, a: &Value) -> R<Value> {
        let project = js::get(Some(a), "projectId");
        let args = if truthy(project) { json!({ "projectId": project }) } else { json!({}) };
        let rows = self.exec("list_agents", args, false).await?;
        let verbose = truthy(js::get(Some(a), "verbose"));
        let rows = rows.as_array().cloned().unwrap_or_default();
        // A Map keyed by gridId: first appearance keeps its place, the last name wins.
        let mut grids: Vec<(Option<Value>, Option<Value>)> = Vec::new();
        // Agent mode threads are in no grid.
        for r in rows.iter().filter(|r| !js::is_str(r.get("kind"), "thread")) {
            let id = r.get("gridId").cloned();
            let name = r.get("gridName").cloned();
            match grids.iter_mut().find(|(k, _)| same_value_zero(k.as_ref(), id.as_ref())) {
                Some(slot) => slot.1 = name,
                None => grids.push((id, name)),
            }
        }
        let agents: Vec<Value> = rows
            .iter()
            .map(|r| {
                let g = |k: &str| r.get(k).cloned();
                let open = js::array_len(r.get("tasks"));
                // A thread has no grid and no profile: what it is and whether its session lives.
                let of_thread = |k: &str| js::is_str(r.get("kind"), "thread").then(|| g(k)).flatten();
                Obj::new()
                    .set("id", g("cellId"))
                    .set("name", g("name"))
                    .set("role", g("role"))
                    .set("grid", g("gridId"))
                    .set("kind", of_thread("kind"))
                    .set("provider", of_thread("provider"))
                    .set("running", of_thread("running"))
                    .set("status", g("status"))
                    .set("since", g("since"))
                    .set("mcp", if truthy(r.get("role")) { g("mcp") } else { None })
                    .set("open", if open > 0 { Some(json!(open)) } else { None })
                    .set("profile", if verbose { g("profileId") } else { None })
                    .set("model", if verbose { g("model") } else { None })
                    .set("cwd", if verbose { g("cwd") } else { None })
                    .set("tasks", if verbose { g("tasks") } else { None })
                    .set("lastExitCode", if verbose { g("lastExitCode") } else { None })
                    .compact()
                    .value()
            })
            .collect();
        let grids: Vec<Value> = grids.into_iter().map(|(id, name)| Obj::new().set("id", id).set("name", name).value()).collect();
        Ok(json!({ "agents": agents, "grids": grids }))
    }

    async fn read_inbox(&self, a: &Value) -> R<Value> {
        let a = Some(a);
        let full = js::get(a, "full") == Some(&Value::Bool(true));
        let cap = if full { 32000 } else { 8000 };
        let default = |k: &str, v: Value| js::get(a, k).cloned().filter(|x| !x.is_null()).unwrap_or(v);
        let args = Obj::new()
            .put("acknowledge", default("acknowledge", json!(false)))
            .put("openOnly", default("openOnly", json!(!truthy(js::get(a, "closed")))))
            .put("limit", default("limit", json!(20)))
            .put("offset", default("offset", json!(0)))
            .put("ackMaxChars", json!(cap))
            .value();
        let r = self.exec("read_inbox", args, false).await?;
        let shown = self.a.prompts_shown(self.actor());
        let rows: Vec<Value> = {
            let mut shown = shown.lock();
            r.get("tasks")
                .and_then(Value::as_array)
                .map(|tasks| {
                    tasks
                        .iter()
                        .map(|t| {
                            let open = is_open(t.get("status"));
                            let id = t.get("id").map(id_key);
                            let repeat = open && !full && id.as_ref().is_some_and(|k| shown.contains(k));
                            let short = t.get("prompt").and_then(Value::as_str).is_some_and(|p| utf16::len(p) <= 12000);
                            if open
                                && !repeat
                                && short
                                && let Some(k) = id
                            {
                                shown.insert(k);
                            }
                            if repeat {
                                task_row(t, RowOpts { prompt: false, full, own: true, ..Default::default() })
                                    .put("seen", json!(true))
                                    .value()
                            } else {
                                task_row(t, RowOpts { prompt: open, full, own: true, ..Default::default() }).value()
                            }
                        })
                        .collect()
                })
                .unwrap_or_default()
        };
        let hint =
            if truthy(js::get(a, "acknowledge")) { "kept unread; read_inbox full:true for all" } else { "full:true for all" };
        let messages: Vec<Value> = r
            .get("messages")
            .and_then(Value::as_array)
            .map(|ms| {
                ms.iter()
                    .map(|m| {
                        Obj::new()
                            .set("id", m.get("id").cloned())
                            .set("from", m.get("fromCellId").cloned())
                            .set("text", clip(m.get("text"), cap, hint))
                            .compact()
                            .value()
                    })
                    .collect()
            })
            .unwrap_or_default();
        let more = js::or(r.get("hasMoreTasks"), r.get("hasMoreMessages"));
        let tail = Obj::new()
            .set("acknowledgedMessageIds", r.get("acknowledgedMessageIds").cloned())
            .set("more", js::or_undefined(more.as_ref()))
            .compact();
        let mut out = Obj::new().put("tasks", Value::Array(rows)).put("messages", Value::Array(messages));
        for (k, v) in tail.0 {
            out = out.put(&k, v);
        }
        Ok(out.value())
    }

    async fn wait_for(&self, a: &Value) -> R<Value> {
        let started = Instant::now();
        let total = js::get(Some(a), "timeoutSec").and_then(Value::as_f64).unwrap_or(60.0);
        let wait = async { if self.ctx.task { self.long_wait(a).await } else { self.exec("wait_for", a.clone(), true).await } };
        let r = match &self.ctx.progress {
            None => wait.await?,
            Some(progress) => {
                let every = self.ctx.progress_every.max(Duration::from_millis(1));
                let mut tick = tokio::time::interval_at(tokio::time::Instant::now() + every, every);
                tokio::pin!(wait);
                loop {
                    tokio::select! {
                        r = &mut wait => break r?,
                        _ = tick.tick() => {
                            let waited = unimux_state::normalize::js::round(started.elapsed().as_secs_f64());
                            progress(waited, total, "waiting".to_string());
                        }
                    }
                }
            }
        };
        let Some(tasks) = r.get("tasks").filter(|t| truthy(Some(t))) else { return Ok(r) };
        let tasks: Vec<Value> = tasks
            .as_array()
            .map(|ts| {
                ts.iter()
                    .map(|t| {
                        Obj::spread(Some(t))
                            .set("summary", clip(t.get("summary"), 300, "get_tasks ids for all"))
                            .set("blockedReason", clip(t.get("blockedReason"), 300, ""))
                            .compact()
                            .value()
                    })
                    .collect()
            })
            .unwrap_or_default();
        Ok(Obj::spread(Some(&r)).put("tasks", Value::Array(tasks)).value())
    }

    /// longWait: the service's bounded wait in WAIT_MAX_SECONDS slices until something happens or the task's deadline.
    async fn long_wait(&self, a: &Value) -> R<Value> {
        let max = catalog::TASK_WAIT_MAX_SECONDS as f64;
        let requested = js::get(Some(a), "timeoutSec").and_then(Value::as_f64).unwrap_or(catalog::WAIT_MAX_SECONDS as f64);
        if requested.fract() != 0.0 || !(1.0..=max).contains(&requested) {
            return fail(format!("timeoutSec must be an integer from 1 to {} for a task.", catalog::TASK_WAIT_MAX_SECONDS));
        }
        let deadline = Instant::now() + Duration::from_secs_f64(requested);
        loop {
            let left = deadline.saturating_duration_since(Instant::now()).as_secs_f64().ceil();
            let slice = left.min(catalog::WAIT_MAX_SECONDS as f64).max(1.0);
            let args = Obj::spread(Some(a)).put("timeoutSec", js::num(slice)).value();
            let r = self.exec("wait_for", args, true).await?;
            if !js::is_str(r.get("event"), "timeout") || self.ctx.cancel.is_cancelled() || Instant::now() >= deadline {
                return Ok(r);
            }
        }
    }

    async fn update_task(&self, a: &Value) -> R<Value> {
        let reassign = js::get(Some(a), "cellId").is_some();
        let attempt = async {
            let mut args = Obj::spread(Some(a));
            if reassign {
                let cell = self.resolve_cell_id(js::get(Some(a), "cellId")).await?;
                let moved = args.set("cellId", cell.clone()).value();
                if let Some(denial) = self.ask_to_reassign(&moved, cell.as_ref()).await? {
                    return Ok(denial);
                }
                args = Obj::spread(Some(&moved));
            }
            self.exec("update_task", args.value(), false).await
        };
        match attempt.await {
            Ok(t) if t.get("denied") == Some(&Value::Bool(true)) => Ok(t),
            Ok(t) => Ok(if reassign {
                created(&t, None)
            } else {
                Obj::new().set("id", t.get("id").cloned()).set("status", t.get("status").cloned()).value()
            }),
            // The model guessed or mistyped an id: say where the valid ones are.
            Err(OpError::Message(m)) if m == "Task not found." => {
                let more = if self.a.role_of(self.actor()) == Some(Role::Coordinator) { " or get_tasks" } else { "" };
                fail(format!(
                    "Task not found: {}. Task IDs come from read_inbox{more}.",
                    js::to_string_opt(js::get(Some(a), "taskId"))
                ))
            }
            Err(e) => Err(e),
        }
    }

    /// [`Self::ask_to_tell`] for a task that moves to another agent.
    async fn ask_to_reassign(&self, a: &Value, to: Option<&Value>) -> R<Option<Value>> {
        let state = self.a.state();
        let wanted = js::get(Some(a), "taskId");
        // The service says what is wrong with an unknown one.
        let Some(task) = tasks_of(&state).iter().find(|t| js::strict_eq(t.get("id"), wanted)) else { return Ok(None) };
        let part = |key: &str| task.get(key).and_then(Value::as_str).unwrap_or_default();
        let beside = Beside { input: waits_for(&state, task), taken_from: self.name_of(part("cellId")) };
        self.ask_to_tell(("update_task", a), to, part("title"), part("prompt"), beside).await
    }

    async fn get_tasks(&self, a: &Value) -> R<Value> {
        let limit = js::get(Some(a), "limit").and_then(Value::as_f64).unwrap_or(25.0).clamp(1.0, 100.0);
        let offset = js::get(Some(a), "offset").and_then(Value::as_f64).unwrap_or(0.0);
        let filters = Obj::spread(Some(a)).without(&["verbose", "limit", "offset"]);
        let args = filters.put("limit", js::num((limit + 1.0).min(100.0))).put("offset", js::num(offset)).value();
        let rows = self.exec("get_tasks", args, false).await?;
        let rows = rows.as_array().cloned().unwrap_or_default();
        let verbose = js::get(Some(a), "verbose") == Some(&Value::Bool(true));
        let page: Vec<Value> = rows
            .iter()
            .take(limit as usize)
            .map(|t| task_row(t, RowOpts { prompt: verbose, full: verbose, cell: true, own: false }).value())
            .collect();
        let n = rows.len() as f64;
        let next = if n > limit || (limit == 100.0 && n == 100.0) { Some(js::num(offset + limit)) } else { None };
        Ok(Obj::new().put("tasks", Value::Array(page)).set("next", next).compact().value())
    }

    async fn snippets(&self, a: &Value) -> R<Value> {
        let g = |k: &str| js::get(Some(a), k).cloned();
        let action = js::get(Some(a), "action").and_then(Value::as_str).unwrap_or("list");
        // 1.2.8: every cell keeps its project's prompt library; assigning a tracked task stays the coordinator's.
        if action == "apply" && self.a.role_of(self.actor()) != Some(Role::Coordinator) {
            return fail("This tool requires the coordinator role.");
        }
        match action {
            "list" => {
                let r = self.exec("list_library", json!({}), false).await?;
                let snippets: Vec<Value> = r
                    .get("snippets")
                    .and_then(Value::as_array)
                    .map(|ss| {
                        ss.iter()
                            .map(|s| {
                                Obj::new()
                                    .set("id", s.get("id").cloned())
                                    .set("name", s.get("name").cloned())
                                    .set("global", if truthy(s.get("projectId")) { None } else { Some(json!(true)) })
                                    .compact()
                                    .value()
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                let presets: Vec<Value> = r
                    .get("presets")
                    .and_then(Value::as_array)
                    .map(|ps| {
                        ps.iter()
                            .map(|p| {
                                Obj::new()
                                    .set("id", p.get("id").cloned())
                                    .set("name", p.get("name").cloned())
                                    .put("cells", json!(js::array_len(p.get("cells"))))
                                    .value()
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                Ok(json!({ "snippets": snippets, "presets": presets }))
            }
            "get" => {
                let s = self.exec("get_snippet", Obj::new().set("snippetId", g("snippetId")).value(), false).await?;
                Ok(Obj::new()
                    .set("id", s.get("id").cloned())
                    .set("name", s.get("name").cloned())
                    .set("text", s.get("text").cloned())
                    .set("autoSend", js::or_undefined(s.get("autoSend")))
                    .compact()
                    .value())
            }
            "save" => {
                let args = Obj::new()
                    .set("id", g("snippetId"))
                    .set("name", g("name"))
                    .set("text", g("text"))
                    .put("autoSend", g("autoSend").unwrap_or(json!(false)))
                    .value();
                let s = self.save_snippet(args).await?;
                if s.get("denied") == Some(&Value::Bool(true)) {
                    return Ok(s);
                }
                Ok(Obj::new().set("id", s.get("id").cloned()).set("name", s.get("name").cloned()).value())
            }
            "remove" => self.remove_snippet(a).await,
            _ => {
                let cell = self.resolve_cell_id(js::get(Some(a), "cellId")).await?;
                let t = self.apply_snippet(Obj::new().set("snippetId", g("snippetId")).set("cellId", cell).value()).await?;
                if t.get("denied") == Some(&Value::Bool(true)) {
                    return Ok(t);
                }
                Ok(created(&t, None))
            }
        }
    }

    /// `save_snippet` of a cell without the coordinator role (`snippets save`, a worker's legacy name): overwriting a snippet
    /// of its project, or turning autoSend on (the text then runs by itself when inserted), asks the user first like
    /// `snippets remove` (Settings > Agents may turn the question off); a new snippet does not ask. Every save lands in
    /// Activity. A coordinator saves as before. `{"denied": true}` when the user said no.
    async fn save_snippet(&self, args: Value) -> R<Value> {
        let role = self.a.role_of(self.actor());
        if !matches!(role, Some(Role::Worker | Role::Member)) && !self.leads_by_consent() {
            return self.exec("save_snippet", args, false).await;
        }
        let parsed = schemas::operation("save_snippet").expect("an operation schema").parse(&args).map_err(OpError::Invalid)?;
        let state = self.a.state();
        let own = self.a.card(self.actor()).and_then(|card| card.project_id);
        let project = parsed.get("projectId").cloned().or(own);
        // Only a snippet the service lets it overwrite (one of the same project) asks; another scope's is refused there.
        let existing = parsed.get("id").and_then(|wanted| {
            state
                .get("snippets")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .find(|s| s.get("id") == Some(wanted) && s.get("projectId") == project.as_ref())
                .cloned()
        });
        let auto_send = |v: Option<&Value>| v.and_then(|x| x.get("autoSend")) == Some(&Value::Bool(true));
        let turns_on = auto_send(Some(&parsed)) && !auto_send(existing.as_ref());
        let key = match (existing.is_some(), turns_on) {
            (true, true) => Some(apptools::registry::CONFIRM_SNIPPET_OVERWRITE_AUTO),
            (true, false) => Some(apptools::registry::CONFIRM_SNIPPET_OVERWRITE),
            (false, true) => Some(apptools::registry::CONFIRM_SNIPPET_AUTO),
            (false, false) => None,
        };
        let name = |v: Option<&Value>| v.and_then(|x| x.get("name")).and_then(Value::as_str).unwrap_or_default().to_string();
        let target = existing.as_ref().map_or_else(|| name(Some(&parsed)), |e| name(Some(e)));
        let Some(app) = self.app else {
            return match key {
                Some(_) => fail("unimux cannot ask the user to allow this right now."),
                None => self.exec("save_snippet", args, false).await,
            };
        };
        if let Some(key) = key {
            let text = apptools::ConfirmText::new(key, target.clone()).with_input(parsed.clone());
            let asked = app.team_confirm(&state, self.actor(), apptools::Gate::Confirm, false, "snippets", "save", text).await;
            if let Err(denial) = asked {
                return Ok(denial);
            }
        }
        let result = self.exec("save_snippet", args, false).await;
        app.team_record(self.actor(), "snippets", "save", &target, &result);
        result
    }

    /// `apply_snippet`: the snippet becomes a task of an agent. Whoever wrote it may have been asked nothing about it, and the
    /// caller names it by its ID only, so the user is asked with its text, and only that text goes out.
    async fn apply_snippet(&self, args: Value) -> R<Value> {
        let args = schemas::operation("apply_snippet").expect("an operation schema").parse(&args).map_err(OpError::Invalid)?;
        let get = || self.exec("get_snippet", json!({ "snippetId": args["snippetId"] }), false);
        let snippet = get().await?;
        let Some(app) = self.app else { return fail("unimux cannot ask the user to allow this right now.") };
        self.resume_before("apply_snippet", &args).await?;
        let state = self.a.state();
        let cell = args["cellId"].as_str().unwrap_or_default();
        let target = self.a.card(cell).and_then(|card| card.name).map_or_else(|| cell.to_string(), |name| js::to_string(&name));
        let part = |key: &str| snippet[key].as_str().unwrap_or_default().to_string();
        let text = apptools::ConfirmText::new(apptools::registry::CONFIRM_LIBRARY_SEND_OTHER, target)
            .with("item", part("name"))
            .with_prompt(part("text"))
            .with_input(args.clone());
        let (gate, question) = app.about_receiver(self.actor(), cell, text.clone()).await;
        let asked = app.team_confirm(&state, self.actor(), gate, false, "snippets", "apply", question.clone()).await;
        if let Err(denial) = asked {
            return Ok(denial);
        }
        if app.about_receiver(self.actor(), cell, text).await.1 != question {
            return fail("The agent changed while the user was asked, so nobody got the snippet. Call it again.");
        }
        if get().await?.get("text") != snippet.get("text") {
            return fail(
                "The snippet changed while the user was asked, so nobody got it. Call it again: the user is then asked about the new text.",
            );
        }
        self.exec("apply_snippet", args, false).await
    }

    /// `save_preset`: opening a preset starts its agents with one click and says nothing of their prompts, so the user is asked
    /// about those when it is saved.
    async fn save_preset(&self, args: Value) -> R<Value> {
        // Before anything refuses the call: a question that is owed belongs to this call and to no later one.
        let owed = self.app.map_or(Ok(false), |app| app.owes(self.actor(), "save_preset", &args))?;
        if self.leads_by_consent() {
            return fail(crate::service::LEAD_SAVES_NO_PRESET);
        }
        let cells = args.get("cells").and_then(Value::as_array).map_or(&[][..], Vec::as_slice);
        if !crate::unasked::has_prompts(&args) {
            return self.exec("save_preset", args, false).await;
        }
        let state = self.a.state();
        let Some(app) = self.app else { return fail("unimux cannot ask the user to allow this right now.") };
        let name = args.get("name").and_then(Value::as_str).unwrap_or_default();
        let told = |state: &Value| crate::service::told_to(cells, |profile| app.profile_text(state, profile));
        let shown = told(&state);
        let text = apptools::ConfirmText::new(apptools::registry::CONFIRM_PRESET_PROMPTS, name)
            .with_prompt(&shown)
            .with_input(args.clone());
        let asked = app.team_confirm(&state, self.actor(), apptools::Gate::Confirm, owed, "grids", "save_preset", text).await;
        if let Err(denial) = asked {
            return Ok(denial);
        }
        if told(&self.a.state()) != shown {
            return fail("A profile changed while the user was asked, so nothing was saved. Call it again.");
        }
        self.exec("save_preset", args, false).await
    }

    /// `snippets remove`: the snippet must exist and be the caller's to remove (checked before the user is asked), then the
    /// user allows it (Settings > Agents may turn the question off) and the change lands in Activity like an app tool's.
    async fn remove_snippet(&self, a: &Value) -> R<Value> {
        let snippet_id = js::get(Some(a), "snippetId").cloned();
        let s = self.exec("get_snippet", Obj::new().set("snippetId", snippet_id.clone()).value(), false).await?;
        if !truthy(s.get("projectId")) {
            return fail(crate::service::GLOBAL_SNIPPET);
        }
        let state = self.a.state();
        let Some(app) = self.app else { return fail("unimux cannot ask the user to allow this right now.") };
        let name = s.get("name").and_then(Value::as_str).unwrap_or_default().to_string();
        let text = apptools::ConfirmText::new(apptools::registry::CONFIRM_SNIPPET_REMOVE, name.clone())
            .with_input(json!({ "snippetId": snippet_id }));
        let asked = app.team_confirm(&state, self.actor(), apptools::Gate::Confirm, false, "snippets", "remove", text).await;
        if let Err(denial) = asked {
            return Ok(denial);
        }
        let result = self.exec("remove_snippet", Obj::new().set("snippetId", snippet_id).value(), false).await;
        app.team_record(self.actor(), "snippets", "remove", &name, &result);
        let r = result?;
        Ok(Obj::new().set("id", r.get("id").cloned()).set("name", r.get("name").cloned()).put("removed", json!(true)).value())
    }

    async fn update_agent(&self, a: &Value) -> R<Value> {
        let cell = js::get(Some(a), "cellId");
        let color = js::get(Some(a), "color");
        let model = js::get(Some(a), "model");
        let cell = match cell {
            None => Some(json!(self.actor())),
            Some(_) => self.resolve_cell_id(cell).await?,
        };
        let clear = |v: &Value| if js::is_str(Some(v), "") { Value::Null } else { v.clone() };
        let args = Obj::spread(Some(a))
            .without(&["cellId", "color", "model"])
            .set("cellId", cell)
            .set("color", color.map(clear))
            .set("model", model.map(clear))
            .value();
        let r = self.updated_agent(args).await?;
        if r.get("denied") == Some(&Value::Bool(true)) {
            return Ok(r);
        }
        let restarted =
            if truthy(js::get(Some(a), "restart")) { r.get("restarted").cloned() } else { js::or_undefined(r.get("restarted")) };
        Ok(Obj::new()
            .set("cellId", r.get("cellId").cloned())
            .set("needsRestart", js::or_undefined(r.get("needsRestart")))
            .set("restarted", restarted)
            .set("restartReason", clip(r.get("restartReason"), 200, ""))
            .compact()
            .value())
    }

    /// `update_agent` in the service, with the question about an agent that a lead starts again: it may be at work, or the user
    /// ended it.
    async fn updated_agent(&self, args: Value) -> R<Value> {
        let Some(app) = self.app.filter(|_| self.leads_by_consent()) else {
            return self.exec("update_agent", args, false).await;
        };
        use crate::service::{RESTART_STARTS, RESTART_STOPS};
        let question = |state: &Value, stops: bool| {
            let key = match stops {
                true => apptools::registry::CONFIRM_AGENT_RESTART,
                false => apptools::registry::CONFIRM_AGENT_START,
            };
            let to = js::get(Some(&args), "cellId").and_then(Value::as_str).unwrap_or_default();
            let profile = find_cell(state, to).and_then(|(_, _, cell)| cell.get("profileId").and_then(Value::as_str));
            let profile = profile.map(|profile| app.profile_text(state, profile)).unwrap_or_default();
            let target = self.name_of(to).unwrap_or_else(|| to.to_string());
            let target = if target == profile { target } else { format!("{target} ({profile})") };
            let text = ConfirmText::new(key, target);
            match crate::service::told_again(state, to) {
                told if told.is_empty() => text,
                told => text.with_prompt(told),
            }
        };
        let probe = async || {
            let stops = match self.exec_app("update_agent", args.clone(), AppScope::Scope).await {
                Err(OpError::Message(m)) if m == RESTART_STOPS => true,
                Err(OpError::Message(m)) if m == RESTART_STARTS => false,
                other => return other.map(Err),
            };
            Ok(Ok(question(&self.a.state(), stops)))
        };
        let shown = match probe().await? {
            Ok(shown) => shown,
            Err(done) => return Ok(done),
        };
        let state = self.a.state();
        let asked = app.team_confirm(&state, self.actor(), Gate::AlwaysConfirm, false, "team", "update_agent", shown.clone());
        if let Err(denial) = asked.await {
            return Ok(denial);
        }
        if probe().await? != Ok(shown) {
            return fail("The agent changed while the user was asked, so it was not started again. Call it again.");
        }
        self.exec_app("update_agent", args.clone(), AppScope::Confirmed).await
    }

    /// 1.2.8: create_grid, close_grid and update_grid run with the app tools' scope (every cell, every project, the user's
    /// OK for team cells and for closing running agents): the app is there.
    fn app_scope(&self) -> bool {
        self.app.is_some_and(|app| !app.listed(self.a, self.actor()).is_empty())
    }

    async fn create_grid(&self, a: &Value) -> R<Value> {
        let g = |k: &str| js::get(Some(a), k).cloned();
        let rest = Obj::spread(Some(a)).without(&["gridId", "name", "color", "presetId", "cells"]);
        let expanded = match js::get(Some(a), "cells") {
            None => None,
            Some(cells) => {
                let cells = expand_cells(cells.as_array().map_or(&[], Vec::as_slice))?;
                Some(Value::Array(with_ssh_profiles(&self.a.state(), cells)))
            }
        };
        let (op, args) = match g("gridId") {
            Some(grid) => {
                if g("presetId").is_some() {
                    return fail("presetId cannot be combined with gridId.");
                }
                let mut args = Obj::new().put("gridId", grid);
                for (k, v) in rest.0 {
                    args = args.put(&k, v);
                }
                ("add_agents", args.set("cells", expanded))
            }
            None => (
                "create_grid",
                rest.set("cells", expanded).set("name", g("name")).set("color", g("color")).set("presetId", g("presetId")),
            ),
        };
        let Some(app) = self.app.filter(|_| self.app_scope()) else { return self.exec(op, args.value(), false).await };
        let args = args.value();
        let leads = match self.exec_app(op, args.clone(), AppScope::Scope).await {
            Err(OpError::Message(m)) if m == crate::service::TEAM_NEEDS_CONFIRM => false,
            Err(OpError::Message(m)) if m == crate::service::LEAD_NEEDS_CONFIRM => true,
            other => return other,
        };
        // A non-coordinator's team cells: the service checked everything else, now the user decides.
        let state = self.a.state();
        let target = team_target(&state, &args);
        // The arguments name a preset and the profiles by their IDs only.
        let cells = new_cells(&state, &args);
        let told = |state: &Value| crate::service::told_to(&cells, |profile| app.profile_text(state, profile));
        let shown = told(&state);
        let mut text = apptools::ConfirmText::new(apptools::registry::CONFIRM_TEAM_CELLS, target)
            .with_prompt(&shown)
            .with_input(shown_grid(&state, &args, &cells));
        if leads {
            text = text.note(apptools::registry::TEAM_LEAD, []);
        }
        let scope = if leads { AppScope::ConfirmedLead } else { AppScope::Confirmed };
        // Whoever turned the questions off never said that an agent may lead others, and the CLI of a cell without a role asks
        // nothing (`catalog::quiet`). A worker of the user has the question of its CLI.
        let is_worker = crate::service::model::stand_in(&state, self.actor()) == Some(crate::service::model::Stand::Worker);
        let gate = if is_worker { Gate::Confirm } else { Gate::AlwaysConfirm };
        let asked = app.team_confirm(&state, self.actor(), gate, false, "grids", op, text).await;
        if let Err(denial) = asked {
            return Ok(denial);
        }
        let now = self.a.state();
        if new_cells(&now, &args) != cells || told(&now) != shown {
            return fail(
                "The preset or a profile changed while the user was asked, so nothing was started. Call it again: the user is then asked about what is in it now.",
            );
        }
        self.exec_app(op, args, scope).await
    }

    async fn close_grid(&self, a: &Value) -> R<Value> {
        // Refused before the user is asked about its unfinished tasks.
        if as_thread(self.actor()).is_some() {
            return fail(crate::service::THREADS_NO_GRID);
        }
        let mut args = a.clone();
        // The user agreed to close it in the elicitation below.
        let mut agreed = false;
        let (grid, count) =
            if truthy(js::get(Some(a), "cancelTasks")) { (None, 0) } else { self.unfinished_in_grid(js::get(Some(a), "gridId")) };
        // Unfinished tasks: a client that can ask the user gets the user's decision instead of an error the model might "fix"
        // by itself with cancelTasks:true.
        if count > 0
            && let Some(elicit) = &self.ctx.elicit
        {
            let state = self.a.state();
            let me = find_cell(&state, self.actor())
                .and_then(|(_, _, c)| c.get("name"))
                .filter(|n| !n.is_null())
                .map(js::to_string)
                .unwrap_or_else(|| self.actor().to_string());
            let message = self.say(
                "{agent} chce zamknąć siatkę „{grid}” i anulować niedokończone zadania ({count}). Zgodzić się?",
                &[
                    ("agent", me),
                    ("grid", grid.filter(|g| !g.is_null()).map(|g| js::to_string(&g)).unwrap_or_default()),
                    ("count", count.to_string()),
                ],
            );
            let schema = json!({ "type": "object", "required": ["confirm"], "properties": { "confirm": {
                "type": "boolean", "title": self.say("Zamknij siatkę i anuluj zadania", &[]), "default": false } } });
            let answer = elicit(message, schema).await;
            let confirmed = answer.content.as_ref().and_then(|c| c.get("confirm")) == Some(&Value::Bool(true));
            if answer.action != "accept" || !confirmed {
                return fail(format!(
                    "The user did not confirm closing the grid ({count} unfinished tasks stay). Do not retry with cancelTasks:true unless the user asks."
                ));
            }
            args = Obj::spread(Some(a)).put("cancelTasks", json!(true)).value();
            agreed = true;
        }
        let app = self.app.filter(|_| self.app_scope());
        let scope = if agreed { AppScope::Confirmed } else { AppScope::Scope };
        let mut r = match app {
            Some(_) => self.exec_app("close_grid", args.clone(), scope).await,
            None => self.exec("close_grid", args.clone(), false).await,
        };
        if let Some(app) = app
            && matches!(&r, Err(OpError::Message(m)) if m == crate::service::CLOSE_NEEDS_CONFIRM)
        {
            let state = self.a.state();
            let (name, _) = self.unfinished_in_grid(js::get(Some(a), "gridId"));
            let target = name
                .filter(|n| !n.is_null())
                .map_or_else(|| js::to_string_opt(js::get(Some(a), "gridId")), |n| js::to_string(&n));
            let text = apptools::ConfirmText::new(apptools::registry::CONFIRM_CLOSE_RUNNING, target).with_input(args.clone());
            let asked = app.team_confirm(&state, self.actor(), apptools::Gate::Confirm, false, "grids", "close_grid", text).await;
            if let Err(denial) = asked {
                return Ok(denial);
            }
            r = self.exec_app("close_grid", args, AppScope::Confirmed).await;
        }
        let r = r?;
        Ok(Obj::new()
            .set("archived", r.get("archivedGridId").cloned())
            .put("stopped", json!(js::array_len(r.get("stoppedCellIds"))))
            .value())
    }

    /// Open tasks of a grid's cells: (the grid's name, how many).
    fn unfinished_in_grid(&self, grid: Option<&Value>) -> (Option<Value>, usize) {
        let state = self.a.state();
        let tab = state
            .get("projects")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .flat_map(|p| p.get("tabs").and_then(Value::as_array).into_iter().flatten())
            .find(|t| js::strict_eq(t.get("id"), grid));
        let Some(tab) = tab else { return (None, 0) };
        let ids: Vec<&Value> =
            tab.get("cells").and_then(Value::as_array).into_iter().flatten().filter_map(|c| c.get("id")).collect();
        let count = tasks_of(&state)
            .iter()
            .filter(|t| ids.iter().any(|id| js::strict_eq(t.get("cellId"), Some(id))) && is_open(t.get("status")))
            .count();
        (tab.get("name").cloned(), count)
    }

    /// resolveCellId: an agent's exact name (case and surrounding space ignored) becomes its cell ID; several matches ask
    /// the user (elicitation) or fail with the candidates; anything else is left to the service.
    async fn resolve_cell_id(&self, value: Option<&Value>) -> R<Option<Value>> {
        let Some(Value::String(text)) = value else { return Ok(value.cloned()) };
        let state = self.a.state();
        if utf16::js_trim(text).is_empty() || find_cell(&state, text).is_some() {
            return Ok(value.cloned());
        }
        let rows = self.exec("list_agents", json!({}), false).await?;
        let rows = rows.as_array().cloned().unwrap_or_default();
        let wanted = utf16::js_trim(text).to_lowercase();
        let matches: Vec<&Value> = rows
            .iter()
            .filter(|r| r.get("name").and_then(Value::as_str).is_some_and(|n| utf16::js_trim(n).to_lowercase() == wanted))
            .collect();
        if matches.len() == 1 {
            return Ok(matches[0].get("cellId").cloned());
        }
        if matches.len() < 2 {
            return Ok(value.cloned());
        }
        // Where it is: the grid's name; an Agent mode thread has none.
        let labelled = |m: &Value, key: &str| {
            let text = js::to_string_opt(m.get(key));
            if js::is_str(m.get("kind"), "thread") {
                return text;
            }
            format!("{text} ({})", js::to_string_opt(m.get("gridName")))
        };
        if let Some(elicit) = &self.ctx.elicit {
            let options: Vec<Value> = matches
                .iter()
                .map(|m| Obj::new().set("const", m.get("cellId").cloned()).put("title", json!(labelled(m, "name"))).value())
                .collect();
            let message =
                self.say("Kilku agentów nazywa się „{name}”. Którego wybrać?", &[("name", utf16::js_trim(text).to_string())]);
            let schema = json!({ "type": "object", "required": ["cellId"], "properties": { "cellId": {
                "type": "string", "title": self.say("Agent", &[]), "oneOf": options } } });
            let answer = elicit(message, schema).await;
            if answer.action == "accept"
                && let Some(Value::String(picked)) = answer.content.as_ref().and_then(|c| c.get("cellId"))
                && matches.iter().any(|m| js::is_str(m.get("cellId"), picked))
            {
                return Ok(Some(Value::String(picked.clone())));
            }
        }
        let list = matches.iter().map(|m| labelled(m, "cellId")).collect::<Vec<_>>().join(", ");
        fail(format!("Ambiguous agent name \"{text}\": {list}. Pass the cell ID from list_agents."))
    }
}

/// The key a prompt ID has in the shown set.
fn id_key(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        other => format!("\u{0}{}", unimux_core::js_json::stringify(other)),
    }
}

/// Map key equality (SameValueZero) for the primitive grid IDs.
fn same_value_zero(a: Option<&Value>, b: Option<&Value>) -> bool {
    js::strict_eq(a, b)
}

/// For tests and the check build: a [`CallCtx`] without elicitation or progress.
pub fn plain_ctx(cell: &str, task: bool) -> CallCtx {
    CallCtx {
        cell: cell.to_string(),
        client: McpClientKind::Claude,
        cancel: CancellationToken::new(),
        elicit: None,
        progress: None,
        progress_every: Duration::from_millis(catalog::PROGRESS_EVERY_MS),
        task,
    }
}
