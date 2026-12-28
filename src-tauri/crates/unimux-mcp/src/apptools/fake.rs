//! A stand-in for the app's [`AppActions`]: it records every run, confirmation, Activity entry and late outcome, answers
//! confirmations with a set value and runs with a set function (the crate's tests and the app's tests of the registry).

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst};
use std::time::Duration;

use parking_lot::Mutex;
use serde_json::{Value, json};
use tokio::sync::Notify;

use super::registry::RECEIVER_MAY_MORE;
use super::{ActionDef, AppActions, AppCall, ConfirmText, Gate, Said};
use crate::automation::OpError;
use crate::tools::BoxFuture;

type Runner = Arc<dyn Fn(&AppCall) -> Result<Value, OpError> + Send + Sync>;
/// `"<group>.<action>"` and the arguments: does the read change something?
type Changes = Arc<dyn Fn(&str, &Value) -> bool + Send + Sync>;
type Resume = Arc<dyn Fn() -> Result<(), OpError> + Send + Sync>;
type Describe = Arc<dyn Fn(&AppCall, ConfirmText) -> Result<ConfirmText, OpError> + Send + Sync>;

#[derive(Default)]
struct Book {
    runs: Vec<(String, String, Value)>,
    confirms: Vec<(String, ConfirmText)>,
    records: Vec<(String, String, String, String, String)>,
    lates: Vec<(String, String, String, Result<Value, OpError>)>,
    resumes: Vec<(String, String, String)>,
}

#[derive(Clone)]
pub struct FakeApp {
    book: Arc<Mutex<Book>>,
    said: Arc<Mutex<Said>>,
    delay: Arc<Mutex<Duration>>,
    runner: Arc<Mutex<Runner>>,
    changes: Arc<Mutex<Option<Changes>>>,
    describe: Arc<Mutex<Option<Describe>>>,
    thread_project: Arc<Mutex<Option<String>>>,
    held: Arc<Mutex<Option<Arc<Notify>>>>,
    owed: Arc<AtomicBool>,
    cancelled: Arc<AtomicUsize>,
    may_more: Arc<Mutex<Vec<String>>>,
    resume: Arc<Mutex<Option<Resume>>>,
    unattended: Arc<Mutex<Vec<String>>>,
}

impl Default for FakeApp {
    fn default() -> Self {
        Self::new()
    }
}

impl FakeApp {
    /// Allows every confirmation; every run answers `{"ran": "<group>.<action>"}` at once.
    pub fn new() -> Self {
        let runner: Runner = Arc::new(|c: &AppCall| Ok(json!({ "ran": format!("{}.{}", c.group, c.action) })));
        Self {
            book: Arc::default(),
            said: Arc::new(Mutex::new(Said::Yes)),
            delay: Arc::new(Mutex::new(Duration::ZERO)),
            runner: Arc::new(Mutex::new(runner)),
            changes: Arc::default(),
            describe: Arc::default(),
            thread_project: Arc::default(),
            held: Arc::default(),
            owed: Arc::default(),
            cancelled: Arc::default(),
            may_more: Arc::default(),
            resume: Arc::default(),
            unattended: Arc::default(),
        }
    }
    /// The next confirmations wait until the answer is let go.
    pub fn hold_answers(&self) -> Arc<Notify> {
        self.held.lock().insert(Arc::default()).clone()
    }
    /// The next call owes the user a question (`AppActions::owes_question`).
    pub fn owe_a_question(&self) {
        self.owed.store(true, SeqCst);
    }
    /// Which reads change something (`AppActions::changes`).
    pub fn changes_when(&self, f: impl Fn(&str, &Value) -> bool + Send + Sync + 'static) {
        *self.changes.lock() = Some(Arc::new(f));
    }
    /// How the app names a change's target, or refuses it (`AppActions::describe`).
    pub fn describe_as(&self, f: impl Fn(&AppCall, ConfirmText) -> Result<ConfirmText, OpError> + Send + Sync + 'static) {
        *self.describe.lock() = Some(Arc::new(f));
    }
    /// The project of every Agent mode thread (`AppActions::thread_project`).
    pub fn threads_in(&self, project: &str) {
        *self.thread_project.lock() = Some(project.to_string());
    }
    /// These agents may do more than any other: a text for one is always asked about (`AppActions::about_receiver`).
    pub fn may_more(&self, agents: &[&str]) {
        *self.may_more.lock() = agents.iter().map(|agent| agent.to_string()).collect();
    }
    /// What the user answers to every confirmation.
    pub fn allow(&self, yes: bool) {
        *self.said.lock() = if yes { Said::Yes } else { Said::No };
    }
    /// Nobody answers a confirmation in time.
    pub fn stay_silent(&self) {
        *self.said.lock() = Said::Nothing;
    }
    /// What becomes of the question whether to end the pause (`AppActions::resume`); without it the pause stays.
    pub fn resume_with(&self, f: impl Fn() -> Result<(), OpError> + Send + Sync + 'static) {
        *self.resume.lock() = Some(Arc::new(f));
    }
    /// An agent that the user did not start.
    pub fn works_alone(&self, actor: &str) {
        self.unattended.lock().push(actor.to_string());
    }
    /// Who asked to end the pause, for which group and action.
    pub fn resumes(&self) -> Vec<(String, String, String)> {
        self.book.lock().resumes.clone()
    }
    /// How long every run takes.
    pub fn delay(&self, d: Duration) {
        *self.delay.lock() = d;
    }
    pub fn answer(&self, f: impl Fn(&AppCall) -> Result<Value, OpError> + Send + Sync + 'static) {
        *self.runner.lock() = Arc::new(f);
    }
    /// How many runs heard that their call was cancelled.
    pub fn cancelled(&self) -> usize {
        self.cancelled.load(SeqCst)
    }
    /// The runs so far: (group, action, args).
    pub fn runs(&self) -> Vec<(String, String, Value)> {
        self.book.lock().runs.clone()
    }
    pub fn confirms(&self) -> Vec<(String, ConfirmText)> {
        self.book.lock().confirms.clone()
    }
    /// The Activity entries: (cell, group, action, target, outcome).
    pub fn records(&self) -> Vec<(String, String, String, String, String)> {
        self.book.lock().records.clone()
    }
    pub fn lates(&self) -> Vec<(String, String, String, Result<Value, OpError>)> {
        self.book.lock().lates.clone()
    }
}

