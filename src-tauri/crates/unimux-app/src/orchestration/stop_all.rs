//! Stopping every agent another agent started, threads and cells (`chat:stopAll`), also one that is only about to start. What
//! the user started goes on, without the messages that agents sent there.

use std::collections::BTreeMap;
use std::sync::Arc;

use serde_json::{Value, json};
use unimux_chat::ChatService;
use unimux_ipc::Scope;
use unimux_mcp::AutomationService;
use unimux_mcp::service::{model, spawn_log};

use crate::chat_wiring::chat_if_running;
use crate::context::AppContext;

/// Stops them and answers how many. Every project that lost agents gets an Activity entry.
pub async fn stop_all(ctx: &Arc<AppContext>) -> usize {
    // A killed terminal sends no exit of its own: the window of the cell shows that it ended.
    let ended = |cell: &str| {
        if !ctx.cells.is_alive(cell) {
            ctx.events.emit(Scope::Cell(cell.to_string()), "cell:stopped", vec![json!(cell)]);
        }
    };
    stop(ctx, chat_if_running(ctx), crate::commands::mcp::automation(), ended).await
}

/// `ended` hears every cell it stopped.
async fn stop(
    ctx: &AppContext,
    chat: Option<Arc<ChatService>>,
    automation: Option<Arc<AutomationService>>,
    ended: impl Fn(&str),
) -> usize {
    let threads = async {
        let Some(chat) = chat else { return (0, Vec::new()) };
        let starting = chat.agent_starting();
        let projects: Vec<String> =
            chat.agent_started().into_iter().chain(chat.asked_by_agents()).map(|t| t.project_id).chain(starting).collect();
        (chat.stop_agent_started().await, projects)
    };
    let cells = async {
        let Some(automation) = automation else { return (0, Vec::new()) };
        let mut cells = automation.agent_unstarted_cells();
        let held_back = automation.hold_back_unstarted_cells();
        cells.extend(automation.agent_started_cells());
        // A terminal may take its time to end; what its agent does with a program or the browser ends now.
        if let Some(attended) = crate::attended::of(ctx) {
            cells.iter().for_each(|cell| attended.stop_chat(cell));
        }
        let state = ctx.state.get();
        let projects = cells.iter().filter_map(|c| model::find(&state, c)).map(|(p, ..)| model::id(&p).to_string()).collect();
        let (held_back, stopped) = futures::join!(held_back, automation.stop_agent_started_cells());
        let stopped = held_back + stopped;
        if stopped > 0 {
            cells.iter().for_each(|c| ended(c));
        }
        (stopped, projects)
    };
    let (threads, cells) = futures::join!(threads, cells);
    let mut lost: BTreeMap<String, usize> = BTreeMap::new();
    for project in [&threads, &cells].into_iter().filter(|(stopped, _)| *stopped > 0).flat_map(|(_, projects)| projects) {
        *lost.entry(project.clone()).or_default() += 1;
    }
    log_stopped(ctx, &lost);
    threads.0 + cells.0
}

fn log_stopped(ctx: &AppContext, lost: &BTreeMap<String, usize>) {
    if lost.is_empty() {
        return;
    }
    let log = |s: &Value| {
        let mut next = s.clone();
        for (project, count) in lost {
            model::log(&mut next, project, spawn_log::STOPPED_ALL, &count.to_string(), None, unimux_core::time::now_ms());
        }
        Ok(next)
    };
    let _ = ctx.state.change(log, None, false);
}

#[cfg(test)]
mod tests {
    use futures::future::BoxFuture;
    use parking_lot::Mutex;
    use unimux_chat::testing::{FakeDeps, ScriptStep, ScriptedFactory, input};
    use unimux_chat::{AdapterCaps, StartThreadRequest, ThreadFilter, ThreadStatus, TurnOrigin};
    use unimux_core::dev_overrides::DevOverrides;
    use unimux_mcp::service::AutomationDeps;
    use unimux_providers::ProviderId;

    use super::*;
    use crate::chat_wiring::tests::test_context_with;

    /// Cells whose terminal runs until it is stopped.
    #[derive(Default)]
    struct Cells(Mutex<Vec<String>>);

