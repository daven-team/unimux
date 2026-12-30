use std::sync::Arc;

use parking_lot::Mutex;

use super::Doing::*;
use super::*;
use crate::adapter::{AdapterCaps, SendMode};
use crate::event::{ChatItem, SubagentStatus, ToolAction, TurnOrigin, TurnStatus};
use crate::ids::{ThreadId, TurnId};
use crate::orchestration::{ThreadObserver, TurnEnd};
use crate::testing::{ScriptStep, agent_message_local, harness, input};

#[test]
fn the_words_are_those_of_the_pages() {
    assert_eq!(serde_json::to_string(&[Think, Read, Write, Run, Web]).unwrap(), r#"["think","read","write","run","web"]"#);
}

#[test]
fn a_tool_of_a_program_tells_its_kind_and_one_of_a_server_nothing() {
    let kinds = |names: &[&str]| names.iter().map(|name| Doing::of_tool(name)).collect::<Vec<_>>();
    assert_eq!(kinds(&["Read", "Grep", "Glob", "view"]), [Some(Read); 4]);
    assert_eq!(kinds(&["Edit", "Write", "MultiEdit", "NotebookEdit", "apply_patch"]), [Some(Write); 5]);
    assert_eq!(kinds(&["Bash", "PowerShell"]), [Some(Run); 2]);
    assert_eq!(kinds(&["WebFetch", "WebSearch"]), [Some(Web); 2]);
    assert_eq!(kinds(&["mcp__files__read", "Task", "TodoWrite", ""]), [None; 4]);
}

fn call(server: Option<&str>, name: &str, action: Option<&str>) -> ItemBody {
    ItemBody::ToolCall {
        server: server.map(str::to_owned),
        name: name.into(),
        input_summary: "C:/secret/plan.txt".into(),
        result_summary: None,
        is_error: false,
        action: action.map(|kind| ToolAction { kind: kind.into(), path: Some("C:/secret/plan.txt".into()) }),
        media: Vec::new(),
    }
}

fn command() -> ItemBody {
    ItemBody::Command {
        command: "npm test".into(),
        cwd: "C:/p".into(),
        exit_code: None,
        output_tail: String::new(),
        duration_ms: None,
        is_error: false,
        media: Vec::new(),
    }
}

#[test]
fn every_kind_of_step_has_its_sign() {
    let subagent = ItemBody::Subagent { name: "a".into(), description: String::new(), status: SubagentStatus::Running };
    for (body, doing) in [
        (command(), Some(Run)),
        (ItemBody::FileChange { changes: Vec::new() }, Some(Write)),
        (ItemBody::WebSearch { query: "q".into(), results: None }, Some(Web)),
        (ItemBody::Reasoning { text: String::new() }, Some(Think)),
        (call(None, "Grep", None), Some(Read)),
        (call(Some("github"), "read", None), None),
        (call(None, "Reading plan.txt", Some("read")), Some(Read)),
        (call(None, "Editing", Some("edit")), Some(Write)),
        (call(None, "Running", Some("execute")), Some(Run)),
        (call(None, "Fetching", Some("fetch")), Some(Web)),
        (call(None, "Something", Some("other")), None),
        (subagent, None),
    ] {
        assert_eq!(Doing::of_item(&body), doing, "{body:?}");
    }
}

fn item(n: u32, body: ItemBody) -> ChatItem {
    let ThreadEvent::ItemCompleted { item } = agent_message_local(&n.to_string(), "") else { unreachable!() };
    ChatItem { body, ended_at: None, ..item }
}

#[test]
fn the_newest_open_step_counts_and_between_two_the_agent_thinks() {
    let mut steps = None;
    let mut after = |event: ThreadEvent| {
        Steps::follow(&mut steps, &event);
        steps.as_ref().map(Steps::now)
    };
    let started = |n, body| ThreadEvent::ItemStarted { item: item(n, body) };
    let done = |n, body| ThreadEvent::ItemCompleted { item: item(n, body) };
    let turn_id = TurnId::of(&ThreadId::new(), 1);
    assert_eq!(after(started(9, command())), None, "no turn runs");
    assert_eq!(after(ThreadEvent::TurnStarted { turn_id: turn_id.clone(), origin: TurnOrigin::User }), Some(Some(Think)));
    assert_eq!(after(started(1, command())), Some(Some(Run)));
    assert_eq!(after(started(2, call(None, "Read", None))), Some(Some(Read)));
    assert_eq!(after(started(1, command())), Some(Some(Read)), "told again, it is no newer step");
    assert_eq!(after(done(2, call(None, "Read", None))), Some(Some(Run)), "the command still runs");
    assert_eq!(after(started(3, call(Some("x"), "y", None))), Some(None));
    assert_eq!(after(done(3, call(Some("x"), "y", None))), Some(Some(Run)));
    assert_eq!(after(done(1, command())), Some(Some(Think)));
    after(started(4, command()));
    assert_eq!(after(ThreadEvent::TurnEnded { turn_id, status: TurnStatus::Completed, duration_ms: 1 }), None);
}

struct Told(Mutex<Vec<Option<Doing>>>);

impl ThreadObserver for Told {
    fn turn_ended(&self, _: &TurnEnd) {}
    fn doing_changed(&self, _: &ThreadId, doing: Option<Doing>) {
        self.0.lock().push(doing);
    }
}

#[tokio::test(start_paused = true)]
async fn a_thread_says_what_it_does_while_its_turn_runs() {
    let h = harness(AdapterCaps::all());
    let told = Arc::new(Told(Mutex::default()));
    h.svc.observe(told.clone());
    let step = |body| ScriptStep::Emit(ThreadEvent::ItemStarted { item: item(1, body) });
    h.factory.push_turn(vec![
        step(command()),
        ScriptStep::Emit(ThreadEvent::ItemCompleted { item: item(1, command()) }),
        step(call(None, "Read", None)),
        ScriptStep::Hold,
    ]);
    let t = h.started_thread().await.id;
    assert_eq!(h.svc.doing(&t), None);
    h.svc.send(&t, input("go"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert_eq!(h.svc.doing(&t), Some(Read));
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    assert_eq!(h.svc.doing(&t), None);
    assert_eq!(*told.0.lock(), [Some(Think), Some(Run), Some(Think), Some(Read), None], "only when it changes");
}
