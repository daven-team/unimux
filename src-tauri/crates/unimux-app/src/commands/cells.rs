//! W7 commands and wiring of the core cell bookkeeping: `cell:runtime` (a window's StatusTracker reports a cell's status) and
//! the taskbar view's inputs (index.ts `createTaskbar` deps and its callers). The bookkeeping itself is in crate::cells.
//!
//! `cell:entered(cellId, byUser)` (1.3.0): a text was sent to the agent of a cell; see [`crate::control::ControlService::entered`].
//! `cell:interrupted(cellId)` (1.3.0): the user broke its turn off; see [`crate::control::ControlService::broken_off`].
//! `cell:draft(cellId, draft)` and `cell:signals(cellId, look?)` (1.3.0): see [`crate::cells::CellSignals`]. A page that takes
//! the terminal over asks without `look`, and hears then what the CLI said since the last page.
//!
//! `cell:runtime(cellId, status, reason?, hooked?, cliEnded?, exitCode?)`, as the 1.1.4 handler:
//! 1. a detached window's report reaches the main window as `detach:status` (relayCellStatus);
//! 2. a known status counts for the taskbar (the reason only when it is one of the known reasons), keyed by the reporting
//!    window so a reload of that window forgets it;
//! 3. for a cell that exists in a grid and runs, the observers hear it (hookWatch H2, CLI ends P3 / M3, automation M3).

use std::sync::Arc;

use serde_json::Value;
use unimux_agents::hooks::HookSignal;
use unimux_agents::hooks::route::find_cell;
use unimux_ipc::RouterBuilder;
use unimux_ipc::route::detached_label;
use unimux_platform::taskbar::{CellRuntime, Taskbar, is_cell_status, is_status_reason};

use crate::cells::{CellSignals, parse_runtime};
use crate::context::AppContext;

pub fn register(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    let c = ctx.clone();
    r.send("cell:runtime", move |call| {
        let c = c.clone();
        async move { runtime(&c, &call.caller.label, &call.args) }
    });
    let c = Arc::downgrade(ctx);
    r.send("cell:draft", move |call| {
        let c = c.clone();
        async move {
            let (Some(c), Some(cell)) = (c.upgrade(), call.arg(0).as_str()) else { return };
            if c.cells.is_alive(cell) {
                c.cells.set_draft(cell, call.arg(1) == &Value::Bool(true));
            }
        }
    });
    let c = Arc::downgrade(ctx);
    r.send("cell:entered", move |call| {
        let c = c.clone();
        async move {
            let (Some(c), Some(cell)) = (c.upgrade(), call.arg(0).as_str()) else { return };
            let is_users = call.arg(1) == &Value::Bool(true);
            if is_users {
                c.pauses.user_wrote(cell);
            }
            if let Some(control) = crate::control::of(&c).filter(|_| c.cells.is_alive(cell)) {
                control.entered(cell, is_users);
            }
        }
    });
    let c = Arc::downgrade(ctx);
    r.send("cell:interrupted", move |call| {
        let c = c.clone();
        async move {
            let (Some(c), Some(cell)) = (c.upgrade(), call.arg(0).as_str()) else { return };
            if let Some(control) = crate::control::of(&c) {
                control.broken_off(cell);
            }
        }
    });
    let c = Arc::downgrade(ctx);
    r.invoke("cell:signals", move |call| {
        let c = c.clone();
        async move {
            let look = call.arg(1) == &Value::Bool(true);
            let known = c.upgrade().zip(call.arg(0).as_str()).and_then(|(c, cell)| {
                if look { c.cells.signals(cell).map(CellSignals::without_missed) } else { c.cells.take_over(cell) }
            });
            Ok(serde_json::json!(known))
        }
    });
    // Nobody hears a hook while the page of a cell is gone: loaded again, crashed, or not there yet in another window.
    let c = Arc::downgrade(ctx);
    ctx.lifecycle.on_page_gone(move |label| {
        if let Some(c) = c.upgrade() {
            page_left(&c, label);
        }
    });
    let c = Arc::downgrade(ctx);
    ctx.detached.hooks().on_page_gone.push(Arc::new(move |id: &str, _closed: bool| {
        if let Some(c) = c.upgrade() {
            page_left(&c, &detached_label(id));
        }
    }));
    let c = Arc::downgrade(ctx);
    ctx.detached.hooks().on_route.push(Arc::new(move |cell: &str, _window: Option<&str>| {
        if let Some(c) = c.upgrade() {
            c.cells.page_left(|left| left == cell);
        }
    }));
    let c = Arc::downgrade(ctx);
    ctx.hooks.observe(move |signal| {
        let Some(c) = c.upgrade() else { return };
        match signal {
            HookSignal::Hook { cell, event, info } if c.cells.is_alive(cell) => c.cells.cli_hook(cell, event, info.as_ref()),
            HookSignal::SessionStart { cell, .. } if c.cells.is_alive(cell) => c.cells.cli_hook(cell, "session", None),
            HookSignal::CliExit { cell, .. } => c.cells.cli_ended(cell),
            _ => {}
        }
    });
}

