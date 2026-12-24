//! Skills in Claude Code's native layout, `<claude dir>/skills/<name>/SKILL.md`, of the user and of the projects. A disabled
//! skill waits in [`DISABLED_DIR`] next to `skills`, where no CLI reads it. Only `SKILL.md` is parsed; the other files of a
//! skill move and go with its folder.
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};
use unimux_core::atomic_write::{AtomicWriteOptions, atomic_write};

use crate::agents::{Fields, read_agent_text};
use crate::frontmatter::{self, MAX_AGENT_FILE, is_kebab_name};
use crate::problems::{CatalogProblem, ProblemCode};
use crate::store::{
    AgentScope, Bin, CatalogError, CatalogErrorCode, CatalogStore, FileData, View, agent_files, agent_ref, check_hash, discard,
    hash_of, parse_agent_ref, provider_or_default, read_file, read_only, too_large,
};

/// How much of a description an agent is told: what a valid one may have.
const MAX_DESCRIPTION: usize = 1024;
/// The largest `SKILL.md` that is read (1 MB); a bigger one is listed with a problem.
pub const MAX_SKILL_FILE: u64 = 1_048_576;
/// Next to the `skills` folder.
pub const DISABLED_DIR: &str = ".unimux-disabled-skills";

const SKILLS_DIR: &str = "skills";
pub(crate) const SKILL_FILE: &str = "SKILL.md";
/// Claude Code keeps the skills of the claude.ai account in a folder of this name and skips a skill called so
/// (https://code.claude.com/docs/en/skills).
const RESERVED_NAME: &str = "synced";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SkillScope {
    User,
    Project,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MirrorStatus {
    InSync,
    /// Not there, or an unchanged copy of an older version: the next sync writes it.
    Missing,
    ModifiedLocally,
    /// Modified locally, and the user wants it so.
    Kept,
}

/// The copy of a skill for a CLI that does not read the Claude folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MirrorState {
    pub provider: String,
    /// The folder of the skill in the folder the CLI reads.
    pub dir: PathBuf,
    pub status: MirrorStatus,
}

/// A skill with a `NameMismatch` cannot be saved: its folder and its name have to be brought together first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillEntry {
    pub skill_ref: String,
    pub scope: SkillScope,
    pub project_id: Option<String>,
    /// The name of the folder.
    pub name: String,
    pub description: String,
    /// The `SKILL.md` file.
    pub path: PathBuf,
    /// sha256 of `SKILL.md`; empty for a file that is too large to read.
    pub hash: String,
    pub enabled: bool,
    /// The providers whose CLI loads it, from the Claude folder or from a copy.
    pub read_by: Vec<String>,
    pub mirrors: Vec<MirrorState>,
    /// The agents that name it in `unimux.skills`.
    pub used_by: Vec<String>,
    pub problems: Vec<CatalogProblem>,
}

/// `user:<name>` or `project:<projectId>:<name>`.
pub fn skill_ref(scope: SkillScope, project_id: Option<&str>, name: &str) -> String {
    let scope = match scope {
        SkillScope::User => AgentScope::User,
        SkillScope::Project => AgentScope::Project,
    };
    agent_ref(scope, project_id, name)
}

/// The parts of a ref. The name is always a kebab name, so it can never lead out of its folder.
pub fn parse_skill_ref(r: &str) -> Option<(SkillScope, Option<String>, String)> {
    let (scope, project, name) = parse_agent_ref(r)?;
    let scope = match scope {
        AgentScope::User => SkillScope::User,
        AgentScope::Project => SkillScope::Project,
        AgentScope::Builtin | AgentScope::Unimux => return None,
    };
    Some((scope, project, name))
}

impl CatalogStore {
    /// The skills of the user, then those of the project, each by name, the disabled ones too.
    pub fn list_skills(&self, project_id: Option<&str>) -> Vec<SkillEntry> {
        let view = self.view();
        let users = view.skill_users();
        let lock = view.mirror_lock();
        let mut list = Vec::new();
        for project in [None].into_iter().chain(project_id.map(Some)) {
            let Some(claude) = view.claude_dir(project) else { continue };
            let mut files = skill_files(&claude);
            // The enabled one comes first and stands for both.
            files.dedup_by(|b, a| a.name == b.name);
            let targets = view.mirror_targets(project, &claude);
            // A file that is gone again is no entry.
            list.extend(files.iter().filter_map(|file| {
                let data = read_file(&file.path, MAX_SKILL_FILE).transpose()?;
                let copies = view.mirrors_of(project, &claude, file, &targets, &lock);
                let is_outside = view.leads_outside(project, &claude, file);
                Some(skill_entry(project, &claude, file, data, &users, copies, is_outside).0)
            }));
        }
        list
    }

    /// The entry and the text of its `SKILL.md`, with LF line endings and no BOM.
    pub fn read_skill(&self, skill_ref: &str) -> Result<(SkillEntry, String), CatalogError> {
        let (entry, text) = self.view().skill(skill_ref)?;
        match text {
            Some(text) => Ok((entry, text)),
            None => Err(CatalogError::invalid(entry.problems)),
        }
    }

    /// Writes a whole `SKILL.md`. `expected_hash` is the hash of the entry it was edited from, `None` for a new skill.
    pub fn save_skill(&self, skill_ref: &str, text: &str, expected_hash: Option<&str>) -> Result<SkillEntry, CatalogError> {
        let Some((_, project, name)) = parse_skill_ref(skill_ref) else {
            return Err(CatalogError::invalid(vec![CatalogProblem::new(ProblemCode::NameFormat, Some("name"), skill_ref)]));
        };
        let text = normalized(text);
        if text.len() as u64 > MAX_SKILL_FILE {
            return Err(CatalogError::invalid(vec![too_large(text.len() as u64)]));
        }
        let (_, problems) = read_skill_text(&text, &name);
        if !problems.is_empty() {
            return Err(CatalogError::invalid(problems));
        }

        let view = self.view();
        let project = project.as_deref();
        let claude = view.claude_dir(project).ok_or_else(|| CatalogError::not_found(skill_ref))?;
        view.check_project_folder(project)?;
        let _one = self.writes.lock();
        let path = match expected_hash {
            None => {
                if [true, false].iter().any(|enabled| skill_folder(&claude, *enabled, &name).join(SKILL_FILE).exists()) {
                    return Err(exists(skill_ref));
                }
                skill_folder(&claude, true, &name).join(SKILL_FILE)
            }
            Some(expected) => {
                let (current, text) = view.skill(skill_ref)?;
                check_hash(skill_ref, &current.hash, expected)?;
                if text.is_none() || current.problems.iter().any(|p| p.code == ProblemCode::NameMismatch) {
                    return Err(CatalogError { problems: current.problems, ..read_only(skill_ref) });
                }
                current.path
            }
        };
        view.check_inside(project, &claude, &path)?;
        let folder = path.parent().unwrap_or(&claude);
        fs::create_dir_all(folder).map_err(|e| CatalogError::io(folder, &e))?;
        atomic_write(&path, text.as_bytes(), &AtomicWriteOptions::default()).map_err(|e| CatalogError::io(&path, &e))?;
        view.skill(skill_ref).map(|(entry, _)| entry)
    }

