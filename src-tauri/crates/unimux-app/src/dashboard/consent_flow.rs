//! The question before a script may run (`dashboard:consent`, answered by `dashboard:consent:answer`): the main window shows
//! the exact command, the program behind it and the contents of its files. A question has no time limit of its own: it stays
//! until the user answers or until what it asks about is gone, and a reloaded window gets the open ones again. Consents are
//! given for the hash of what was shown, so a script that changes while the user reads needs another one.

use std::ffi::OsString;
use std::io;
use std::path::Path;
use std::time::Duration;

use parking_lot::Mutex;
use serde_json::{Value, json};
use tokio::sync::oneshot;
use unimux_core::time::now_ms;
use unimux_dashboard::consent::{ConsentRecord, ConsentStore, Preview, ShownFile, consent_preview, resolve_program};
use unimux_dashboard::scripts::path_of;

use crate::mcp_app::{Asking, Attention, Emit};

pub const EVENT: &str = "dashboard:consent";
/// An agent waits so long for the answer; the question then stays open without it.
pub const CONSENT_WAIT: Duration = Duration::from_secs(120);

/// A command as the user is asked about it.
pub struct ConsentScript {
    pub hash: String,
    pub argv: Vec<String>,
    /// The absolute path of the program.
    pub interpreter: String,
    pub project_root: String,
    pub files: Vec<ShownFile>,
    pub uncovered_folders: Vec<String>,
}

impl ConsentScript {
    /// Finds the program with the environment the script will have and reads the files of the command. The error is a text for
    /// the agent.
    pub fn read(argv: &[String], project_root: &Path, env: &[(OsString, OsString)]) -> Result<ConsentScript, String> {
        let program = argv.first().ok_or("argv must start with a program")?;
        let interpreter = resolve_program(program, project_root, path_of(env))?;
        let Preview { hash, files, uncovered_folders } =
            consent_preview(argv, &interpreter, project_root).map_err(|e| e.to_string())?;
        Ok(ConsentScript {
            hash,
            argv: argv.to_vec(),
            interpreter: interpreter.display().to_string(),
            project_root: project_root.display().to_string(),
            files,
            uncovered_folders,
        })
    }
}

/// The card a script refreshes.
pub struct ConsentCard {
    pub id: String,
    pub title: String,
    pub every_seconds: u32,
}

/// What the user is asked.
pub struct ConsentSubject {
    /// `card:<id>`, `routine:<id>` or `workflow:<workflowId>:<stepId>`.
    pub subject: String,
    /// The user allowed another content for the same subject before.
    pub changed: bool,
    pub owner_label: String,
    /// The terminal cell whose agent asks: the user may have muted it.
    pub cell: Option<String>,
    pub card: Option<ConsentCard>,
    pub script: ConsentScript,
}

impl ConsentSubject {
    /// The `ConsentRequest` of dashboard.ts.
    fn payload(&self, id: &str) -> Value {
        let script = &self.script;
        let mut payload = json!({
            "id": id,
            "subject": self.subject,
            "reason": if self.changed { "changed" } else { "new" },
            "ownerLabel": self.owner_label,
            "argv": script.argv,
            "interpreter": script.interpreter,
            "projectRoot": script.project_root,
            "files": script.files,
            "uncoveredFolders": script.uncovered_folders,
        });
        if let Some(card) = &self.card {
            payload["cardId"] = json!(card.id);
            payload["cardTitle"] = json!(card.title);
            payload["everySeconds"] = json!(card.every_seconds);
        }
        payload
    }

