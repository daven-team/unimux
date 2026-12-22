//! What the routine engine needs from the app: the clock, the usage limits of the accounts hub, the switch to another account
//! (only when the user turned automatic switching on), the starts of threads and cells, scripts and notifications.

use std::collections::BTreeMap;
use std::sync::{Arc, Weak};

use futures::FutureExt;
use futures::future::BoxFuture;
use serde_json::Value;
use unimux_accounts::auto_switch::{AutoSwitchSettings, auto_switch_on};
use unimux_accounts::usage::UsageState;
use unimux_accounts::usage::types::Provider;
use unimux_core::i18n::translate;
use unimux_core::time::now_ms;
use unimux_dashboard::model::RefreshFailKind;
use unimux_mcp::service::{AutomationService, model};
use unimux_providers::{AutoSwitch, registry};
use unimux_routines::{Agreed, CellMode, Routine, RoutineDeps, RoutineRun, RoutineTarget, ScriptOutcomeView, ScriptRef, Trigger};

use super::agreed;
use super::scripts::{self, ScriptOwner};
use super::starts::{self, CLOSING, CellPrompt, StartedRun};
use super::workflows::{cell_turn, says_when_done};
use crate::chat_wiring::blocking;
use crate::commands::accounts::usage;
use crate::commands::os::language;
use crate::context::AppContext;
use crate::mcp_app::routines::project_of;

/// The title of a notification that names no routine.
const SCHEDULE: &str = "Harmonogram";

/// When the limit of the provider's main account resets (ms): the latest reset of the windows that are used up. `None` when
/// it can work.
pub fn reset_from_usage(state: &UsageState, provider: &str, now_ms: i64) -> Option<i64> {
    let cards = state.providers.iter().filter(|card| card.active && card.provider.as_str() == provider);
    let used_up = cards.flat_map(|card| &card.windows).filter(|window| window.used_percent >= 100.0);
    used_up.map(|window| (window.resets_at * 1000.0) as i64).filter(|at| *at > now_ms).max()
}

/// [`reset_from_usage`] of the accounts hub; `None` also when the usage is not read.
pub fn known_reset(provider: &str, now_ms: i64) -> Option<i64> {
    reset_from_usage(&usage::existing()?.usage.state(), provider, now_ms)
}

/// Reads the usage of the accounts now: a limit was hit that the last reading does not show yet.
pub fn read_usage_now() {
    if let Some(hub) = usage::existing() {
        tauri::async_runtime::spawn(hub.usage.refresh(true, true, None));
    }
}

/// Whether a routine may change the main account of the provider: the user turned automatic switching on for it, and its
/// provider allows that.
pub fn may_switch(settings: &Value, provider: &str) -> bool {
    let allowed = registry().get(provider).is_some_and(|known| known.auto_switch == AutoSwitch::Allowed);
    let on = |provider| auto_switch_on(&AutoSwitchSettings::from_value(settings.get("accountSwitch")), provider);
    allowed && Provider::parse(provider).is_some_and(on)
}

/// Holds the context weakly: the context owns the service.
pub struct AppRoutineDeps {
    ctx: Weak<AppContext>,
    clock_offset_ms: i64,
    /// Held while a cell is added, so that runs of the same minute share a grid.
    grids: Arc<tokio::sync::Mutex<()>>,
}

impl AppRoutineDeps {
    pub fn new(ctx: &Arc<AppContext>) -> AppRoutineDeps {
        AppRoutineDeps {
            ctx: Arc::downgrade(ctx),
            clock_offset_ms: ctx.overrides.clock_offset_ms.unwrap_or(0),
            grids: Arc::default(),
        }
    }

    pub fn now(&self) -> i64 {
        now_ms() + self.clock_offset_ms
    }
}

impl RoutineDeps for AppRoutineDeps {
    fn now_ms(&self) -> i64 {
        self.now()
    }

    fn limit_reset_at(&self, provider: &str) -> Option<i64> {
        known_reset(provider, self.now())
    }