    /// Moves the folder of a skill out of the folder the CLIs read, or back.
    pub fn set_skill_enabled(&self, skill_ref: &str, enabled: bool) -> Result<(), CatalogError> {
        let missing = || CatalogError::not_found(skill_ref);
        let (_, project, name) = parse_skill_ref(skill_ref).ok_or_else(missing)?;
        let project = project.as_deref();
        let view = self.view();
        let claude = view.claude_dir(project).ok_or_else(missing)?;
        let (from, to) = (skill_folder(&claude, !enabled, &name), skill_folder(&claude, enabled, &name));
        let _one = self.writes.lock();
        if !from.join(SKILL_FILE).is_file() {
            return if to.join(SKILL_FILE).is_file() { Ok(()) } else { Err(missing()) };
        }
        if fs::symlink_metadata(&to).is_ok() {
            return Err(exists(skill_ref));
        }
        // The folders around it: a skill that is itself a link moves as a link.
        for dir in [from.parent(), to.parent()].into_iter().flatten() {
            view.check_inside(project, &claude, dir)?;
        }
        let parent = to.parent().unwrap_or(&claude);
        fs::create_dir_all(parent).map_err(|e| CatalogError::io(parent, &e))?;
        fs::rename(&from, &to).map_err(|e| CatalogError::io(&from, &e))
    }

    /// Moves the whole folder of a skill to the bin; without `bin` it is gone for good. A folder that is a link is refused:
    /// what it leads to belongs to someone else.
    pub fn delete_skill(&self, skill_ref: &str, expected_hash: &str, bin: Option<Bin>) -> Result<(), CatalogError> {
        let _one = self.writes.lock();
        let view = self.view();
        let (current, _) = view.skill(skill_ref)?;
        if current.hash.is_empty() {
            return Err(read_only(skill_ref));
        }
        check_hash(skill_ref, &current.hash, expected_hash)?;
        let project = current.project_id.as_deref();
        let claude = view.claude_dir(project).ok_or_else(|| CatalogError::not_found(skill_ref))?;
        let folder = skill_folder(&claude, current.enabled, &current.name);
        let meta = fs::symlink_metadata(&folder).map_err(|e| CatalogError::io(&folder, &e))?;
        if meta.is_symlink() {
            return Err(CatalogError::new(CatalogErrorCode::Io, format!("{} is a link", folder.display())));
        }
        view.check_inside(project, &claude, &folder)?;
        discard(&folder, bin, |folder| fs::remove_dir_all(folder))
    }
}

/// What an agent is told about its skills.
#[derive(Default)]
pub(crate) struct SkillsTold {
    pub(crate) block: Option<String>,
    /// The `SKILL.md` files the block names.
    pub(crate) files: Vec<PathBuf>,
}

/// An agent that names skills.
struct SkillUser {
    agent_ref: String,
    project: Option<String>,
    provider: String,
    skills: Vec<String>,
}

impl View {
    /// The Claude folder of the user (`None`) or of a project.
    pub(crate) fn claude_dir(&self, project: Option<&str>) -> Option<PathBuf> {
        match project {
            None => self.roots.user_claude_dir.clone(),
            Some(_) => Some(self.project_root(project)?.join(".claude")),
        }
    }

    pub(crate) fn project_claude_dirs(&self) -> impl Iterator<Item = PathBuf> {
        self.roots.projects.iter().map(|(_, root)| root.join(".claude"))
    }

    pub(crate) fn skill_signature(&self) -> impl Iterator<Item = (PathBuf, u64, Option<SystemTime>)> {
        let dirs = self.roots.user_claude_dir.iter().cloned().chain(self.project_claude_dirs());
        dirs.flat_map(|claude| skill_files(&claude)).map(|f| (f.path, f.len, f.modified))
    }

    /// The names an agent may use: the skills of the user and of its project. An agent that is in no project may run in any,
    /// so the skills of all of them count.
    pub(crate) fn known_skills(&self, project: Option<&str>) -> Vec<String> {
        let projects: Vec<PathBuf> = match project {
            Some(_) => self.claude_dir(project).into_iter().collect(),
            None => self.project_claude_dirs().collect(),
        };
        let dirs = self.roots.user_claude_dir.iter().cloned().chain(projects);
        dirs.flat_map(|claude| skill_files(&claude)).map(|file| file.name).filter(|name| is_kebab_name(name)).collect()
    }

    /// What an agent on `provider` is told about the skills chosen for it; nothing when none of them is there and turned on.
    /// `by_name`: the agent can load a skill its CLI knows. Nothing here may say that it sees no other skills: the CLIs read
    /// their folders themselves. Nor that the user chose one of a project: the choice is a name, and whatever project the
    /// agent runs in may have a skill of that name.
    pub(crate) fn skills_told(&self, names: &[String], project: Option<&str>, provider: &str, by_name: bool) -> SkillsTold {
        let mut seen: Vec<&str> = Vec::new();
        let mut told = SkillsTold::default();
        let (mut own, mut of_project) = (Vec::new(), Vec::new());
        let mut is_file_given = false;
        for name in names.iter().filter(|name| is_kebab_name(name)) {
            if seen.contains(&name.as_str()) {
                continue;
            }
            seen.push(name);
            if let Some((line, file)) = self.skill_line(name, None, provider, by_name) {
                is_file_given |= file.is_some();
                told.files.extend(file);
                own.push(line);
            } else if let Some((line, file)) = project.and_then(|p| self.skill_line(name, Some(p), provider, by_name)) {
                told.files.extend(file);
                of_project.push(line);
            }
        }
        let mut block = String::new();
        if !own.is_empty() {
            block.push_str("The user chose these skills for you. Use one whenever it fits the task.");
            if is_file_given {
                block.push_str(" If a skill is not in your own list of skills, read the file given with it and follow it.");
            }
            block.push_str(&format!("\n{}\n", own.join("\n")));
        }
        if !of_project.is_empty() {
            let intro = "These skills are files of this project, not of the user. When one fits the task, read its file.";
            block.push_str(&format!("{intro}\n{}\n", of_project.join("\n")));
        }
        told.block = Some(block).filter(|block| !block.is_empty()).map(|block| format!("## Your skills\n{block}"));
        told
    }