/// The label of the window that shows a cell.
fn window_of(ctx: &AppContext, cell: &str) -> String {
    ctx.events.owners().get(cell).map_or_else(|| "main".to_string(), |id| detached_label(id))
}

fn page_left(ctx: &AppContext, label: &str) {
    ctx.cells.page_left(|cell| window_of(ctx, cell) == label);
}

/// One `cell:runtime` report from the window `label`.
pub fn runtime(ctx: &AppContext, label: &str, args: &[Value]) {
    report(ctx, ctx.os.get().map(|os| &os.taskbar), label, args);
}

fn report(ctx: &AppContext, taskbar: Option<&Arc<Taskbar>>, label: &str, args: &[Value]) {
    let null = Value::Null;
    ctx.detached.relay_cell_status(label, args.first().unwrap_or(&null), args.get(1).unwrap_or(&null));
    let Some(report) = parse_runtime(args) else { return };
    if is_cell_status(&report.status)
        && let Some(taskbar) = taskbar
    {
        let reason = report.reason.as_deref().filter(|r| is_status_reason(r));
        taskbar.status(&report.cell, CellRuntime::new(&report.status, reason), Some(&ctx.detached.sender_window(label)));
    }
    if find_cell(&ctx.state.get(), &report.cell).is_none() || !ctx.cells.is_alive(&report.cell) {
        return;
    }
    ctx.cells.runtime_report(&report, window_of(ctx, &report.cell) == label);
}

