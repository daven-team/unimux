//! Commands of the `app` domain: the start claim, startup marks and renderer error reports (wave 0), the quit guard and its
//! answer (`app:quitGuard`, `app:quitAnswer`, W6), the development feature switches (`app:features`, 1.3.0), and what the
//! system knows of unimux on this computer (`computer:*`, 1.3.0).

use std::sync::Arc;

use serde_json::{Value, json};
use unimux_core::crash_log::renderer_report;
use unimux_core::startup_timing::is_renderer_mark;
use unimux_core::time::now_ms;
use unimux_ipc::RouterBuilder;

use crate::context::AppContext;

pub fn register(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    // True only for the first renderer load of this run (SSH hosts that reconnect at start).
    let c = ctx.clone();
    r.invoke("app:claimStart", move |_| {
        let c = c.clone();
        async move { Ok(Value::Bool(c.claim_app_start())) }
    });

    // The development feature switches of this run, `{"agentMode": false, ...}`; the renderer reads them once at boot.
    let c = ctx.clone();
    r.invoke("app:features", move |_| {
        let c = c.clone();
        async move { Ok(c.features.to_json()) }
    });

    // The files the OS asked to open (open_files.rs), taken by the main window at boot and on every `app:open-files`; another
    // window gets none (they stay for the main one).
    let c = ctx.clone();
    r.invoke("app:takeOpenFiles", move |call| {
        let c = c.clone();
        async move {
            let paths = if call.caller.is_main() { c.open_files.take() } else { Vec::new() };
            Ok(Value::from(paths))
        }
    });

    // The notices of the backend ([`AppContext::app_notice`]), taken by a window at its start and on every `app:notice`: as many
    // as it has room for, the rest wait here.
    let c = ctx.clone();
    r.invoke("app:takeNotices", move |call| {
        let c = c.clone();
        async move {
            let max = call.arg(0).as_u64().map_or(usize::MAX, |n| n as usize);
            Ok(json!(c.hand_over_notices(&call.caller.label, max)))
        }
    });

    let c = ctx.clone();
    r.send("app:startupMark", move |call| {
        let c = c.clone();
        async move {
            let Some(name) = call.arg(0).as_str() else { return };
            if !is_renderer_mark(name) {
                return;
            }
            // The first one wins (a reloaded window reports renderer-boot again); startup.log is rewritten only for a new mark.
            if !c.timer.has(name) {
                c.mark(name);
            }
            #[cfg(feature = "test-bridge")]
            c.test_marks.lock().push((call.caller.label.clone(), name.to_string(), crate::channel_bench::epoch_ms()));
            // The start screen is drawn: the window comes up with it, long before the app has loaded. Without one it comes up
            // with the app.
            if matches!(name, "logo" | "app-drawn") && call.caller.is_main() {
                crate::background::page_ready(&c);
            }
            // The renderer booted: the page is up if the page-load event did not say so already.
            if name == "renderer-boot" && call.caller.is_main() {
                crate::windows::main_ready(&c);
                c.desk.main_booted();
            }
        }
    });

    // Whether quitting must ask first (some agent works, transfers run, unsaved database work); only `true` holds a quit.
    let c = ctx.clone();
    r.send("app:quitGuard", move |call| {
        let c = c.clone();
        async move { crate::lifecycle::set_quit_guard(&c, call.arg(0) == &Value::Bool(true)) }
    });

    // `File > Quit unimux`: the end, whatever the close button does.
    let c = ctx.clone();
    r.send("app:quit", move |_| {
        let c = c.clone();
        async move { crate::lifecycle::request_quit(&c, crate::lifecycle::QuitSource::Request) }
    });

    // The answer to `app:confirm-quit`: 'asking' at once, then 'quit', 'background' or 'cancel'; anything else is ignored.
    let c = ctx.clone();
    r.send("app:quitAnswer", move |call| {
        let c = c.clone();
        async move {
            if let Some(answer) = crate::lifecycle::quit_confirm::QuitAnswer::parse(call.arg(0)) {
                crate::lifecycle::quit_answer(&c, answer);
            }
        }
    });

    // What the system knows of unimux on this computer (1.3.0). It reads the registry, so not on an async worker.
    let c = ctx.clone();
    r.invoke("computer:get", move |call| {
        let c = c.clone();
        async move {
            tokio::task::spawn_blocking(move || crate::background::computer(&c)).await.map_err(|e| call.fail(e.to_string()))
        }
    });
    let c = ctx.clone();
    r.invoke("computer:setStartWithSystem", move |call| {
        let c = c.clone();
        async move {
            let on = call.arg(0) == &Value::Bool(true);
            let set = tokio::task::spawn_blocking(move || crate::background::set_start_with_system(&c, on)).await;
            set.map_err(|e| e.to_string()).and_then(|now| now).map_err(|e| call.fail(e))
        }
    });
    let c = ctx.clone();
    r.invoke("computer:restart", move |_| {
        let c = c.clone();
        async move {
            crate::lifecycle::restart(&c);
            Ok(Value::Null)
        }
    });

    // Errors of the renderer for crash.log (rate-limited, cut; the renderer is not trusted).
    let c = ctx.clone();
    r.send("app:reportError", move |call| {
        let c = c.clone();
        async move {
            let Some(line) = renderer_report(call.arg(0), call.arg(1), call.args.get(2)) else { return };
            if c.report_limiter.lock().allow(now_ms()) {
                c.crash.error(&line);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    //! W7: the renderer's error reports and startup marks through the registered handlers (index.ts app:reportError /
    //! app:startupMark).
    use serde_json::json;
    use unimux_ipc::{Call, Caller};

    use crate::cells::test_ctx;

    fn send(router: &unimux_ipc::Router, command: &str, args: Vec<serde_json::Value>) {
        let caller = Caller::new("main", "http://tauri.localhost/index.html");
        tauri::async_runtime::block_on(router.run_send(Call::new(command, caller, args)));
    }

    #[test]
    fn open_files_are_taken_once_and_only_by_the_main_window() {
        let (_dir, ctx, router) = test_ctx(json!({ "version": 1, "projects": [] }));
        // Another window is refused (unknown label) or gets nothing; the paths stay for the main window.
        let take = |label: &str| match tauri::async_runtime::block_on(router.invoke(Call::new(
            "app:takeOpenFiles",
            Caller::new(label, "http://tauri.localhost/index.html"),
            vec![],
        ))) {
            Ok(unimux_ipc::Reply::Json(v)) => v,
            _ => json!([]),
        };
        crate::open_files::deliver(&ctx, vec!["C:\\a.txt".into(), "C:\\b.md".into()]);
        assert_eq!(take("detached-1"), json!([]));
        assert_eq!(take("main"), json!(["C:\\a.txt", "C:\\b.md"]));
        assert_eq!(take("main"), json!([]));
        ctx.saver.stop();
    }

    /// A cell that starts before the page listens, or while it reloads, must not lose its notice.
    #[test]
    fn notices_wait_for_the_main_window_and_are_taken_once() {
        let (_dir, ctx, router) = test_ctx(json!({ "version": 1, "projects": [] }));
        let take = |label: &str| {
            let caller = Caller::new(label, "http://tauri.localhost/index.html");
            match tauri::async_runtime::block_on(router.invoke(Call::new("app:takeNotices", caller, vec![json!(2)]))) {
                Ok(unimux_ipc::Reply::Json(v)) => v.as_array().unwrap().iter().map(|notice| notice["text"].clone()).collect(),
                _ => json!([]),
            }
        };
        ctx.app_notice("one");
        // The window of this cell is not open: it goes to the main one.
        ctx.events.set_owners([("c1".to_string(), "1".to_string())].into());
        ctx.cell_notice(Some("c1"), "two");
        ctx.app_notice("one");
        ctx.app_notice("three");
        assert_eq!(take("detached-1"), json!([]), "they stay for the main window");
        assert_eq!(take("main"), json!(["one", "two"]), "no more than it has room for");
        assert_eq!(take("main"), json!(["three"]));
        assert_eq!(take("main"), json!([]));
        ctx.app_notice("one");
        assert_eq!(take("main"), json!(["one"]), "the reloaded page gets what came since");
        ctx.saver.stop();
    }

    #[test]
    fn renderer_reports_reach_crash_log_well_formed_and_at_most_twenty_a_minute() {
        let (_dir, ctx, router) = test_ctx(json!({ "version": 1, "projects": [] }));
        send(&router, "app:reportError", vec![json!("boundary"), json!("cell: boom"), json!("at x")]);
        send(&router, "app:reportError", vec![json!("Bad Kind!"), json!("x")]);
        send(&router, "app:reportError", vec![json!("boot"), json!({ "message": "x" })]);
        for i in 0..30 {
            send(&router, "app:reportError", vec![json!("loop"), json!(format!("n{i}"))]);
        }
        let log = std::fs::read_to_string(ctx.crash.path()).unwrap();
        let lines: Vec<&str> = log.lines().filter(|l| l.contains(" error renderer ")).collect();
        assert!(lines[0].ends_with(" error renderer boundary: cell: boom"), "{log}");
        assert!(log.contains("\nat x\n"), "{log}");
        assert_eq!(lines.len(), 20, "the limiter keeps 20 a minute: {log}");
        assert!(!log.contains("Bad Kind") && !log.contains("[object"), "{log}");
        assert!(!log.contains("n19") && log.contains("n18"), "{log}");
        ctx.saver.stop();
    }

    #[tokio::test]
    async fn features_channel_answers_the_flags() {
        let overrides = unimux_core::dev_overrides::DevOverrides {
            features: Some("agentMode=on,dashboard=off".into()),
            ..Default::default()
        };
        let (_dir, ctx, router) = crate::cells::test_ctx_with(overrides, json!({ "version": 1, "projects": [] }));
        let caller = Caller::new("main", "http://tauri.localhost/index.html");
        let v = match router.invoke(Call::new("app:features", caller, vec![])).await.unwrap() {
            unimux_ipc::Reply::Json(v) => v,
            _ => panic!("app:features answers JSON"),
        };
        assert!(ctx.features.on(unimux_core::features::FeatureId::AgentMode));
        assert_eq!(v["agentMode"], json!(ctx.features.on(unimux_core::features::FeatureId::AgentMode)));
        assert_eq!(v["dashboard"], json!(false));
        assert_eq!(v.as_object().unwrap().len(), unimux_core::features::FeatureId::ALL.len());
        ctx.saver.stop();
    }

    #[tokio::test]
    async fn the_start_with_the_system_follows_its_switch_and_says_why_when_it_does_not() {
        use unimux_platform::autostart::Start;
        let (_dir, ctx, router) = test_ctx(json!({ "version": 1, "projects": [] }));
        let ask = async |command: &str, args: Vec<serde_json::Value>| {
            let caller = Caller::new("main", "http://tauri.localhost/index.html");
            match router.invoke(Call::new(command, caller, args)).await.unwrap() {
                unimux_ipc::Reply::Json(now) => now,
                _ => panic!("{command} answers JSON"),
            }
        };
        let system = ctx.background.recorder.clone().unwrap();
        assert_eq!(
            ask("computer:get", vec![]).await,
            json!({ "startWithSystem": false, "hasBattery": false, "graphicsAtStart": "on" })
        );
        assert_eq!(ask("computer:setStartWithSystem", vec![json!(true)]).await["startWithSystem"], json!(true));
        system.change(|now| {
            now.start = Start::TurnedOff;
            now.power.has_battery = true;
        });
        let turned_off =
            json!({ "startWithSystem": false, "hasBattery": true, "startBlocked": "taskManager", "graphicsAtStart": "on" });
        assert_eq!(ask("computer:get", vec![]).await, turned_off);
        assert_eq!(ask("computer:setStartWithSystem", vec![json!(false)]).await["startBlocked"], json!(null));
        // A build that is not installed, or a policy: nothing is written.
        system.change(|now| now.may_start = false);
        assert_eq!(ask("computer:setStartWithSystem", vec![json!(true)]).await["startBlocked"], json!("unavailable"));
        assert_eq!(system.now().start, Start::Off);
        ctx.saver.stop();
    }

    /// Only the whole page says that this version runs: an update waits for it.
    #[test]
    fn the_logo_of_the_start_screen_is_a_mark_and_no_proof_that_the_app_runs() {
        let (_dir, ctx, router) = test_ctx(json!({ "version": 1, "projects": [] }));
        send(&router, "app:startupMark", vec![json!("logo")]);
        assert!(ctx.timer.has("logo") && !ctx.main_shown.load(std::sync::atomic::Ordering::SeqCst));
        ctx.saver.stop();
    }

    #[test]
    fn startup_marks_are_the_fixed_renderer_marks_and_the_first_one_wins() {
        let (_dir, ctx, router) = test_ctx(json!({ "version": 1, "projects": [] }));
        send(&router, "app:startupMark", vec![json!("window-created")]);
        send(&router, "app:startupMark", vec![json!(1)]);
        send(&router, "app:startupMark", vec![json!("first-output")]);
        // The stores that open safeStorage in the background (S1 / D1 / A6) add their own `safe-storage-*` mark at any
        // moment, so only the other marks are compared.
        let ours = |line: &str| line.split(' ').filter(|m| !m.starts_with("safe-storage-")).collect::<Vec<_>>().join(" ");
        let first = ctx.timer.line();
        std::thread::sleep(std::time::Duration::from_millis(20));
        send(&router, "app:startupMark", vec![json!("first-output")]);
        assert_eq!(ours(&ctx.timer.line()), ours(&first));
        assert!(first.contains("first-output=") && !first.contains("window-created"), "{first}");
        let log = std::fs::read_to_string(ctx.startup_log.path()).unwrap();
        assert_eq!(log.lines().count(), 1, "one line for this launch: {log}");
        assert_eq!(ours(log.trim_end()), format!("header {}", ours(&first)), "written for the new mark");
        ctx.saver.stop();
    }
}