    /// The line of one skill of the user (`None`) or of a project, and its file when the line names it. A file that cannot be
    /// read here is named too: the agent may well understand it.
    fn skill_line(&self, name: &str, scope: Option<&str>, provider: &str, by_name: bool) -> Option<(String, Option<PathBuf>)> {
        let claude = self.claude_dir(scope)?;
        let file = skill_file(&claude, true, name)?;
        if self.leads_outside(scope, &claude, &file) {
            return None;
        }
        let keys = match read_file(&file.path, MAX_SKILL_FILE) {
            Ok(None) => return None,
            Ok(Some(FileData::Bytes(bytes))) => {
                std::str::from_utf8(&bytes).ok().and_then(|text| frontmatter::split(text).ok()).map(|file| file.keys)
            }
            _ => None,
        };
        let key = |name: &str| keys.as_ref().and_then(|keys| keys.get(name));
        let description = key("description").and_then(|d| d.as_str()).unwrap_or_default();
        let description = description.split_whitespace().collect::<Vec<_>>().join(" ");
        let description: String = description.chars().filter(|c| !c.is_control()).take(MAX_DESCRIPTION).collect();
        // Claude Code keeps such a skill for the user alone, but here the user chose it for the agent.
        let hidden = key("disable-model-invocation").and_then(|v| v.as_bool()) == Some(true);
        // The working folder of a session may be a worktree without the skills folder of the project.
        let known = by_name && keys.is_some() && !hidden && scope.is_none() && self.is_read_by(&claude, name, provider);
        let colon = if description.is_empty() { "" } else { ": " };
        // Every program takes these slashes, and the plain text cmd gets has no others.
        let shown = file.path.display().to_string().replace(if cfg!(windows) { '\\' } else { '/' }, "/");
        let path = if known { String::new() } else { format!(" (file: {shown})") };
        Some((format!("- {name}{colon}{description}{path}"), (!known).then_some(file.path)))
    }

    /// Whether links lead the file of a project's skill out of the project: what is there is not of the project, so no agent
    /// is told of it.
    fn leads_outside(&self, project: Option<&str>, claude: &Path, file: &SkillFile) -> bool {
        project.is_some() && self.check_inside(project, claude, &file.path).is_err()
    }

    /// The agents of every scope and project: a skill of the user serves them all.
    fn skill_users(&self) -> Vec<SkillUser> {
        let projects = self.roots.projects.iter().map(|(id, _)| (AgentScope::Project, Some(id.as_str())));
        let mut users = Vec::new();
        for (scope, project) in [(AgentScope::Unimux, None), (AgentScope::User, None)].into_iter().chain(projects) {
            let Some(dir) = self.dir(scope, project) else { continue };
            for file in agent_files(&dir).into_iter().filter(|file| is_kebab_name(&file.stem)) {
                let Ok(Some(FileData::Bytes(bytes))) = read_file(&file.path, MAX_AGENT_FILE) else { continue };
                let Ok(text) = std::str::from_utf8(&bytes) else { continue };
                let Some(fields) = read_agent_text(text, &file.stem).0.unimux.filter(|u| !u.skills.is_empty()) else { continue };
                users.push(SkillUser {
                    agent_ref: agent_ref(scope, project, &file.stem),
                    project: project.map(str::to_owned),
                    provider: provider_or_default(fields.provider),
                    skills: fields.skills,
                });
            }
        }
        users
    }

    /// The entry and the text, `None` when it cannot be read.
    pub(crate) fn skill(&self, skill_ref: &str) -> Result<(SkillEntry, Option<String>), CatalogError> {
        let missing = || CatalogError::not_found(skill_ref);
        let (_, project, name) = parse_skill_ref(skill_ref).ok_or_else(missing)?;
        let claude = self.claude_dir(project.as_deref()).ok_or_else(missing)?;
        let file = [true, false].into_iter().find_map(|enabled| skill_file(&claude, enabled, &name)).ok_or_else(missing)?;
        let data = read_file(&file.path, MAX_SKILL_FILE).map_err(|e| CatalogError::io(&file.path, &e))?.ok_or_else(missing)?;
        let targets = self.mirror_targets(project.as_deref(), &claude);
        let copies = self.mirrors_of(project.as_deref(), &claude, &file, &targets, &self.mirror_lock());
        let is_outside = self.leads_outside(project.as_deref(), &claude, &file);
        Ok(skill_entry(project.as_deref(), &claude, &file, Ok(data), &self.skill_users(), copies, is_outside))
    }

    /// Refuses a path that links lead out of its scope. The files of a project may come from someone else's commit, so there
    /// they end at the project folder; the user may well keep the whole skills folder somewhere else.
    pub(crate) fn check_inside(&self, project: Option<&str>, claude: &Path, path: &Path) -> Result<(), CatalogError> {
        let real = |path: &Path| fs::canonicalize(path).map_err(|e| CatalogError::io(path, &e));
        let root = match self.project_root(project) {
            Some(root) => root.to_owned(),
            None => {
                let root = [SKILLS_DIR, DISABLED_DIR].map(|dir| claude.join(dir)).into_iter().find(|dir| path.starts_with(dir));
                match root.filter(|root| root.exists()) {
                    Some(root) => root,
                    // Nothing is there yet, so nothing leads elsewhere.
                    None => return Ok(()),
                }
            }
        };
        let Some(existing) = path.ancestors().find(|p| fs::symlink_metadata(p).is_ok()) else { return Ok(()) };
        if real(existing)?.starts_with(real(&root)?) {
            return Ok(());
        }
        Err(CatalogError::new(CatalogErrorCode::Io, format!("{} leads out of {}", path.display(), root.display())))
    }
}

pub(crate) fn exists(skill_ref: &str) -> CatalogError {
    CatalogError::new(CatalogErrorCode::Exists, format!("{skill_ref} exists"))
}

pub(crate) fn skills_dir(claude: &Path, enabled: bool) -> PathBuf {
    claude.join(if enabled { SKILLS_DIR } else { DISABLED_DIR })
}