/// The taskbar's inputs besides the statuses (index.ts): a cell that is forgotten no longer counts (`taskbar.forget` in
/// forgetCell), a change of the grids, mutes, profiles or alert settings recomputes the view (`taskbar.invalidate`), a
/// reload of the main page forgets what it reported (`did-start-loading` -> `forgetWindow('main')`), a detached window's
/// page going away forgets that window's reports (`rendererGone(window)`), and showing the main window shows the view again
/// (`win.on('show')` -> `reapply`). Called by commands::os::register once the taskbar exists.
pub fn wire_taskbar(ctx: &Arc<AppContext>, taskbar: &Arc<Taskbar>) {
    let t = Arc::downgrade(taskbar);
    ctx.cells.on_forget_unless_alive("taskbar", move |cell| {
        if let Some(t) = t.upgrade() {
            t.forget(cell);
        }
    });
    let t = Arc::downgrade(taskbar);
    ctx.cells.on_state_changed("taskbar", move |previous, next| {
        let changed = |key: &str| previous.get(key) != next.get(key);
        fn alerts(v: &Value) -> Option<&Value> {
            v.get("settings").and_then(|s| s.get("alerts"))
        }
        if (changed("projects") || changed("profiles") || alerts(previous) != alerts(next))
            && let Some(t) = t.upgrade()
        {
            t.invalidate();
        }
    });
    let t = Arc::downgrade(taskbar);
    ctx.on_main_page_started(move || {
        if let Some(t) = t.upgrade() {
            t.forget_window("main");
        }
    });
    let t = Arc::downgrade(taskbar);
    ctx.detached.hooks().on_page_gone.push(Arc::new(move |window: &str, _closed: bool| {
        if let Some(t) = t.upgrade() {
            t.forget_window(window);
        }
    }));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cells::{CellReport, PROMPT_SENT, test_ctx};
    use parking_lot::Mutex;
    use serde_json::json;
    use unimux_platform::taskbar::TaskbarDeps;
    use unimux_platform::timers::ManualScheduler;

    fn grid(cells: Value, archive: Value) -> Value {
        json!({
            "version": 1,
            "profiles": [{ "id": "cl", "cli": "claude" }, { "id": "sh", "cli": "shell" }],
            "settings": { "alerts": { "taskbarBadge": true } },
            "projects": [{ "id": "p1", "tabs": [{ "id": "t1", "cells": cells }], "archive": archive }],
        })
    }

    /// Replaces the first tab's cells (and the archive) the way a renderer edit or MCP would.
    fn set_cells(ctx: &AppContext, cells: Value, archive: Value) {
        ctx.state
            .change(
                |s| {
                    let mut next = s.clone();
                    next["projects"][0]["tabs"][0]["cells"] = cells;
                    next["projects"][0]["archive"] = archive;
                    Ok(next)
                },
                None,
                false,
            )
            .unwrap();
    }

    #[test]
    fn a_closed_cell_loses_its_codex_mark_always_and_its_hook_nonce_only_without_a_process() {
        let (_dir, ctx, _router) =
            test_ctx(grid(json!([{ "id": "w7-run", "profileId": "cl" }, { "id": "w7-gone", "profileId": "cl" }]), json!([])));
        for cell in ["w7-run", "w7-gone"] {
            ctx.hooks.server.renew_nonce(cell);
        }
        ctx.cells.set_alive("w7-run", true);
        assert!(ctx.hooks.is_alive("w7-run"), "the hook routing reads the alive cells");
        set_cells(&ctx, json!([]), json!([]));
        assert!(ctx.hooks.server.nonce("w7-run").is_some(), "a process that still runs keeps its hook settings");
        assert_eq!(ctx.hooks.server.nonce("w7-gone"), None);
        ctx.saver.stop();
    }

    #[test]
    fn the_mcp_token_of_a_team_cell_ends_when_it_leaves_the_grids() {
        let (_dir, ctx, _router) = test_ctx(grid(
            json!([{ "id": "w7-lead", "profileId": "cl", "role": "lead" }, { "id": "w7-dev", "profileId": "cl", "role": "dev" }]),
            json!([]),
        ));
        let server = crate::commands::mcp::server().unwrap();
        server.issue_token("w7-lead");
        server.issue_token("w7-dev");
        // The lead is archived (it stays in the state), the developer stays.
        set_cells(
            &ctx,
            json!([{ "id": "w7-dev", "profileId": "cl", "role": "dev" }]),
            json!([{ "id": "t0", "cells": [{ "id": "w7-lead", "profileId": "cl", "role": "lead" }] }]),
        );
        assert_eq!(server.connection("w7-lead"), unimux_mcp::server::Connection::Off);
        assert_eq!(server.connection("w7-dev"), unimux_mcp::server::Connection::Waiting);
        ctx.saver.stop();
    }

    /// A darwin taskbar wired to the app: runtime reports count for running agent cells, a reload of the main page forgets
    /// what it reported, an unknown reason is no attention, a mute recomputes the badge, a forgotten cell no longer counts,
    /// and a change of `settings.alerts` or of the profiles recomputes it too (index.ts:806).
    #[test]
    fn the_taskbar_follows_reports_reloads_removals_and_mutes() {
        let cells = json!([
            { "id": "w7-a", "profileId": "cl" },
            { "id": "w7-b", "profileId": "cl" },
            { "id": "w7-sh", "profileId": "sh" },
        ]);
        let (_dir, ctx, _router) = test_ctx(grid(cells, json!([])));
        let calls: Arc<Mutex<Vec<String>>> = Arc::default();
        let sched = Arc::new(ManualScheduler::default());
        let (c, s1, s2, a) = (calls.clone(), ctx.clone(), ctx.clone(), ctx.clone());
        let taskbar = Taskbar::new(TaskbarDeps {
            platform: "darwin".into(),
            // The app's own reading of the grids: a cell is an agent unless its profile's CLI is the shell.
            cells: Box::new(move || crate::commands::os::taskbar_cells(&s1.state.get())),
            alive: Box::new(move || a.cells.alive_set()),
            taskbar_badge: Box::new(move || s2.state.get()["settings"]["alerts"]["taskbarBadge"] == true),
            set_dock_badge: Box::new(move |t| c.lock().push(t.to_string())),
            scheduler: sched.clone(),
        });
        wire_taskbar(&ctx, &taskbar);
        let attention = |cell: &str| vec![json!(cell), json!("waiting"), json!("attention")];
        for cell in ["w7-a", "w7-b", "w7-sh"] {
            ctx.cells.set_alive(cell, true);
            report(&ctx, Some(&taskbar), "main", &attention(cell));
        }
        sched.fire();
        assert_eq!(taskbar.view(), "2", "two agents wait for the user, the shell never counts");
        // A reload of the main page forgets its reports until it reports again.
        ctx.main_page_started();
        sched.fire();
        assert_eq!(taskbar.view(), "");
        report(&ctx, Some(&taskbar), "main", &attention("w7-b"));
        report(&ctx, Some(&taskbar), "main", &[json!("w7-a"), json!("waiting"), json!("bogus")]);
        sched.fire();
        assert_eq!(taskbar.view(), "1", "an unknown reason is not attention");
        // A mute recomputes the view (a state change of the projects).
        set_cells(
            &ctx,
            json!([{ "id": "w7-a", "profileId": "cl" }, { "id": "w7-b", "profileId": "cl", "muted": true }]),
            json!([]),
        );
        sched.fire();
        assert_eq!(taskbar.view(), "");
        report(&ctx, Some(&taskbar), "main", &attention("w7-a"));
        sched.fire();
        assert_eq!(taskbar.view(), "1");
        // The cell closed for good after its process ended: forgotten, it no longer counts.
        ctx.cells.set_alive("w7-a", false);
        set_cells(&ctx, json!([{ "id": "w7-b", "profileId": "cl", "muted": true }]), json!([]));
        sched.fire();
        assert_eq!(taskbar.view(), "");
        assert_eq!(*calls.lock(), vec!["2", "", "1", "", "1", ""]);
        // One agent waits again.
        ctx.cells.set_alive("w7-a", true);
        set_cells(
            &ctx,
            json!([{ "id": "w7-a", "profileId": "cl" }, { "id": "w7-b", "profileId": "cl", "muted": true }]),
            json!([]),
        );
        report(&ctx, Some(&taskbar), "main", &attention("w7-a"));
        sched.fire();
        assert_eq!(taskbar.view(), "1");
        // Turning the setting off recomputes the view (only `settings.alerts` changes), turning it on shows the badge again.
        let set_state = |edit: &dyn Fn(&mut Value)| {
            ctx.state
                .change(
                    |s| {
                        let mut next = s.clone();
                        edit(&mut next);
                        Ok(next)
                    },
                    None,
                    false,
                )
                .unwrap();
        };
        set_state(&|s| s["settings"]["alerts"]["taskbarBadge"] = json!(false));
        sched.fire();
        assert_eq!(taskbar.view(), "", "the badge setting is off");
        set_state(&|s| s["settings"]["alerts"]["taskbarBadge"] = json!(true));
        sched.fire();
        assert_eq!(taskbar.view(), "1");
        // A profile change alone (its CLI becomes the shell) recomputes it: the cell is no agent any more.
        set_state(&|s| s["profiles"][0]["cli"] = json!("shell"));
        sched.fire();
        assert_eq!(taskbar.view(), "", "a shell cell never counts");
        set_state(&|s| s["profiles"][0]["cli"] = json!("claude"));
        sched.fire();
        assert_eq!(taskbar.view(), "1");
        assert_eq!(*calls.lock(), vec!["2", "", "1", "", "1", "", "1", "", "1", "", "1"]);
        ctx.saver.stop();
    }

    #[test]
    fn runtime_observers_hear_cells_that_exist_and_run_only() {
        let (_dir, ctx, router) = test_ctx(grid(json!([{ "id": "w7-r", "profileId": "cl" }]), json!([])));
        let heard: Arc<Mutex<Vec<CellReport>>> = Arc::default();
        let h = heard.clone();
        ctx.cells.on_runtime("test", move |r| h.lock().push(r.clone()));
        let caller = unimux_ipc::Caller::new("main", "http://tauri.localhost/index.html");
        let send = |args: Vec<Value>| {
            let call = unimux_ipc::Call::new("cell:runtime", caller.clone(), args);
            tauri::async_runtime::block_on(router.run_send(call));
        };
        send(vec![json!("w7-r"), json!("working"), Value::Null, json!(true)]);
        assert!(heard.lock().is_empty(), "no process runs");
        ctx.cells.set_alive("w7-r", true);
        ctx.cells.set_alive("w7-other", true);
        send(vec![json!("w7-other"), json!("working")]);
        send(vec![json!("w7-r"), json!("exited"), Value::Null, json!(true), json!(true), json!(0)]);
        send(vec![json!(5), json!("working")]);
        assert_eq!(heard.lock().len(), 1, "a cell outside the grids is not heard");
        let r = heard.lock()[0].clone();
        assert!(r.hooked && r.cli_ended && r.exit_code == Some(0) && r.status == "exited");
        ctx.saver.stop();
    }

    /// 1.3.0: a page that is loaded again, crashed or shows the cell only now would never hear what the CLI said meanwhile.
    #[test]
    fn a_page_that_takes_a_cell_over_hears_what_nobody_heard() {
        let (_dir, ctx, router) = test_ctx(grid(json!([{ "id": "w7-m", "profileId": "cl" }]), json!([])));
        let heard: Arc<Mutex<Vec<String>>> = Arc::default();
        let h = heard.clone();
        ctx.cells.on_runtime("test", move |r| h.lock().push(r.status.clone()));
        let caller = unimux_ipc::Caller::new("main", "http://tauri.localhost/index.html");
        let ask = |look: bool| {
            let call = unimux_ipc::Call::new("cell:signals", caller.clone(), vec![json!("w7-m"), json!(look)]);
            match tauri::async_runtime::block_on(router.invoke(call)).unwrap() {
                unimux_ipc::Reply::Json(known) => known,
                _ => panic!("no JSON"),
            }
        };
        let hook = |event: &str, info: Value| {
            ctx.hooks.route(&ctx, HookSignal::Hook { cell: "w7-m".into(), event: event.into(), info: Some(info) });
        };
        let says = |label: &str, status: &str, reason: Option<&str>| {
            runtime(&ctx, label, &[json!("w7-m"), json!(status), json!(reason), json!(true)]);
        };
        ctx.cells.set_alive("w7-m", true);
        ctx.cells.cli_starts("w7-m", false, false);
        hook("prompt", json!({}));
        says("main", "working", None);
        assert_eq!(ask(false).get("missed"), None, "the page is there");
        says("main", "working", None);
        assert_eq!(*heard.lock(), ["working"], "the page repeats what it was given");

        let gone: [(&str, &dyn Fn()); 3] = [
            ("loaded again", &|| crate::lifecycle::page_load(&ctx, "main", false)),
            ("crashed", &|| crate::lifecycle::renderer_gone(&ctx, "main", "crashed", 1)),
            ("moved", &|| {
                for hook in ctx.detached.hooks().on_route.clone() {
                    hook("w7-m", None);
                }
            }),
        ];
        for (how, gone) in gone {
            gone();
            for _ in 0..200 {
                hook("busy", json!({ "tool": "Read" }));
            }
            hook("notify", json!({ "need": "permission" }));
            let look = ask(true);
            assert_eq!((&look["status"], look.get("missed")), (&json!("working"), None), "{how}: a look takes nothing");
            let missed = ask(false)["missed"].as_array().cloned().unwrap_or_default();
            assert!(missed.len() <= 64, "{how}");
            assert_eq!(missed.last(), Some(&json!({ "event": "notify", "info": { "need": "permission" } })), "{how}");
            hook("busy", json!({}));
            assert_eq!(ask(false).get("missed"), None, "{how}: the page hears it itself now");
        }

        // The window that lets the cell go still says something.
        for hook in ctx.detached.hooks().on_route.clone() {
            hook("w7-m", Some("w1"));
        }
        ctx.events.set_owners([("w7-m".to_string(), "w1".to_string())].into());
        hook("stop", json!({}));
        says("main", "working", None);
        assert_eq!(ask(false)["missed"][0]["event"], "stop");
        crate::lifecycle::page_load(&ctx, "main", false);
        hook("prompt", json!({}));
        assert_eq!(ask(false).get("missed"), None, "the page of another window went");
        ctx.saver.stop();
    }

    /// 1.3.0: what a window that takes a terminal over hears of its CLI.
    #[test]
    fn the_signals_of_a_cli_outlive_the_window_that_heard_them() {
        let (_dir, ctx, router) = test_ctx(grid(json!([{ "id": "w7-s", "profileId": "cl" }]), json!([])));
        let caller = unimux_ipc::Caller::new("main", "http://tauri.localhost/index.html");
        let known = || {
            let call = unimux_ipc::Call::new("cell:signals", caller.clone(), vec![json!("w7-s")]);
            match tauri::async_runtime::block_on(router.invoke(call)).unwrap() {
                unimux_ipc::Reply::Json(known) => known,
                _ => panic!("no JSON"),
            }
        };
        let draft = |on: bool| {
            let call = unimux_ipc::Call::new("cell:draft", caller.clone(), vec![json!("w7-s"), json!(on)]);
            tauri::async_runtime::block_on(router.run_send(call));
        };
        let says = |status: &str, reason: Option<&str>| {
            runtime(&ctx, "main", &[json!("w7-s"), json!(status), json!(reason), json!(true)]);
        };
        assert_eq!(known(), Value::Null, "nothing runs");
        ctx.cells.set_alive("w7-s", true);
        ctx.cells.cli_starts("w7-s", true, false);
        ctx.hooks.route(&ctx, HookSignal::SessionStart { cell: "w7-s".into(), source: None });
        assert_eq!(known(), json!({ "up": true, "prompted": true, "resumed": false, "draft": false, "hooked": false }));
        says("waiting", Some("attention"));
        runtime(&ctx, "main", &[json!("w7-s"), json!(PROMPT_SENT), json!("q1")]);
        let now = known();
        assert_eq!((&now["prompted"], &now["status"], &now["hooked"]), (&json!(true), &json!("waiting"), &json!(true)));
        says("working", None);
        draft(true);
        says("waiting", Some("done"));
        let now = known();
        assert_eq!((&now["prompted"], &now["draft"]), (&json!(false), &json!(false)), "its turn ended");
        draft(true);
        says("waiting", Some("done"));
        assert_eq!(known()["draft"], true, "the next window repeats what it took over");
        // Background work goes on after a turn: tool hooks and a compaction leave it, a turn of its own or the silence net end it.
        let hook = |event: &str, info: Value| {
            ctx.hooks.route(&ctx, HookSignal::Hook { cell: "w7-s".into(), event: event.into(), info: Some(info) });
        };
        let workflow = || known().get("background").map(|b| b["workflow"].clone());
        says("working", None);
        assert_eq!(workflow(), None);
        hook("stopbg", json!({ "workflows": 1 }));
        assert!(known()["background"]["forMs"].is_u64());
        for event in ["busy", "idle", "compact", "compacted"] {
            hook(event, json!({}));
        }
        says("working", None);
        assert_eq!(workflow(), Some(json!(true)));
        for event in ["prompt", "stop", "fail", "notify"] {
            hook("stopbg", json!({ "workflows": 0 }));
            assert_eq!(workflow(), Some(json!(false)));
            hook(event, json!({}));
            assert_eq!(workflow(), None, "{event}");
        }
        hook("stopbg", json!({}));
        ctx.hooks.route(&ctx, HookSignal::SessionStart { cell: "w7-s".into(), source: None });
        assert_eq!(workflow(), None, "a new session has none of it");
        hook("stopbg", json!({}));
        says("waiting", Some("done"));
        assert_eq!(workflow(), None, "the window gave up on it");
        runtime(&ctx, "main", &[json!("w7-s"), json!("idle"), Value::Null, json!(false), json!(true), json!(0)]);
        assert_eq!(known()["ended"], true);
        ctx.saver.stop();
    }
}