    fn start_turn(&self, target: &RoutineTarget, prompt: String, origin: &str) -> BoxFuture<'static, Result<String, String>> {
        let (ctx, target, origin) = (self.ctx.clone(), target.clone(), origin.to_string());
        let (now, grids) = (self.now(), self.grids.clone());
        async move {
            let ctx = ctx.upgrade().filter(|ctx| !ctx.lifecycle.is_quitting()).ok_or(CLOSING)?;
            let run = StartedRun::of(&ctx, &origin).ok_or(CLOSING)?;
            // It may have waited for the reset of a limit since the user agreed.
            let allowed = |agreed: &Vec<Agreed>| Agreed::allows(agreed, &agreed::of_routine(&ctx, &run.routine));
            if !run.agreed.as_ref().is_none_or(|agreed| blocking(|| allowed(agreed))) {
                return Err(agreed::NOT_AGREED.into());
            }
            match target {
                RoutineTarget::Agent { agent_ref, project_id } => {
                    starts::start_thread(&ctx, agent_ref, project_id, prompt, &run, now).await
                }
                RoutineTarget::Cell { project_id, profile_id, cell_mode } => {
                    let team = crate::commands::mcp::automation().ok_or("The team service is not running.")?;
                    let _one = grids.lock().await;
                    let routine = &run.routine;
                    let cell_prompt = CellPrompt {
                        project_id: &project_id,
                        profile_id: &profile_id,
                        last: routine.cell_id.as_deref().filter(|_| cell_mode == CellMode::Reuse),
                        name: &routine.name,
                        grid: starts::GRID_NAME,
                        prompt: &prompt,
                    };
                    let sent = starts::send_to_cell(&ctx, &team, cell_prompt).await?;
                    follow_cell(&ctx, team, &sent, prompt, run, &profile_id);
                    Ok(sent)
                }
            }
        }
        .boxed()
    }

    /// A script without an owner has no consent.
    fn run_script(&self, _script: &ScriptRef) -> BoxFuture<'static, ScriptOutcomeView> {
        async { scripts::failed(RefreshFailKind::Consent, None) }.boxed()
    }

    fn run_check(&self, routine: &Routine, script: &ScriptRef) -> BoxFuture<'static, ScriptOutcomeView> {
        let Some(ctx) = self.ctx.upgrade() else { return self.run_script(script) };
        scripts::run_check_script(&ctx, ScriptOwner::Routine { id: routine.id.clone(), name: routine.name.clone() }, script)
    }

    fn notify(&self, text: &str) {
        let Some(ctx) = self.ctx.upgrade() else { return };
        let Some(os) = ctx.os.get() else { return };
        let names = ctx.routines.get().map(|service| service.engine.list()).unwrap_or_default();
        let names: Vec<&str> = names.iter().map(|routine| routine.name.as_str()).collect();
        let (title, body) = notice_of(text, &names, &language(&ctx.state.get()));
        os.notice(&title, &body, Vec::new(), None, None);
    }

    fn provider_of(&self, target: &RoutineTarget) -> Option<String> {
        let ctx = self.ctx.upgrade()?;
        match target {
            RoutineTarget::Agent { agent_ref, project_id } => {
                // Reads the definition of the agent.
                let spec = blocking(|| crate::catalog_wiring::launch_spec(&ctx, agent_ref, project_id))?;
                Some(spec.provider.as_str().to_string())
            }
            RoutineTarget::Cell { profile_id, .. } => starts::cli_of(&ctx.state.get(), profile_id),
        }
    }

    fn switch_account(&self, provider: &str) -> BoxFuture<'static, bool> {
        let ctx = self.ctx.upgrade().filter(|ctx| !ctx.lifecycle.is_quitting());
        let allowed = ctx.is_some_and(|ctx| may_switch(&ctx.state.get()["settings"], provider));
        let hub = usage::existing().filter(|_| allowed).zip(Provider::parse(provider));
        async move {
            match hub {
                Some((hub, provider)) => hub.auto.switch_now(provider, None).await.ok,
                None => false,
            }
        }
        .boxed()
    }

    fn completed(&self, routine: &Routine, run: &RoutineRun) {
        let ctx = self.ctx.clone();
        let run = StartedRun { routine: routine.clone(), run_id: run.id.clone(), agreed: run.agreed.clone() };
        tauri::async_runtime::spawn(async move { start_next(&ctx, run).await });
    }

    fn closing(&self) -> bool {
        self.ctx.upgrade().is_none_or(|ctx| ctx.lifecycle.is_quitting())
    }

    fn paused(&self) -> bool {
        self.ctx.upgrade().is_none_or(|ctx| model::paused(&ctx.state.get()))
    }
}

/// Starts the workflows that come after a run of a routine.
async fn start_next(ctx: &Weak<AppContext>, run: StartedRun) {
    let service = ctx.upgrade().and_then(|ctx| ctx.routines.get().cloned());
    if let Some(service) = service {
        let project = project_of(&run.routine).to_string();
        service.start_triggered(Trigger::Routine(run.routine.id), &project, BTreeMap::new(), run.agreed).await;
    }
}

