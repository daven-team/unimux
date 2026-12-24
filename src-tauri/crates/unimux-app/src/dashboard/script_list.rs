//! The refresh scripts as Settings > Pulpit lists them (`dashboard:scripts`): one row for every card with a refresh.

use std::sync::Arc;

use serde::Serialize;
use unimux_core::time::now_ms;
use unimux_dashboard::model::{Card, LastRefresh, OwnerKind, RefreshSpec};

use super::scheduler::waits_for_consent;
use super::{DashboardService, actor, card_subject, project_root};
use crate::context::AppContext;

/// Whether the user allowed what a card runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ConsentState {
    Allowed,
    /// Never allowed, and the question is open.
    Pending,
    /// Another content was allowed.
    Changed,
    /// Never allowed, and nobody asks (unimux was started again).
    Missing,
}

/// The `ScriptInfo` of dashboard.ts.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptInfo {
    pub card_id: String,
    pub card_title: String,
    pub owner_kind: OwnerKind,
    pub owner_id: String,
    pub owner_label: String,
    /// Empty for a card without a project.
    pub project_id: String,
    pub argv: Vec<String>,
    pub every_seconds: u32,
    pub paused: bool,
    pub consent: ConsentState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_refresh: Option<LastRefresh>,
    pub next_run_at: Option<i64>,
    pub failures: u32,
}

impl DashboardService {
    /// Every card with a refresh, in the order of the dashboard. Reads the scripts, so not on an async worker.
    pub fn scripts(&self) -> Vec<ScriptInfo> {
        let Some(ctx) = self.ctx.upgrade() else { return Vec::new() };
        let stopped = self.store.read_only().is_some() || self.all_paused();
        let cards = self.snapshot().cards.into_iter();
        cards.filter_map(|card| card.refresh.clone().map(|spec| self.script_info(&ctx, card, spec, stopped))).collect()
    }

    fn script_info(&self, ctx: &Arc<AppContext>, card: Card, spec: RefreshSpec, stopped: bool) -> ScriptInfo {
        let consent = self.consent_state(ctx, &card, &spec);
        let now = now_ms();
        let runs = !stopped && consent == ConsentState::Allowed;
        ScriptInfo {
            next_run_at: runs.then(|| self.due_at(&card, now)).flatten().map(|at| at.max(now)),
            owner_label: actor::owner_label(ctx, card.owner_kind, &card.owner_id),
            consent,
            card_id: card.id,
            card_title: card.title,
            owner_kind: card.owner_kind,
            owner_id: card.owner_id,
            project_id: card.project_id.unwrap_or_default(),
            argv: spec.argv,
            every_seconds: spec.every_seconds,
            paused: card.refresh_paused,
            last_refresh: card.last_refresh,
            failures: card.failures.unwrap_or(0),
        }
    }

