//! The models the program of each provider told last, and who may ask for them. The app keeps the lists
//! ([`ChatDeps::saved_models`]); a session that starts tells its own for free. A program starts for a list only when the user opens
//! a picker, or at the side when a chat that has not begun is on the screen and nobody knows its models ([`Start`]). The four names
//! Claude Code always takes are the last resort.
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use parking_lot::Mutex;
use sha2::{Digest, Sha256};
use tokio::sync::{OwnedRwLockReadGuard, RwLock, watch};
use unimux_providers::{AgentTransport, ProviderId};

use crate::acp::client as acp;
use crate::adapter::{ChatError, ChatErrorCode, EventSink};
use crate::claude::{session as claude, user_settings};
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
/// How long Codex may take to put the sessions of one agent away.
const ARCHIVE_TIMEOUT: Duration = Duration::from_secs(60);
/// The same at the side, with the search for the program before it.
const ASIDE_TIMEOUT: Duration = Duration::from_secs(20);

/// What a list belongs to: another version, account or environment has its own.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ModelsOf {
    pub version: Option<String>,
    /// A digest of the environment, of who is signed in and of what the settings say about models; it holds none of them.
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
    /// At the side: only when nobody knows them for this version and account, and once in a run when that fails.
    IfUnknown,
    /// The user looks at the list.
    Asked,
}

/// A list as the app keeps it.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SavedModels {
    pub version: Option<String>,
    pub at: i64,
    /// When a program that started only for the list told it. A session of Claude tells its rows, not which one runs by itself,
    /// so that is as old as this.
    pub asked_at: Option<i64>,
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

/// Held by a program that runs only to tell its models: the quit waits for the end of all of them.
pub(crate) struct Leave {
    quits: watch::Receiver<bool>,
    _runs: OwnedRwLockReadGuard<()>,
}

impl Leave {
    /// Waits until the app quits.
    pub async fn quit(&mut self) {
        let _ = self.quits.wait_for(|quits| *quits).await;
    }
}

/// A provider with the version and the account of [`ModelsOf`].
type Asked = (String, Option<String>, String);

#[derive(Default)]
pub(crate) struct ModelBook {
    /// By provider, held while its program runs only to list its models.
    listing: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    /// Held by a start at the side: one at a time, and never in the way of a picker for another provider.
    aside: tokio::sync::Mutex<()>,
    /// Whose program did not tell its models at the side in this run.
    failed: Mutex<HashSet<Asked>>,
    /// [`ModelsOf::changes`] by provider.
    changes: Mutex<HashMap<String, u64>>,
    quits: watch::Sender<bool>,
    /// Read by every [`Leave`].
    runs: Arc<RwLock<()>>,
    pub listeners: Mutex<Vec<ModelsListener>>,
}

impl ModelBook {
    /// The app quits: what still runs for a list ends now.
    pub fn quit(&self) {
        self.quits.send_replace(true);
    }

    /// Waits until none runs any more.
    pub async fn ended(&self) {
        drop(self.runs.write().await);
    }
}

fn told(saved: SavedModels, now: bool) -> ModelList {
    if saved.models.is_empty() {
        // The program lets nobody choose.
        return ModelList::default();
    }
    let source = if now && saved.is_of_this_run { ModelSource::Live } else { ModelSource::Saved };
    ModelList { source, at: Some(saved.at), models: saved.models, ..ModelList::default() }
}

