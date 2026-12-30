//! The catalog store: agent files of the unimux folder, the user's Claude folder and the projects, plus the built-in agent of
//! every provider. The skills are in `skills.rs`, their
//! copies for other CLIs in `mirror.rs`. Files are read again on every call, so an edit made outside unimux is never missed or overwritten.
use std::collections::BTreeMap;
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

use parking_lot::{Mutex, RwLock};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use unimux_core::atomic_write::{AtomicWriteOptions, atomic_write};
use unimux_providers::is_effort;

use crate::agents::{
    AgentDefinition, KnownNames, PERMISSIONS, UNIMUX_FIELDS_IN_FRONTMATTER, UnimuxAgentFields, read_agent_text, render_agent,
    shown_text, split_commas, validate_agent,
};
use crate::codex_skills::CodexSkillsCtx;
use crate::frontmatter::{MAX_AGENT_FILE, is_kebab_name};
use crate::mirror::SkillTarget;
use crate::problems::{CatalogProblem, ProblemCode};
use crate::ready::{self, Shown};

// The sidecar file is not written: turning this off needs it here first, or the unimux fields would be lost on a save.
const _: () = assert!(UNIMUX_FIELDS_IN_FRONTMATTER);

/// `AgentEntry.hash` of a built-in agent.
const BUILTIN_HASH: &str = "builtin";
const DEFAULT_PROVIDER: &str = "claude";
/// The longest `--agents` argument with the skills of the subagents: Windows takes 32,767 characters for a whole command line.
const SUBAGENTS_MAX: Option<usize> = if cfg!(windows) { Some(30_000) } else { None };
/// The folders are looked at for outside edits at most this often.
const REFRESH_EVERY: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AgentScope {
    Builtin,
    Unimux,
    Project,
    User,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentEntry {
    pub agent_ref: String,
    pub scope: AgentScope,
    pub project_id: Option<String>,
    /// `None` for a built-in agent.
    pub path: Option<PathBuf>,
    /// sha256 of the file bytes; `"builtin"` for a built-in agent, empty for a file that is too large to read.
    pub hash: String,
    pub def: AgentDefinition,
    /// Claude Code loads the file in its own sessions too.
    pub read_by_claude: bool,
    pub problems: Vec<CatalogProblem>,
    pub editable: bool,
    /// Texts of a ready agent in the language of the app; `def` always is what the file says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shown: Option<Shown>,
}

impl AgentEntry {
    /// What the window calls the agent when its file gives it a name for the user (`shownName` in agentNames.ts), in the language
    /// of the app where it came ready.
    pub fn shown_name(&self) -> Option<String> {
        let ready = self.shown.as_ref().and_then(|shown| shown.name.as_deref());
        let own = || self.def.unimux.as_ref()?.display_name.as_deref();
        shown_text(ready.or_else(own).filter(|_| is_readable(self))?)
    }

    /// The unimux fields as the window shows them: for whoever reads them out, never for a file.
    pub fn shown_fields(&self) -> Option<UnimuxAgentFields> {
        let (mut fields, shown) = (self.def.unimux.clone()?, self.shown.clone().unwrap_or_default());
        fields.display_name = shown.name.or(fields.display_name);
        fields.title = shown.title.or(fields.title);
        fields.starters = shown.starters.unwrap_or(fields.starters);
        Some(fields)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CatalogRoots {
    /// `<data>/agents`.
    pub unimux_dir: PathBuf,
    /// The Claude folder of the main account; its agents are in `agents`.
    pub user_claude_dir: Option<PathBuf>,
    /// Project id and root folder.
    pub projects: Vec<(String, PathBuf)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BuiltinAgent {
    pub provider: String,
    pub display_name: String,
}

/// What the app knows and the files refer to.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CatalogContext {
    /// The language of the app, for the texts of the ready agents.
    pub language: String,
    pub known_providers: Vec<String>,
    /// In registry order.
    pub builtin_agents: Vec<BuiltinAgent>,
    pub mcp_servers: Vec<String>,
    /// Where the installed Codex reads skills; `None` without Codex.
    pub codex: Option<CodexSkillsCtx>,
    /// Where the other CLIs read skills, one per provider in registry order. A folder that is the Claude one means the CLI
    /// needs no copy.
    pub skill_targets: Vec<SkillTarget>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CatalogErrorCode {
    /// The file changed since it was read.
    Conflict,
    Invalid,
    Exists,
    NotFound,
    ReadOnly,
    /// Another process holds the file.
    Busy,
    Io,
    /// The bin did not take what was to be deleted, so it is still there.
    NoBin,
}

/// Moves a file or folder to the bin of the system.
pub type Bin<'a> = &'a dyn Fn(&Path) -> Result<(), String>;

/// Deletes with `bin`, or with `for_good` when there is none.
pub(crate) fn discard(path: &Path, bin: Option<Bin>, for_good: fn(&Path) -> io::Result<()>) -> Result<(), CatalogError> {
    match bin {
        Some(bin) => bin(path).map_err(|e| CatalogError::new(CatalogErrorCode::NoBin, format!("{}: {e}", path.display()))),
        None => for_good(path).map_err(|e| CatalogError::io(path, &e)),
    }
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
pub struct CatalogError {
    pub code: CatalogErrorCode,
    pub problems: Vec<CatalogProblem>,
    pub message: String,
}

impl CatalogError {
    pub(crate) fn new(code: CatalogErrorCode, message: impl Into<String>) -> CatalogError {
        CatalogError { code, problems: Vec::new(), message: message.into() }
    }

    pub(crate) fn invalid(problems: Vec<CatalogProblem>) -> CatalogError {
        let message = problems.iter().map(|p| format!("{:?}: {}", p.code, p.detail)).collect::<Vec<_>>().join("; ");
        CatalogError { code: CatalogErrorCode::Invalid, problems, message }
    }

    pub(crate) fn not_found(entry_ref: &str) -> CatalogError {
        CatalogError::new(CatalogErrorCode::NotFound, format!("{entry_ref} not found"))
    }

    pub(crate) fn io(path: &Path, error: &io::Error) -> CatalogError {
        // ERROR_SHARING_VIOLATION 32 and ERROR_LOCK_VIOLATION 33.
        let locked = cfg!(windows) && matches!(error.raw_os_error(), Some(32 | 33));
        let code = match error.kind() {
            io::ErrorKind::NotFound => CatalogErrorCode::NotFound,
            io::ErrorKind::ResourceBusy => CatalogErrorCode::Busy,
            _ if locked => CatalogErrorCode::Busy,
            _ => CatalogErrorCode::Io,
        };
        CatalogError::new(code, format!("{}: {error}", path.display()))
    }
}

/// `builtin:<provider>`, `unimux:<name>`, `user:<name>` or `project:<projectId>:<name>`.
pub fn agent_ref(scope: AgentScope, project_id: Option<&str>, name: &str) -> String {
    match scope {
        AgentScope::Builtin => format!("builtin:{name}"),
        AgentScope::Unimux => format!("unimux:{name}"),
        AgentScope::User => format!("user:{name}"),
        AgentScope::Project => format!("project:{}:{name}", project_id.unwrap_or_default()),
    }
}

/// The parts of a ref. The name is always a kebab name, so it can never lead out of its folder.
pub fn parse_agent_ref(r: &str) -> Option<(AgentScope, Option<String>, String)> {
    let (scope, rest) = r.split_once(':')?;
    let (scope, project, name) = match scope {
        "builtin" => (AgentScope::Builtin, None, rest),
        "unimux" => (AgentScope::Unimux, None, rest),
        "user" => (AgentScope::User, None, rest),
        "project" => {
            let (project, name) = rest.rsplit_once(':').filter(|(project, _)| !project.is_empty())?;
            (AgentScope::Project, Some(project.to_owned()), name)
        }
        _ => return None,
    };
    is_kebab_name(name).then(|| (scope, project, name.to_owned()))
}

/// The user's settings for what a definition leaves open.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LaunchDefaults {
    pub default_permission: String,
    /// Provider id -> model.
    pub provider_models: BTreeMap<String, String>,
    /// Provider id -> effort.
    pub provider_efforts: BTreeMap<String, String>,
}

/// What a session of an agent starts with.
#[derive(Debug, Clone, PartialEq)]
pub struct LaunchParts {
    pub agent_ref: String,
    pub provider: String,
    /// `None`: the CLI's own default.
    pub model: Option<String>,
    /// Of [`Self::model`]; `None`: its own default.
    pub effort: Option<String>,
    /// `ask`, `auto` or `full`.
    pub permission: String,
    /// The agent names no level: this is the user's default.
    pub is_default_permission: bool,
    pub instructions: String,
    pub skills: Vec<String>,
    /// What the agent is told about its skills, apart from its own instructions; `None` when there is nothing to tell.
    pub skills_block: Option<String>,
    /// The `SKILL.md` files the block names; some are outside the folder the agent works in.
    pub skill_files: Vec<PathBuf>,
    pub mcp_servers: Vec<String>,
    /// The subagents, as Claude's `--agents` JSON.
    pub agents_json: Option<Value>,
    /// The subagents that are not told about their skills: the command line would be too long.
    pub subagents_without_skills: Vec<String>,
    pub strict_mcp: bool,
}

/// Name, size and time of every agent and skill file: the same signature means the same files.
type Signature = Vec<(PathBuf, u64, Option<SystemTime>)>;

#[derive(Default)]
struct State {
    roots: Arc<CatalogRoots>,
    context: Arc<CatalogContext>,
    /// When the folders were last looked at and what was there; `None` after new roots or a new context.
    seen: Option<(Instant, Signature)>,
    /// The lock file of the skill copies.
    mirror_lock: Option<Arc<Path>>,
    /// Ref -> what the window calls the agent, for those whose file gives them another name.
    names: BTreeMap<String, String>,
}

/// No lock is held while files are read: a slow network folder never blocks the other callers.
pub struct CatalogStore {
    state: RwLock<State>,
    /// One hash check and write at a time.
    pub(crate) writes: Mutex<()>,
}

impl CatalogStore {
    pub fn new(roots: CatalogRoots) -> CatalogStore {
        CatalogStore { state: RwLock::new(State { roots: Arc::new(roots), ..State::default() }), writes: Mutex::new(()) }
    }

    pub fn set_roots(&self, roots: CatalogRoots) {
        let mut state = self.state.write();
        if *state.roots != roots {
            state.roots = Arc::new(roots);
            state.seen = None;
        }
    }

    pub fn set_context(&self, context: CatalogContext) {
        let mut state = self.state.write();
        if *state.context != context {
            state.context = Arc::new(context);
            state.seen = None;
        }
    }

    /// Whether the lists may differ from the last time this was true: files changed, or the roots or the context did. Looks at
    /// the folders at most every 2 s.
    pub fn refresh_if_changed(&self) -> bool {
        self.refresh_at(Instant::now())
    }

    fn refresh_at(&self, now: Instant) -> bool {
        let view = {
            let state = self.state.read();
            if state.seen.as_ref().is_some_and(|(at, _)| now.saturating_duration_since(*at) < REFRESH_EVERY) {
                return false;
            }
            View::of(&state)
        };
        let signature = view.signature();
        let is_new = |state: &State| state.seen.as_ref().is_none_or(|(_, before)| *before != signature);
        let changed = is_new(&self.state.read());
        let names = changed.then(|| view.shown_names());
        let mut state = self.state.write();
        if !Arc::ptr_eq(&state.roots, &view.roots) || !Arc::ptr_eq(&state.context, &view.context) {
            // New roots or context came in meanwhile: the next call looks at those folders.
            return true;
        }
        let changed = is_new(&state);
        if let Some(names) = names {
            state.names = names;
        }
        state.seen = Some((now, signature));
        changed
    }

    /// The built-in agents, then those of the unimux folder, of the user and of the project, each by name.
    pub fn list_agents(&self, project_id: Option<&str>) -> Vec<AgentEntry> {
        self.agents_of(&self.view(), project_id)
    }

    /// The agents of every project together with those of no project, each file read once.
    pub fn list_every_agent(&self) -> Vec<AgentEntry> {
        let view = self.view();
        self.agents_of(&view, view.roots.projects.iter().map(|(id, _)| id.as_str()))
    }

    fn agents_of<'a>(&self, view: &'a View, projects: impl IntoIterator<Item = &'a str>) -> Vec<AgentEntry> {
        let mut list: Vec<AgentEntry> = view.context.builtin_agents.iter().map(builtin_entry).collect();
        let projects = projects.into_iter().map(|id| (AgentScope::Project, Some(id)));
        for (scope, project) in [(AgentScope::Unimux, None), (AgentScope::User, None)].into_iter().chain(projects) {
            let Some(dir) = view.dir(scope, project) else { continue };
            let known = view.known_names(scope, project);
            // A file that is gone again is no entry.
            list.extend(agent_files(&dir).iter().filter_map(|file| {
                let data = read_file(&file.path, MAX_AGENT_FILE).transpose()?;
                Some(file_entry(scope, project, &file.stem, &file.path, data, &known, &view.context.language))
            }));
        }
        self.remember(&list);
        list
    }

    pub fn read_agent(&self, agent_ref: &str) -> Result<AgentEntry, CatalogError> {
        let entry = self.view().read(agent_ref)?;
        self.remember(std::slice::from_ref(&entry));
        Ok(entry)
    }

    /// What the window calls an agent with another name than its ref says, as its file was last read: this reads nothing, so
    /// the message of a user can wait for it.
    pub fn shown_name(&self, agent_ref: &str) -> Option<String> {
        self.state.read().names.get(agent_ref).cloned()
    }

    fn remember(&self, entries: &[AgentEntry]) {
        let mut state = self.state.write();
        for entry in entries {
            match entry.shown_name() {
                Some(name) => state.names.insert(entry.agent_ref.clone(), name),
                None => state.names.remove(&entry.agent_ref),
            };
        }
    }

    /// Writes a definition. `expected_hash` is the hash of the entry it was edited from, `None` for a new agent. A text that only
    /// says in the language of the app what the file says stays as the file has it ([`ready::keep_written`]).
    pub fn save_agent(
        &self,
        agent_ref: &str,
        def: &AgentDefinition,
        expected_hash: Option<&str>,
    ) -> Result<AgentEntry, CatalogError> {
        let Some((scope, project, name)) = parse_agent_ref(agent_ref) else {
            return Err(CatalogError::invalid(vec![CatalogProblem::new(ProblemCode::NameFormat, Some("name"), &def.name)]));
        };
        if scope == AgentScope::Builtin {
            return Err(read_only(agent_ref));
        }
        // Checked as it will be read back, so a saved file is always one that parses.
        let checked = |def: &AgentDefinition| {
            let text = render_agent(def);
            let (_, problems) = read_agent_text(&text, &name);
            if !problems.is_empty() {
                return Err(CatalogError::invalid(problems));
            }
            if text.len() as u64 > MAX_AGENT_FILE {
                return Err(CatalogError::invalid(vec![too_large(text.len() as u64)]));
            }
            Ok(text)
        };
        let mut text = checked(def)?;

        let view = self.view();
        let project = project.as_deref();
        let dir = view.dir(scope, project).ok_or_else(|| CatalogError::not_found(agent_ref))?;
        view.check_project_folder(project)?;
        let path = agent_path(&dir, &name);
        let _one = self.writes.lock();
        // The links of a project may come from someone else's commit, so they end at its folder; the user's lead anywhere.
        if project.is_some() {
            view.check_inside(project, &dir, &path)?;
        }
        match expected_hash {
            None if fs::symlink_metadata(&path).is_ok() => {
                return Err(CatalogError::new(CatalogErrorCode::Exists, format!("{agent_ref} exists")));
            }
            None => fs::create_dir_all(&dir).map_err(|e| CatalogError::io(&dir, &e))?,
            Some(expected) => {
                let current = view.read(agent_ref)?;
                check_hash(agent_ref, &current.hash, expected)?;
                if !current.editable {
                    return Err(CatalogError { problems: current.problems, ..read_only(agent_ref) });
                }
                let mut def = def.clone();
                ready::keep_written(&mut def, &current.def);
                // Written by hand it may look different from what is written here.
                if def == current.def && current.problems.is_empty() {
                    return Ok(current);
                }
                text = checked(&def)?;
            }
        }
        // The write replaces what it is given, so a linked file is written where the link leads.
        let linked = fs::symlink_metadata(&path).is_ok_and(|meta| meta.is_symlink());
        let target = if linked { fs::canonicalize(&path).map_err(|e| CatalogError::io(&path, &e))? } else { path.clone() };
        atomic_write(&target, text.as_bytes(), &AtomicWriteOptions::default()).map_err(|e| CatalogError::io(&target, &e))?;
        let known = view.known_names(scope, project);
        let entry =
            file_entry(scope, project, &name, &path, Ok(FileData::Bytes(text.into_bytes())), &known, &view.context.language);
        self.remember(std::slice::from_ref(&entry));
        Ok(entry)
    }

    /// Moves the file of an agent to the bin; without `bin` it is gone for good.
    pub fn delete_agent(&self, agent_ref: &str, expected_hash: &str, bin: Option<Bin>) -> Result<(), CatalogError> {
        let _one = self.writes.lock();
        let current = self.read_agent(agent_ref)?;
        let Some(path) = current.path.as_ref().filter(|_| !current.hash.is_empty()) else {
            return Err(read_only(agent_ref));
        };
        check_hash(agent_ref, &current.hash, expected_hash)?;
        discard(path, bin, |path| fs::remove_file(path))?;
        self.state.write().names.remove(agent_ref);
        Ok(())
    }

    /// Copies an agent under a new name, also a built-in one. Full access that a project file asked for stays off in the copy,
    /// and a copy into a project does not carry it.
    pub fn duplicate_agent(
        &self,
        agent_ref: &str,
        new_name: &str,
        scope: AgentScope,
        project_id: Option<&str>,
    ) -> Result<AgentEntry, CatalogError> {
        let source = self.read_agent(agent_ref)?;
        if !is_readable(&source) {
            return Err(CatalogError::invalid(source.problems));
        }
        let mut def = AgentDefinition { name: new_name.to_owned(), ..source.def };
        if (source.scope == AgentScope::Project || scope == AgentScope::Project)
            && let Some(permission) = def.unimux.as_mut().and_then(|u| u.permission.as_mut())
            && permission == "full"
        {
            *permission = "auto".into();
        }
        self.save_agent(&self::agent_ref(scope, project_id, new_name), &def, None)
    }

    /// What a list would say about the agent if `def` was saved: the problems a save refuses and the names nobody knows.
    pub fn check_agent(&self, agent_ref: &str, def: &AgentDefinition) -> Vec<CatalogProblem> {
        let Some((scope, project, name)) = parse_agent_ref(agent_ref) else {
            return vec![CatalogProblem::new(ProblemCode::NameFormat, Some("name"), &def.name)];
        };
        let text = render_agent(def);
        let (_, mut problems) = read_agent_text(&text, &name);
        if text.len() as u64 > MAX_AGENT_FILE {
            problems.push(too_large(text.len() as u64));
        }
        problems.extend(validate_agent(def, &self.view().known_names(scope, project.as_deref())));
        problems
    }

    /// The unified diff of the two files, for a confirmation.
    pub fn diff(old: &AgentDefinition, new: &AgentDefinition) -> String {
        let (old, new) = (render_agent(old), render_agent(new));
        CatalogStore::text_diff(&old, &new)
    }

    /// [`Self::diff`] of two texts, such as two versions of a `SKILL.md`.
    pub fn text_diff(old: &str, new: &str) -> String {
        similar::TextDiff::from_lines(old, new).unified_diff().context_radius(3).header("before", "after").to_string()
    }

    /// Claude's `--agents` JSON for a session in `project_id`. Built-in, missing and broken agents are left out; of two equal
    /// names the first counts.
    pub fn agents_json(&self, refs: &[String], project_id: Option<&str>) -> Value {
        self.view().agents_json(refs, project_id).0
    }

    /// Resolves a definition against the user's defaults for a session in `project_id`.
    pub fn launch_parts(
        &self,
        agent_ref: &str,
        project_id: Option<&str>,
        defaults: &LaunchDefaults,
    ) -> Result<LaunchParts, CatalogError> {
        let view = self.view();
        let entry = view.read(agent_ref)?;
        self.remember(std::slice::from_ref(&entry));
        if !is_readable(&entry) {
            return Err(CatalogError::invalid(entry.problems));
        }
        let u = entry.def.unimux.unwrap_or_default();
        let provider = provider_or_default(u.provider);
        let named = |model: Option<String>| model.filter(|m| !m.is_empty() && m != "inherit");
        // The native key holds Claude's aliases, which mean nothing to another provider.
        let native = named(entry.def.model).filter(|_| provider == DEFAULT_PROVIDER);
        let own = native.or_else(|| named(u.model));
        // The user chose the default effort for the default model: another one may not have such a level.
        let default_effort = defaults.provider_efforts.get(&provider).filter(|_| own.is_none()).cloned();
        let effort = u.effort.filter(|e| is_effort(e)).or(default_effort);
        let model = own.or_else(|| named(defaults.provider_models.get(&provider).cloned()));
        let is_default_permission = u.permission.is_none();
        let mut permission = match u.permission {
            None => defaults.default_permission.clone(),
            Some(p) if matches!(p.as_str(), "ask" | "auto" | "full") => p,
            // A level nobody knows must not turn into a wider default.
            Some(_) => "ask".into(),
        };
        // A project file may come from someone else's commit: it never gets more than the user's own default, nor full access;
        // leaving the level out must not get around that.
        if entry.scope == AgentScope::Project {
            let level = |p: &str| PERMISSIONS.iter().position(|l| *l == p).unwrap_or(0);
            let capped = level(&permission).min(level(&defaults.default_permission)).min(level("auto"));
            permission = PERMISSIONS[capped].into();
        }
        let subagents: Vec<String> =
            u.subagents.iter().filter_map(|name| view.find_near(entry.scope, entry.project_id.as_deref(), name)).collect();
        let (agents_json, subagents_without_skills) = view.agents_json(&subagents, project_id);
        let told = view.skills_told(&u.skills, entry.project_id.as_deref().or(project_id), &provider, true);
        Ok(LaunchParts {
            agent_ref: entry.agent_ref,
            provider,
            model,
            effort,
            permission,
            is_default_permission,
            instructions: entry.def.instructions,
            skills: u.skills,
            skills_block: told.block,
            skill_files: told.files,
            mcp_servers: u.mcp_servers,
            agents_json: Some(agents_json).filter(|json| json.as_object().is_some_and(|map| !map.is_empty())),
            subagents_without_skills,
            strict_mcp: u.strict_mcp.unwrap_or(false),
        })
    }

    /// Where the states of the copies are read from; a sync and a decision about a copy set it too.
    pub fn set_mirror_lock(&self, lock_file: &Path) {
        self.state.write().mirror_lock = Some(lock_file.into());
    }

    pub(crate) fn view(&self) -> View {
        View::of(&self.state.read())
    }
}

/// The roots and the context of one call.
pub(crate) struct View {
    pub(crate) roots: Arc<CatalogRoots>,
    pub(crate) context: Arc<CatalogContext>,
    pub(crate) mirror_lock: Option<Arc<Path>>,
}

impl View {
    fn of(state: &State) -> View {
        View { roots: state.roots.clone(), context: state.context.clone(), mirror_lock: state.mirror_lock.clone() }
    }

    pub(crate) fn project_root(&self, project: Option<&str>) -> Option<&Path> {
        self.roots.projects.iter().find(|(id, _)| Some(id.as_str()) == project).map(|(_, root)| root.as_path())
    }

    /// The folder of a project on a drive that is not there is never made up.
    pub(crate) fn check_project_folder(&self, project: Option<&str>) -> Result<(), CatalogError> {
        match self.project_root(project).filter(|root| !root.is_dir()) {
            Some(root) => Err(CatalogError::new(CatalogErrorCode::NotFound, format!("no folder {}", root.display()))),
            None => Ok(()),
        }
    }

    /// The agents folder of a scope; `None` for built-ins, an unknown project or no Claude folder.
    pub(crate) fn dir(&self, scope: AgentScope, project: Option<&str>) -> Option<PathBuf> {
        match scope {
            AgentScope::Builtin => None,
            AgentScope::Unimux => Some(self.roots.unimux_dir.clone()),
            AgentScope::User => Some(self.roots.user_claude_dir.as_ref()?.join("agents")),
            AgentScope::Project => Some(project_agents(self.project_root(project)?)),
        }
    }

    fn signature(&self) -> Signature {
        let dirs = [AgentScope::Unimux, AgentScope::User].into_iter().filter_map(|scope| self.dir(scope, None));
        let projects = self.roots.projects.iter().map(|(_, root)| project_agents(root));
        let agents = dirs.chain(projects).flat_map(|dir| agent_files(&dir)).map(|f| (f.path, f.len, f.modified));
        agents.chain(self.skill_signature()).chain(self.mirror_signature()).collect()
    }

    /// The names for the user in the files of every folder.
    fn shown_names(&self) -> BTreeMap<String, String> {
        let projects = self.roots.projects.iter().map(|(id, _)| (AgentScope::Project, Some(id.as_str())));
        let scopes = [(AgentScope::Unimux, None), (AgentScope::User, None)].into_iter().chain(projects);
        let files = scopes.filter_map(|(scope, project)| Some((scope, project, agent_files(&self.dir(scope, project)?))));
        let names = files.flat_map(|(scope, project, files)| {
            files.into_iter().filter_map(move |file| {
                let data = read_file(&file.path, MAX_AGENT_FILE).transpose()?;
                let entry =
                    file_entry(scope, project, &file.stem, &file.path, data, &KnownNames::default(), &self.context.language);
                Some((entry.shown_name()?, entry.agent_ref))
            })
        });
        names.map(|(name, agent)| (agent, name)).collect()
    }

    fn read(&self, agent_ref: &str) -> Result<AgentEntry, CatalogError> {
        let missing = || CatalogError::not_found(agent_ref);
        let (scope, project, name) = parse_agent_ref(agent_ref).ok_or_else(missing)?;
        if scope == AgentScope::Builtin {
            return self.context.builtin_agents.iter().find(|b| b.provider == name).map(builtin_entry).ok_or_else(missing);
        }
        let project = project.as_deref();
        let path = agent_path(&self.dir(scope, project).ok_or_else(missing)?, &name);
        let data = read_file(&path, MAX_AGENT_FILE).map_err(|e| CatalogError::io(&path, &e))?.ok_or_else(missing)?;
        Ok(file_entry(scope, project, &name, &path, Ok(data), &self.known_names(scope, project), &self.context.language))
    }

    /// Where the names in an agent of this scope are looked up: its own scope first.
    fn near(scope: AgentScope, project: Option<&str>) -> Vec<(AgentScope, Option<&str>)> {
        let mut scopes = vec![(scope, project)];
        scopes.extend([AgentScope::Unimux, AgentScope::User].into_iter().filter(|s| *s != scope).map(|s| (s, None)));
        scopes
    }

    fn find_near(&self, scope: AgentScope, project: Option<&str>, name: &str) -> Option<String> {
        if !is_kebab_name(name) {
            return None;
        }
        let (scope, project) = Self::near(scope, project)
            .into_iter()
            .find(|(s, p)| self.dir(*s, *p).is_some_and(|d| agent_path(&d, name).is_file()))?;
        Some(agent_ref(scope, project, name))
    }

    fn known_names(&self, scope: AgentScope, project: Option<&str>) -> KnownNames {
        let dirs = Self::near(scope, project).into_iter().filter_map(|(scope, project)| self.dir(scope, project));
        KnownNames {
            providers: self.context.known_providers.clone(),
            skills: self.known_skills(project),
            mcp_servers: self.context.mcp_servers.clone(),
            agents: dirs.flat_map(|dir| agent_files(&dir)).map(|file| file.stem).collect(),
        }
    }

    /// The `--agents` JSON and the subagents it does not tell about their skills: where the command line would be too long, the
    /// longest blocks go first, so the session still starts.
    fn agents_json(&self, refs: &[String], project_id: Option<&str>) -> (Value, Vec<String>) {
        let mut subagents = self.subagents(refs, project_id);
        let mut left_out = Vec::new();
        loop {
            let agents: Map<String, Value> = subagents.iter().map(|s| (s.name.clone(), s.json())).collect();
            let agents = Value::Object(agents);
            if SUBAGENTS_MAX.is_none_or(|max| quoted_len(&agents.to_string()) <= max) {
                return (agents, left_out);
            }
            let longest = subagents.iter_mut().filter(|s| s.block.is_some()).max_by_key(|s| s.block.as_ref().map(String::len));
            let Some(longest) = longest else { return (agents, left_out) };
            longest.block = None;
            left_out.push(longest.name.clone());
        }
    }

    fn subagents(&self, refs: &[String], project_id: Option<&str>) -> Vec<Subagent> {
        let mut agents: Vec<Subagent> = Vec::new();
        for entry in refs.iter().filter_map(|r| self.read(r).ok()) {
            let Some((scope, _, name)) = parse_agent_ref(&entry.agent_ref) else { continue };
            if scope == AgentScope::Builtin || !is_readable(&entry) || agents.iter().any(|a| a.name == name) {
                continue;
            }
            let def = entry.def;
            let mut fields = Map::new();
            fields.insert("description".into(), def.description.into());
            // Dropping this one would give the subagent more than its file allows.
            let disallowed: Option<Value> = match def.extra.get("disallowedTools") {
                Some(Value::String(tools)) => Some(split_commas(tools).into()),
                Some(tools @ Value::Array(_)) => Some(tools.clone()),
                _ => None,
            };
            let project = entry.project_id.as_deref().or(project_id);
            let skills = def.unimux.as_ref().map_or(&[][..], |u| &u.skills);
            // Without this tool a subagent cannot load a skill by its name.
            let by_name = def.tools.as_ref().is_none_or(|tools| tools.iter().any(|tool| tool == "Skill"))
                && !disallowed.iter().filter_map(Value::as_array).flatten().any(|tool| tool == "Skill");
            let block = self.skills_told(skills, project, DEFAULT_PROVIDER, by_name).block;
            if let Some(tools) = def.tools {
                fields.insert("tools".into(), tools.into());
            }
            if let Some(tools) = disallowed {
                fields.insert("disallowedTools".into(), tools);
            }
            if let Some(model) = def.model {
                fields.insert("model".into(), model.into());
            }
            agents.push(Subagent { name, instructions: def.instructions, block, fields });
        }
        agents
    }
}

struct Subagent {
    name: String,
    instructions: String,
    /// What it is told about its skills.
    block: Option<String>,
    /// The others for Claude.
    fields: Map<String, Value>,
}

impl Subagent {
    fn json(&self) -> Value {
        let mut agent = self.fields.clone();
        agent.insert("prompt".into(), with_skills(&self.instructions, self.block.as_deref()).into());
        agent.into()
    }
}

/// How long `arg` is on a Windows command line, in UTF-16 units: each quote in it gets a backslash, and so does every
/// backslash before one.
fn quoted_len(arg: &str) -> usize {
    let (mut len, mut backslashes) = (2, 0);
    for c in arg.chars() {
        len += c.len_utf16();
        match c {
            '\\' => backslashes += 1,
            '"' => {
                len += backslashes + 1;
                backslashes = 0;
            }
            _ => backslashes = 0,
        }
    }
    len
}

/// The prompt of a subagent: its instructions, then the block about its skills.
fn with_skills(instructions: &str, block: Option<&str>) -> String {
    match block {
        None => instructions.to_owned(),
        Some(block) if instructions.trim().is_empty() => block.to_owned(),
        Some(block) => format!("{}\n\n{block}", instructions.trim_end()),
    }
}

fn project_agents(root: &Path) -> PathBuf {
    root.join(".claude").join("agents")
}

fn agent_path(dir: &Path, name: &str) -> PathBuf {
    dir.join(format!("{name}.md"))
}

pub(crate) fn read_only(entry_ref: &str) -> CatalogError {
    CatalogError::new(CatalogErrorCode::ReadOnly, format!("{entry_ref} cannot be changed"))
}

pub(crate) fn too_large(len: u64) -> CatalogProblem {
    CatalogProblem::new(ProblemCode::TooLarge, None, len.to_string())
}

pub(crate) fn check_hash(entry_ref: &str, current: &str, expected: &str) -> Result<(), CatalogError> {
    if current == expected {
        return Ok(());
    }
    Err(CatalogError::new(CatalogErrorCode::Conflict, format!("{entry_ref} changed on disk")))
}

/// sha256 of the file bytes.
pub(crate) fn hash_of(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

/// An agent that names no provider runs on Claude.
pub(crate) fn provider_or_default(provider: Option<String>) -> String {
    provider.filter(|p| !p.is_empty()).unwrap_or_else(|| DEFAULT_PROVIDER.into())
}

/// The definition holds what the file says.
fn is_readable(entry: &AgentEntry) -> bool {
    !entry.problems.iter().any(|p| matches!(p.code, ProblemCode::TooLarge | ProblemCode::InvalidFrontmatter))
}

pub(crate) struct AgentFile {
    pub(crate) stem: String,
    pub(crate) path: PathBuf,
    len: u64,
    modified: Option<SystemTime>,
}

/// The `*.md` files of a folder by name, none when it is not there. Nothing is read.
pub(crate) fn agent_files(dir: &Path) -> Vec<AgentFile> {
    let Ok(entries) = fs::read_dir(dir) else { return Vec::new() };
    let mut files: Vec<AgentFile> = entries
        .filter_map(|entry| {
            let path = entry.ok()?.path();
            let stem = path.file_name()?.to_str()?.strip_suffix(".md")?.to_owned();
            // Hidden files are the leftovers of other tools (macOS writes `._name.md`).
            if stem.is_empty() || stem.starts_with('.') {
                return None;
            }
            let meta = fs::metadata(&path).ok().filter(fs::Metadata::is_file)?;
            Some(AgentFile { stem, path, len: meta.len(), modified: meta.modified().ok() })
        })
        .collect();
    files.sort_by(|a, b| a.stem.cmp(&b.stem));
    files
}

pub(crate) enum FileData {
    Bytes(Vec<u8>),
    /// Its size; the content was not read.
    TooLarge(u64),
}

/// Never more than `max` bytes; `None` when there is no such file.
pub(crate) fn read_file(path: &Path, max: u64) -> io::Result<Option<FileData>> {
    let missing = |e: io::Error| if e.kind() == io::ErrorKind::NotFound { Ok(None) } else { Err(e) };
    let meta = match fs::metadata(path) {
        Ok(meta) => meta,
        Err(e) => return missing(e),
    };
    if !meta.is_file() {
        return Ok(None);
    }
    if meta.len() > max {
        return Ok(Some(FileData::TooLarge(meta.len())));
    }
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(e) => return missing(e),
    };
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    // It may have grown since the size was read.
    file.take(max + 1).read_to_end(&mut bytes)?;
    let len = bytes.len() as u64;
    Ok(Some(if len > max { FileData::TooLarge(len) } else { FileData::Bytes(bytes) }))
}

fn builtin_entry(builtin: &BuiltinAgent) -> AgentEntry {
    AgentEntry {
        agent_ref: agent_ref(AgentScope::Builtin, None, &builtin.provider),
        scope: AgentScope::Builtin,
        project_id: None,
        path: None,
        hash: BUILTIN_HASH.into(),
        def: AgentDefinition {
            name: builtin.provider.clone(),
            description: format!("Default {} agent.", builtin.display_name),
            unimux: Some(UnimuxAgentFields { provider: Some(builtin.provider.clone()), ..Default::default() }),
            ..Default::default()
        },
        read_by_claude: false,
        problems: Vec::new(),
        editable: false,
        shown: None,
    }
}

fn file_entry(
    scope: AgentScope,
    project: Option<&str>,
    stem: &str,
    path: &Path,
    data: io::Result<FileData>,
    known: &KnownNames,
    language: &str,
) -> AgentEntry {
    let empty = || AgentDefinition { name: stem.to_owned(), ..Default::default() };
    let broken = |detail: String| (empty(), vec![CatalogProblem::new(ProblemCode::InvalidFrontmatter, None, detail)]);
    let (hash, (mut def, mut problems)) = match data {
        Ok(FileData::Bytes(bytes)) => {
            let hash = hash_of(&bytes);
            let read = match std::str::from_utf8(&bytes) {
                Ok(text) => read_agent_text(text, stem),
                Err(e) => broken(e.to_string()),
            };
            (hash, read)
        }
        Ok(FileData::TooLarge(len)) => (String::new(), (empty(), vec![too_large(len)])),
        Err(e) => (String::new(), broken(e.to_string())),
    };
    if def.name.is_empty() {
        def.name = stem.to_owned();
    }
    // No ref leads to a file with such a name, so renaming it comes first.
    let addressable = is_kebab_name(stem);
    if !addressable {
        problems.retain(|p| !matches!(p.code, ProblemCode::NameFormat | ProblemCode::NameMismatch));
        problems.insert(0, CatalogProblem::new(ProblemCode::NameFormat, Some("name"), stem));
    }
    problems.extend(validate_agent(&def, known));
    if scope == AgentScope::Project && def.unimux.as_ref().and_then(|u| u.permission.as_deref()) == Some("full") {
        problems.push(CatalogProblem::new(ProblemCode::FullIgnoredInProject, Some("unimux.permission"), "full"));
    }
    let mut entry = AgentEntry {
        agent_ref: agent_ref(scope, project, stem),
        scope,
        project_id: project.map(str::to_owned),
        path: Some(path.to_owned()),
        hash,
        def,
        read_by_claude: matches!(scope, AgentScope::User | AgentScope::Project),
        problems,
        editable: false,
        shown: None,
    };
    entry.editable = addressable && is_readable(&entry);
    entry.shown = ready::shown(&entry.def, language).filter(|_| is_readable(&entry));
    entry
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::problems::ProblemCode;
    use serde_json::json;
    use tempfile::TempDir;

    const REVIEWER: &str = "---\nname: reviewer\ndescription: Reviews diffs for correctness and style before merge.\nmodel: sonnet\ntools: Read, Grep, Glob, Bash\npermissionMode: plan\nunimux:\n  provider: claude\n  permission: ask\n---\nYou review changes ...\n";

    fn text(name: &str) -> String {
        format!("---\nname: {name}\ndescription: Agent {name}.\n---\nBody of {name}\n")
    }

    fn def(name: &str) -> AgentDefinition {
        AgentDefinition {
            name: name.into(),
            description: format!("Agent {name}."),
            instructions: format!("Body of {name}\n"),
            ..Default::default()
        }
    }

    fn store_with_project(project: &str) -> (TempDir, CatalogStore) {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(tmp.path().join(project)).unwrap();
        let s = CatalogStore::new(CatalogRoots {
            unimux_dir: tmp.path().join("data/agents"),
            user_claude_dir: Some(tmp.path().join("claude")),
            projects: vec![("p1".into(), tmp.path().join(project))],
        });
        let builtin = |id: &str, name: &str| BuiltinAgent { provider: id.into(), display_name: name.into() };
        s.set_context(CatalogContext {
            known_providers: vec!["claude".into(), "codex".into()],
            builtin_agents: vec![builtin("claude", "Claude"), builtin("codex", "ChatGPT / Codex")],
            ..Default::default()
        });
        (tmp, s)
    }

    fn store() -> (TempDir, CatalogStore) {
        store_with_project("proj")
    }

    fn write(tmp: &TempDir, path: &str, data: impl AsRef<[u8]>) {
        let path = tmp.path().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, data).unwrap();
    }

    fn codes(e: &AgentEntry) -> Vec<ProblemCode> {
        e.problems.iter().map(|p| p.code).collect()
    }

    fn refs(entries: &[AgentEntry]) -> Vec<&str> {
        entries.iter().map(|e| e.agent_ref.as_str()).collect()
    }

    #[test]
    fn check_agent_finds_what_a_save_refuses_and_unknown_names() {
        let (_tmp, s) = store();
        let codes = |r: &str, def: &AgentDefinition| s.check_agent(r, def).into_iter().map(|p| p.code).collect::<Vec<_>>();
        assert_eq!(codes("unimux:a", &def("a")), []);
        assert_eq!(codes("unimux:A b", &def("A b")), [ProblemCode::NameFormat]);
        let mut bad = AgentDefinition { description: String::new(), ..def("a") };
        bad.unimux =
            Some(UnimuxAgentFields { skills: vec!["gone".into()], mcp_servers: vec!["gone".into()], ..Default::default() });
        let found = [ProblemCode::DescriptionLength, ProblemCode::UnknownSkill, ProblemCode::UnknownMcpServer];
        assert_eq!(codes("unimux:a", &bad), found);
    }

    #[test]
    fn refs_round_trip_and_bad_refs_are_refused() {
        for r in ["builtin:claude", "unimux:a", "user:b", "project:p1:c", "project:a:b:c"] {
            let (scope, project, name) = parse_agent_ref(r).unwrap();
            assert_eq!(agent_ref(scope, project.as_deref(), &name), r);
        }
        for r in
            ["", "unimux:", "x:a", "project:p1", "project::a", "unimux:Bad", "unimux:../a", "user:a/b", "user:a:b", "builtin:"]
        {
            assert_eq!(parse_agent_ref(r), None, "{r}");
        }
    }

    #[test]
    fn lists_builtin_then_unimux_then_user_then_project() {
        let (tmp, s) = store();
        write(&tmp, "data/agents/a.md", text("a"));
        write(&tmp, "claude/agents/b.md", text("b"));
        write(&tmp, "proj/.claude/agents/d.md", text("d"));
        write(&tmp, "proj/.claude/agents/c.md", text("c"));
        write(&tmp, "data/agents/notes.txt", "x");
        write(&tmp, "data/agents/folder.md/x", "x");
        let all = s.list_agents(Some("p1"));
        let rows: Vec<_> = all.iter().map(|e| (e.agent_ref.as_str(), e.editable, e.read_by_claude)).collect();
        assert_eq!(
            rows,
            [
                ("builtin:claude", false, false),
                ("builtin:codex", false, false),
                ("unimux:a", true, false),
                ("user:b", true, true),
                ("project:p1:c", true, true),
                ("project:p1:d", true, true)
            ]
        );
        assert_eq!((all[0].hash.as_str(), &all[0].path), ("builtin", &None));
        assert_eq!(all[1].def.description, "Default ChatGPT / Codex agent.");
        assert_eq!(refs(&s.list_agents(None)), ["builtin:claude", "builtin:codex", "unimux:a", "user:b"]);
        assert_eq!(s.list_agents(Some("nope")).len(), 4);
    }

    #[test]
    fn same_name_in_user_and_project_gives_two_refs() {
        let (tmp, s) = store();
        write(&tmp, "claude/agents/b.md", text("b"));
        write(&tmp, "proj/.claude/agents/b.md", text("b"));
        let all = s.list_agents(Some("p1"));
        assert_eq!(refs(&all[2..]), ["user:b", "project:p1:b"]);
        assert!(all[2..].iter().all(|e| e.editable && e.problems.is_empty()));
    }

    #[test]
    fn save_creates_in_the_unimux_folder_by_default() {
        let (tmp, s) = store();
        let e = s.save_agent("unimux:reviewer", &def("reviewer"), None).unwrap();
        assert_eq!(e.path.as_deref(), Some(tmp.path().join("data/agents/reviewer.md").as_path()));
        assert_eq!(s.read_agent("unimux:reviewer").unwrap(), e);
        let mut changed = e.def.clone();
        changed.instructions = "New\r\ntext".into();
        let second = s.save_agent("unimux:reviewer", &changed, Some(&e.hash)).unwrap();
        assert_ne!(second.hash, e.hash);
        assert_eq!(second.def.instructions, "New\ntext");
        assert_eq!(std::fs::read_dir(tmp.path().join("data/agents")).unwrap().count(), 1);
    }

    /// The names are there without a look at the disk, also of a project the window does not show, and follow every change.
    #[test]
    fn a_ready_agent_goes_by_its_name_in_the_language_of_the_app() {
        let text = "---\nname: a\ndescription: d\nunimux:\n  displayName: Recenzent\n---\n";
        let read = |text: &str| {
            let data = Ok(FileData::Bytes(text.into()));
            file_entry(AgentScope::Unimux, None, "a", Path::new("a.md"), data, &KnownNames::default(), "en")
        };
        let mut entry = read(text);
        assert!(serde_json::to_value(&entry).unwrap().get("shown").is_none(), "as in the file");
        assert_eq!(entry.shown_name().as_deref(), Some("Recenzent"));
        entry.shown = Some(Shown { title: Some("Finds problems".into()), ..Shown::default() });
        assert_eq!(entry.shown_name().as_deref(), Some("Recenzent"));
        entry.shown = Some(Shown { name: Some("Reviewer".into()), ..Shown::default() });
        assert_eq!(entry.shown_name().as_deref(), Some("Reviewer"));
        assert_eq!(serde_json::to_value(&entry).unwrap()["shown"], json!({ "name": "Reviewer" }));
        // Nothing is shown of a file that cannot be read.
        let broken = AgentEntry { shown: entry.shown, ..read("---\nname: [\n---\n") };
        assert_eq!(broken.shown_name(), None);
    }

    #[test]
    fn shown_names_are_kept_and_follow_the_files() {
        let (tmp, s) = store();
        let named =
            |name: &str, shown: &str| format!("---\nname: {name}\ndescription: d\nunimux:\n  displayName: {shown}\n---\nx\n");
        write(&tmp, "proj/.claude/agents/docs.md", named("docs", "Pisarz"));
        write(&tmp, "data/agents/plain.md", text("plain"));
        assert_eq!(s.shown_name("project:p1:docs"), None, "nothing was read yet");
        s.refresh_if_changed();
        assert_eq!((s.shown_name("project:p1:docs").as_deref(), s.shown_name("unimux:plain")), (Some("Pisarz"), None));
        // Whatever a message waits for reads no file.
        fs::remove_file(tmp.path().join("proj/.claude/agents/docs.md")).unwrap();
        assert_eq!(s.shown_name("project:p1:docs").as_deref(), Some("Pisarz"));

        let mut def = def("reviewer");
        def.unimux = Some(UnimuxAgentFields { display_name: Some("  Code\n\u{202e}reviewer ".into()), ..Default::default() });
        let saved = s.save_agent("unimux:reviewer", &def, None).unwrap();
        assert_eq!(s.shown_name("unimux:reviewer").as_deref(), Some("Code reviewer"));
        write(&tmp, "data/agents/reviewer.md", named("reviewer", &"x".repeat(70)));
        s.list_agents(None);
        assert_eq!(s.shown_name("unimux:reviewer").unwrap(), format!("{}\u{2026}", "x".repeat(59)));
        write(&tmp, "data/agents/reviewer.md", text("reviewer"));
        assert_ne!(s.read_agent("unimux:reviewer").unwrap().hash, saved.hash);
        assert_eq!(s.shown_name("unimux:reviewer"), None);
        write(&tmp, "data/agents/reviewer.md", named("reviewer", "Again"));
        let hash = s.read_agent("unimux:reviewer").unwrap().hash;
        s.delete_agent("unimux:reviewer", &hash, None).unwrap();
        assert_eq!(s.shown_name("unimux:reviewer"), None);
        // What was read of a broken file is never shown as its content.
        write(&tmp, "data/agents/broken.md", "---\nunimux: [\n---\n");
        assert_eq!(s.read_agent("unimux:broken").unwrap().shown_name(), None);
    }

    #[test]
    fn save_with_stale_hash_is_a_conflict() {
        let (tmp, s) = store();
        let e = s.save_agent("unimux:a", &def("a"), None).unwrap();
        let outside = text("a").replace("Body", "Other body");
        write(&tmp, "data/agents/a.md", &outside);
        assert_eq!(s.save_agent("unimux:a", &def("a"), Some(&e.hash)).unwrap_err().code, CatalogErrorCode::Conflict);
        assert_eq!(std::fs::read_to_string(tmp.path().join("data/agents/a.md")).unwrap(), outside);
    }

    /// Claude Code reads such a file, YAML does not.
    #[test]
    fn a_file_with_a_colon_in_its_description_is_saved_whole() {
        let (tmp, s) = store();
        let file = "---\nname: a\ndescription: Use this agent when it breaks. Examples: x. Context: y\ntools: Read, Bash\nmaxTurns: 5\nbackground: true\n---\n\nBody: of a\n";
        write(&tmp, "claude/agents/a.md", file);
        let e = s.read_agent("user:a").unwrap();
        assert!(e.editable && e.problems.is_empty(), "{e:?}");
        let changed = AgentDefinition { model: Some("sonnet".into()), ..e.def.clone() };
        let saved = s.save_agent("user:a", &changed, Some(&e.hash)).unwrap();
        assert_eq!(saved.def, changed);
        let text = std::fs::read_to_string(tmp.path().join("claude/agents/a.md")).unwrap();
        assert!(text.contains("\nmaxTurns: 5\nbackground: true\n") && text.ends_with("---\n\nBody: of a\n"), "{text}");
    }

    /// Another program or the user wrote the file in their own way: opened and saved as it is, it stays so. The form has the texts
    /// of a ready agent in the language of the app, which is no change either.
    #[test]
    fn a_file_saved_unchanged_is_not_written_anew() {
        let (tmp, s) = store();
        let file = "---\r\nname:   org\r\ndescription: 'Plans.'\r\n# mine\r\nunimux: { from: organizer, displayName: Organizer }\r\n---\r\nPlan.\r\n";
        write(&tmp, "data/agents/org.md", file);
        let bytes = || std::fs::read_to_string(tmp.path().join("data/agents/org.md")).unwrap();
        let e = s.read_agent("unimux:org").unwrap();
        assert_ne!(render_agent(&e.def), file);
        assert_eq!(s.save_agent("unimux:org", &e.def, Some(&e.hash)).unwrap(), e);
        assert_eq!(bytes(), file);

        let named = |name: &str| {
            let mut def = e.def.clone();
            def.unimux.as_mut().unwrap().display_name = Some(name.into());
            def
        };
        assert_eq!(s.save_agent("unimux:org", &named("Organizator"), Some(&e.hash)).unwrap().hash, e.hash);
        assert_eq!(bytes(), file);
        s.save_agent("unimux:org", &named("Planer"), Some(&e.hash)).unwrap();
        assert!(bytes().contains("displayName: Planer"), "{}", bytes());
    }

    /// An editor opens such a file, so the entry has to hold all of it.
    #[test]
    fn an_editable_entry_with_problems_holds_the_file() {
        let (tmp, s) = store();
        write(&tmp, "data/agents/a.md", text("other").replace("Agent other.", &"x".repeat(1025)));
        let e = s.read_agent("unimux:a").unwrap();
        assert_eq!((codes(&e), e.editable), (vec![ProblemCode::NameMismatch, ProblemCode::DescriptionLength], true));
        assert_eq!((e.def.description.len(), e.def.instructions.as_str()), (1025, "Body of other\n"));
        // A part that cannot be read makes the file read-only.
        write(&tmp, "data/agents/b.md", text("b").replace("\n---\nBody", "\nmodel: [x]\n---\nBody"));
        let e = s.read_agent("unimux:b").unwrap();
        assert_eq!((codes(&e), e.editable), (vec![ProblemCode::InvalidFrontmatter], false));
        assert_eq!(s.save_agent("unimux:b", &def("b"), Some(&e.hash)).unwrap_err().code, CatalogErrorCode::ReadOnly);
    }

    /// False when Windows does not let this user make links to files.
    fn link_file(target: &Path, link: &Path) -> bool {
        #[cfg(windows)]
        let made = std::os::windows::fs::symlink_file(target, link);
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink(target, link);
        match made {
            Err(e) if cfg!(windows) && e.raw_os_error() == Some(1314) => {
                eprintln!("skipped: no right to create symbolic links");
                false
            }
            made => made.map(|()| true).unwrap(),
        }
    }

    #[test]
    fn saving_a_linked_file_writes_its_target_and_keeps_the_link() {
        let (tmp, s) = store();
        for (target, link, r) in [
            // The user's own link may lead anywhere, one of a project only within it.
            ("dotfiles/a.md", "claude/agents/a.md", "user:a"),
            ("proj/shared/a.md", "proj/.claude/agents/a.md", "project:p1:a"),
        ] {
            write(&tmp, target, text("a"));
            write(&tmp, &link.replace("a.md", "notes.txt"), "x");
            let (target, link) = (tmp.path().join(target), tmp.path().join(link));
            if !link_file(&target, &link) {
                return;
            }
            let e = s.read_agent(r).unwrap();
            let changed = AgentDefinition { instructions: "New\n".into(), ..def("a") };
            let saved = s.save_agent(r, &changed, Some(&e.hash)).unwrap();
            assert_eq!(saved.path.as_deref(), Some(link.as_path()));
            assert!(std::fs::symlink_metadata(&link).unwrap().is_symlink());
            assert!(std::fs::read_to_string(&target).unwrap().ends_with("---\nNew\n"));
            assert_eq!(s.read_agent(r).unwrap(), saved);

            std::fs::write(&target, text("a")).unwrap();
            assert_eq!(s.save_agent(r, &changed, Some(&saved.hash)).unwrap_err().code, CatalogErrorCode::Conflict);
            assert_eq!(std::fs::read_to_string(&target).unwrap(), text("a"));
        }
    }

    #[test]
    fn links_of_a_project_do_not_lead_out_of_it() {
        let (tmp, s) = store();
        let refused = |r: &str, d: &str, hash: Option<&str>| {
            let e = s.save_agent(r, &def(d), hash).unwrap_err();
            assert!(e.code == CatalogErrorCode::Io && e.message.contains("leads out of"), "{e:?}");
        };
        write(&tmp, "outside/a.md", text("a"));
        std::fs::create_dir_all(tmp.path().join("proj/.claude")).unwrap();
        let agents = tmp.path().join("proj/.claude/agents");
        #[cfg(windows)]
        junction::create(tmp.path().join("outside"), &agents).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(tmp.path().join("outside"), &agents).unwrap();
        let hash = s.read_agent("project:p1:a").unwrap().hash;
        refused("project:p1:a", "a", Some(&hash));
        refused("project:p1:new", "new", None);
        assert_eq!(std::fs::read_dir(tmp.path().join("outside")).unwrap().count(), 1);

        // Removes the link only.
        std::fs::remove_dir(&agents).or_else(|_| std::fs::remove_file(&agents)).unwrap();
        std::fs::create_dir(&agents).unwrap();
        if link_file(&tmp.path().join("outside/a.md"), &agents.join("a.md")) {
            refused("project:p1:a", "a", Some(&hash));
        }
        assert_eq!(std::fs::read_to_string(tmp.path().join("outside/a.md")).unwrap(), text("a"));
    }

    #[test]
    fn create_over_existing_is_exists_and_builtin_is_read_only() {
        let (_t, s) = store();
        s.save_agent("unimux:a", &def("a"), None).unwrap();
        let code = |r: &str, d: &str, h: Option<&str>| s.save_agent(r, &def(d), h).unwrap_err().code;
        assert_eq!(code("unimux:a", "a", None), CatalogErrorCode::Exists);
        assert_eq!(code("builtin:claude", "claude", None), CatalogErrorCode::ReadOnly);
        assert_eq!(code("builtin:claude", "claude", Some("builtin")), CatalogErrorCode::ReadOnly);
        assert_eq!(s.delete_agent("builtin:claude", "builtin", None).unwrap_err().code, CatalogErrorCode::ReadOnly);
        assert_eq!(code("project:nope:a", "a", None), CatalogErrorCode::NotFound);
        assert_eq!(code("unimux:gone", "gone", Some("x")), CatalogErrorCode::NotFound);
    }

    #[test]
    fn ref_name_must_match_definition_name() {
        let (tmp, s) = store();
        let e = s.save_agent("unimux:x", &def("y"), None).unwrap_err();
        assert_eq!((e.code, e.problems[0].code), (CatalogErrorCode::Invalid, ProblemCode::NameMismatch));
        let e = s.save_agent("unimux:../x", &def("../x"), None).unwrap_err();
        assert_eq!((e.code, e.problems[0].code), (CatalogErrorCode::Invalid, ProblemCode::NameFormat));
        let e = s.save_agent("unimux:x", &AgentDefinition { description: String::new(), ..def("x") }, None).unwrap_err();
        assert_eq!((e.code, e.problems[0].code), (CatalogErrorCode::Invalid, ProblemCode::DescriptionLength));
        let huge = AgentDefinition { instructions: "x".repeat(MAX_AGENT_FILE as usize), ..def("x") };
        let e = s.save_agent("unimux:x", &huge, None).unwrap_err();
        assert_eq!((e.code, e.problems[0].code), (CatalogErrorCode::Invalid, ProblemCode::TooLarge));
        assert!(!tmp.path().join("data").exists());
    }

    #[test]
    fn delete_needs_the_current_hash() {
        let (tmp, s) = store();
        let e = s.save_agent("user:a", &def("a"), None).unwrap();
        assert_eq!(s.delete_agent("user:a", "wrong", None).unwrap_err().code, CatalogErrorCode::Conflict);
        assert!(tmp.path().join("claude/agents/a.md").exists());
        let refused = |_: &Path| Err("no bin".to_string());
        assert_eq!(s.delete_agent("user:a", &e.hash, Some(&refused)).unwrap_err().code, CatalogErrorCode::NoBin);
        assert!(tmp.path().join("claude/agents/a.md").exists(), "nothing is deleted for good unasked");
        let bin = |from: &Path| fs::rename(from, tmp.path().join("bin.md")).map_err(|e| e.to_string());
        s.delete_agent("user:a", &e.hash, Some(&bin)).unwrap();
        assert!(tmp.path().join("bin.md").exists());
        assert!(!tmp.path().join("claude/agents/a.md").exists());
        assert_eq!(s.delete_agent("user:a", &e.hash, None).unwrap_err().code, CatalogErrorCode::NotFound);
    }

    #[test]
    fn duplicate_builtin_into_unimux_sets_its_provider() {
        let (_t, s) = store();
        let e = s.duplicate_agent("builtin:codex", "my-codex", AgentScope::Unimux, None).unwrap();
        assert_eq!((e.agent_ref.as_str(), e.def.name.as_str()), ("unimux:my-codex", "my-codex"));
        assert_eq!(e.def.unimux.unwrap().provider.as_deref(), Some("codex"));
        let code = |name: &str, scope| s.duplicate_agent("builtin:codex", name, scope, None).unwrap_err().code;
        assert_eq!(code("my-codex", AgentScope::Unimux), CatalogErrorCode::Exists);
        assert_eq!(code("Bad Name", AgentScope::Unimux), CatalogErrorCode::Invalid);
        assert_eq!(code("claude", AgentScope::Builtin), CatalogErrorCode::ReadOnly);
    }

    /// Full access of a project file is ignored, so a copy must not switch it on; a copy into a project does not carry it.
    #[test]
    fn duplicate_never_carries_full_from_or_into_a_project() {
        let (tmp, s) = store();
        let full = |n: &str| text(n).replace("\n---\nBody", "\nunimux:\n  permission: full\n---\nBody");
        write(&tmp, "proj/.claude/agents/a.md", full("a"));
        write(&tmp, "data/agents/b.md", full("b"));
        let permission = |e: AgentEntry| e.def.unimux.unwrap().permission.unwrap();
        let copy = |r: &str, scope, p| s.duplicate_agent(r, "copy", scope, p).unwrap();
        assert_eq!(permission(copy("project:p1:a", AgentScope::Unimux, None)), "auto");
        assert_eq!(permission(copy("unimux:b", AgentScope::Project, Some("p1"))), "auto");
        assert_eq!(permission(copy("unimux:b", AgentScope::User, None)), "full");
    }

    #[test]
    fn paths_with_spaces_and_polish_letters() {
        let (tmp, s) = store_with_project("zażółć gęślą/repo x");
        let d = AgentDefinition { instructions: "Pójdź, kińże tę chmurność\n".into(), ..def("a") };
        let saved = s.save_agent("project:p1:a", &d, None).unwrap();
        assert_eq!(saved.path.as_deref(), Some(tmp.path().join("zażółć gęślą/repo x/.claude/agents/a.md").as_path()));
        assert_eq!(s.list_agents(Some("p1")).last(), Some(&saved));
        assert_eq!(s.read_agent("project:p1:a").unwrap().def, d);
    }

    /// The folder of a project on a drive that is not there is not made up.
    #[test]
    fn save_needs_the_project_folder() {
        let (tmp, s) = store();
        std::fs::remove_dir_all(tmp.path().join("proj")).unwrap();
        assert_eq!(s.save_agent("project:p1:a", &def("a"), None).unwrap_err().code, CatalogErrorCode::NotFound);
        assert!(!tmp.path().join("proj").exists());
    }

    #[test]
    fn oversized_or_binary_file_is_a_problem() {
        let (tmp, s) = store();
        write(&tmp, "data/agents/big.md", vec![b'x'; 300 * 1024]);
        write(&tmp, "data/agents/bin.md", [0x89, b'P', b'N', b'G', 0xff, 0xfe, 0]);
        write(&tmp, "data/agents/good.md", text("good"));
        write(&tmp, "data/agents/Not Kebab.md", text("not-kebab"));
        write(&tmp, "data/agents/other.md", text("renamed"));
        let all = s.list_agents(None);
        let rows: Vec<_> = all[2..].iter().map(|e| (e.def.name.as_str(), codes(e), e.editable)).collect();
        assert_eq!(
            rows,
            [
                ("not-kebab", vec![ProblemCode::NameFormat], false),
                ("big", vec![ProblemCode::TooLarge], false),
                ("bin", vec![ProblemCode::InvalidFrontmatter], false),
                ("good", vec![], true),
                ("renamed", vec![ProblemCode::NameMismatch], true)
            ]
        );
        assert_eq!(all[6].def.instructions, "Body of renamed\n");

        let big = &all[3];
        assert_eq!((big.def.instructions.as_str(), big.hash.as_str()), ("", ""));
        assert_eq!(s.save_agent("unimux:big", &def("big"), Some("")).unwrap_err().code, CatalogErrorCode::ReadOnly);
        assert_eq!(s.delete_agent("unimux:big", "", None).unwrap_err().code, CatalogErrorCode::ReadOnly);
        let bin = &all[4];
        assert_eq!(s.save_agent("unimux:bin", &def("bin"), Some(&bin.hash)).unwrap_err().code, CatalogErrorCode::ReadOnly);
        for r in ["unimux:big", "unimux:bin"] {
            assert_eq!(s.launch_parts(r, None, &LaunchDefaults::default()).unwrap_err().code, CatalogErrorCode::Invalid);
            assert_eq!(s.duplicate_agent(r, "x", AgentScope::Unimux, None).unwrap_err().code, CatalogErrorCode::Invalid);
        }
        s.delete_agent("unimux:bin", &bin.hash, None).unwrap();
    }

    #[test]
    fn refresh_detects_outside_edits() {
        let (tmp, s) = store();
        let start = Instant::now();
        let at = |s: &CatalogStore, secs: u64| s.refresh_at(start + Duration::from_secs(secs));
        assert!(at(&s, 0), "nobody has seen the list yet");
        write(&tmp, "proj/.claude/agents/a.md", text("a"));
        assert!(!at(&s, 1), "looked at a second ago");
        assert!(at(&s, 3));
        assert!(!at(&s, 6));
        write(&tmp, "proj/.claude/agents/a.md", text("a") + "more");
        assert!(at(&s, 9));
        std::fs::remove_file(tmp.path().join("proj/.claude/agents/a.md")).unwrap();
        assert!(at(&s, 12));
        assert!(!at(&s, 15));
        write(&tmp, "claude/skills/x/SKILL.md", "x");
        assert!(at(&s, 18), "a new skill");
        assert!(!at(&s, 21));
        let same = s.state.read().context.as_ref().clone();
        s.set_context(same);
        assert!(!at(&s, 24), "the same context is no change");
        s.set_context(CatalogContext::default());
        assert!(at(&s, 24), "new roots or context show at once");
        assert!(!s.refresh_if_changed());
    }

    #[test]
    fn the_length_of_an_argument_counts_what_quoting_adds() {
        assert_eq!(quoted_len("a b"), 5);
        assert_eq!(quoted_len(r#"{"a":"x\ny"}"#), 2 + 12 + 4);
        assert_eq!(quoted_len(r#"\\""#), 2 + 3 + 3);
        assert_eq!(quoted_len("\u{1f600}"), 4);
    }

    #[test]
    fn agents_json_has_claude_fields_only() {
        let (tmp, s) = store();
        write(&tmp, "data/agents/reviewer.md", REVIEWER);
        assert_eq!(
            s.agents_json(&["unimux:reviewer".into()], None),
            json!({ "reviewer": {
                "description": "Reviews diffs for correctness and style before merge.", "prompt": "You review changes ...\n",
                "tools": ["Read", "Grep", "Glob", "Bash"], "model": "sonnet" } })
        );
        // A ban on tools stays a ban; built-ins, broken and missing agents are left out; the first of two equal names wins.
        write(&tmp, "claude/agents/reviewer.md", text("reviewer"));
        write(&tmp, "claude/agents/b.md", text("b").replace("\n---\nBody", "\ndisallowedTools: Write, Edit\n---\nBody"));
        write(&tmp, "claude/agents/broken.md", "no frontmatter");
        let refs = ["user:b", "unimux:reviewer", "user:reviewer", "user:broken", "user:gone", "builtin:claude"].map(String::from);
        let json = s.agents_json(&refs, None);
        assert_eq!(json.as_object().unwrap().keys().collect::<Vec<_>>(), ["b", "reviewer"]);
        assert_eq!(
            json["b"],
            json!({ "description": "Agent b.", "prompt": "Body of b\n", "disallowedTools": ["Write", "Edit"] })
        );
        assert_eq!(json["reviewer"]["model"], "sonnet");
    }

    #[test]
    fn launch_parts_defaults_and_full_in_project_is_capped() {
        let (tmp, s) = store();
        let defaults = LaunchDefaults {
            default_permission: "ask".into(),
            provider_models: [("codex".to_owned(), "gpt-5".to_owned())].into(),
            ..Default::default()
        };
        let agent = |name: &str, top: &str, unimux: &str| {
            text(name).replace("\n---\nBody", &format!("\n{top}unimux:\n  effort: low\n{unimux}---\nBody"))
        };
        let parts = |r: &str| s.launch_parts(r, None, &defaults).unwrap();

        write(&tmp, "proj/.claude/agents/p.md", agent("p", "", "  permission: full\n"));
        assert_eq!(parts("project:p1:p").permission, "ask");
        assert_eq!(codes(&s.read_agent("project:p1:p").unwrap()), [ProblemCode::FullIgnoredInProject]);

        write(
            &tmp,
            "data/agents/u.md",
            agent("u", "model: inherit\n", "  permission: full\n  strictMcp: true\n  mcpServers: [gh]\n"),
        );
        let u = parts("unimux:u");
        assert_eq!((u.permission.as_str(), u.provider.as_str(), u.model.clone()), ("full", "claude", None));
        assert_eq!((u.instructions.as_str(), u.strict_mcp, u.agents_json.clone()), ("Body of u\n", true, None));
        assert_eq!(u.mcp_servers, ["gh"]);
        assert_eq!(codes(&s.read_agent("unimux:u").unwrap()), [ProblemCode::UnknownMcpServer]);

        // Codex takes the full id, never Claude's alias.
        write(&tmp, "data/agents/c.md", agent("c", "model: sonnet\n", "  provider: codex\n  model: gpt-5-codex\n"));
        assert_eq!(parts("unimux:c").model.as_deref(), Some("gpt-5-codex"));
        write(&tmp, "data/agents/c.md", agent("c", "model: sonnet\n", "  provider: codex\n"));
        let c = parts("unimux:c");
        assert_eq!((c.model.as_deref(), c.permission.as_str()), (Some("gpt-5"), "ask"));
        // Claude: the native key first, then the unimux one.
        write(&tmp, "data/agents/d.md", agent("d", "model: sonnet\n", "  model: claude-sonnet-4-5\n"));
        assert_eq!(parts("unimux:d").model.as_deref(), Some("sonnet"));
        write(&tmp, "data/agents/d.md", agent("d", "", "  model: claude-sonnet-4-5\n"));
        assert_eq!(parts("unimux:d").model.as_deref(), Some("claude-sonnet-4-5"));

        // A subagent is looked up in the agent's own scope first.
        write(&tmp, "data/agents/helper.md", text("helper"));
        write(&tmp, "claude/agents/helper.md", text("helper").replace("Body", "User body"));
        write(&tmp, "data/agents/s.md", agent("s", "", "  subagents: [helper]\n"));
        write(&tmp, "claude/agents/s.md", agent("s", "", "  subagents: [helper, gone]\n"));
        assert_eq!(parts("unimux:s").agents_json.unwrap()["helper"]["prompt"], "Body of helper\n");
        assert_eq!(parts("user:s").agents_json.unwrap()["helper"]["prompt"], "User body of helper\n");
        assert!(s.read_agent("unimux:s").unwrap().problems.is_empty());
        assert_eq!(codes(&s.read_agent("user:s").unwrap()), [ProblemCode::UnknownSubagent]);

        let b = parts("builtin:codex");
        assert_eq!((b.provider.as_str(), b.model.as_deref(), b.permission.as_str()), ("codex", Some("gpt-5"), "ask"));
        assert_eq!((b.instructions.as_str(), b.strict_mcp, b.agents_json), ("", false, None));
        assert_eq!(s.launch_parts("unimux:gone", None, &defaults).unwrap_err().code, CatalogErrorCode::NotFound);
    }

    #[test]
    fn the_effort_of_a_file_counts_only_when_it_can_be_one() {
        let (tmp, s) = store();
        let of_user = |id: &str, value: &str| [(id.to_owned(), value.to_owned())].into();
        let defaults = LaunchDefaults {
            provider_models: of_user("codex", "gpt-5"),
            provider_efforts: of_user("codex", "high"),
            ..Default::default()
        };
        let effort = |unimux: &str| {
            let text = text("e").replace("\n---\nBody", &format!("\nunimux:\n  provider: codex\n{unimux}---\nBody"));
            write(&tmp, "proj/.claude/agents/e.md", text);
            let problems = codes(&s.read_agent("project:p1:e").unwrap());
            (s.launch_parts("project:p1:e", None, &defaults).unwrap().effort, problems)
        };
        assert_eq!(effort("  effort: low\n"), (Some("low".into()), vec![]));
        assert_eq!(effort("  effort: Low\n"), (Some("low".into()), vec![]), "everybody knows what is meant");
        assert_eq!(effort(""), (Some("high".into()), vec![]));
        assert_eq!(effort("  model: gpt-5-mini\n"), (None, vec![]), "the default effort is of the default model");
        for bad in ["--dangerously-skip-permissions", "\"low; rm -rf ~\"", "very high"] {
            let read = effort(&format!("  model: gpt-5-mini\n  effort: {bad}\n"));
            assert_eq!(read, (None, vec![ProblemCode::BadEffort]), "{bad}");
        }
    }

    /// An unknown level never becomes more than "ask"; a project file cannot get around the cap by leaving the level out.
    #[test]
    fn unclear_permission_is_never_raised() {
        let (tmp, s) = store();
        let defaults = LaunchDefaults { default_permission: "full".into(), ..Default::default() };
        write(&tmp, "data/agents/a.md", text("a").replace("\n---\nBody", "\nunimux:\n  permission: Ask\n---\nBody"));
        write(&tmp, "data/agents/b.md", text("b"));
        write(&tmp, "proj/.claude/agents/p.md", text("p"));
        let permission = |r: &str| s.launch_parts(r, None, &defaults).unwrap().permission;
        assert_eq!(permission("unimux:a"), "ask");
        assert_eq!(codes(&s.read_agent("unimux:a").unwrap()), [ProblemCode::BadPermission]);
        assert_eq!(permission("unimux:b"), "full");
        assert_eq!(permission("project:p1:p"), "auto");
    }

    /// The file of a project never gets more than the user gives an agent by default.
    #[test]
    fn a_project_file_is_capped_at_the_users_default() {
        let (tmp, s) = store();
        for level in ["ask", "auto", "full"] {
            let text = |name: &str| text(name).replace("\n---\nBody", &format!("\nunimux:\n  permission: {level}\n---\nBody"));
            write(&tmp, &format!("proj/.claude/agents/{level}.md"), text(level));
            write(&tmp, &format!("data/agents/{level}.md"), text(level));
        }
        let got = |scope: &str, default: &str| {
            let defaults = LaunchDefaults { default_permission: default.into(), ..Default::default() };
            ["ask", "auto", "full"].map(|name| s.launch_parts(&format!("{scope}:{name}"), None, &defaults).unwrap().permission)
        };
        assert_eq!(got("project:p1", "ask"), ["ask", "ask", "ask"]);
        assert_eq!(got("project:p1", "auto"), ["ask", "auto", "auto"]);
        assert_eq!(got("project:p1", "full"), ["ask", "auto", "auto"]);
        assert_eq!(got("unimux", "ask"), ["ask", "auto", "full"], "the user's own agents get what their file says");
    }

    #[test]
    fn diff_is_a_unified_diff_of_the_files() {
        let new = AgentDefinition { instructions: "Changed\n".into(), ..def("a") };
        let diff = CatalogStore::diff(&def("a"), &new);
        assert!(diff.starts_with("--- before\n+++ after\n@@"), "{diff}");
        assert!(diff.contains("\n-Body of a\n+Changed\n"), "{diff}");
        assert_eq!(CatalogStore::diff(&new, &new), "");
    }

    #[test]
    fn json_names_match_the_window_side() {
        let (_t, s) = store();
        let e = serde_json::to_value(s.read_agent("builtin:claude").unwrap()).unwrap();
        assert_eq!(
            (&e["agentRef"], &e["scope"], &e["readByClaude"]),
            (&json!("builtin:claude"), &json!("builtin"), &json!(false))
        );
        use CatalogErrorCode::*;
        assert_eq!(
            serde_json::to_value([Conflict, Invalid, Exists, NotFound, ReadOnly, Busy, Io]).unwrap(),
            json!(["conflict", "invalid", "exists", "notFound", "readOnly", "busy", "io"])
        );
    }
}