/// The run of a routine in a cell is over for the engine once the prompt is sent. The workflows after it wait for the end of
/// the turn, as the steps in a cell do.
pub(super) fn follow_cell(
    ctx: &Arc<AppContext>,
    team: Arc<AutomationService>,
    sent: &str,
    prompt: String,
    run: StartedRun,
    profile: &str,
) {
    let precise = says_when_done(&ctx.state.get(), profile);
    let cell = sent.strip_prefix("cell:").unwrap_or(sent).to_string();
    let ctx = Arc::downgrade(ctx);
    tauri::async_runtime::spawn(async move {
        let exists = || {
            let service = ctx.upgrade().and_then(|ctx| ctx.routines.get().cloned());
            service.is_some_and(|service| service.engine.list().iter().any(|routine| routine.id == run.routine.id))
        };
        if cell_turn(&ctx, &team, &cell, &prompt, precise, exists, |_| false).await == Some(true) {
            start_next(&ctx, run).await;
        }
    });
}

/// The title and the text of the notification for what the engine tells ("<name of the routine>: <message key>").
fn notice_of(text: &str, names: &[&str], language: &str) -> (String, String) {
    let named = names.iter().filter_map(|name| Some((*name, text.strip_prefix(name)?.strip_prefix(": ")?)));
    match named.max_by_key(|(name, _)| name.len()) {
        Some((name, message)) => (name.to_string(), translate(language, starts::shown(message), &[])),
        None => (translate(language, SCHEDULE, &[]), text.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use unimux_accounts::usage::types::{ProviderUsage, Source, Status, UsageWindow, WindowId};

    fn card(provider: &str, active: bool, windows: &[(f64, f64)]) -> ProviderUsage {
        let mut card = ProviderUsage::new("a", Provider::parse(provider).unwrap(), Status::Ok, 0.0, Source::Live);
        card.active = active;
        let window = |&(used_percent, resets_at): &(f64, f64)| UsageWindow { id: WindowId::FiveHour, used_percent, resets_at };
        card.windows = windows.iter().map(window).collect();
        card
    }

    #[test]
    fn reset_from_usage_reads_only_full_windows_of_the_active_account() {
        let providers = vec![
            card("claude", true, &[(100.0, 1_800_000_000.0), (40.0, 1_800_500_000.0)]),
            card("claude", false, &[(100.0, 1_900_000_000.0)]),
        ];
        let state = UsageState { providers, ..UsageState::default() };
        assert_eq!(reset_from_usage(&state, "claude", 1_700_000_000_000), Some(1_800_000_000_000));
        assert_eq!(reset_from_usage(&state, "codex", 1_700_000_000_000), None);
        assert_eq!(reset_from_usage(&state, "claude", 1_850_000_000_000), None, "a reset in the past holds nobody back");
    }

    #[test]
    fn may_switch_respects_the_setting_and_the_registry() {
        assert!(may_switch(&json!({ "accountSwitch": { "enabled": true } }), "claude"));
        assert!(!may_switch(&json!({ "accountSwitch": { "enabled": false } }), "claude"));
        assert!(!may_switch(&json!({}), "claude"));
        // Codex has a switch of its own under the main one.
        assert!(may_switch(&json!({ "accountSwitch": { "enabled": true, "codex": true } }), "codex"));
        assert!(!may_switch(&json!({ "accountSwitch": { "codex": true } }), "codex"));
        assert!(!may_switch(&json!({ "accountSwitch": { "enabled": true } }), "gemini"), "its registry entry forbids it");
    }

    #[test]
    fn a_notice_names_the_routine_and_speaks_the_language_of_the_user() {
        let names = ["Raport", "Raport: dzienny"];
        let notice = |text: &str| notice_of(text, &names, "en");
        let of = |title: &str, body: &str| (title.to_string(), body.to_string());
        assert_eq!(
            notice("Raport: dzienny: Limit użycia jest wyczerpany."),
            of("Raport: dzienny", "The usage limit is reached.")
        );
        assert_eq!(notice("Raport: Error: no network"), of("Raport", "Error: no network"));
        assert_eq!(notice("Raport: Agent mode is off."), of("Raport", "Agent mode is off."));
        assert_eq!(notice("Inny: x"), of("Schedule", "Inny: x"));
        assert_eq!(notice_of("Raport: Agent mode is off.", &names, "pl").1, "Tryb Agent jest wyłączony.");
    }
}
