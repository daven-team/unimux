//! The `routines` group through the tools of the MCP server, and the tool that ends a quiet run.

use unimux_core::dev_overrides::DevOverrides;
use unimux_mcp::host::plain_ctx;
use unimux_mcp::{AutomationService, CallError, McpTools, ToolHost};

use super::*;
use crate::chat_wiring::tests::{TestContext, test_context_with};
use crate::mcp_app::tests::{Sent, bridge_over, last, sent_event};

const REPORT: &str = "---\nname: report\ndescription: Writes reports.\n---\nWrite.\n";
const ROOT: &str = "---\nname: root\ndescription: May do anything.\nunimux:\n  permission: full\n---\nWork.\n";

/// Whether the question says that allowing it lets the automations run.
pub(super) fn says_wakes(question: &Value) -> bool {
    question["notes"].as_array().is_some_and(|notes| notes.iter().any(|note| note["key"] == WAKES))
}

struct Lab {
    ctx: TestContext,
    bridge: Arc<AppBridge>,
    tools: Arc<McpTools<AutomationService>>,
    sent: Sent,
}

/// The cells `c1` in the project `p` and `c2` in `q`; routines are on, and the user is asked.
fn lab() -> Lab {
    let project = |id: &str, cell: &str| {
        json!({ "id": id, "name": id.to_uppercase(), "path": format!("/{id}"), "tabs": [
            { "id": format!("g{id}"), "name": "G", "cells": [{ "id": cell, "name": "Agent", "profileId": "claude" }] }] })
    };
    let state = json!({ "version": 1, "projects": [project("p", "c1"), project("q", "c2")],
        "profiles": [{ "id": "claude", "name": "Claude", "cli": "claude" }, { "id": "sh", "name": "Shell", "cli": "shell" }],
        "automation": { "paused": false, "tasks": [], "messages": [], "events": [] },
        "settings": { "language": "pl", "routinesEnabled": true } });
    let ctx = test_context_with(DevOverrides { features: Some("agentMode=on".into()), ..DevOverrides::default() }, state);
    let agents = ctx.data_dir.join("agents");
    std::fs::create_dir_all(&agents).unwrap();
    std::fs::write(agents.join("report.md"), REPORT).unwrap();
    std::fs::write(agents.join("root.md"), ROOT).unwrap();
    let (bridge, sent) = bridge_over(&ctx, &[crate::commands::catalog::register]);
    let tools = McpTools::with_app(crate::commands::automation::create(&ctx), bridge.clone());
    Lab { ctx, bridge, tools, sent }
}

impl Lab {
    async fn call_as(&self, cell: &str, args: Value) -> Result<Value, String> {
        let answer = self.tools.clone().call("routines".into(), Some(args), plain_ctx(cell, false)).await;
        answer.map_err(|error| match error {
            CallError::Tool(text) => text,
            other => panic!("{other:?}"),
        })
    }

    async fn call(&self, args: Value) -> Result<Value, String> {
        self.call_as("c1", args).await
    }

    /// The question of a call that asks, and the answer to the call.
    async fn asked(&self, args: Value, allow: bool) -> (Value, Result<Value, String>) {
        self.sent.lock().clear();
        let answer = async {
            let question = sent_event(&self.sent, "mcp:confirm").await;
            self.bridge.dialogs.answer_confirm(question["id"].as_str().unwrap(), allow);
            question
        };
        let (result, question) = tokio::join!(self.call(args), answer);
        (question, result)
    }

    /// The questions of a call, one for each answer.
    async fn answered(&self, args: Value, answers: &[bool]) -> (Vec<Value>, Result<Value, String>) {
        self.sent.lock().clear();
        let answering = async {
            let mut questions = Vec::new();
            for (n, allow) in answers.iter().enumerate() {
                let question = crate::mcp_app::db_query::tests::nth_confirm(&self.sent, n).await;
                self.bridge.dialogs.answer_confirm(question["id"].as_str().unwrap(), *allow);
                questions.push(question);
            }
            questions
        };
        let (result, questions) = tokio::join!(self.call(args), answering);
        (questions, result)
    }

    /// The error of a call that must be refused without a question.
    async fn refused(&self, args: Value) -> String {
        self.sent.lock().clear();
        let error = self.call(args).await.unwrap_err();
        assert!(last(&self.sent, "mcp:confirm").is_none(), "asked before: {error}");
        error
    }

    fn service(&self) -> Arc<RoutineService> {
        RoutineService::ensure(&self.ctx)
    }

    fn routines(&self) -> Vec<Routine> {
        self.service().engine.list()
    }