fn late() -> ChatError {
    ChatError::new(ChatErrorCode::Failed, "the program did not tell its models in time")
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

/// [`ModelsOf::account`] now.
fn account_of(deps: &dyn ChatDeps, provider: &ProviderId) -> String {
    let mut env = deps.spawn_env(provider);
    env.sort();
    let mut digest = Sha256::new();
    let account = deps.account_id(provider).unwrap_or_default();
    let settings = user_settings::of_user(&deps.user_settings(provider), &env).of_models;
    for text in env.iter().flat_map(|(name, value)| [name, value]).chain([&account, &settings]) {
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

    /// The program of `provider` told `models` while it belonged to `of`; `is_asked`: it ran only for them.
    pub fn learn_models(&self, provider: &ProviderId, of: &ModelsOf, mut models: Vec<ModelInfo>, is_asked: bool) {
        if models.is_empty() || *of != self.models_of(provider) {
            return;
        }
        let saved = self.deps.saved_models(provider, &of.account).unwrap_or_default();
        let is_same_version = saved.version == of.version;
        // A session with a model of its own does not tell which one the program takes by itself, and an ACP agent tells the
        // efforts of the model it runs only.
        let transport = self.transport_of(provider);
        let keeps_default = match transport {
            // Asked by itself it says it, also that it is none of the list; another version may take another.
            Some(AgentTransport::ClaudeStreamJson) => !is_asked && is_same_version,
            _ => !models.iter().any(|m| m.default),
        };
        let is_acp = transport == Some(AgentTransport::Acp);
        for model in &mut models {
            let Some(known) = saved.models.iter().find(|m| m.id == model.id) else { continue };
            model.default |= keeps_default && known.default;
            if is_acp && model.efforts.is_empty() {
                model.efforts.clone_from(&known.efforts);
            }
            if model.default_effort.is_none() && known.default_effort.as_ref().is_some_and(|e| model.efforts.contains(e)) {
                model.default_effort.clone_from(&known.default_effort);
            }
        }
        let asked_at = if is_asked { Some(self.deps.now_ms()) } else { saved.asked_at.filter(|_| is_same_version) };
        self.deps.save_models(provider, of, asked_at, &models);
        if models != saved.models {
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
        if self.deps.account_id(provider).is_none() {
            self.models.failed.lock().retain(|(of, ..)| of != provider.as_str());
        }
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
        let in_a_day = |at: i64| (0..FRESH_MS).contains(&(self.deps.now_ms() - at));
        // Which model Claude takes by itself is only as good as the last time it was asked for it.
        let is_known = |saved: &SavedModels| saved.version == of.version && (!is_claude || saved.asked_at.is_some_and(in_a_day));
        let names = || ModelList::known(policy::claude_models());
        let fresh = || {
            let saved = saved().filter(|saved| is_known(saved) && in_a_day(saved.at))?;
            // A Claude that told none will not tell them the next time either.
            Some(if is_claude && saved.models.is_empty() { names() } else { told(saved, true) })
        };
        if let Some(fresh) = fresh() {
            return fresh;
        }
        let old = || {
            let last = saved().filter(|saved| !saved.models.is_empty()).map(|saved| told(saved, false));
            last.or_else(|| is_claude.then(names)).unwrap_or_default()
        };
        let live = self.models_of_running(provider, transport, &of).await;
        if !live.is_empty() {
            return ModelList::live(live);
        }
        let asked: Asked = (provider.as_str().into(), of.version.clone(), of.account.clone());
        let is_aside = start == Start::IfUnknown;
        // An ACP agent opens a session for its list, and Pi loads the extensions of the user: too much for something at the side.
        // So is a program that asks for a sign-in.
        let may_start = || match start {
            Start::Never => false,
            Start::IfUnknown => {
                !matches!(transport, AgentTransport::Acp | AgentTransport::PiRpc)
                    && !self.models.failed.lock().contains(&asked)
                    && !saved().is_some_and(|saved| is_known(&saved))
                    && self.deps.provider_binary(provider).is_some()
                    && !user_settings::of_user(&self.deps.user_settings(provider), &self.deps.spawn_env(provider)).runs_helper
            }
            Start::Asked => true,
        };
        if !may_start() || self.shutting_down.load(Ordering::SeqCst) {
            return old();
        }
        let _aside = if is_aside { Some(self.models.aside.lock().await) } else { None };
        let listing = self.models.listing.lock().entry(provider.as_str().into()).or_default().clone();
        let _one = listing.lock().await;
        // The one before this one may have asked for the same.
        if let Some(fresh) = fresh() {
            return fresh;
        }
        if !may_start() || self.shutting_down.load(Ordering::SeqCst) {
            return old();
        }
        let limit = if is_aside { ASIDE_TIMEOUT } else { Duration::MAX };
        let mut quits = self.models.quits.subscribe();
        let answer = tokio::select! {
            // First: nothing starts any more once the app quits.
            biased;
            _ = quits.wait_for(|quits| *quits) => return old(),
            answer = tokio::time::timeout(limit, self.models_of_new(provider, transport)) => answer.unwrap_or_else(|_| Err(late())),
        };
        let has_answered = match &answer {
            Ok(Some(models)) => is_claude || !models.is_empty(),
            Ok(None) => true,
            Err(_) => false,
        };
        if is_aside && !has_answered {
            self.models.failed.lock().insert(asked);
        }
        let problem = match answer {
            // An answer too, and the same one tomorrow.
            Ok(None) => {
                if of == self.models_of(provider) {
                    let had_some = saved().is_some_and(|saved| !saved.models.is_empty());
                    self.deps.save_models(provider, &of, Some(self.deps.now_ms()), &[]);
                    if had_some {
                        self.tell_models(provider);
                    }
                }
                return ModelList::default();
            }
            Ok(Some(models)) if !models.is_empty() => {
                self.learn_models(provider, &of, models.clone(), true);
                return match saved() {
                    Some(saved) if *of.account == *self.models_of(provider).account => told(saved, true),
                    _ => ModelList::live(models),
                };
            }
            // The names it takes without a list, or what a session told, are no failure.
            Ok(Some(_)) if is_claude => {
                if of == self.models_of(provider) {
                    let mut last = saved().map(|saved| saved.models).unwrap_or_default();
                    // Nobody said again which one it takes by itself.
                    last.iter_mut().for_each(|model| model.default = model.id == claude::NO_MODEL);
                    self.deps.save_models(provider, &of, Some(self.deps.now_ms()), &last);
                }
                return fresh().unwrap_or_else(old);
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
            self.learn_models(provider, of, models.clone(), false);
        }
        models
    }

    /// Asks a Codex that is started for it to put the sessions into its archive. Answers those that stay as they are.
    pub(crate) async fn archive_codex(&self, provider: &ProviderId, ids: Vec<String>) -> Vec<String> {
        let base_env = self.deps.program_vars(provider).await;
        let (Some(descriptor), Some(binary)) = (self.deps.descriptor(provider), self.deps.provider_binary(provider)) else {
            return ids;
        };
        let version = self.deps.provider_version(provider);
        if policy::version_gate(Some(&descriptor), version.as_deref(), &self.deps.blocklist()).is_err() {
            return ids;
        }
        let env = self.provider_env(self.deps.spawn_env(provider), provider, Some(&descriptor));
        let args = self.deps.extra_args(provider);
        let (dir, all) = (&self.data_dir, ids.clone());
        let work = async {
            match codex::side_host(&descriptor, provider, binary, base_env, env, &args, dir).await {
                Ok(host) => codex::put_away(&host, ids).await,
                Err(_) => ids,
            }
        };
        tokio::time::timeout(ARCHIVE_TIMEOUT, work).await.unwrap_or(all)
    }

    /// The list of a process that is started for it, in the data folder, and ends with the answer or when it takes too long.
    /// `None`: the program lets nobody choose.
    async fn models_of_new(&self, provider: &ProviderId, transport: AgentTransport) -> Result<Option<Vec<ModelInfo>>, ChatError> {
        let not_installed = || ChatError::new(ChatErrorCode::NotInstalled, format!("{} is not installed", provider.as_str()));
        let leave = Leave { quits: self.models.quits.subscribe(), _runs: self.models.runs.clone().read_owned().await };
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
                    claude::models_of_new(&descriptor, &binary, &base_env, &env, dir, leave).await.map(Some)
                }
            }
        };
        tokio::time::timeout(LIST_TIMEOUT, list).await.unwrap_or_else(|_| Err(late()))
    }
}