    impl AutomationDeps for Cells {
        fn create_worktree(&self, _: &str, _: &str) -> BoxFuture<'static, Result<Value, String>> {
            Box::pin(async { Err("no".into()) })
        }
        fn remove_worktree(&self, _: &str, _: &Value) -> BoxFuture<'static, Result<(), String>> {
            Box::pin(async { Ok(()) })
        }
        fn start_cells(&self, _: &[String]) {}
        fn stop_cells(&self, ids: Vec<String>) -> Option<BoxFuture<'static, ()>> {
            self.0.lock().extend(ids);
            Some(Box::pin(async {}))
        }
        fn is_cell_running(&self, cell: &str) -> Option<bool> {
            Some(!self.0.lock().iter().any(|c| c == cell))
        }
        fn deliver(&self, _: &str, _: &str) -> BoxFuture<'static, Result<(), String>> {
            Box::pin(async { Ok(()) })
        }
    }

    fn state() -> Value {
        let project = |id: &str, cells: &[&str]| {
            let cells: Vec<Value> = cells.iter().map(|c| json!({ "id": c, "profileId": "claude" })).collect();
            json!({ "id": id, "name": id, "path": "/p", "archive": [], "tabs": [{ "id": format!("g-{id}"), "name": "G", "cells": cells }] })
        };
        json!({ "version": 1, "projects": [project("p1", &["mine", "a"]), project("p2", &["b", "c"]), project("p3", &["d"])],
            "profiles": [{ "id": "claude", "name": "Claude", "cli": "claude" }],
            "automation": { "paused": false, "tasks": [], "messages": [], "events": [] }, "settings": {} })
    }

    /// The Activity entries: the project and the count.
    fn logged(ctx: &AppContext) -> Vec<(String, String)> {
        let state = ctx.state.get();
        let events = model::list(&state["automation"], "events").iter().filter(|e| e["action"] == spawn_log::STOPPED_ALL);
        let text = |v: &Value| v.as_str().unwrap().to_string();
        let mut found: Vec<_> = events.map(|e| (text(&e["projectId"]), text(&e["detail"]))).collect();
        found.sort();
        found
    }

    #[tokio::test]
    async fn stop_all_without_agent_mode_stops_cells_and_logs() {
        let ctx = test_context_with(DevOverrides::default(), state());
        assert_eq!(stop_all(&ctx).await, 0);
        assert!(ctx.chat.get().is_none(), "stop-all must not create the chat service");
        assert!(logged(&ctx).is_empty());

        let service = AutomationService::with_defaults(ctx.state.clone(), Arc::new(Cells::default()));
        service.note_agent_started(["a", "b", "c", "gone"].map(String::from).to_vec());
        let ended = Mutex::new(Vec::new());
        let note = |cell: &str| ended.lock().push(cell.to_string());
        assert_eq!(stop(&ctx, None, Some(service.clone()), note).await, 3);
        assert_eq!(*ended.lock(), ["a", "b", "c"]);
        assert_eq!(logged(&ctx), [("p1".into(), "1".into()), ("p2".into(), "2".into())]);
        assert_eq!(stop(&ctx, None, Some(service), note).await, 0);
        assert_eq!(logged(&ctx).len(), 2);
    }

    #[tokio::test]
    async fn stop_all_covers_a_cell_that_did_not_start_yet() {
        let ctx = test_context_with(DevOverrides::default(), state());
        let cells = Arc::new(Cells::default());
        // The window did not start it yet.
        cells.0.lock().push("b".into());
        let service = AutomationService::with_defaults(ctx.state.clone(), cells);
        service.note_agent_started(vec!["a".into(), "b".into()]);
        let ended = Mutex::new(Vec::new());
        let note = |cell: &str| ended.lock().push(cell.to_string());
        assert_eq!(stop(&ctx, None, Some(service.clone()), note).await, 2);
        assert_eq!(*ended.lock(), ["b", "a"]);
        assert_eq!(logged(&ctx), [("p1".into(), "1".into()), ("p2".into(), "1".into())]);
        assert!(service.is_held_back("b") && !service.is_held_back("a"));
        assert_eq!(stop(&ctx, None, Some(service), note).await, 0);
    }

    /// The terminal may take its time to end; what its agent does with a program ends at once, and it gets no other yes.
    #[tokio::test]
    async fn stop_all_stops_the_control_of_the_cells() {
        let features = Some("agentMode=on,computerControl=on".into());
        let ctx = test_context_with(DevOverrides { features, ..DevOverrides::default() }, state());
        crate::control::start(&ctx);
        let control = crate::control::of(&ctx).unwrap();
        let cells = Arc::new(Cells::default());
        // The window did not start it yet.
        cells.0.lock().push("b".into());
        let service = AutomationService::with_defaults(ctx.state.clone(), cells);
        service.note_agent_started(vec!["a".into(), "b".into()]);
        assert_eq!(stop(&ctx, None, Some(service), |_| {}).await, 2);
        assert_eq!(["mine", "a", "b", "c"].map(|cell| control.control.is_stopped(cell)), [false, true, true, false]);
    }

    #[tokio::test]
    async fn stop_all_counts_threads_and_cells_of_a_project_together() {
        let ctx = test_context_with(DevOverrides::default(), state());
        let factory = ScriptedFactory::new(AdapterCaps::all());
        let deps = FakeDeps::default().with_project_root("p1", &ctx.data_dir);
        let chat = ChatService::with_factory(Arc::new(deps), ctx.data_dir.clone(), factory.clone());
        let start = |origin| {
            factory.push_turn(vec![ScriptStep::Hold]);
            chat.start(StartThreadRequest {
                project_id: "p1".into(),
                provider: ProviderId::new("claude"),
                origin,
                initial_message: Some(input("work")),
                ..Default::default()
            })
        };
        let mine = start(None).await.unwrap().id;
        let child = start(Some(TurnOrigin::Agent)).await.unwrap().id;
        let service = AutomationService::with_defaults(ctx.state.clone(), Arc::new(Cells::default()));
        service.note_agent_started(vec!["a".into(), "d".into()]);
        assert_eq!(stop(&ctx, Some(chat.clone()), Some(service), |_| {}).await, 3);
        assert_eq!(logged(&ctx), [("p1".into(), "2".into()), ("p3".into(), "1".into())]);
        let threads = chat.list(&ThreadFilter::default());
        let status = |id| threads.iter().find(|t| t.id == id).unwrap().status;
        assert_eq!(status(child), ThreadStatus::Stopped);
        assert_ne!(status(mine), ThreadStatus::Stopped);
    }
}