    /// A routine the user made in the editor.
    fn saved(&self, more: Value) -> Routine {
        let mut routine = json!({ "id": "", "name": "Mine", "enabled": true, "prompt": "Go.", "timezone": "UTC",
            "target": { "kind": "agent", "agentRef": "unimux:report", "projectId": "p" },
            "schedule": { "kind": "daily", "time": "08:00" } });
        routine.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        self.service().save(serde_json::from_value(routine).unwrap()).unwrap()
    }
}

fn nightly() -> Value {
    json!({ "action": "create", "name": "Nightly", "agentRef": "unimux:report", "prompt": "summarize",
        "scheduleKind": "daily", "time": "02:00" })
}

fn with(mut args: Value, more: Value) -> Value {
    args.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    args
}

#[tokio::test]
async fn create_asks_then_saves_in_the_callers_project() {
    let lab = lab();
    let (question, denied) = lab.asked(nightly(), false).await;
    assert_eq!((&question["actionKey"], &question["target"]), (&json!("utworzyć automatyzację {target}"), &json!("Nightly")));
    let diff = question["diff"].as_str().unwrap();
    for line in ["+agentRef: unimux:report", "+schedule: every day at 02:00", "+summarize"] {
        assert!(diff.contains(line), "{line}: {diff}");
    }
    assert_eq!((denied, lab.routines()), (Ok(json!({ "denied": true })), vec![]));

    let (question, made) = lab.asked(nightly(), true).await;
    // They run already, so nothing more is agreed to.
    assert!(!says_wakes(&question), "{question}");
    let made = made.unwrap();
    let routine = lab.routines().remove(0);
    assert_eq!(made["routineId"], json!(routine.id));
    assert!(made["nextRun"].as_str().unwrap().ends_with("T02:00"), "{made}");
    assert_eq!(routine.target, RoutineTarget::Agent { agent_ref: "unimux:report".into(), project_id: "p".into() });
    assert!(routine.enabled && !routine.quiet && routine.check_script.is_none());
    let events = lab.ctx.state.get()["automation"]["events"].clone();
    assert_eq!(events.as_array().unwrap().last().unwrap()["detail"], "routines create: Nightly");
}

#[tokio::test]
async fn check_script_is_not_accepted() {
    let lab = lab();
    let error = lab.refused(with(nightly(), json!({ "checkScript": ["python", "c.py"] }))).await;
    assert!(error.contains("checkScript"), "{error}");
    // The user's own script stays when an agent changes something else.
    let script = json!({ "checkScript": { "projectId": "p", "argv": ["node", "c.js"] } });
    let mine = lab.saved(script);
    lab.asked(json!({ "action": "update", "routineId": mine.id, "time": "09:00" }), true).await.1.unwrap();
    assert_eq!(lab.routines()[0].check_script, mine.check_script);
}

#[tokio::test]
async fn what_cannot_be_saved_is_refused_before_the_user_is_asked() {
    let lab = lab();
    for (more, wanted) in [
        (json!({ "time": "25:00" }), "The time is not valid (HH:MM)."),
        (json!({ "minutes": 30 }), "minutes does not go with scheduleKind daily."),
        (json!({ "scheduleKind": "weekly" }), "scheduleKind weekly needs day."),
        (json!({ "scheduleKind": "weekly", "day": 300 }), "Invalid arguments - "),
        (json!({ "timezone": "Mars/Base" }), "Unknown time zone."),
        (json!({ "agentRef": "unimux:gone" }), "Agent not found: unimux:gone."),
        (json!({ "agentRef": "unimux:root" }), agents::FULL_ACCESS),
        (json!({ "profileId": "claude" }), TWO_TARGETS),
    ] {
        let error = lab.refused(with(nightly(), more)).await;
        assert!(error.starts_with(wanted), "{wanted}: {error}");
    }
    let base = json!({ "action": "create", "name": "N", "prompt": "p", "scheduleKind": "once", "at": "2020-01-04T09:00" });
    for (more, wanted) in [
        (json!({}), NO_TARGET),
        (json!({ "cellMode": "new" }), NO_PROFILE),
        (json!({ "profileId": "sh", "at": "2099-01-04T09:00" }), "No agent profile sh."),
        (json!({ "profileId": "claude", "quiet": true }), QUIET_CELL),
        (json!({ "profileId": "claude" }), NEVER),
        (json!({ "profileId": "claude", "at": "tomorrow" }), BAD_AT),
    ] {
        let error = lab.refused(with(base.clone(), more)).await;
        assert!(error.starts_with(wanted) || error == wanted, "{wanted}: {error}");
    }
    assert!(lab.routines().is_empty());
}