impl AppActions for FakeApp {
    fn run(&self, call: AppCall, _def: &'static ActionDef) -> BoxFuture<'static, Result<Value, OpError>> {
        self.book.lock().runs.push((call.group.clone(), call.action.clone(), call.args.clone()));
        let (runner, delay, cancelled) = (self.runner.lock().clone(), *self.delay.lock(), self.cancelled.clone());
        Box::pin(async move {
            tokio::select! {
                () = tokio::time::sleep(delay), if !delay.is_zero() => {}
                () = call.cancel.cancelled(), if !delay.is_zero() => {
                    cancelled.fetch_add(1, SeqCst);
                    return Err(OpError::Aborted);
                }
                else => {}
            }
            runner(&call)
        })
    }
    fn confirm(&self, cell: &str, text: ConfirmText) -> BoxFuture<'static, Said> {
        self.book.lock().confirms.push((cell.to_string(), text));
        let (said, held) = (self.said.lock().clone(), self.held.lock().clone());
        Box::pin(async move {
            if let Some(held) = held {
                held.notified().await;
            }
            said
        })
    }
    fn resume(&self, call: &AppCall) -> BoxFuture<'static, Result<(), OpError>> {
        self.book.lock().resumes.push((call.cell.clone(), call.group.clone(), call.action.clone()));
        let resume = self.resume.lock().clone();
        let (held, gone) = (self.held.lock().clone(), call.gone.clone());
        Box::pin(async move {
            if let Some(held) = held {
                tokio::select! {
                    () = held.notified() => {}
                    () = gone.cancelled() => return Err(OpError::message(crate::service::PAUSED)),
                }
            }
            resume.map_or_else(|| Err(OpError::message(crate::service::PAUSED)), |resume| resume())
        })
    }
    fn is_unattended(&self, actor: &str) -> BoxFuture<'static, bool> {
        let is_unattended = self.unattended.lock().iter().any(|alone| alone == actor);
        Box::pin(async move { is_unattended })
    }
    fn owes_question(&self, _call: &AppCall) -> Result<bool, OpError> {
        Ok(self.owed.swap(false, SeqCst))
    }
    /// A profile with `--yolo` has full access.
    fn profile_text(&self, state: &Value, profile_id: &str) -> String {
        let profile = state["profiles"].as_array().and_then(|all| all.iter().find(|profile| profile["id"] == *profile_id));
        let name = profile.and_then(|profile| profile["name"].as_str()).unwrap_or(profile_id);
        let is_full = profile.and_then(|profile| profile["args"].as_str()).is_some_and(|args| args.contains("--yolo"));
        if is_full { format!("{name}, full access") } else { name.to_string() }
    }
    fn record(&self, cell: &str, group: &str, action: &str, target: &str, outcome: &str) {
        self.book.lock().records.push((cell.into(), group.into(), action.into(), target.into(), outcome.into()));
    }
    fn about_receiver(&self, _from: &str, to: &str, question: ConfirmText) -> BoxFuture<'static, (Gate, ConfirmText)> {
        let may_more = self.may_more.lock().iter().any(|agent| agent == to);
        let answer = match may_more {
            true => (Gate::AlwaysConfirm, {
                let target = question.target.clone();
                question.note(RECEIVER_MAY_MORE, [("target", target)])
            }),
            false => (Gate::Confirm, question),
        };
        Box::pin(async move { answer })
    }
    /// Knows the thread `t1`, of the project `p`.
    fn thread_info(&self, thread: &str) -> BoxFuture<'static, Option<Value>> {
        let info = (thread == "t1").then(|| json!({ "name": "Plan", "projectId": "p", "cwd": "/p", "provider": "codex" }));
        Box::pin(async move { info })
    }
    fn late(&self, cell: &str, group: &str, action: &str, _target: &str, outcome: &Result<Value, OpError>) {
        self.book.lock().lates.push((cell.into(), group.into(), action.into(), outcome.clone()));
    }
    fn changes(&self, def: &'static ActionDef, args: &Value) -> bool {
        self.changes.lock().as_ref().is_some_and(|f| f(&format!("{}.{}", def.group, def.action), args))
    }
    fn thread_project(&self, _actor: &str) -> Option<String> {
        self.thread_project.lock().clone()
    }
    fn describe(
        &self,
        call: &AppCall,
        _def: &'static ActionDef,
        text: ConfirmText,
    ) -> BoxFuture<'static, Result<ConfirmText, OpError>> {
        let text = match self.describe.lock().as_ref() {
            Some(f) => f(call, text),
            None => Ok(text),
        };
        Box::pin(async move { text })
    }
}
