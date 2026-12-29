//! The models the program of each provider told last, and who may ask for them. The app keeps the lists
//! ([`ChatDeps::saved_models`]); a session that starts tells its own for free. A program starts for a list only when the user opens
//! a picker, or once at the side when a chat that has not begun is on the screen and nobody knows its models ([`Start`]); one at a
//! time. The four names Claude Code always takes are the last resort.
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use parking_lot::Mutex;
use sha2::{Digest, Sha256};
use unimux_providers::{AgentTransport, ProviderId};

use crate::acp::client as acp;
use crate::adapter::{ChatError, ChatErrorCode, EventSink};
use crate::claude::session as claude;
use crate::codex::session as codex;
use crate::event::ThreadEvent;
use crate::hosts::env_hash;
use crate::ids::ThreadId;
use crate::pi::session as pi;
use crate::policy::{self, VersionGate};
use crate::service::{ChatDeps, Shared};
use crate::thread::{ModelInfo, ModelList, ModelProblem, ModelSource};

/// A list younger than this is not read again.
const FRESH_MS: i64 = 24 * 60 * 60 * 1000;
/// How long a program that starts only to tell its models may take.
const LIST_TIMEOUT: Duration = Duration::from_secs(10);

/// What a list belongs to: another version, account or environment has its own.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ModelsOf {
    pub version: Option<String>,
    /// A digest of the environment and of who is signed in; it holds neither.
    pub account: String,
    /// How often the account changed in this run: not every one can be told from the next.
    changes: u64,
}

impl ModelsOf {
    pub fn new(version: Option<&str>, account: &str) -> ModelsOf {
        ModelsOf { version: version.map(str::to_string), account: account.into(), changes: 0 }
    }
}

/// When a program may start to tell its models.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Start {
    Never,
    /// At the side: only when this version never told them to this account, and once in a run, also when that fails.
    IfUnknown,
    /// The user looks at the list.
    Asked,
}

/// A list as the app keeps it.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SavedModels {
    pub version: Option<String>,
    pub at: i64,
    /// The program told it in this run of the app.
    pub is_of_this_run: bool,
    pub models: Vec<ModelInfo>,
}

/// Nobody hears what a process says that starts only to tell its models.
pub(crate) struct Unheard;

impl EventSink for Unheard {
    fn emit(&self, _: &ThreadId, _: ThreadEvent) {}
}

/// Called with the provider whose list changed.
pub type ModelsListener = Arc<dyn Fn(&ProviderId) + Send + Sync>;

#[derive(Default)]
pub(crate) struct ModelBook {
    /// Held while a program runs only to list its models.
    listing: tokio::sync::Mutex<()>,
    /// By provider for whom a program last started to tell its models, and whether it did.
    started: Mutex<HashMap<String, (ModelsOf, bool)>>,
    /// [`ModelsOf::changes`] by provider.
    changes: Mutex<HashMap<String, u64>>,
    pub listeners: Mutex<Vec<ModelsListener>>,
}

fn told(saved: SavedModels, now: bool) -> ModelList {
    if saved.models.is_empty() {
        // The program lets nobody choose.
        return ModelList::default();
    }
    let source = if now && saved.is_of_this_run { ModelSource::Live } else { ModelSource::Saved };
    ModelList { source, at: Some(saved.at), models: saved.models, problem: None }
}

fn problem_of(e: &ChatError) -> ModelProblem {
    match e.code {
        ChatErrorCode::NotInstalled => ModelProblem::NotInstalled,
        ChatErrorCode::SignedOut => ModelProblem::SignedOut,
        ChatErrorCode::VersionTooOld | ChatErrorCode::VersionBlocked => ModelProblem::TooOld,
        _ => ModelProblem::Failed,
    }
}

/// The name of a model without the house that sells it, and that house: "OpenCode/Big Pickle" of `opencode/big-pickle`, "Opus
/// (openrouter)" of `openrouter/opus`.
pub(crate) fn split_house(id: &str, label: &str) -> (String, Option<String>) {
    let label = label.trim();
    let is_house = |house: &str| {
        let house = house.trim().to_lowercase().replace(' ', "-");
        id.split_once('/').is_some_and(|(of_id, _)| of_id.to_lowercase() == house)
    };
    if label != id {
        if let Some((house, name)) = label.split_once('/')
            && is_house(house)
            && !name.trim().is_empty()
        {
            return (name.trim().into(), Some(house.trim().into()));
        }
        if let Some((name, house)) = label.strip_suffix(')').and_then(|rest| rest.rsplit_once(" ("))
            && is_house(house)
            && !name.trim().is_empty()
        {
            return (name.trim().into(), Some(house.trim().into()));
        }
    }
    (label.into(), None)
}

/// `models` with the houses that sell them as headings; one house needs none.
pub(crate) fn with_groups(mut models: Vec<ModelInfo>) -> Vec<ModelInfo> {
    if models.windows(2).all(|two| two[0].group == two[1].group) {
        models.iter_mut().for_each(|model| model.group = None);
    }
    models
}

