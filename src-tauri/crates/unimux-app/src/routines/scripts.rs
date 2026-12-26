//! The scripts of routines and workflows. They run like the refresh scripts of the dashboard: only with the user's consent
//! for their exact content, by the same runner and stopped by the same switch.

use std::sync::Arc;

use futures::FutureExt;
use futures::future::BoxFuture;
use unimux_core::time::now_ms;
use unimux_dashboard::model::RefreshFailKind;
use unimux_routines::{ScriptOutcomeView, ScriptRef};

use crate::context::AppContext;
use crate::dashboard::DashboardService;

// Polish keys of `src/shared/orchestrationMessages.ts` and `dashboardCalmMessages.ts`.
const NEEDS_CONSENT: &str = "Skrypt wymaga Twojej zgody.";
const SCRIPTS_PAUSED: &str = "Skrypty są wstrzymane. Wznów je na stronie Pulpit.";
const SCRIPT_FAILED: &str = "Skrypt nie powiódł się.";

/// What `DashboardService::run_script_ref` says while the user paused every script.
const PAUSED: &str = "paused";

/// Whose script it is, for the consent and its question.
#[derive(Debug, Clone)]
pub enum ScriptOwner {
    Routine {
        id: String,
        name: String,
    },
    /// `id` is `<workflowId>:<stepId>`: the user allows a script for every run of the workflow, not for one.
    Workflow {
        id: String,
        name: String,
    },
}

impl ScriptOwner {
    /// What a consent is given for.
    pub fn subject(&self) -> String {
        match self {
            ScriptOwner::Routine { id, .. } => format!("routine:{id}"),
            ScriptOwner::Workflow { id, .. } => format!("workflow:{id}"),
        }
    }

    fn label(&self) -> &str {
        match self {
            ScriptOwner::Routine { name, .. } | ScriptOwner::Workflow { name, .. } => name,
        }
    }
}

/// Runs a script the user allowed. Without a consent the user is asked and the script does not run this time. A failure always
/// has a message for the user: a Polish key, or what the system said.
pub fn run_check_script(ctx: &Arc<AppContext>, owner: ScriptOwner, script: &ScriptRef) -> BoxFuture<'static, ScriptOutcomeView> {
    let (ctx, script) = (ctx.clone(), script.clone());
    async move {
        let c = ctx.clone();
        // The first call reads the dashboard file.
        let dashboard = tokio::task::spawn_blocking(move || DashboardService::get_or_start(&c)).await.ok().flatten();
        match dashboard {
            Some(dashboard) => explained(dashboard.run_script_ref(&owner.subject(), owner.label(), &script).await),
            None => explained(failed(RefreshFailKind::Start, None)),
        }
    }
    .boxed()
}

/// The consent of an owner whose script is gone or another one ends.
pub fn forget_consent(ctx: &Arc<AppContext>, owner: &ScriptOwner) {
    if let Some(dashboard) = DashboardService::get_or_start(ctx)
        && let Err(error) = dashboard.forget_subject(&owner.subject())
    {
        ctx.crash.warn(&format!("routines: could not save that a consent ended: {error}"));
    }
}

pub fn failed(kind: RefreshFailKind, message: Option<String>) -> ScriptOutcomeView {
    ScriptOutcomeView { ok: false, fail: Some(kind), stdout: String::new(), message, at_ms: now_ms() }
}

fn explained(outcome: ScriptOutcomeView) -> ScriptOutcomeView {
    if outcome.ok {
        return outcome;
    }
    let message = match (outcome.fail, outcome.message.as_deref().map(str::trim)) {
        (Some(RefreshFailKind::Consent), _) => NEEDS_CONSENT.into(),
        (Some(RefreshFailKind::Start), Some(PAUSED)) => SCRIPTS_PAUSED.into(),
        (_, Some(message)) if !message.is_empty() => message.into(),
        _ => SCRIPT_FAILED.into(),
    };
    ScriptOutcomeView { message: Some(message), ..outcome }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_failure_has_a_message_for_the_user() {
        let message = |kind, message: Option<&str>| explained(failed(kind, message.map(Into::into))).message.unwrap();
        assert_eq!(message(RefreshFailKind::Consent, None), NEEDS_CONSENT);
        assert_eq!(message(RefreshFailKind::Start, Some("paused")), SCRIPTS_PAUSED);
        assert_eq!(message(RefreshFailKind::Exit, Some(" \n")), SCRIPT_FAILED);
        assert_eq!(message(RefreshFailKind::Exit, Some("Error: no network\n")), "Error: no network");
        let ok = ScriptOutcomeView { ok: true, fail: None, stdout: "{}".into(), message: None, at_ms: 1 };
        assert_eq!(explained(ok.clone()), ok);
    }
}