#[tokio::test]
async fn an_update_keeps_what_it_does_not_name() {
    let lab = lab();
    let mine = lab.saved(json!({ "quiet": true, "schedule": { "kind": "weekly", "day": 1, "time": "08:00" } }));
    let update = |more: Value| with(json!({ "action": "update", "routineId": mine.id }), more);

    let (question, saved) = lab.asked(update(json!({ "time": "09:30", "name": "Weekly" })), true).await;
    assert_eq!(question["target"], "Mine", "the user knows it by its old name");
    let diff = question["diff"].as_str().unwrap();
    assert!(diff.contains("-schedule: every Monday at 08:00\n+schedule: every Monday at 09:30"), "{diff}");
    assert_eq!(saved.unwrap()["schedule"], "every Monday at 09:30");
    let after = &lab.routines()[0];
    assert_eq!(
        *after,
        Routine {
            name: "Weekly".into(),
            schedule: Schedule::Weekly { day: 1, time: "09:30".into() },
            updated_at: after.updated_at,
            ..mine.clone()
        }
    );

    // Another kind starts anew; a cell has no quiet runs.
    let cell = json!({ "scheduleKind": "interval", "minutes": 30, "profileId": "claude" });
    lab.asked(update(cell), true).await.1.unwrap();
    let after = &lab.routines()[0];
    assert!(matches!(after.schedule, Schedule::Interval { minutes: 30, anchor } if anchor > 0));
    let target = RoutineTarget::Cell { project_id: "p".into(), profile_id: "claude".into(), cell_mode: CellMode::Reuse };
    assert_eq!((&after.target, after.quiet), (&target, false));

    assert_eq!(lab.refused(update(json!({ "enabled": true }))).await, NOTHING);
}

/// The routine will start them from now on, so the question says so.
#[tokio::test]
async fn a_change_names_the_workflows_with_full_access_that_follow() {
    let lab = lab();
    let mine = lab.saved(json!({}));
    let update = |time: &str| json!({ "action": "update", "routineId": mine.id, "time": time });
    let follow = |name: &str, project: &str, agent: &str| {
        let step = json!({ "kind": "prompt", "id": "a", "title": "A", "template": "Go.", "target": { "kind": "agent", "agentRef": agent } });
        let trigger = format!("routine:{}", mine.id);
        let workflow = json!({ "id": "", "name": name, "projectId": project, "trigger": trigger, "steps": [step] });
        lab.service().workflows.save(serde_json::from_value(workflow).unwrap()).unwrap();
    };
    follow("Calm", "p", "unimux:report");
    let question = lab.asked(update("09:00"), true).await.0;
    assert_eq!(
        (&question["actionKey"], &question["params"]["workflows"]),
        (&json!("zmienić automatyzację {target}"), &Value::Null)
    );
    follow("Deploy", "p", "unimux:root");
    follow("Elsewhere", "q", "unimux:root");
    let (question, saved) = lab.asked(update("10:00"), true).await;
    assert_eq!((&question["actionKey"], &question["target"]), (&json!(CONFIRM_ROUTINE_CHANGE_FULL), &json!("Mine")));
    assert_eq!(question["params"]["workflows"], "Deploy, Elsewhere (Q)");
    saved.unwrap();
}