/// Whether Claude's list says which model runs when nobody chose one. Those of its sessions do not, nor do lists of earlier builds.
fn knows_own(models: &[ModelInfo]) -> bool {
    models.iter().any(|model| model.default && model.id != claude::NO_MODEL)
}

/// [`ModelsOf::account`] now.
fn account_of(deps: &dyn ChatDeps, provider: &ProviderId) -> String {
    let mut env = deps.spawn_env(provider);
    env.sort();
    let mut digest = Sha256::new();
    let account = deps.account_id(provider).unwrap_or_default();
    for text in env.iter().flat_map(|(name, value)| [name, value]).chain([&account]) {
        digest.update((text.len() as u64).to_le_bytes());
        digest.update(text);
    }
    digest.finalize()[..8].iter().map(|b| format!("{b:02x}")).collect()
}

/// The effort `model` has by itself, as the last list of its provider says.
pub(crate) fn own_effort(deps: &dyn ChatDeps, provider: &ProviderId, model: &str) -> Option<String> {
    let saved = deps.saved_models(provider, &account_of(deps, provider))?;
    saved.models.into_iter().find(|known| known.id == model)?.default_effort
}

impl Shared {
    /// What a list of `provider` told now belongs to.
    pub fn models_of(&self, provider: &ProviderId) -> ModelsOf {
        ModelsOf {
            version: self.deps.provider_version(provider),
            account: account_of(self.deps.as_ref(), provider),
            changes: self.models.changes.lock().get(provider.as_str()).copied().unwrap_or(0),
        }
    }

    /// The program of `provider` told `models` while it belonged to `of`.
    pub fn learn_models(&self, provider: &ProviderId, of: &ModelsOf, mut models: Vec<ModelInfo>) {
        if models.is_empty() || *of != self.models_of(provider) {
            return;
        }
        let saved = self.deps.saved_models(provider, &of.account).map(|saved| saved.models).unwrap_or_default();
        // A session with a model of its own does not tell which one the program takes by itself, and an ACP agent tells the
        // efforts of the model it runs only.
        let transport = self.transport_of(provider);
        let is_claude = transport == Some(AgentTransport::ClaudeStreamJson);
        let knows_default = if is_claude { knows_own(&models) } else { models.iter().any(|m| m.default) };
        let is_acp = transport == Some(AgentTransport::Acp);
        for model in &mut models {
            let Some(known) = saved.iter().find(|m| m.id == model.id) else { continue };
            model.default |= !knows_default && known.default;
            if is_acp && model.efforts.is_empty() {
                model.efforts.clone_from(&known.efforts);
            }
            if model.default_effort.is_none() && known.default_effort.as_ref().is_some_and(|e| model.efforts.contains(e)) {
                model.default_effort.clone_from(&known.default_effort);
            }
        }
        self.deps.save_models(provider, of, &models);
        if models != saved {
            self.tell_models(provider);
        }
    }

    fn tell_models(&self, provider: &ProviderId) {
        let listeners = self.models.listeners.lock().clone();
        for listener in listeners {
            listener(provider);
        }
    }

    /// Somebody else may be signed in to `provider` now: what it listed is theirs no more.
    pub fn forget_models(&self, provider: &ProviderId) {
        *self.models.changes.lock().entry(provider.as_str().to_string()).or_default() += 1;
        self.deps.forget_models(provider);
        self.tell_models(provider);
    }

    fn transport_of(&self, provider: &ProviderId) -> Option<AgentTransport> {
        self.deps.descriptor(provider).and_then(|d| d.agent).map(|a| a.transport)
    }

