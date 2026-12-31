//! The browser beside a chat (1.3.1): what the app adds to `unimux_browser`, which has the pages, the gate and the rules.
//!
//! The service is there only with the switch `agentBrowser`. The questions and the words for the agent are in
//! `mcp_app/browser.rs`, the channels of the panel in `commands/browser.rs`. For now it has no page: every action is refused, and
//! the panel is empty.
//!
//! What uses it later stands on [`crate::attended`], like the control: before each act a turn the user watches, and whatever was
//! allowed goes with it.

use std::sync::Arc;

use tokio_util::sync::CancellationToken;
use unimux_browser::{Action, Actor, Ask, BrowserError, Outcome};
use unimux_core::features::FeatureId;
use unimux_mcp::approval::thread_of;

use crate::context::AppContext;

pub struct BrowserService {}

/// The service of this run; `None` while the feature is switched off.
pub fn of(ctx: &AppContext) -> Option<Arc<BrowserService>> {
    ctx.browser.get().cloned()
}

/// Makes the service of this run, when the feature is switched on.
pub fn start(ctx: &Arc<AppContext>) {
    if ctx.features.on(FeatureId::AgentBrowser) {
        ctx.browser.get_or_init(|| Arc::new(BrowserService {}));
    }
}

impl BrowserService {
    /// One action of an agent. It ends with `cancel`, and nothing of it happens after that.
    pub async fn run(
        &self,
        actor: &Actor,
        action: Action,
        _ask: &dyn Ask,
        cancel: &CancellationToken,
    ) -> Result<Outcome, BrowserError> {
        if thread_of(&actor.id).is_none() {
            return Err(BrowserError::ChatsOnly);
        }
        if !actor.attended {
            return Err(BrowserError::Unattended);
        }
        action.check()?;
        if cancel.is_cancelled() {
            return Err(BrowserError::Cancelled);
        }
        Err(if cfg!(windows) { BrowserError::Off } else { BrowserError::WindowsOnly })
    }
}

#[cfg(test)]
mod tests {
    use futures::future::BoxFuture;
    use serde_json::json;
    use unimux_browser::{Question, Said};
    use unimux_core::dev_overrides::DevOverrides;

    use super::*;

    /// Says yes to everything, so whatever is refused is refused without the user.
    struct Yes;

    impl Ask for Yes {
        fn ask<'a>(&'a self, _: &'a Actor, _: Question) -> BoxFuture<'a, Said> {
            Box::pin(async { Said::YesForTurn })
        }
    }

    fn service(features: Option<&str>) -> Option<Arc<BrowserService>> {
        let overrides = DevOverrides { features: features.map(Into::into), ..Default::default() };
        let (_dir, ctx, _router) = crate::cells::test_ctx_with(overrides, json!({ "version": 1, "projects": [] }));
        ctx.saver.stop();
        start(&ctx);
        of(&ctx)
    }

    #[tokio::test]
    async fn it_is_there_only_with_its_switch_which_is_off() {
        assert!(service(None).is_none());
        assert!(service(Some("agentBrowser=on")).is_some());
    }

    #[tokio::test]
    async fn nothing_is_done_yet_and_each_refusal_says_why() {
        let service = service(Some("agentBrowser=on")).unwrap();
        let ask = async |id: &str, attended, action| {
            let actor = Actor { id: id.into(), name: "A".into(), attended };
            service.run(&actor, action, &Yes, &CancellationToken::new()).await.unwrap_err()
        };
        assert_eq!(ask("cell", true, Action::Tabs).await, BrowserError::ChatsOnly);
        assert_eq!(ask("thread:t1", false, Action::Tabs).await, BrowserError::Unattended);
        let file = Action::Open { address: "file:///C:/a".into(), new_tab: false };
        assert!(matches!(ask("thread:t1", true, file).await, BrowserError::NotAllowed(_)));
        let page = Action::Open { address: "https://example.com".into(), new_tab: false };
        let why = if cfg!(windows) { BrowserError::Off } else { BrowserError::WindowsOnly };
        for action in [page, Action::Tabs, Action::Look { tab: None, find: None, page: None }] {
            assert_eq!(ask("thread:t1", true, action).await, why);
        }
    }
}