    fn consent_state(&self, ctx: &AppContext, card: &Card, spec: &RefreshSpec) -> ConsentState {
        let subject = card_subject(&card.id);
        let consents = self.consents.consents();
        let (Some(allowed), Some(granted_at)) = (consents.hash_of(&subject), consents.granted_at(&subject)) else {
            return if self.consents.asks(&subject) { ConsentState::Pending } else { ConsentState::Missing };
        };
        let root = project_root(ctx, card.project_id.as_deref());
        // A script that cannot be read does not run either; its last refresh says why.
        let now = root.and_then(|root| self.current_hash(&spec.argv, &root));
        if waits_for_consent(card, granted_at) || now.is_some_and(|hash| hash != allowed) {
            ConsentState::Changed
        } else {
            ConsentState::Allowed
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};
    use unimux_dashboard::apply::RefreshResult;
    use unimux_dashboard::{Actor, Change};

    use super::super::consent_flow::tests::{Lab, SCRIPT, lab_with_scripts, script};
    use super::super::tests::{add, agent, rig_with};
    use super::*;

    impl Lab {
        async fn scripts(&self) -> Vec<Value> {
            let answer = self.rig.invoke("dashboard:scripts", vec![]).await.unwrap();
            answer.as_array().unwrap().clone()
        }

        async fn consent(&self) -> Value {
            self.scripts().await[0]["consent"].clone()
        }
    }

    #[tokio::test]
    async fn lists_every_card_with_a_refresh() {
        // The global pause is on: nothing runs by itself.
        let lab = lab_with_scripts(false);
        lab.service.apply(add("b"), &agent()).unwrap();
        assert_eq!(lab.scripts().await, Vec::<Value>::new());
        lab.service.apply(Change::SetRefresh { id: "a".into(), refresh: Some(script()) }, &agent()).unwrap();
        let card = lab.card();
        let want = json!([{ "cardId": "a", "cardTitle": "A", "ownerKind": "cell", "ownerId": card.owner_id, "ownerLabel": "Builder",
            "projectId": "p", "argv": ["node", SCRIPT], "everySeconds": 900, "paused": false, "consent": "missing",
            "nextRunAt": null, "failures": 0 }]);
        assert_eq!(json!(lab.scripts().await), want);
        lab.rig.ctx.saver.stop();
    }

    #[tokio::test]
    async fn tells_what_the_user_allowed_and_when_the_next_run_is() {
        let lab = lab_with_scripts(false);
        let set = || {
            let service = lab.service.clone();
            tokio::spawn(async move { service.set_refresh("a", Some(script()), &agent()).await })
        };
        let first = set();
        let question = lab.question(0).await;
        assert_eq!(lab.consent().await, "pending");
        lab.answer(&question, true).await;
        first.await.unwrap().unwrap();
        assert_eq!(lab.consent().await, "allowed");
        // All scripts are paused.
        assert_eq!(lab.scripts().await[0]["nextRunAt"], Value::Null);

        let last = now_ms();
        let failed = RefreshResult::Failed { fail_kind: unimux_dashboard::model::RefreshFailKind::Exit, message: "no".into() };
        lab.service.apply(Change::RefreshResult { id: "a".into(), at: last, result: failed }, &Actor::runner()).unwrap();
        lab.service.apply(Change::PauseRefresh { id: "a".into(), paused: true }, &Actor::user()).unwrap();
        let run = |state: &Value| {
            let mut next = state.clone();
            next["settings"] = json!({});
            Ok(next)
        };
        lab.rig.ctx.state.change(run, None, false).unwrap();
        let row = lab.scripts().await.remove(0);
        assert_eq!((&row["paused"], &row["nextRunAt"], &row["failures"]), (&json!(true), &Value::Null, &json!(2)));
        assert_eq!(row["lastRefresh"], json!({ "at": last, "ok": false, "kind": "exit", "message": "no" }));
        lab.service.apply(Change::PauseRefresh { id: "a".into(), paused: false }, &Actor::user()).unwrap();
        // The refusal before the consent and the failed run: four times the interval.
        assert_eq!(lab.scripts().await[0]["nextRunAt"], json!(last + 3_600_000));

        std::fs::write(lab.project.path().join(SCRIPT), "console.log('another')").unwrap();
        let row = lab.scripts().await.remove(0);
        assert_eq!((&row["consent"], &row["nextRunAt"]), (&json!("changed"), &Value::Null));
        lab.rig.ctx.saver.stop();
    }

    #[tokio::test]
    async fn an_answer_tells_the_window_to_read_the_list_again() {
        let lab = lab_with_scripts(false);
        let service = lab.service.clone();
        let set = tokio::spawn(async move { service.set_refresh("a", Some(script()), &agent()).await });
        let question = lab.question(0).await;
        let told = || lab.seen.of("dashboard:changed").len();
        let before = told();
        lab.answer(&question, true).await;
        set.await.unwrap().unwrap();
        assert_eq!(told(), before + 1);
        // A question that is closed changes nothing.
        lab.answer(&question, true).await;
        assert_eq!(told(), before + 1);
        lab.rig.ctx.saver.stop();
    }

    #[tokio::test]
    async fn answers_an_empty_list_with_the_switch_off() {
        let (rig, _seen) = rig_with("dashboard=off", json!({ "version": 1, "projects": [] }));
        assert_eq!(rig.invoke("dashboard:scripts", vec![]).await.unwrap(), json!([]));
        rig.ctx.saver.stop();
    }
}
