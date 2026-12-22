//! The scripts of routines and workflow steps: the same consent and pause as the refresh scripts of the cards.

use std::path::PathBuf;
use std::sync::{Arc, LazyLock};

use serde_json::Value;
use unimux_core::time::now_ms;
use unimux_dashboard::model::RefreshFailKind;
use unimux_dashboard::scripts::{
    MAX_CONCURRENT, MAX_STDOUT, RUN_TIMEOUT, ScriptOutcomeView, ScriptRef, ScriptRequest, ScriptRunner,
};

use super::consent_flow::{ConsentScript, ConsentSubject};
use super::{CLOSING, DashboardService, NO_CONSENTS, project_root};

static RUNNER: LazyLock<Arc<ScriptRunner>> = LazyLock::new(|| ScriptRunner::new(MAX_CONCURRENT));

/// Why a script does not run now.
enum Held {
    Failed(RefreshFailKind, String),
    /// The user has to allow it first.
    Ask(Box<ConsentSubject>),
}

impl DashboardService {
    /// Runs the script when the user allowed its present content for `subject` (`routine:<id>` or `workflow:<workflowId>:<stepId>`).
    /// Without a consent the main window asks for it and the script does not run this time.
    pub async fn run_script_ref(&self, subject: &str, owner_label: &str, script: &ScriptRef) -> ScriptOutcomeView {
        // Hashing reads the files of the script.
        let checked = match self.me.upgrade() {
            Some(me) => {
                let (subject, label, script) = (subject.to_string(), owner_label.to_string(), script.clone());
                tokio::task::spawn_blocking(move || me.checked(&subject, &label, &script)).await
            }
            None => Ok(Err(Held::Failed(RefreshFailKind::Start, CLOSING.into()))),
        };
        let request = match checked {
            Ok(Ok(request)) => request,
            Ok(Err(Held::Failed(kind, message))) => return failed(kind, message),
            Ok(Err(Held::Ask(question))) => {
                self.consents.ask(*question, None).await;
                return failed(RefreshFailKind::Consent, "The user has not allowed this script yet.".into());
            }
            Err(error) => return failed(RefreshFailKind::Start, error.to_string()),
        };
        let outcome = RUNNER.run(request).await;
        ScriptOutcomeView {
            ok: outcome.ok,
            fail: outcome.fail,
            stdout: outcome.stdout,
            message: Some(outcome.stderr_tail).filter(|tail| !outcome.ok && !tail.trim().is_empty()),
            at_ms: now_ms(),
        }
    }

    fn checked(&self, subject: &str, owner_label: &str, script: &ScriptRef) -> Result<ScriptRequest, Held> {
        let start = |message: &str| Held::Failed(RefreshFailKind::Start, message.into());
        let ctx = self.ctx.upgrade().ok_or_else(|| start(CLOSING))?;
        if ctx.state.get().pointer("/settings/dashboardScriptsPaused") == Some(&Value::Bool(true)) {
            return Err(start("paused"));
        }
        let root = project_root(&ctx, Some(&script.project_id)).ok_or_else(|| start("The project was not found."))?;
        let read = ConsentScript::read(&script.argv, &root).map_err(|message| start(&message))?;
        let consents = self.consents.consents();
        if consents.read_only() {
            return Err(Held::Failed(RefreshFailKind::Consent, NO_CONSENTS.into()));
        }
        let given = consents.hash_of(subject);
        if given.as_ref() != Some(&read.hash) {
            return Err(Held::Ask(Box::new(ConsentSubject {
                subject: subject.into(),
                changed: given.is_some(),
                owner_label: owner_label.into(),
                card: None,
                script: read,
            })));
        }
        Ok(ScriptRequest {
            program: PathBuf::from(&read.interpreter),
            args: script.argv.iter().skip(1).cloned().collect(),
            cwd: root,
            timeout: RUN_TIMEOUT,
            max_output: MAX_STDOUT,
        })
    }
}

fn failed(kind: RefreshFailKind, message: String) -> ScriptOutcomeView {
    ScriptOutcomeView { ok: false, fail: Some(kind), stdout: String::new(), message: Some(message), at_ms: now_ms() }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::super::consent_flow::EVENT;
    use super::super::tests::rig_with;
    use super::*;

    const SUBJECT: &str = "routine:r1";

    #[tokio::test]
    async fn a_script_of_a_routine_runs_only_with_a_consent() {
        let project = tempfile::tempdir().unwrap();
        std::fs::write(project.path().join("check.js"), "console.log(JSON.stringify({ wakeAgent: false }))").unwrap();
        let state = json!({ "version": 1, "settings": {}, "projects": [{ "id": "p", "path": project.path(), "tabs": [] }] });
        let (rig, seen) = rig_with("dashboard=on", state);
        let service = rig.ctx.dashboard.get().unwrap().clone();
        let script = ScriptRef { argv: vec!["node".into(), "check.js".into()], project_id: "p".into() };
        let run = async || service.run_script_ref(SUBJECT, "Report", &script).await;
        let asked = || seen.of(EVENT).iter().map(|args| args[0].clone()).filter(|q| q.get("done").is_none()).collect::<Vec<_>>();

        assert_eq!(run().await.fail, Some(RefreshFailKind::Consent));
        assert_eq!(run().await.fail, Some(RefreshFailKind::Consent));
        let question = asked();
        assert_eq!(question.len(), 1, "the same question is asked once");
        assert_eq!((&question[0]["subject"], &question[0]["ownerLabel"]), (&json!(SUBJECT), &json!("Report")));

        rig.invoke("dashboard:consent:answer", vec![question[0]["id"].clone(), json!(true)]).await.unwrap();
        let outcome = run().await;
        assert_eq!((outcome.ok, outcome.stdout.trim()), (true, r#"{"wakeAgent":false}"#), "{outcome:?}");

        // Other content needs another consent, and so does everything once the owner is gone.
        std::fs::write(project.path().join("check.js"), "process.exit(3)").unwrap();
        assert_eq!(run().await.fail, Some(RefreshFailKind::Consent));
        assert_eq!(asked()[1]["reason"], json!("changed"));
        rig.invoke("dashboard:consent:answer", vec![asked()[1]["id"].clone(), json!(true)]).await.unwrap();
        assert_eq!(run().await.fail, Some(RefreshFailKind::Exit));
        service.forget_subject(SUBJECT).unwrap();
        assert_eq!(run().await.fail, Some(RefreshFailKind::Consent));

        let paused = |s: &Value| {
            let mut s = s.clone();
            s["settings"]["dashboardScriptsPaused"] = json!(true);
            Ok(s)
        };
        rig.ctx.state.change(paused, None, false).unwrap();
        let outcome = run().await;
        assert_eq!((outcome.fail, outcome.message.as_deref()), (Some(RefreshFailKind::Start), Some("paused")));
        rig.ctx.saver.stop();
    }
}
