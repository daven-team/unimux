//! Signing in to an ACP agent without a terminal: an agent process of its own, no thread. Dropping the future ends it.
use std::path::Path;
use std::time::Duration;

use agent_client_protocol::v1::schema;
use unimux_providers::ProviderId;

use super::AcpHost;
use super::client::{AgentStart, no_sign_in};
use super::flavor::flavor_for;
use crate::adapter::{ChatError, ChatErrorCode};
use crate::service::ChatDeps;

/// The caller ends a sign-in the user gave up on; this only bounds one that nobody watches.
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(15 * 60);
/// The providers page waits for the whole check: enough for a cold start, short for an agent that hangs.
const CHECK_TIMEOUT: Duration = Duration::from_secs(25);

async fn host(deps: &dyn ChatDeps, provider: &ProviderId, cwd: &Path) -> Result<AcpHost, ChatError> {
    let base_env = deps.program_vars(provider).await;
    let binary = deps
        .provider_binary(provider)
        .ok_or_else(|| ChatError::new(ChatErrorCode::NotInstalled, format!("{} is not installed", provider.as_str())))?;
    let (env, home) = (deps.spawn_env(provider), deps.account_home(provider));
    let start = AgentStart { provider, binary: &binary, root: cwd, base_env: &base_env, env: &env, home: home.as_deref() };
    AcpHost::spawn(start, deps).await
}

/// Runs `authenticate` with `method_id`, calling `waiting` once the agent has the request (it opens the browser itself).
pub async fn authenticate(
    deps: &dyn ChatDeps,
    provider: &ProviderId,
    cwd: &Path,
    method_id: &str,
    waiting: impl FnOnce(),
) -> Result<(), ChatError> {
    let host = host(deps, provider, cwd).await?;
    waiting();
    let request = schema::AuthenticateRequest::new(method_id.to_string());
    host.call("authenticate", request, SIGN_IN_TIMEOUT).await.map(|_| ())
}

/// Whether a session starts without signing in; None when the agent fails for another reason or takes too long. One try
/// only: an agent that is offline may count as signed out until the next look.
pub async fn is_signed_in(deps: &dyn ChatDeps, provider: &ProviderId, cwd: &Path) -> Option<bool> {
    let check = async {
        let host = host(deps, provider, cwd).await.ok()?;
        match host.call("session/new", schema::NewSessionRequest::new(cwd), CHECK_TIMEOUT).await {
            Ok(state) => Some(!no_sign_in(&flavor_for(provider.as_str()), &state)),
            Err(e) => (e.code == ChatErrorCode::SignedOut).then_some(false),
        }
    };
    tokio::time::timeout(CHECK_TIMEOUT, check).await.ok().flatten()
}