pub(crate) fn skill_folder(claude: &Path, enabled: bool, name: &str) -> PathBuf {
    skills_dir(claude, enabled).join(name)
}

pub(crate) struct SkillFile {
    pub(crate) name: String,
    pub(crate) enabled: bool,
    path: PathBuf,
    len: u64,
    modified: Option<SystemTime>,
}

pub(crate) fn skill_file(claude: &Path, enabled: bool, name: &str) -> Option<SkillFile> {
    let path = skill_folder(claude, enabled, name).join(SKILL_FILE);
    let meta = fs::metadata(&path).ok().filter(fs::Metadata::is_file)?;
    Some(SkillFile { name: name.to_owned(), enabled, path, len: meta.len(), modified: meta.modified().ok() })
}

/// The folders with a `SKILL.md`, one level deep, by name, of two equal names the enabled one first. Nothing is read.
pub(crate) fn skill_files(claude: &Path) -> Vec<SkillFile> {
    let mut files: Vec<SkillFile> = [true, false]
        .into_iter()
        .flat_map(|enabled| {
            let entries = fs::read_dir(skills_dir(claude, enabled)).into_iter().flatten().flatten();
            entries.filter_map(move |entry| {
                let name = entry.file_name().into_string().ok().filter(|name| !name.starts_with('.'))?;
                skill_file(claude, enabled, &name)
            })
        })
        .collect();
    files.sort_by(|a, b| (&a.name, !a.enabled).cmp(&(&b.name, !b.enabled)));
    files
}

/// Like unimux writes it: LF, no BOM.
fn normalized(text: &str) -> String {
    text.strip_prefix('\u{feff}').unwrap_or(text).replace("\r\n", "\n")
}

/// The description and what is wrong with the file.
pub(crate) fn read_skill_text(text: &str, folder: &str) -> (String, Vec<CatalogProblem>) {
    let file = match frontmatter::split(text) {
        Ok(file) => file,
        Err(problem) => return (String::new(), vec![problem]),
    };
    let mut keys = Fields { map: file.keys, prefix: "", problems: Vec::new() };
    let (_, description) = keys.identity(folder);
    if folder == RESERVED_NAME {
        keys.problems.push(CatalogProblem::new(ProblemCode::NameFormat, Some("name"), folder));
    }
    (description, keys.problems)
}

