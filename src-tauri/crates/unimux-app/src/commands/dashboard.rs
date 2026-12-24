//! Commands of the `dashboard` domain (dashboard:*): owned by plan 11 (dashboard).
//!
//! With the `dashboard` switch off `dashboard:get` answers an empty read-only dashboard, every change is refused, no page
//! has an address and nothing is started. What the user may change is decided by `apply_change`, not here.

use std::sync::{Arc, Weak};

use serde_json::{Value, json};
use unimux_agents::hooks::route::find_cell;
use unimux_chat::ThreadFilter;
use unimux_core::features::FeatureId;
use unimux_core::i18n::translate;
use unimux_dashboard::model::{OwnerKind, empty_dashboard};
use unimux_dashboard::{Actor, Change, Dashboard, ReadOnlyCause, Refusal};
use unimux_ipc::{Call, IpcError, RouterBuilder};
use unimux_routines::{Routine, RoutineTarget};

use crate::catalog_wiring::ensure_catalog;
use crate::chat_wiring::ensure_chat;
use crate::commands::os::language;
use crate::context::AppContext;
use crate::dashboard::DashboardService;
use crate::dashboard::actor::{routine_of, routine_thread};
use crate::routines::RoutineService;

/// The longest request about a card or page, in characters (`ASK_AGENT_MAX` in dashboard.ts).
const ASK_MAX: usize = 2_000;
const ASK_PROMPT: &str = "Zmień proszę kartę pulpitu \"{title}\" (id: {cardId}) narzędziem dashboard. Moja prośba: {request}";
const ASK_PAGE_PROMPT: &str =
    "Zmień proszę stronę pulpitu \"{title}\" (id: {pageId}) narzędziem dashboard. Moja prośba: {request}";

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

const OWNER_GONE: &str = "ownerGone";

/// A card or page the user asks its owner about.
struct Asked {
    title: String,
    owner_kind: OwnerKind,
    owner_id: String,
    project_id: Option<String>,
    prompt: &'static str,
    /// The name of its ID in the prompt.
    id_key: &'static str,
}

fn asked_about(dashboard: Dashboard, id: &str) -> Option<Asked> {
    let card = dashboard.cards.into_iter().find(|card| card.id == id).map(|card| Asked {
        title: card.title,
        owner_kind: card.owner_kind,
        owner_id: card.owner_id,
        project_id: card.project_id,
        prompt: ASK_PROMPT,
        id_key: "cardId",
    });
    let page = dashboard.pages.into_iter().find(|page| page.id == id).map(|page| Asked {
        title: page.title,
        owner_kind: page.owner_kind,
        owner_id: page.owner_id,
        project_id: page.project_id,
        prompt: ASK_PAGE_PROMPT,
        id_key: "pageId",
    });
    card.or(page)
}

/// The `AskTarget` of dashboard.ts: where the owner of a card or page reads a request, or why there is no such place: `ownerGone`, or
/// `agentModeOff` for one that may still be there.
fn ask_target(ctx: &Arc<AppContext>, state: &Value, asked: &Asked) -> Result<Value, &'static str> {
    let id = &asked.owner_id;
    if let Some(routine) = routine_of(asked.owner_kind, id) {
        return routine_target(ctx, state, routine);
    }
    if asked.owner_kind == OwnerKind::Cell {
        return find_cell(state, id).map(|_| json!({ "kind": "cell", "cellId": id })).ok_or(OWNER_GONE);
    }
    if !ctx.features.on(FeatureId::AgentMode) {
        return Err("agentModeOff");
    }
    if asked.owner_kind == OwnerKind::Thread {
        let threads = ensure_chat(ctx).list(&ThreadFilter { include_archived: true, ..Default::default() });
        let known = threads.iter().any(|t| t.id.0 == *id);
        return known.then(|| json!({ "kind": "thread", "threadId": id })).ok_or(OWNER_GONE);
    }
    let project = asked.project_id.as_deref().ok_or(OWNER_GONE)?;
    let known = state["projects"].as_array().is_some_and(|projects| projects.iter().any(|p| p["id"] == project));
    // Without its definition no thread of the agent starts.
    let known = known && ensure_catalog(ctx).read_agent(id).is_ok();
    known.then(|| json!({ "kind": "agent", "agentRef": id, "projectId": project })).ok_or(OWNER_GONE)
}

/// Where a routine reads a request: in its newest cell that is still there, or its newest thread. What it starts now comes first,
/// the other is of the time before the user changed that.
fn routine_target(ctx: &Arc<AppContext>, state: &Value, routine: &str) -> Result<Value, &'static str> {
    let engine = RoutineService::if_any(ctx).map(|service| service.engine.clone());
    let cells = engine.as_ref().map(|engine| engine.cells_of(routine)).unwrap_or_default();
    let cell = cells.iter().find(|cell| find_cell(state, cell).is_some()).map(|cell| json!({ "kind": "cell", "cellId": cell }));
    let is_in_cells = |r: &Routine| r.id == routine && matches!(r.target, RoutineTarget::Cell { .. });
    let in_cells = engine.is_some_and(|engine| engine.list().iter().any(is_in_cells));
    if in_cells && let Some(cell) = cell {
        return Ok(cell);
    }
    let on = ctx.features.on(FeatureId::AgentMode);
    let threads = || ensure_chat(ctx).list(&ThreadFilter { include_archived: true, ..Default::default() });
    let thread = if on { routine_thread(threads(), routine) } else { None };
    let thread = thread.map(|thread| json!({ "kind": "thread", "threadId": thread.id.0 }));
    thread.or(cell).ok_or(if on || in_cells { OWNER_GONE } else { "agentModeOff" })
}

/// The `AskAgentResult` of dashboard.ts. The prompt holds the user's words and what names the card or page, never its content.
fn ask_agent(ctx: &Arc<AppContext>, id: &str, text: &str) -> Value {
    let refused = |reason: &str| json!({ "ok": false, "reason": reason });
    let request = text.trim();
    if request.is_empty() || request.chars().count() > ASK_MAX {
        return refused("empty");
    }
    let dashboard = DashboardService::get_or_start(ctx).map(|service| service.snapshot());
    let Some(asked) = dashboard.and_then(|dashboard| asked_about(dashboard, id)) else {
        return refused("unknownCard");
    };
    let state = ctx.state.get();
    let target = match ask_target(ctx, &state, &asked) {
        Ok(target) => target,
        Err(reason) => return refused(reason),
    };
    // An agent wrote the title, and the prompt is pasted into a terminal.
    let title = asked.title.replace(char::is_control, " ");
    let params = [("title", title.as_str()), (asked.id_key, id), ("request", request)];
    json!({ "ok": true, "target": target, "prompt": translate(&language(&state), asked.prompt, &params) })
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
    r.invoke("dashboard:refresh", move |call| {
        let weak = weak.clone();
        async move {
            let id: String = call.arg_as(0)?;
            run(&weak, &call, move |service| json!({ "ok": service.is_some_and(|s| s.refresh_now(&id)) })).await
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("dashboard:scripts", move |call| {
        let weak = weak.clone();
        async move { run(&weak, &call, |service| json!(service.map(|s| s.scripts()).unwrap_or_default())).await }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("dashboard:askAgent", move |call| {
        let weak = weak.clone();
        async move {
            let (id, text): (String, String) = (call.arg_as(0)?, call.arg_as(1)?);
            let ctx = weak.upgrade().ok_or_else(|| call.fail("The app is closing."))?;
            let done = tokio::task::spawn_blocking(move || ask_agent(&ctx, &id, &text)).await;
            done.map_err(|_| call.fail("the dashboard stopped"))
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