    fn into_record(self) -> ConsentRecord {
        let ConsentScript { hash, argv, interpreter, project_root, .. } = self.script;
        ConsentRecord { hash, subject: self.subject, argv, interpreter, project_root, granted_at: 0 }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConsentAnswer {
    Allowed,
    Denied,
    /// Not answered in time (the question stays), or a newer question about the same subject took its place.
    Pending,
}

/// Runs when the user denied, before the ones who wait hear it.
pub type OnDeny = Box<dyn Fn(&ConsentRecord) + Send + Sync>;

/// The open questions and the consents given so far.
pub struct ConsentAsker {
    emit: Emit,
    attention: Attention,
    consents: ConsentStore,
    on_deny: OnDeny,
    /// Oldest first, at most one for a subject. Events are sent under the lock, so the window sees them in order.
    open: Mutex<Vec<Question>>,
}

struct Question {
    id: String,
    asked_at: i64,
    payload: Value,
    record: ConsentRecord,
    waiting: Vec<oneshot::Sender<bool>>,
}

impl ConsentAsker {
    pub fn new(emit: Emit, attention: Attention, consents: ConsentStore, on_deny: OnDeny) -> ConsentAsker {
        ConsentAsker { emit, attention, consents, on_deny, open: Mutex::default() }
    }

    pub fn consents(&self) -> &ConsentStore {
        &self.consents
    }

    /// Asks the user and waits for the answer.
    pub async fn ask(&self, request: ConsentSubject, wait: Duration) -> ConsentAnswer {
        let (owner, cell) = (request.owner_label.clone(), request.cell.clone());
        let Some(answer) = self.question(request) else { return ConsentAnswer::Allowed };
        (self.attention)(Asking::New { cell: cell.as_deref(), name: &owner });
        match tokio::time::timeout(wait, answer).await {
            Ok(Ok(true)) => ConsentAnswer::Allowed,
            Ok(Ok(false)) => ConsentAnswer::Denied,
            _ => ConsentAnswer::Pending,
        }
    }

    /// Asks the user while nobody waits (a script that changed before its next run): no notification comes.
    pub fn post(&self, request: ConsentSubject) {
        drop(self.question(request));
    }

    /// Joins the open question about the same content, or takes the place of the one about an older content. `None`: the user
    /// allowed this content since the caller looked, in answer to the same question of another caller.
    fn question(&self, request: ConsentSubject) -> Option<oneshot::Receiver<bool>> {
        let (sender, answer) = oneshot::channel();
        // An answer is saved under this lock too, so it is seen here or its question is still open.
        let mut open = self.open.lock();
        if self.consents.allowed(&request.subject, &request.script.hash) {
            return None;
        }
        if let Some(question) = open.iter_mut().find(|q| q.record.subject == request.subject) {
            if question.record.hash == request.script.hash {
                question.waiting.retain(|waiting| !waiting.is_closed());
                question.waiting.push(sender);
                return Some(answer);
            }
            self.close(&mut open, &request.subject);
        }
        let id = uuid::Uuid::new_v4().to_string();
        let payload = request.payload(&id);
        (self.emit)(EVENT, payload.clone());
        open.push(Question { id, asked_at: now_ms(), payload, record: request.into_record(), waiting: vec![sender] });
        self.count(&open);
        Some(answer)
    }

    /// The user's answer; false for a question that is not open any more. A consent that cannot be saved is an error and
    /// leaves the question open. Writes files, so not on an async worker.
    pub fn answer(&self, id: &str, allow: bool) -> io::Result<bool> {
        let question = {
            let mut open = self.open.lock();
            let Some(at) = open.iter().position(|q| q.id == id) else { return Ok(false) };
            if allow {
                let record = open[at].record.clone();
                // Always later than the question and the consent before, whatever the clock does: the scheduler tells by it that a
                // card which waited for the user may go on.
                let before = self.consents.granted_at(&record.subject).unwrap_or(0).max(open[at].asked_at);
                self.consents.grant(ConsentRecord { granted_at: now_ms().max(before + 1), ..record })?;
            }
            let question = open.remove(at);
            self.count(&open);
            question
        };
        if !allow {
            (self.on_deny)(&question.record);
        }
        for waiting in question.waiting {
            let _ = waiting.send(allow);
        }
        Ok(true)
    }

    /// The user allowed the script in a chat. A question about the subject that is open here is answered by it. Writes files, so
    /// not on an async worker.
    pub fn agree(&self, subject: ConsentSubject) -> io::Result<()> {
        let record = subject.into_record();
        let mut open = self.open.lock();
        let before = self.consents.granted_at(&record.subject).unwrap_or(0);
        let subject = record.subject.clone();
        self.consents.grant(ConsentRecord { granted_at: now_ms().max(before + 1), ..record })?;
        self.close(&mut open, &subject);
        Ok(())
    }

    /// Whether a question about the subject is open.
    pub fn asks(&self, subject: &str) -> bool {
        self.open.lock().iter().any(|question| question.record.subject == subject)
    }

    /// The subject is gone or has another command: its question closes and its consent ends.
    pub fn forget(&self, subject: &str) -> io::Result<()> {
        self.close(&mut self.open.lock(), subject);
        self.consents.revoke_subject(subject)
    }

    /// The window (re)loaded: every open question again.
    pub fn replay(&self) {
        for question in self.open.lock().iter() {
            (self.emit)(EVENT, question.payload.clone());
        }
    }

    fn close(&self, open: &mut Vec<Question>, subject: &str) {
        for question in open.extract_if(.., |q| q.record.subject == subject) {
            (self.emit)(EVENT, json!({ "id": question.id, "done": true }));
        }
        self.count(open);
    }

    fn count(&self, open: &[Question]) {
        (self.attention)(Asking::Open(open.len()));
    }
}

#[cfg(test)]
pub(super) mod tests {
    use std::sync::Arc;

    use unimux_dashboard::model::{Card, OwnerKind, ParseMode, RefreshSpec};
    use unimux_dashboard::scripts::scrubbed_env;
    use unimux_dashboard::{Actor, Change, Refusal};

    use super::super::tests::{Rig, Seen, add, agent, rig_over, wait_for, watched_with};
    use super::super::{DashboardService, ScriptEnv, ScriptVars, SetRefreshOutcome};
    use super::*;

    pub(in crate::dashboard) const SCRIPT: &str = ".unimux/dashboard/prs.js";

    /// Card `a` of the cell `c1` in the project `p`, whose folder has a script.
    pub(in crate::dashboard) struct Lab {
        pub(in crate::dashboard) rig: Rig,
        pub(in crate::dashboard) seen: Arc<Seen>,
        pub(in crate::dashboard) service: Arc<DashboardService>,
        pub(in crate::dashboard) project: tempfile::TempDir,
    }

    fn lab() -> Lab {
        // The questions of the scheduler would come between the ones of the tests.
        lab_with_scripts(false)
    }

    pub(in crate::dashboard) fn lab_with_scripts(run: bool) -> Lab {
        lab_with_env(run, Box::new(|| ScriptVars { vars: scrubbed_env(), late: false }))
    }

    pub(in crate::dashboard) fn lab_with_env(run: bool, env: ScriptEnv) -> Lab {
        let project = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(project.path().join(".unimux/dashboard")).unwrap();
        std::fs::write(project.path().join(SCRIPT), "console.log(7)").unwrap();
        let cell = json!({ "id": "c1", "name": "Builder", "profileId": "claude" });
        let state = json!({ "version": 1, "settings": { "dashboardScriptsPaused": !run }, "projects": [{ "id": "p", "name": "Shop", "path": project.path(),
            "tabs": [{ "id": "g", "name": "Team", "cells": [cell] }] }] });
        let rig = rig_over("dashboard=on", state);
        let seen = watched_with(&rig.ctx, env);
        let service = rig.ctx.dashboard.get().unwrap().clone();
        service.apply(add("a"), &agent()).unwrap();
        Lab { rig, seen, service, project }
    }

    fn spec(argv: &[&str], every_seconds: u32) -> RefreshSpec {
        RefreshSpec { argv: argv.iter().map(|s| s.to_string()).collect(), every_seconds, parse: ParseMode::Auto }
    }

    pub(in crate::dashboard) fn script() -> RefreshSpec {
        spec(&["node", SCRIPT], 900)
    }

    impl Lab {
        /// Starts `setRefresh` of the card's own agent.
        fn set(&self, spec: RefreshSpec, wait: Duration) -> tokio::task::JoinHandle<Result<SetRefreshOutcome, Refusal>> {
            let service = self.service.clone();
            tokio::spawn(async move { service.set_refresh_within("a", Some(spec), &agent(), wait).await })
        }

        /// The questions sent so far, without the closed ones.
        pub(in crate::dashboard) fn asked(&self) -> Vec<Value> {
            self.seen.of(EVENT).into_iter().map(|args| args[0].clone()).filter(|q| q.get("done").is_none()).collect()
        }

        fn closed(&self) -> Vec<Value> {
            self.seen.of(EVENT).into_iter().map(|args| args[0].clone()).filter(|q| q.get("done").is_some()).collect()
        }

        pub(in crate::dashboard) async fn question(&self, nth: usize) -> Value {
            wait_for("the question", || self.asked().get(nth).cloned()).await
        }

        /// The user's answer, as the window gives it.
        pub(in crate::dashboard) async fn answer(&self, question: &Value, allow: bool) {
            self.rig.invoke("dashboard:consent:answer", vec![question["id"].clone(), json!(allow)]).await.unwrap();
        }

        pub(in crate::dashboard) fn card(&self) -> Card {
            self.service.snapshot().cards[0].clone()
        }

        fn hash(&self) -> String {
            ConsentScript::read(&script().argv, self.project.path(), &scrubbed_env()).unwrap().hash
        }

        fn allowed(&self) -> bool {
            self.service.consents.consents().allowed("card:a", &self.hash())
        }
    }

    const LONG: Duration = Duration::from_secs(60);

    #[tokio::test]
    async fn set_refresh_asks_consent_and_records_it_on_allow() {
        let lab = lab();
        let running = lab.set(script(), LONG);
        let question = lab.question(0).await;
        let root = lab.project.path().display().to_string();
        let interpreter = question["interpreter"].as_str().unwrap().to_string();
        assert!(Path::new(&interpreter).is_absolute(), "{interpreter}");
        let want = json!({ "id": question["id"], "subject": "card:a", "reason": "new", "ownerLabel": "Builder", "cardId": "a",
            "cardTitle": "A", "everySeconds": 900, "argv": ["node", SCRIPT], "interpreter": interpreter, "projectRoot": root,
            "files": [{ "path": SCRIPT, "text": "console.log(7)", "bytes": 14, "truncated": false, "binary": false }], "uncoveredFolders": [] });
        assert_eq!(question, want);
        assert!(!lab.allowed() && !running.is_finished());
        // A reloaded window gets it again.
        lab.service.replay_consents();
        assert_eq!(lab.asked(), [want.clone(), want]);

        lab.answer(&question, true).await;
        assert_eq!(running.await.unwrap(), Ok(SetRefreshOutcome::Allowed));
        assert!(lab.allowed());
        assert_eq!(lab.card().refresh, Some(script()));
        assert!(!lab.service.answer_consent(question["id"].as_str().unwrap(), false).unwrap());
        assert!(lab.allowed());
        // The same again needs no question; another interval does.
        assert_eq!(lab.set(script(), LONG).await.unwrap(), Ok(SetRefreshOutcome::Allowed));
        assert_eq!(lab.asked().len(), 2);
        let faster = lab.set(spec(&["node", SCRIPT], 60), LONG);
        let question = lab.question(2).await;
        assert_eq!((&question["everySeconds"], &question["reason"]), (&json!(60), &json!("new")));
        assert!(!lab.allowed());
        lab.answer(&question, true).await;
        assert_eq!(faster.await.unwrap(), Ok(SetRefreshOutcome::Allowed));
        lab.rig.ctx.saver.stop();
    }

    #[tokio::test]
    async fn the_question_of_a_muted_cell_brings_no_notification() {
        for (muted, told) in [(false, 1), (true, 0)] {
            let lab = lab();
            let mute = |state: &Value| {
                let mut state = state.clone();
                state["projects"][0]["tabs"][0]["cells"][0]["muted"] = json!(muted);
                Ok(state)
            };
            lab.rig.ctx.state.change(mute, None, false).unwrap();
            let os = crate::commands::os::tests::recording(&lab.rig.ctx);
            let running = lab.set(script(), LONG);
            let question = lab.question(0).await;
            lab.answer(&question, false).await;
            running.await.unwrap().unwrap();
            assert_eq!(os.told().len(), told, "muted: {muted}");
            lab.rig.ctx.saver.stop();
        }
    }

    #[tokio::test]
    async fn set_refresh_denied_removes_the_refresh() {
        let lab = lab();
        let running = lab.set(script(), LONG);
        let question = lab.question(0).await;
        assert!(lab.card().refresh.is_some());
        lab.answer(&question, false).await;
        assert_eq!(running.await.unwrap(), Ok(SetRefreshOutcome::Denied));
        assert_eq!(lab.card().refresh, None);
        assert!(!lab.allowed());
        lab.rig.ctx.saver.stop();
    }

    #[tokio::test]
    async fn set_refresh_pending_after_the_wait_keeps_the_request_open() {
        let lab = lab();
        assert_eq!(lab.set(script(), Duration::from_millis(50)).await.unwrap(), Ok(SetRefreshOutcome::Pending));
        assert!(lab.card().refresh.is_some() && lab.closed().is_empty());
        // Asked again meanwhile: the same question, and its answer reaches the one who waits.
        let again = lab.set(script(), LONG);
        let waiting =
            || (lab.service.consents.open.lock()[0].waiting.iter().filter(|w| !w.is_closed()).count() == 1).then_some(());
        wait_for("the second call", waiting).await;
        assert_eq!(lab.asked().len(), 1);
        lab.answer(&lab.asked()[0], true).await;
        assert_eq!(again.await.unwrap(), Ok(SetRefreshOutcome::Allowed));
        assert!(lab.allowed());
        lab.rig.ctx.saver.stop();
    }

    #[tokio::test]
    async fn a_question_the_user_answered_meanwhile_is_not_asked_again() {
        let lab = lab();
        // This caller saw that the script is not allowed, and the user says yes to another one before it asks.
        let Ok(super::super::PutRefresh::Ask(late)) = lab.service.put_refresh("a", script(), &agent()) else { panic!("allowed") };
        let running = lab.set(script(), LONG);
        lab.answer(&lab.question(0).await, true).await;
        assert_eq!(running.await.unwrap(), Ok(SetRefreshOutcome::Allowed));
        assert!(matches!(lab.service.consents.ask(*late, Duration::from_secs(5)).await, ConsentAnswer::Allowed));
        assert_eq!(lab.asked().len(), 1);
        lab.rig.ctx.saver.stop();
    }

    /// The card said that it waits for the user, who had just allowed the script, and nothing took that back.
    #[tokio::test]
    async fn a_card_the_user_allowed_meanwhile_does_not_say_that_it_waits_for_them() {
        let lab = lab();
        let looked = lab.service.look_at("a", &script(), &agent()).unwrap();
        let running = lab.set(script(), LONG);
        lab.answer(&lab.question(0).await, true).await;
        running.await.unwrap().unwrap();
        lab.service.put_looked("a", &script(), &agent(), looked).unwrap();
        assert!(lab.allowed());
        assert_eq!(lab.card().last_refresh, None);
        lab.rig.ctx.saver.stop();
    }

    #[tokio::test]
    async fn a_changed_script_is_asked_about_with_its_new_content() {
        let lab = lab();
        let running = lab.set(script(), LONG);
        lab.answer(&lab.question(0).await, true).await;
        running.await.unwrap().unwrap();
        std::fs::write(lab.project.path().join(SCRIPT), "console.log(8)").unwrap();
        let running = lab.set(script(), LONG);
        let question = lab.question(1).await;
        assert_eq!((&question["reason"], &question["files"][0]["text"]), (&json!("changed"), &json!("console.log(8)")));

        // It changes once more while the question is open: the older one closes, its answer changes nothing.
        std::fs::write(lab.project.path().join(SCRIPT), "console.log(9)").unwrap();
        let newest = lab.set(script(), LONG);
        let last = lab.question(2).await;
        assert_eq!(running.await.unwrap(), Ok(SetRefreshOutcome::Pending));
        assert_eq!(lab.closed(), [json!({ "id": question["id"], "done": true })]);
        lab.answer(&question, false).await;
        assert!(lab.card().refresh.is_some());

        // What was shown is what is allowed.
        std::fs::write(lab.project.path().join(SCRIPT), "console.log('late')").unwrap();
        lab.answer(&last, true).await;
        assert_eq!(newest.await.unwrap(), Ok(SetRefreshOutcome::Allowed));
        assert!(!lab.allowed());
        std::fs::write(lab.project.path().join(SCRIPT), "console.log(9)").unwrap();
        assert!(lab.allowed());
        lab.rig.ctx.saver.stop();
    }

    #[tokio::test]
    async fn removing_the_card_or_its_refresh_ends_the_question_and_the_consent() {
        let lab = lab();
        let pending = lab.set(script(), LONG);
        lab.question(0).await;
        let cleared = lab.service.set_refresh("a", None, &agent()).await;
        assert_eq!((cleared, pending.await.unwrap()), (Ok(SetRefreshOutcome::Cleared), Ok(SetRefreshOutcome::Pending)));
        assert_eq!((lab.closed().len(), lab.card().refresh), (1, None));

        let running = lab.set(script(), LONG);
        lab.answer(&lab.question(1).await, true).await;
        running.await.unwrap().unwrap();
        assert!(lab.allowed());
        lab.service.apply(Change::Remove { id: "a".into() }, &Actor::user()).unwrap();
        assert!(!lab.allowed());
        lab.rig.ctx.saver.stop();
    }

    #[tokio::test]
    async fn a_script_outside_the_project_is_refused_before_any_dialog() {
        let lab = lab();
        let outside = tempfile::NamedTempFile::new().unwrap();
        let path = outside.path().to_str().unwrap();
        for (argv, reason) in
            [(["node", path], "outside the project"), (["unimux-no-such-program", SCRIPT], "unimux-no-such-program")]
        {
            let Err(Refusal::Refresh(detail)) = lab.set(spec(&argv, 900), LONG).await.unwrap() else { panic!("{argv:?}") };
            assert!(detail.contains(reason), "{detail}");
        }
        assert!(lab.asked().is_empty() && lab.card().refresh.is_none());
        lab.rig.ctx.saver.stop();
    }

    #[tokio::test]
    async fn invalid_specs_are_refused_before_any_dialog() {
        let lab = lab();
        assert!(matches!(lab.set(spec(&["node", SCRIPT], 30), LONG).await.unwrap(), Err(Refusal::Refresh(_))));
        assert!(matches!(lab.set(spec(&[], 900), LONG).await.unwrap(), Err(Refusal::Refresh(_))));
        let other = Actor::agent(OwnerKind::Cell, "c2");
        assert!(matches!(lab.service.set_refresh("a", Some(script()), &other).await, Err(Refusal::NotOwner(_))));
        assert!(matches!(lab.service.set_refresh("x", Some(script()), &agent()).await, Err(Refusal::UnknownCard(_))));
        // A card of a project unimux does not have (any more).
        let Change::Add { title, request, size, cols, rows, body, .. } = add("b") else { unreachable!() };
        let elsewhere = Change::Add {
            id: "b".into(),
            project_id: Some("gone".into()),
            title,
            request,
            size,
            cols,
            rows,
            body,
            position: None,
        };
        lab.service.apply(elsewhere, &agent()).unwrap();
        assert!(matches!(lab.service.set_refresh("b", Some(script()), &agent()).await, Err(Refusal::Refresh(_))));
        assert!(lab.asked().is_empty() && lab.card().refresh.is_none());
        lab.rig.ctx.saver.stop();
    }

    #[tokio::test]
    async fn a_consent_that_cannot_be_saved_keeps_the_question() {
        let lab = lab();
        let running = lab.set(script(), LONG);
        let question = lab.question(0).await;
        // A folder in the place of the file.
        let file = lab.rig.ctx.data_dir.join("dashboard").join(unimux_dashboard::consent::FILE);
        std::fs::create_dir(&file).unwrap();
        let answer = vec![question["id"].clone(), json!(true)];
        assert!(lab.rig.invoke("dashboard:consent:answer", answer.clone()).await.is_err());
        assert!(!lab.allowed() && !running.is_finished());
        std::fs::remove_dir(&file).unwrap();
        lab.rig.invoke("dashboard:consent:answer", answer).await.unwrap();
        assert_eq!(running.await.unwrap(), Ok(SetRefreshOutcome::Allowed));
        lab.rig.ctx.saver.stop();
    }
}