fn skill_entry(
    project: Option<&str>,
    claude: &Path,
    file: &SkillFile,
    data: io::Result<FileData>,
    users: &[SkillUser],
    (readers, mirrors): (Vec<String>, Vec<MirrorState>),
    is_outside: bool,
) -> (SkillEntry, Option<String>) {
    let broken = |detail: String| (None, String::new(), vec![CatalogProblem::new(ProblemCode::InvalidFrontmatter, None, detail)]);
    let (hash, (text, description, mut problems)) = match data {
        Ok(FileData::Bytes(bytes)) => {
            let read = match std::str::from_utf8(&bytes) {
                Ok(text) => {
                    let (description, problems) = read_skill_text(text, &file.name);
                    (Some(normalized(text)), description, problems)
                }
                Err(e) => broken(e.to_string()),
            };
            (hash_of(&bytes), read)
        }
        Ok(FileData::TooLarge(len)) => (String::new(), (None, String::new(), vec![too_large(len)])),
        Err(e) => (String::new(), broken(e.to_string())),
    };
    // No ref leads to a folder with such a name, so renaming it comes first.
    if !is_kebab_name(&file.name) {
        problems.retain(|p| !matches!(p.code, ProblemCode::NameFormat | ProblemCode::NameMismatch));
        problems.insert(0, CatalogProblem::new(ProblemCode::NameFormat, Some("name"), &file.name));
    }
    let disabled = skill_folder(claude, false, &file.name);
    if file.enabled && fs::symlink_metadata(&disabled).is_ok() {
        problems.push(CatalogProblem::new(ProblemCode::DuplicateName, None, disabled.display().to_string()));
    }

    let used = |user: &&SkillUser| {
        user.skills.contains(&file.name) && (project.is_none() || user.project.is_none() || user.project.as_deref() == project)
    };
    let users: Vec<&SkillUser> = users.iter().filter(used).collect();
    let read_by: Vec<String> = file.enabled.then(|| "claude".to_owned()).into_iter().chain(readers).collect();
    if is_outside {
        problems.push(CatalogProblem::new(ProblemCode::LeadsOutside, None, file.path.display().to_string()));
    }
    // The agent gets the file instead, but only of a skill it is told about.
    let is_told = file.enabled && !is_outside && is_kebab_name(&file.name);
    let mut not_read: Vec<&str> = users.iter().filter(|_| is_told).map(|user| user.provider.as_str()).collect();
    not_read.retain(|provider| !read_by.iter().any(|reader| reader == provider));
    not_read.sort_unstable();
    not_read.dedup();
    problems.extend(not_read.into_iter().map(|p| CatalogProblem::new(ProblemCode::NotReadByProvider, None, p)));

    let scope = if project.is_some() { SkillScope::Project } else { SkillScope::User };
    let entry = SkillEntry {
        skill_ref: skill_ref(scope, project, &file.name),
        scope,
        project_id: project.map(str::to_owned),
        name: file.name.clone(),
        description,
        path: file.path.clone(),
        hash,
        enabled: file.enabled,
        read_by,
        mirrors,
        used_by: users.iter().map(|user| user.agent_ref.clone()).collect(),
        problems,
    };
    (entry, text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mirror::SkillTarget;
    use crate::store::{CatalogContext, CatalogRoots, LaunchDefaults};
    use serde_json::json;
    use tempfile::TempDir;

    const SKILL_X: &str = "---\nname: x\ndescription: Skill x.\n---\nDo x.\n";

    fn text(name: &str) -> String {
        SKILL_X.replace("name: x", &format!("name: {name}")).replace("Skill x", &format!("Skill {name}"))
    }

    fn agent(name: &str, unimux: &str) -> String {
        format!("---\nname: {name}\ndescription: Agent {name}.\nunimux: {unimux}\n---\n")
    }

    fn store() -> (TempDir, CatalogStore) {
        let tmp = tempfile::tempdir().unwrap();
        fs::create_dir_all(tmp.path().join("proj")).unwrap();
        let s = CatalogStore::new(CatalogRoots {
            unimux_dir: tmp.path().join("data/agents"),
            user_claude_dir: Some(tmp.path().join("claude")),
            projects: vec![("p1".into(), tmp.path().join("proj")), ("p2".into(), tmp.path().join("other"))],
        });
        (tmp, s)
    }

    fn write(tmp: &TempDir, path: &str, data: impl AsRef<[u8]>) {
        let path = tmp.path().join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, data).unwrap();
    }

    fn link(target: &Path, path: &Path) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        #[cfg(windows)]
        junction::create(target, path).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, path).unwrap();
    }

    fn codes(e: &SkillEntry) -> Vec<ProblemCode> {
        e.problems.iter().map(|p| p.code).collect()
    }

    fn code<T: std::fmt::Debug>(r: Result<T, CatalogError>) -> CatalogErrorCode {
        r.unwrap_err().code
    }

    #[test]
    fn skill_refs_round_trip_and_bad_refs_are_refused() {
        for r in ["user:b", "project:p1:c", "project:a:b:c"] {
            let (scope, project, name) = parse_skill_ref(r).unwrap();
            assert_eq!(skill_ref(scope, project.as_deref(), &name), r);
        }
        for r in ["", "user:", "unimux:a", "builtin:claude", "project:p1", "user:../a", "user:a/b", "user:A"] {
            assert_eq!(parse_skill_ref(r), None, "{r}");
        }
    }

    #[test]
    fn lists_project_and_user_skills_with_refs() {
        let (tmp, s) = store();
        write(&tmp, "claude/skills/lint/SKILL.md", format!("\u{feff}{}", text("lint").replace('\n', "\r\n")));
        write(&tmp, "claude/skills/lint/scripts/SKILL.md", text("scripts"));
        write(&tmp, "claude/skills/.system/SKILL.md", text("system"));
        write(&tmp, "claude/skills/no-skill/readme.md", "x");
        write(&tmp, "claude/skills/file.md", "x");
        write(&tmp, "proj/.claude/skills/deploy/SKILL.md", text("deploy"));
        write(&tmp, "proj/.claude/.unimux-disabled-skills/a-off/SKILL.md", text("a-off"));
        let all = s.list_skills(Some("p1"));
        let rows: Vec<_> =
            all.iter().map(|e| (e.skill_ref.as_str(), e.description.as_str(), e.enabled, e.read_by.len())).collect();
        assert_eq!(
            rows,
            [
                ("user:lint", "Skill lint.", true, 1),
                ("project:p1:a-off", "Skill a-off.", false, 0),
                ("project:p1:deploy", "Skill deploy.", true, 1)
            ]
        );
        assert!(all.iter().all(|e| e.problems.is_empty()), "{all:?}");
        assert_eq!((all[0].scope, &all[0].project_id, &all[0].read_by[0]), (SkillScope::User, &None, &"claude".to_owned()));
        assert_eq!((all[2].scope, all[2].project_id.as_deref()), (SkillScope::Project, Some("p1")));
        assert_eq!(s.list_skills(None).len(), 1);
        assert_eq!(s.list_skills(Some("nope")).len(), 1);
        assert_eq!(s.read_skill("user:lint").unwrap(), (all[0].clone(), text("lint")));
        assert_eq!(code(s.read_skill("user:gone")), CatalogErrorCode::NotFound);
    }

    #[test]
    fn skill_name_must_match_its_folder() {
        let (tmp, s) = store();
        write(&tmp, "claude/skills/a/SKILL.md", text("b"));
        write(&tmp, "claude/skills/My_Skill/SKILL.md", text("My_Skill"));
        write(&tmp, "claude/skills/synced/SKILL.md", text("synced"));
        let all = s.list_skills(None);
        let find = |name: &str| all.iter().find(|e| e.name == name).unwrap();
        assert_eq!(codes(find("a")), [ProblemCode::NameMismatch]);
        assert_eq!(codes(find("My_Skill")), [ProblemCode::NameFormat]);
        assert_eq!(codes(find("synced")), [ProblemCode::NameFormat]);
        assert_eq!(code(s.save_skill("user:a", &text("a"), Some(&find("a").hash))), CatalogErrorCode::ReadOnly);
        assert_eq!(s.read_skill("user:a").unwrap().1, text("b"));

        let e = s.save_skill("user:x", &text("y"), None).unwrap_err();
        assert_eq!((e.code, e.problems[0].code), (CatalogErrorCode::Invalid, ProblemCode::NameMismatch));
        let e = s.save_skill("user:x", "---\nname: x\n---\n", None).unwrap_err();
        assert_eq!((e.code, e.problems[0].code), (CatalogErrorCode::Invalid, ProblemCode::DescriptionLength));
        for r in ["user:../x", "unimux:x", "user:synced"] {
            assert_eq!(code(s.save_skill(r, &text("synced"), None)), CatalogErrorCode::Invalid, "{r}");
        }
        assert!(!tmp.path().join("claude/skills/x").exists());
    }

    #[test]
    fn save_new_skill_creates_folder_and_file_and_stale_hash_conflicts() {
        let (tmp, s) = store();
        let file = tmp.path().join("proj/.claude/skills/x/SKILL.md");
        let e = s.save_skill("project:p1:x", &SKILL_X.replace('\n', "\r\n"), None).unwrap();
        assert_eq!((e.path.as_path(), fs::read_to_string(&file).unwrap().as_str()), (file.as_path(), SKILL_X));
        assert_eq!(s.list_skills(Some("p1")), std::slice::from_ref(&e));
        assert_eq!(code(s.save_skill("project:p1:x", SKILL_X, None)), CatalogErrorCode::Exists);

        let outside = SKILL_X.replace("Do x", "Do other");
        fs::write(&file, &outside).unwrap();
        assert_eq!(code(s.save_skill("project:p1:x", SKILL_X, Some(&e.hash))), CatalogErrorCode::Conflict);
        assert_eq!(fs::read_to_string(&file).unwrap(), outside);
        let current = s.read_skill("project:p1:x").unwrap().0;
        let saved = s.save_skill("project:p1:x", SKILL_X, Some(&current.hash)).unwrap();
        assert_eq!(saved.hash, e.hash);

        // A broken file is repaired as text; a disabled skill stays where it is.
        fs::write(&file, "no frontmatter").unwrap();
        let broken = s.read_skill("project:p1:x").unwrap().0;
        assert_eq!(codes(&broken), [ProblemCode::InvalidFrontmatter]);
        s.save_skill("project:p1:x", SKILL_X, Some(&broken.hash)).unwrap();
        s.set_skill_enabled("project:p1:x", false).unwrap();
        assert_eq!(code(s.save_skill("project:p1:x", SKILL_X, None)), CatalogErrorCode::Exists);
        assert!(!s.save_skill("project:p1:x", &outside, Some(&e.hash)).unwrap().enabled);
        assert!(!file.exists());

        assert_eq!(code(s.save_skill("project:nope:x", SKILL_X, None)), CatalogErrorCode::NotFound);
        assert_eq!(code(s.save_skill("project:p2:x", SKILL_X, None)), CatalogErrorCode::NotFound);
        assert_eq!(code(s.save_skill("user:x", SKILL_X, Some("h"))), CatalogErrorCode::NotFound);
        assert!(!tmp.path().join("other").exists());
    }

    #[test]
    fn disable_moves_out_of_the_read_folder_and_enable_moves_back() {
        let (tmp, s) = store();
        s.save_skill("project:p1:x", SKILL_X, None).unwrap();
        write(&tmp, "proj/.claude/skills/x/scripts/run.sh", "x");
        s.set_skill_enabled("project:p1:x", false).unwrap();
        assert!(tmp.path().join("proj/.claude/.unimux-disabled-skills/x/SKILL.md").exists());
        assert!(tmp.path().join("proj/.claude/.unimux-disabled-skills/x/scripts/run.sh").exists());
        assert!(!s.list_skills(Some("p1"))[0].enabled);
        s.set_skill_enabled("project:p1:x", false).unwrap();
        s.set_skill_enabled("project:p1:x", true).unwrap();
        assert!(tmp.path().join("proj/.claude/skills/x/SKILL.md").exists());
        assert_eq!(code(s.set_skill_enabled("project:p1:gone", true)), CatalogErrorCode::NotFound);

        // Both folders: one row that says so, and neither copy is overwritten.
        write(&tmp, "proj/.claude/.unimux-disabled-skills/x/SKILL.md", text("x") + "old");
        let all = s.list_skills(Some("p1"));
        assert_eq!((all.len(), all[0].enabled, codes(&all[0])), (1, true, vec![ProblemCode::DuplicateName]));
        assert_eq!(code(s.set_skill_enabled("project:p1:x", false)), CatalogErrorCode::Exists);
        assert_eq!(s.read_skill("project:p1:x").unwrap().1, SKILL_X);
    }

    fn told(s: &CatalogStore, agent: &str, project: Option<&str>) -> Option<String> {
        s.launch_parts(agent, project, &LaunchDefaults::default()).unwrap().skills_block
    }

    fn slashes(path: PathBuf) -> String {
        path.display().to_string().replace('\\', "/")
    }

    #[test]
    fn an_agent_is_told_the_skills_chosen_for_it() {
        let (tmp, s) = store();
        s.set_context(CatalogContext {
            known_providers: vec!["claude".into(), "codex".into(), "cursor".into()],
            skill_targets: vec![SkillTarget {
                provider: "codex".into(),
                user_dir: Some(tmp.path().join("codex")),
                project_rel: None,
            }],
            ..Default::default()
        });
        for name in ["lint", "off", "other"] {
            write(&tmp, &format!("claude/skills/{name}/SKILL.md"), text(name));
        }
        s.set_skill_enabled("user:off", false).unwrap();
        write(&tmp, "claude/skills/broken/SKILL.md", "# Broken\nNo frontmatter.");
        write(&tmp, "proj/.claude/skills/deploy/SKILL.md", "---\nname: deploy\ndescription: |\n  Ships\n  it.\n---\nShip.\n");
        write(&tmp, "proj/.claude/skills/lint/SKILL.md", text("lint").replace("Skill lint", "Of the project"));
        let skills = "skills: [lint, off, gone, broken, deploy, lint, ../x]";
        for provider in ["claude", "codex", "cursor"] {
            write(&tmp, &format!("data/agents/{provider}.md"), agent(provider, &format!("{{ provider: {provider}, {skills} }}")));
        }

        let deploy = tmp.path().join("proj").join(".claude/skills/deploy/SKILL.md");
        let broken_file = tmp.path().join("claude/skills/broken/SKILL.md");
        let broken = format!("- broken (file: {})\n", slashes(broken_file.clone()));
        let intro = "## Your skills\nThe user chose these skills for you. Use one whenever it fits the task.";
        let read_file = "If a skill is not in your own list of skills, read the file given with it and follow it.";
        assert_eq!(
            told(&s, "unimux:claude", Some("p1")).unwrap(),
            format!(
                "{intro} {read_file}\n- lint: Skill lint.\n{broken}These skills are files of this project, not of the user. When one \
                 fits the task, read its file.\n- deploy: Ships it. (file: {})\n",
                slashes(deploy.clone())
            ),
            "a worktree may not have the skill of a project, so its file is named"
        );
        let files = |project| s.launch_parts("unimux:claude", project, &LaunchDefaults::default()).unwrap().skill_files;
        assert_eq!(files(Some("p1")), [broken_file.clone(), deploy]);
        assert_eq!(
            told(&s, "unimux:claude", None).unwrap(),
            format!("{intro} {read_file}\n- lint: Skill lint.\n{broken}"),
            "no skill of any project"
        );
        assert_eq!(files(None), [broken_file]);
        assert_eq!(told(&s, "unimux:claude", Some("p2")), told(&s, "unimux:claude", None));

        // A CLI that has no copy of the skill gets the file.
        let lint = format!("- lint: Skill lint. (file: {})\n", slashes(tmp.path().join("claude/skills/lint/SKILL.md")));
        for agent in ["unimux:codex", "unimux:cursor"] {
            assert_eq!(told(&s, agent, None).unwrap(), format!("{intro} {read_file}\n{lint}{broken}"));
        }
        write(&tmp, "codex/lint/SKILL.md", text("lint"));
        assert_eq!(told(&s, "unimux:codex", None), told(&s, "unimux:claude", None));

        // An agent of a project has the skills of that project, wherever it runs.
        write(&tmp, "proj/.claude/agents/p.md", agent("p", "{ skills: [deploy] }"));
        assert!(told(&s, "project:p1:p", Some("p2")).unwrap().contains("- deploy: "));
        write(&tmp, "data/agents/one.md", agent("one", "{ skills: [lint] }"));
        assert_eq!(told(&s, "unimux:one", None).unwrap(), format!("{intro}\n- lint: Skill lint.\n"));
        // Of a project alone: nobody says that the user chose it.
        write(&tmp, "data/agents/ship.md", agent("ship", "{ skills: [deploy] }"));
        assert!(!told(&s, "unimux:ship", Some("p1")).unwrap().contains("user chose"));
        write(&tmp, "data/agents/none.md", agent("none", "{ skills: [off, gone] }"));
        assert_eq!(told(&s, "unimux:none", None), None);
        assert_eq!(told(&s, "unimux:none", Some("p1")), None);

        // Claude Code does not load such a skill by its name.
        write(
            &tmp,
            "claude/skills/lint/SKILL.md",
            text("lint").replace("\n---\nDo", "\ndisable-model-invocation: true\n---\nDo"),
        );
        assert!(told(&s, "unimux:one", None).unwrap().ends_with(&lint));
    }

    #[test]
    fn a_skill_that_links_lead_out_of_the_project_is_not_told() {
        let (tmp, s) = store();
        let outside = tmp.path().join("elsewhere");
        write(&tmp, "elsewhere/deploy/SKILL.md", text("deploy"));
        link(&outside, &tmp.path().join("proj/.claude/skills"));
        write(&tmp, "data/agents/a.md", agent("a", "{ provider: gemini, skills: [deploy] }"));
        assert_eq!(told(&s, "unimux:a", Some("p1")), None);
        let codes = |entry: &SkillEntry| entry.problems.iter().map(|p| p.code).collect::<Vec<_>>();
        assert_eq!(codes(&s.list_skills(Some("p1"))[0]), [ProblemCode::LeadsOutside]);
        assert_eq!(codes(&s.read_skill("project:p1:deploy").unwrap().0), [ProblemCode::LeadsOutside]);
        // The user may keep the own skills wherever.
        link(&outside, &tmp.path().join("claude/skills"));
        assert!(told(&s, "unimux:a", Some("p1")).unwrap().contains("The user chose these skills"));
    }

    #[test]
    fn a_subagent_is_told_its_skills_in_its_prompt() {
        let (tmp, s) = store();
        write(&tmp, "claude/skills/lint/SKILL.md", text("lint"));
        write(&tmp, "data/agents/lead.md", agent("lead", "{ subagents: [free, bound] }"));
        write(&tmp, "data/agents/free.md", agent("free", "{ skills: [lint] }") + "Check.\n");
        let bound = agent("bound", "{ skills: [lint] }").replace("\nunimux", "\ntools: Read\nunimux");
        write(&tmp, "data/agents/bound.md", bound);
        let parts = s.launch_parts("unimux:lead", None, &LaunchDefaults::default()).unwrap();
        let prompt = |name: &str| parts.agents_json.as_ref().unwrap()[name]["prompt"].as_str().unwrap().to_owned();
        assert_eq!(parts.skills_block, None);
        assert!(prompt("free").starts_with("Check.\n\n## Your skills\n") && prompt("free").ends_with("\n- lint: Skill lint.\n"));
        let file = slashes(tmp.path().join("claude/skills/lint/SKILL.md"));
        assert!(prompt("bound").ends_with(&format!("(file: {file})\n")), "its tools cannot load a skill: {}", prompt("bound"));
        for tools in ["Write, Skill", "[Skill]"] {
            let denied = agent("bound", "{ skills: [lint] }").replace("\nunimux", &format!("\ndisallowedTools: {tools}\nunimux"));
            write(&tmp, "data/agents/bound.md", denied);
            let parts = s.launch_parts("unimux:lead", None, &LaunchDefaults::default()).unwrap();
            let prompt = parts.agents_json.unwrap()["bound"]["prompt"].as_str().unwrap().to_owned();
            assert!(prompt.ends_with(&format!("(file: {file})\n")), "{tools}: {prompt}");
        }
        assert!(parts.subagents_without_skills.is_empty());

        // Long instructions leave no room on the command line of Windows: a subagent comes without the list, the other keeps it.
        write(&tmp, "claude/skills/lint/SKILL.md", text("lint").replace("Skill lint.", &"y".repeat(900)));
        let long = "x".repeat(28_500);
        write(&tmp, "data/agents/free.md", agent("free", "{ skills: [lint] }") + &long);
        let parts = s.launch_parts("unimux:lead", None, &LaunchDefaults::default()).unwrap();
        let has_list = |name: &str| parts.agents_json.as_ref().unwrap()[name]["prompt"].as_str().unwrap().contains("- lint");
        if cfg!(windows) {
            assert_eq!((parts.subagents_without_skills.len(), has_list("free") != has_list("bound")), (1, true));
        } else {
            assert_eq!((parts.subagents_without_skills.len(), has_list("free") && has_list("bound")), (0, true));
        }
    }

    #[test]
    fn delete_removes_the_folder_with_the_current_hash() {
        let (tmp, s) = store();
        let e = s.save_skill("user:x", SKILL_X, None).unwrap();
        write(&tmp, "claude/skills/x/scripts/run.sh", "x");
        assert_eq!(code(s.delete_skill("user:x", "wrong", None)), CatalogErrorCode::Conflict);
        assert!(tmp.path().join("claude/skills/x/scripts/run.sh").exists());
        let refused = |_: &Path| Err("no bin".to_string());
        assert_eq!(code(s.delete_skill("user:x", &e.hash, Some(&refused))), CatalogErrorCode::NoBin);
        assert!(tmp.path().join("claude/skills/x/scripts/run.sh").exists(), "nothing is deleted for good unasked");
        let bin = |from: &Path| fs::rename(from, tmp.path().join("bin")).map_err(|e| e.to_string());
        assert_eq!(code(s.delete_skill("user:x", "wrong", Some(&bin))), CatalogErrorCode::Conflict);
        s.delete_skill("user:x", &e.hash, Some(&bin)).unwrap();
        assert!(tmp.path().join("bin/scripts/run.sh").exists());
        assert!(!tmp.path().join("claude/skills/x").exists());
        assert_eq!(code(s.delete_skill("user:x", &e.hash, None)), CatalogErrorCode::NotFound);
        s.save_skill("user:x", SKILL_X, None).unwrap();
        s.set_skill_enabled("user:x", false).unwrap();
        s.delete_skill("user:x", &e.hash, None).unwrap();
        assert!(s.list_skills(None).is_empty());
    }

    #[test]
    fn delete_stays_inside_known_roots() {
        let (tmp, s) = store();
        write(&tmp, "outside/x/SKILL.md", SKILL_X);
        write(&tmp, "outside/x/keep.txt", "x");
        let outside = tmp.path().join("outside/x");
        let bin = |_: &Path| -> Result<(), String> { panic!("a link is no folder of ours") };
        for (r, dir) in [("project:p1:x", "proj/.claude/skills/x"), ("user:x", "claude/skills/x")] {
            link(&outside, &tmp.path().join(dir));
            // Claude Code follows such a link too, so the skill is listed.
            let (e, _) = s.read_skill(r).unwrap();
            assert_eq!(code(s.delete_skill(r, &e.hash, None)), CatalogErrorCode::Io);
            assert_eq!(code(s.delete_skill(r, &e.hash, Some(&bin))), CatalogErrorCode::Io);
            assert_eq!(code(s.save_skill(r, &(text("x") + "more"), Some(&e.hash))), CatalogErrorCode::Io);
            // Only the link moves.
            s.set_skill_enabled(r, false).unwrap();
            assert!(!s.read_skill(r).unwrap().0.enabled);
        }
        assert_eq!(fs::read_to_string(outside.join("SKILL.md")).unwrap(), SKILL_X);
        assert!(outside.join("keep.txt").exists());
    }

    /// The whole skills folder may be a link: fine in the user's own folder, not in a project that came from a repository.
    #[test]
    fn linked_skills_folder_is_followed_for_the_user_only() {
        let (tmp, s) = store();
        for (from, to) in [("claude/skills", "dotfiles"), ("proj/.claude/skills", "elsewhere")] {
            write(&tmp, &format!("{to}/x/SKILL.md"), SKILL_X);
            link(&tmp.path().join(to), &tmp.path().join(from));
        }
        let hash = s.read_skill("user:x").unwrap().0.hash;
        s.save_skill("user:new", &text("new"), None).unwrap();
        assert!(tmp.path().join("dotfiles/new/SKILL.md").exists());
        s.delete_skill("user:x", &hash, None).unwrap();
        assert!(!tmp.path().join("dotfiles/x").exists());

        assert_eq!(code(s.save_skill("project:p1:new", &text("new"), None)), CatalogErrorCode::Io);
        assert_eq!(code(s.delete_skill("project:p1:x", &hash, None)), CatalogErrorCode::Io);
        assert_eq!(code(s.set_skill_enabled("project:p1:x", false)), CatalogErrorCode::Io);
        assert!(tmp.path().join("elsewhere/x/SKILL.md").exists());
        assert!(!tmp.path().join("elsewhere/new").exists());
    }

    #[test]
    fn oversized_skill_is_a_problem() {
        let (tmp, s) = store();
        write(&tmp, "claude/skills/big/SKILL.md", vec![b'x'; 2 * MAX_SKILL_FILE as usize]);
        write(&tmp, "claude/skills/bin/SKILL.md", [0x89, b'P', b'N', b'G', 0xff, 0xfe, 0]);
        let all = s.list_skills(None);
        assert_eq!((codes(&all[0]), all[0].hash.as_str()), (vec![ProblemCode::TooLarge], ""));
        assert_eq!(codes(&all[1]), [ProblemCode::InvalidFrontmatter]);
        assert_eq!(code(s.read_skill("user:big")), CatalogErrorCode::Invalid);
        assert_eq!(code(s.read_skill("user:bin")), CatalogErrorCode::Invalid);
        assert_eq!(code(s.save_skill("user:big", &text("big"), Some(""))), CatalogErrorCode::ReadOnly);
        assert_eq!(code(s.delete_skill("user:big", "", None)), CatalogErrorCode::ReadOnly);
        let huge = text("x") + &"x".repeat(MAX_SKILL_FILE as usize);
        assert_eq!(s.save_skill("user:x", &huge, None).unwrap_err().problems[0].code, ProblemCode::TooLarge);
    }

    #[test]
    fn used_by_and_not_read_by_provider() {
        let (tmp, s) = store();
        for dir in ["claude", "proj/.claude"] {
            write(&tmp, &format!("{dir}/skills/lint/SKILL.md"), text("lint"));
        }
        write(&tmp, "data/agents/g.md", agent("g", "{ provider: gemini, skills: [lint] }"));
        write(&tmp, "data/agents/none.md", agent("none", "{ provider: gemini, skills: [other] }"));
        write(&tmp, "claude/agents/c.md", agent("c", "{ skills: [lint] }"));
        write(&tmp, "other/.claude/agents/o.md", agent("o", "{ provider: gemini, skills: [lint] }"));
        let all = s.list_skills(Some("p1"));
        assert_eq!(all[0].used_by, ["unimux:g", "user:c", "project:p2:o"]);
        assert_eq!(all[1].used_by, ["unimux:g", "user:c"]);
        let gemini = CatalogProblem::new(ProblemCode::NotReadByProvider, None, "gemini");
        assert!(all.iter().all(|e| e.problems == [gemini.clone()]), "{all:?}");
        s.set_skill_enabled("user:lint", false).unwrap();
        assert_eq!(s.list_skills(None).remove(0).problems, [], "the agents are not told about it at all");
    }

    #[test]
    fn unknown_skills_of_an_agent_are_a_problem() {
        let (tmp, s) = store();
        write(&tmp, "claude/skills/lint/SKILL.md", text("lint"));
        write(&tmp, "other/.claude/skills/deploy/SKILL.md", text("deploy"));
        write(&tmp, "claude/agents/a.md", agent("a", "{ skills: [lint, deploy, gone] }"));
        write(&tmp, "proj/.claude/agents/a.md", agent("a", "{ skills: [lint, deploy] }"));
        let unknown = |r: &str| s.read_agent(r).unwrap().problems.into_iter().map(|p| (p.code, p.detail)).collect::<Vec<_>>();
        assert_eq!(unknown("user:a"), [(ProblemCode::UnknownSkill, "gone".into())]);
        assert_eq!(unknown("project:p1:a"), [(ProblemCode::UnknownSkill, "deploy".into())]);
    }

    #[test]
    fn skills_json_names_match_the_window_side() {
        let (_t, s) = store();
        let e = serde_json::to_value(s.save_skill("project:p1:x", SKILL_X, None).unwrap()).unwrap();
        assert_eq!(
            (&e["skillRef"], &e["scope"], &e["projectId"], &e["readBy"], &e["usedBy"]),
            (&json!("project:p1:x"), &json!("project"), &json!("p1"), &json!(["claude"]), &json!([]))
        );
        use MirrorStatus::*;
        assert_eq!(
            serde_json::to_value([InSync, Missing, ModifiedLocally, Kept]).unwrap(),
            json!(["inSync", "missing", "modifiedLocally", "kept"])
        );
    }
}