/// An id says nothing to the user, and such a profile asks nobody later.
#[tokio::test]
async fn a_change_names_the_profile_and_its_full_access() {
    let lab = lab();
    let edit = |s: &Value| {
        let mut s = s.clone();
        let full = "--dangerously-skip-permissions";
        let profile = |id: &str, name: &str| json!({ "id": id, "name": name, "cli": "claude", "args": full });
        s["profiles"].as_array_mut().unwrap().extend([profile("x1", "Free hand"), profile("x2", "Twin"), profile("x3", "Twin")]);
        s["settings"]["language"] = json!("en");
        Ok(s)
    };
    lab.ctx.state.change(edit, None, false).unwrap();
    let create = |profile: &str| json!({ "action": "create", "name": "N", "prompt": "p", "scheduleKind": "daily", "time": "02:00", "profileId": profile });
    let (question, _) = lab.asked(create("claude"), false).await;
    assert_eq!(question["actionKey"], "utworzyć automatyzację {target}");
    let diff = question["diff"].as_str().unwrap();
    assert!(diff.contains("+profile: Claude (reuse)\n"), "{diff}");

    let (question, made) = lab.asked(create("x1"), true).await;
    assert_eq!(
        (&question["actionKey"], &question["params"]["profile"]),
        (&json!(CONFIRM_ROUTINE_CREATE_FULL), &json!("Free hand"))
    );
    let diff = question["diff"].as_str().unwrap();
    assert!(diff.contains("+profile: Free hand, Full access (reuse)\n") && !diff.contains("x1"), "{diff}");

    // Every change of it says so, and names what follows too.
    let id = made.unwrap()["routineId"].clone();
    let step =
        json!({ "kind": "prompt", "id": "a", "title": "A", "template": "Go.", "target": { "kind": "cell", "profileId": "x1" } });
    let trigger = format!("routine:{}", id.as_str().unwrap());
    let workflow = json!({ "id": "", "name": "Deploy", "projectId": "p", "trigger": trigger, "steps": [step] });
    lab.service().workflows.save(serde_json::from_value(workflow).unwrap()).unwrap();
    let (question, _) = lab.asked(json!({ "action": "update", "routineId": id, "time": "03:00" }), false).await;
    assert_eq!(question["actionKey"], json!(CONFIRM_ROUTINE_BOTH_FULL));
    assert_eq!((&question["params"]["profile"], &question["params"]["workflows"]), (&json!("Free hand"), &json!("Deploy")));

    // Two profiles of one name are not the same one.
    let (question, _) = lab.asked(create("x3"), false).await;
    assert_eq!(question["params"]["profile"], "Twin (x3)");
}

/// The user agreed to the change they saw, not to one of a routine they changed since.
#[tokio::test]
async fn a_routine_that_changed_during_the_question_is_not_written() {
    let lab = lab();
    let mine = lab.saved(json!({}));
    let user = async {
        let question = sent_event(&lab.sent, "mcp:confirm").await;
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        lab.service().save(Routine { prompt: "Mine.".into(), ..mine.clone() }).unwrap();
        lab.bridge.dialogs.answer_confirm(question["id"].as_str().unwrap(), true);
    };
    let update = json!({ "action": "update", "routineId": mine.id, "time": "09:00" });
    let (answer, ()) = tokio::join!(lab.call(update), user);
    assert_eq!(answer, Err(CHANGED.into()));
    assert_eq!(lab.routines()[0].prompt, "Mine.");
}

#[tokio::test]
async fn an_agent_sees_and_changes_only_the_routines_of_its_project() {
    let lab = lab();
    let mine = lab.saved(json!({ "prompt": "Go. Now." }));
    let list = json!({ "action": "list" });
    let listed = lab.call(list.clone()).await.unwrap();
    let row = &listed["routines"][0];
    assert_eq!(
        (&row["routineId"], &row["name"], &row["schedule"], &row["agentRef"], &row["prompt"]),
        (&json!(mine.id), &json!("Mine"), &json!("every day at 08:00"), &json!("unimux:report"), &json!("Go. Now."))
    );
    assert!(row["nextRun"].as_str().unwrap().ends_with("T08:00") && row.get("lastRun").is_none(), "{row}");

    assert_eq!(lab.call_as("c2", list).await.unwrap()["routines"], json!([]));
    for action in ["update", "delete", "runNow"] {
        let error = lab.call_as("c2", json!({ "action": action, "routineId": mine.id })).await.unwrap_err();
        assert!(error.starts_with("Routine not found: "), "{action}: {error}");
    }
    let (question, gone) = lab.asked(json!({ "action": "delete", "routineId": mine.id }), true).await;
    assert_eq!(question["actionKey"], "usunąć automatyzację {target}");
    assert_eq!((&question["target"], gone.unwrap()["deleted"].clone()), (&json!("Mine"), json!(true)));
    assert!(lab.routines().is_empty());
}

fn switch(lab: &Lab, on: bool) {
    let next = |s: &Value| {
        let mut s = s.clone();
        s["settings"]["routinesEnabled"] = json!(on);
        Ok(s)
    };
    lab.ctx.state.change(next, None, false).unwrap();
}

#[tokio::test]
async fn the_first_automation_wakes_them_when_the_question_said_so() {
    let lab = lab();
    switch(&lab, false);
    let on = || routines_on(&lab.ctx.state.get());
    // One that is off starts nothing, so its question says nothing of it.
    let (question, made) = lab.asked(with(nightly(), json!({ "enabled": false })), true).await;
    assert!(!says_wakes(&question), "{question}");
    // It waits for nothing, so nobody is asked and no note speaks of a pause.
    assert_eq!((&made.unwrap()["note"], on()), (&Value::Null, false));

    let (question, denied) = lab.asked(nightly(), false).await;
    assert!(says_wakes(&question), "{question}");
    assert_eq!((denied, on()), (Ok(json!({ "denied": true })), false));

    let made = lab.asked(nightly(), true).await.1.unwrap();
    assert!(on());
    assert_eq!((&made["note"], made["nextRun"].is_string()), (&Value::Null, true), "{made}");
}