    /// See [`crate::ChatService::models`].
    pub async fn list_models(&self, provider: &ProviderId, start: Start) -> ModelList {
        let Some(transport) = self.transport_of(provider) else { return ModelList::default() };
        let of = self.models_of(provider);
        let saved = || self.deps.saved_models(provider, &of.account);
        let is_claude = transport == AgentTransport::ClaudeStreamJson;
        let started =
            || self.models.started.lock().get(provider.as_str()).filter(|(whose, _)| *whose == of).map(|(_, told)| *told);
        let is_whole = |saved: &SavedModels| {
            saved.version == of.version && (!is_claude || knows_own(&saved.models) || started() == Some(true))
        };
        let is_fresh = |saved: &SavedModels| is_whole(saved) && (0..FRESH_MS).contains(&(self.deps.now_ms() - saved.at));
        if let Some(fresh) = saved().filter(is_fresh) {
            return told(fresh, true);
        }
        let old = || {
            let last = saved().filter(|saved| !saved.models.is_empty()).map(|saved| told(saved, false));
            last.or_else(|| is_claude.then(|| ModelList::known(policy::claude_models()))).unwrap_or_default()
        };
        let live = self.models_of_running(provider, transport, &of).await;
        if !live.is_empty() {
            return ModelList::live(live);
        }
        // An ACP agent opens a session for its list: too much for something at the side.
        let may_start = || match start {
            Start::Never => false,
            Start::IfUnknown => {
                transport != AgentTransport::Acp
                    && started().is_none()
                    && !saved().is_some_and(|saved| is_whole(&saved))
                    && self.deps.provider_binary(provider).is_some()
            }
            Start::Asked => true,
        };
        if !may_start() || self.shutting_down.load(Ordering::SeqCst) {
            return old();
        }
        let _one = self.models.listing.lock().await;
        // The one before this one may have asked for the same.
        if let Some(fresh) = saved().filter(is_fresh) {
            return told(fresh, true);
        }
        if !may_start() || self.shutting_down.load(Ordering::SeqCst) {
            return old();
        }
        let answer = self.models_of_new(provider, transport).await;
        let has_told = matches!(&answer, Ok(Some(models)) if !models.is_empty());
        self.models.started.lock().insert(provider.as_str().into(), (of.clone(), has_told));
        let problem = match answer {
            // An answer too, and the same one tomorrow.
            Ok(None) => {
                if of == self.models_of(provider) {
                    let had_some = saved().is_some_and(|saved| !saved.models.is_empty());
                    self.deps.save_models(provider, &of, &[]);
                    if had_some {
                        self.tell_models(provider);
                    }
                }
                return ModelList::default();
            }
            Ok(Some(models)) if !models.is_empty() => {
                self.learn_models(provider, &of, models.clone());
                return match saved() {
                    Some(saved) if *of.account == *self.models_of(provider).account => told(saved, true),
                    _ => ModelList::live(models),
                };
            }
            // It has some, and none for this user: not signed in, say.
            Ok(Some(_)) => ModelProblem::Failed,
            Err(e) => problem_of(&e),
        };
        ModelList { problem: Some(problem), ..old() }
    }

    /// The list of a process that runs for a thread now. It is kept only when the process has the environment of today.
    async fn models_of_running(&self, provider: &ProviderId, transport: AgentTransport, of: &ModelsOf) -> Vec<ModelInfo> {
        let env = self.provider_env(self.deps.spawn_env(provider), provider, self.deps.descriptor(provider).as_ref());
        let hash = env_hash(&env);
        let (models, is_same_env) = match transport {
            AgentTransport::CodexAppServer => codex::models(&self.pools, provider.as_str(), hash).await,
            AgentTransport::PiRpc => pi::models(&self.pools, provider.as_str(), hash).await,
            AgentTransport::ClaudeStreamJson | AgentTransport::Acp => return Vec::new(),
        };
        if is_same_env {
            self.learn_models(provider, of, models.clone());
        }
        models
    }

    /// The list of a process that is started for it, in the data folder, and ends with the answer or when it takes too long.
    /// `None`: the program lets nobody choose.
    async fn models_of_new(&self, provider: &ProviderId, transport: AgentTransport) -> Result<Option<Vec<ModelInfo>>, ChatError> {
        let not_installed = || ChatError::new(ChatErrorCode::NotInstalled, format!("{} is not installed", provider.as_str()));
        let base_env = self.deps.program_vars(provider).await;
        let descriptor = self.deps.descriptor(provider).ok_or_else(not_installed)?;
        let Some(binary) = self.deps.provider_binary(provider) else {
            let code = if self.deps.program_unknown(provider) { ChatErrorCode::Failed } else { ChatErrorCode::NotInstalled };
            return Err(ChatError { code, ..not_installed() });
        };
        let version = self.deps.provider_version(provider);
        policy::version_gate(Some(&descriptor), version.as_deref(), &self.deps.blocklist()).map_err(|gate| match gate {
            VersionGate::Blocked(entry) => ChatError::new(ChatErrorCode::VersionBlocked, entry.reason),
            VersionGate::TooOld { min } => ChatError::new(ChatErrorCode::VersionTooOld, min),
        })?;
        let env = self.provider_env(self.deps.spawn_env(provider), provider, Some(&descriptor));
        let args = self.deps.extra_args(provider);
        let dir = &self.data_dir;
        let list = async {
            match transport {
                AgentTransport::CodexAppServer => {
                    codex::models_of_new(&descriptor, provider, binary, base_env, env, &args, dir).await.map(Some)
                }
                AgentTransport::PiRpc => {
                    pi::models_of_new(&descriptor, provider, binary, base_env, env, &args, dir).await.map(Some)
                }
                AgentTransport::Acp => {
                    acp::models_of_new(self.deps.as_ref(), &descriptor, provider, binary, base_env, env, dir).await
                }
                AgentTransport::ClaudeStreamJson => {
                    claude::models_of_new(&descriptor, &binary, &base_env, &env, dir).await.map(Some)
                }
            }
        };
        let late = |_| ChatError::new(ChatErrorCode::Failed, "the program did not tell its models in time");
        tokio::time::timeout(LIST_TIMEOUT, list).await.map_err(late)?
    }
}