#[tokio::test]
async fn an_automation_beside_others_that_are_paused_wakes_nothing() {
    let lab = lab();
    switch(&lab, false);
    let mine = lab.saved(json!({}));
    let on = || routines_on(&lab.ctx.state.get());
    let (questions, made) = lab.answered(nightly(), &[true, false]).await;
    // The first one is about the automation, the second one about letting them all run: that one says what it means.
    assert_eq!(questions.iter().map(says_wakes).collect::<Vec<_>>(), [false, true]);
    assert_eq!(questions[1]["actionKey"], "Wznowić automatyzacje?");
    assert_eq!((&made.unwrap()["note"], on()), (&json!(SAVED), false));
    let (_, made) = lab.answered(with(nightly(), json!({ "name": "Later" })), &[true]).await;
    assert_eq!(made.unwrap()["note"], json!(SAVED), "asked once in a turn");

    // Another one came while the user was asked: the promise was about one automation.
    for routine in lab.routines() {
        lab.service().remove(&routine.id);
    }
    lab.sent.lock().clear();
    let answer = async {
        let question = sent_event(&lab.sent, "mcp:confirm").await;
        assert!(says_wakes(&question), "{question}");
        lab.saved(json!({ "name": mine.name }));
        lab.bridge.dialogs.answer_confirm(question["id"].as_str().unwrap(), true);
    };
    let (made, ()) = tokio::join!(lab.call(nightly()), answer);
    assert_eq!((&made.unwrap()["note"], on()), (&json!(SAVED), false));
}

#[tokio::test]
async fn a_missed_day_is_made_up_for_unless_the_agent_says_otherwise() {
    let lab = lab();
    let daily = lab.asked(nightly(), true).await.1.unwrap()["routineId"].clone();
    let hourly = json!({ "action": "create", "name": "Often", "agentRef": "unimux:report", "prompt": "look",
        "scheduleKind": "hourly", "minute": 0 });
    let hourly = lab.asked(hourly, true).await.1.unwrap()["routineId"].clone();
    let skips = lab.asked(with(nightly(), json!({ "missedPolicy": "skip" })), true).await.1.unwrap()["routineId"].clone();
    let policy = |id: &Value| lab.routines().into_iter().find(|r| json!(r.id) == *id).unwrap().missed_policy;
    assert_eq!(
        [policy(&daily), policy(&hourly), policy(&skips)],
        [MissedPolicy::RunOnce, MissedPolicy::Skip, MissedPolicy::Skip]
    );
    // A change of the time leaves the choice of an old one alone.
    let mine = lab.saved(json!({}));
    lab.asked(json!({ "action": "update", "routineId": mine.id, "time": "09:00" }), true).await.1.unwrap();
    assert_eq!(policy(&json!(mine.id)), MissedPolicy::Skip);
}

/// Claude asked nothing about the run because its agent had full access, and by now it has not.
#[tokio::test]
async fn a_run_that_owes_a_question_asks() {
    let lab = lab();
    let mine = lab.saved(json!({}));
    let run = crate::mcp_app::tests::call("routines", "runNow", json!({ "action": "runNow", "routineId": mine.id }));
    crate::mcp_app::tests::owes_and_asks(&lab.bridge, &lab.sent, AppCall { cell: "c1".into(), ..run }).await;
    assert!(lab.service().engine.history(&mine.id).is_empty());
}

#[tokio::test]
async fn an_agent_runs_a_routine_while_they_do_not_start_by_themselves() {
    let lab = lab();
    // The start fails: the profile is gone.
    let target = json!({ "kind": "cell", "projectId": "p", "profileId": "gone", "cellMode": "new" });
    let mine = lab.saved(json!({ "target": target }));
    let run = json!({ "action": "runNow", "routineId": mine.id });
    switch(&lab, false);
    // The user asked for this one run; that they start by themselves is another thing, and stays as it is.
    let gone = lab.refused(run).await;
    assert_ne!(gone, OFF);
    assert!(!routines_on(&lab.ctx.state.get()));
    let listed = lab.call(json!({ "action": "list" })).await.unwrap();
    assert_eq!((&listed["on"], &listed["note"]), (&json!(false), &json!(OFF)));
    assert_eq!(listed["routines"][0]["lastRun"]["status"], "failed", "{listed}");
}
