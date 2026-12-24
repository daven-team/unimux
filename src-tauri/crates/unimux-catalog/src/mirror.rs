//! Copies of the skills for the CLIs that do not read the Claude folder. The Claude folder is the one source; the copies are
//! real files, tracked by their hashes in a lock file. Only a folder that still holds what unimux wrote is ever written or
//! removed; one that somebody edited, or that was there before, is left alone until the user decides.
use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use unimux_core::atomic_write::{AtomicWriteOptions, atomic_write, is_transient, temp_path_for};
use unimux_core::time::now_ms;

use crate::frontmatter::{self, is_kebab_name};
use crate::problems::{CatalogProblem, ProblemCode};
use crate::skills::{
    MirrorState, MirrorStatus, SKILL_FILE, SkillEntry, SkillFile, SkillScope, exists, parse_skill_ref, read_skill_text,
    skill_file, skill_files, skill_folder, skill_ref, skills_dir,
};
use crate::store::{CatalogError, CatalogErrorCode, CatalogStore, View, hash_of, read_only};

/// Where the CLI of a provider reads skills; `None` where its docs name no folder.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SkillTarget {
    pub provider: String,
    pub user_dir: Option<PathBuf>,
    /// Relative to the project folder.
    pub project_rel: Option<String>,
}

/// Whether Claude Code takes a project skill over a user skill of the same name. It does not: "Enterprise over personal, and
/// personal over project" (https://code.claude.com/docs/en/skills, "Resolve skills that share a name", read 2026-12-22). So
/// the project version of a user skill gets a name of its own.
pub const PROJECT_SKILL_WINS: bool = false;

const LOCK_VERSION: u64 = 1;
const CLAUDE: &str = "claude";
const MAX_NAME: usize = 64;
/// A skill beyond these limits (a dependency folder, a dataset) is not copied.
const MAX_FILES: usize = 2000;
const MAX_BYTES: u64 = 64 * 1024 * 1024;
/// The history of a skill is not copied. One inside a copy is the user's, see [`holds_foreign`].
const GIT: &str = ".git";
/// What running a script or opening the folder leaves behind is no change of the skill.
const LITTER: [&str; 4] = [".DS_Store", "Thumbs.db", "desktop.ini", "__pycache__"];

/// Path relative to the skill folder, with `/`, and the sha256 of the file.
type Files = BTreeMap<String, String>;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Mirror {
    skill_ref: String,
    provider: String,
    dir: PathBuf,
    files: Files,
    #[serde(default)]
    kept: bool,
    synced_at: i64,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct Lock {
    /// Written by a newer unimux: nothing is changed then.
    newer: bool,
    /// Several providers may share a folder; their entries then hold the same files.
    mirrors: Vec<Mirror>,
}

impl Lock {
    /// A missing or broken file is an empty lock: every copy then counts as somebody else's, so none is touched.
    fn read(path: &Path) -> io::Result<Lock> {
        let bytes = match fs::read(path) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Lock::default()),
            Err(e) => return Err(e),
        };
        let value: Value = serde_json::from_slice(&bytes).unwrap_or_default();
        let mirrors = value["mirrors"].as_array().into_iter().flatten();
        Ok(Lock {
            newer: value["version"].as_u64().is_some_and(|version| version > LOCK_VERSION),
            mirrors: mirrors.filter_map(|mirror| Mirror::deserialize(mirror).ok()).collect(),
        })
    }

    fn write(&self, path: &Path) -> Result<(), CatalogError> {
        let failed = |e: io::Error| CatalogError::io(path, &e);
        let text = serde_json::to_vec_pretty(&json!({ "version": LOCK_VERSION, "mirrors": self.mirrors }));
        fs::create_dir_all(path.parent().unwrap_or(path)).map_err(failed)?;
        atomic_write(path, &text.map_err(|e| failed(e.into()))?, &AtomicWriteOptions::default()).map_err(failed)
    }

    fn owner(&self, dir: &Path) -> Option<&Mirror> {
        self.mirrors.iter().find(|mirror| mirror.dir == dir)
    }

    /// Records what is in `dir`, for every provider that reads it.
    fn set(&mut self, skill_ref: &str, provider: &str, dir: &Path, files: &Files, kept: bool) {
        let entry = Mirror {
            skill_ref: skill_ref.into(),
            provider: provider.into(),
            dir: dir.into(),
            files: files.clone(),
            kept,
            synced_at: now_ms(),
        };
        for mirror in self.mirrors.iter_mut().filter(|mirror| mirror.dir == dir) {
            *mirror = Mirror { skill_ref: mirror.skill_ref.clone(), provider: mirror.provider.clone(), ..entry.clone() };
        }
        if !self.has(skill_ref, provider, dir) {
            self.mirrors.push(entry);
        }
    }

    fn has(&self, skill_ref: &str, provider: &str, dir: &Path) -> bool {
        self.mirrors.iter().any(|m| m.skill_ref == skill_ref && m.provider == provider && m.dir == dir)
    }

    /// `source` is `None` for a skill that is disabled or cannot be read.
    fn status(&self, source: Option<&Files>, dir: &Path) -> MirrorStatus {
        if !is_there(dir) {
            return MirrorStatus::Missing;
        }
        if self.owner(dir).is_some_and(|mirror| mirror.kept) {
            return MirrorStatus::Kept;
        }
        let current = read_tree(dir).ok();
        if source.is_some() && source == current.as_ref() {
            return MirrorStatus::InSync;
        }
        if self.is_clean(dir, current.as_ref()) { MirrorStatus::Missing } else { MirrorStatus::ModifiedLocally }
    }

    /// The folder holds exactly what unimux wrote. A link never does: what it leads to belongs to someone else.
    fn is_clean(&self, dir: &Path, current: Option<&Files>) -> bool {
        is_real_dir(dir)
            && self.owner(dir).is_some_and(|mirror| !mirror.kept && Some(&mirror.files) == current)
            && !holds_foreign(dir).unwrap_or(true)
    }
}

/// A target in one scope; `base` is `None` when the CLI reads the Claude folder itself.
pub(crate) struct Target {
    provider: String,
    base: Option<PathBuf>,
}

impl CatalogStore {
    /// Brings the copies of all skills up to date and says how they are. The error is the first one of a skill that could not
    /// be copied or removed; the others are done nevertheless. With the lock file of a newer unimux nothing is written.
    pub fn sync_mirrors(&self, lock_file: &Path) -> Result<Vec<MirrorState>, CatalogError> {
        self.set_mirror_lock(lock_file);
        let _one = self.writes.lock();
        let view = self.view();
        let mut lock = Lock::read(lock_file).map_err(|e| CatalogError::io(lock_file, &e))?;
        if !lock.newer {
            let mut before = lock.clone();
            // Before the copies: one that nobody recorded would count as somebody else's if unimux ended now.
            view.plan_new_copies(&mut lock);
            if lock != before {
                lock.write(lock_file)?;
                before = lock.clone();
            }
            let failed = view.update_mirrors(&mut lock);
            if lock != before {
                lock.write(lock_file)?;
            }
            if let Some(error) = failed {
                return Err(error);
            }
        }
        let mut states = Vec::new();
        for project in view.scopes() {
            let Some(claude) = view.claude_dir(project) else { continue };
            let targets = view.mirror_targets(project, &claude);
            let mut files = skill_files(&claude);
            files.dedup_by(|b, a| a.name == b.name);
            states.extend(files.iter().flat_map(|file| view.mirrors_of(project, &claude, file, &targets, &lock).1));
        }
        Ok(states)
    }

    /// Settles a copy that was modified locally: writes the source over it, or keeps it as it is from now on.
    pub fn resolve_mirror(&self, lock_file: &Path, skill_ref: &str, provider: &str, overwrite: bool) -> Result<(), CatalogError> {
        let missing = || CatalogError::not_found(skill_ref);
        let (_, project, name) = parse_skill_ref(skill_ref).ok_or_else(missing)?;
        let project = project.as_deref();
        self.set_mirror_lock(lock_file);
        let _one = self.writes.lock();
        let view = self.view();
        view.check_project_folder(project)?;
        let claude = view.claude_dir(project).ok_or_else(missing)?;
        let enabled = skill_file(&claude, true, &name).is_some();
        if !enabled && skill_file(&claude, false, &name).is_none() {
            return Err(missing());
        }
        let targets = view.mirror_targets(project, &claude);
        let copies = copies_of(&targets, &claude, &name).1;
        let no_copy = || CatalogError::new(CatalogErrorCode::NotFound, format!("no copy of {skill_ref} for {provider}"));
        let (_, dir) = copies.into_iter().find(|(p, _)| p == provider).ok_or_else(no_copy)?;
        let mut lock = Lock::read(lock_file).map_err(|e| CatalogError::io(lock_file, &e))?;
        if lock.newer {
            return Err(read_only(&lock_file.display().to_string()));
        }

        if !overwrite {
            if !is_there(&dir) {
                return Err(no_copy());
            }
            let files = read_tree(&dir).map_err(|e| CatalogError::io(&dir, &e))?;
            lock.set(skill_ref, provider, &dir, &files, true);
        } else if enabled {
            let source = view.source_files(project, &claude, &name)?;
            let files = view.write_copy(project, &claude, &name, &source, &dir)?;
            lock.set(skill_ref, provider, &dir, &files, false);
        } else {
            // The source is off, so the copy that follows it goes away. One that unimux does not know is not its to remove.
            lock.owner(&dir).ok_or_else(no_copy)?;
            if is_there(&dir) {
                view.remove_copy(project, &claude, &dir)?;
            }
            lock.mirrors.retain(|mirror| mirror.dir != dir);
        }
        lock.write(lock_file)
    }

    /// Copies a user skill into a project, where it can be changed for that project alone. The copy is named
    /// `<name>-<project folder>`, see [`PROJECT_SKILL_WINS`].
    pub fn override_skill_for_project(&self, skill_ref: &str, project_id: &str) -> Result<SkillEntry, CatalogError> {
        let missing = |what: &str| CatalogError::not_found(what);
        let (scope, _, base) = parse_skill_ref(skill_ref).ok_or_else(|| missing(skill_ref))?;
        if scope != SkillScope::User {
            return Err(CatalogError::new(CatalogErrorCode::Invalid, format!("{skill_ref} is not a user skill")));
        }
        let view = self.view();
        let project = Some(project_id);
        let root = view.project_root(project).ok_or_else(|| missing(project_id))?;
        view.check_project_folder(project)?;
        let name = if PROJECT_SKILL_WINS { base.clone() } else { project_skill_name(&base, root) };
        let new_ref = self::skill_ref(SkillScope::Project, project, &name);

        let (entry, text) = self.read_skill(skill_ref)?;
        let mut file = frontmatter::split(&text).map_err(|problem| CatalogError::invalid(vec![problem]))?;
        file.keys.insert("name".into(), name.clone().into());
        let text = frontmatter::join(&file.keys, &file.body);
        let (_, problems) = read_skill_text(&text, &name);
        if !problems.is_empty() {
            return Err(CatalogError::invalid(problems));
        }
        let source = entry.path.parent().ok_or_else(|| missing(skill_ref))?;
        let files = read_tree(source).map_err(|e| CatalogError::io(source, &e))?;

        let claude = view.claude_dir(project).ok_or_else(|| missing(project_id))?;
        let _one = self.writes.lock();
        if [true, false].iter().any(|enabled| is_there(&skill_folder(&claude, *enabled, &name))) {
            return Err(exists(&new_ref));
        }
        let folder = skill_folder(&claude, true, &name);
        view.check_inside(project, &claude, &folder)?;
        put_folder(&folder, |staging| {
            copy_files(source, &files, staging)?;
            fs::write(staging.join(SKILL_FILE), &text)
        })?;
        view.skill(&new_ref).map(|(entry, _)| entry)
    }

    /// Creates a skill in the same scope that builds on this one.
    pub fn extend_skill(&self, skill_ref: &str, new_name: &str) -> Result<SkillEntry, CatalogError> {
        if !is_kebab_name(new_name) {
            return Err(CatalogError::invalid(vec![CatalogProblem::new(ProblemCode::NameFormat, Some("name"), new_name)]));
        }
        let (entry, _) = self.view().skill(skill_ref)?;
        let base = entry.name;
        let keys: Map<String, Value> =
            [("name".to_owned(), new_name.into()), ("description".to_owned(), format!("Extends {base}.").into())]
                .into_iter()
                .collect();
        let body = format!("\nUse the skill `{base}` first, then follow these additions:\n");
        let new_ref = self::skill_ref(entry.scope, entry.project_id.as_deref(), new_name);
        self.save_skill(&new_ref, &frontmatter::join(&keys, &body), None)
    }
}

impl View {
    /// The user (`None`) and the projects whose folders are there. On a drive that is not connected no skill was deleted.
    fn scopes(&self) -> impl Iterator<Item = Option<&str>> {
        let user = self.roots.user_claude_dir.as_ref().filter(|dir| dir.is_dir()).map(|_| None);
        let projects = self.roots.projects.iter().filter(|(_, root)| root.is_dir()).map(|(id, _)| Some(id.as_str()));
        user.into_iter().chain(projects)
    }

    /// The lock as the last sync left it.
    pub(crate) fn mirror_lock(&self) -> Lock {
        let file = self.mirror_lock.as_ref().filter(|_| !self.context.skill_targets.is_empty());
        file.and_then(|file| Lock::read(file).ok()).unwrap_or_default()
    }

    fn target_dir(&self, target: &SkillTarget, project: Option<&str>) -> Option<PathBuf> {
        let dir = match project {
            None => target.user_dir.clone()?,
            Some(_) => target.project_rel.as_ref()?.split('/').fold(self.project_root(project)?.to_owned(), |d, p| d.join(p)),
        };
        // The lock file is JSON.
        dir.to_str().is_some().then_some(dir)
    }

    /// Without the targets whose folder is the Claude folder of another scope: a copy there would be a new skill.
    pub(crate) fn mirror_targets(&self, project: Option<&str>, claude: &Path) -> Vec<Target> {
        let own = skills_dir(claude, true);
        let targets = self.context.skill_targets.iter().filter(|target| target.provider != CLAUDE);
        targets
            .filter_map(|target| {
                let dir = self.target_dir(target, project)?;
                let base = if same_dir(&dir, &own) {
                    None
                } else if self.is_claude_skills(&dir) {
                    return None;
                } else {
                    Some(dir)
                };
                Some(Target { provider: target.provider.clone(), base })
            })
            .collect()
    }

    fn is_claude_skills(&self, dir: &Path) -> bool {
        let mut sources = self.roots.user_claude_dir.iter().cloned().chain(self.project_claude_dirs());
        sources.any(|claude| same_dir(dir, &skills_dir(&claude, true)))
    }

    /// The providers other than Claude whose CLI loads the skill, and its copies. Of a disabled skill only the copies that
    /// were modified are left, and those are still loaded; so is a folder unimux did not write.
    pub(crate) fn mirrors_of(
        &self,
        project: Option<&str>,
        claude: &Path,
        file: &SkillFile,
        targets: &[Target],
        lock: &Lock,
    ) -> (Vec<String>, Vec<MirrorState>) {
        if targets.is_empty() || !is_kebab_name(&file.name) {
            return Default::default();
        }
        let (natives, copies) = copies_of(targets, claude, &file.name);
        let mut readers = if file.enabled { natives } else { Vec::new() };
        let source = (file.enabled && !copies.is_empty()).then(|| self.source_files(project, claude, &file.name).ok()).flatten();
        let mut statuses: BTreeMap<PathBuf, MirrorStatus> = BTreeMap::new();
        let mut mirrors = Vec::new();
        for (provider, dir) in copies {
            let status = *statuses.entry(dir.clone()).or_insert_with(|| lock.status(source.as_ref(), &dir));
            if !file.enabled && status == MirrorStatus::Missing {
                continue;
            }
            if dir.join(SKILL_FILE).is_file() {
                readers.push(provider.clone());
            }
            // The user's own folder, such as one a skill installer linked into the Claude folder: read, but no copy.
            if !file.enabled && lock.owner(&dir).is_none() {
                continue;
            }
            mirrors.push(MirrorState { provider, dir, status });
        }
        (readers, mirrors)
    }

    /// Whether the CLI of the provider loads an enabled skill of the user by itself; `claude` is the user's folder.
    pub(crate) fn is_read_by(&self, claude: &Path, name: &str, provider: &str) -> bool {
        let (natives, copies) = copies_of(&self.mirror_targets(None, claude), claude, name);
        let mut copies = copies.iter().filter(|(reader, _)| reader == provider);
        provider == CLAUDE || natives.iter().any(|p| p == provider) || copies.any(|(_, dir)| dir.join(SKILL_FILE).is_file())
    }

    /// The `SKILL.md` files of the copies, so an edit made outside is noticed.
    pub(crate) fn mirror_signature(&self) -> impl Iterator<Item = (PathBuf, u64, Option<SystemTime>)> {
        let mut dirs: Vec<PathBuf> = Vec::new();
        for project in [None].into_iter().chain(self.roots.projects.iter().map(|(id, _)| Some(id.as_str()))) {
            dirs.extend(self.context.skill_targets.iter().filter_map(|target| self.target_dir(target, project)));
        }
        dirs.sort();
        dirs.dedup();
        dirs.into_iter().flat_map(|dir| fs::read_dir(dir).into_iter().flatten().flatten()).filter_map(|entry| {
            let path = entry.path().join(SKILL_FILE);
            let meta = fs::metadata(&path).ok()?;
            Some((path, meta.len(), meta.modified().ok()))
        })
    }

    /// Records the copies that are not there yet. [`Self::update_mirrors`] writes them and takes back the entry of one it
    /// could not write.
    fn plan_new_copies(&self, lock: &mut Lock) {
        let mut wanted: BTreeMap<PathBuf, String> = BTreeMap::new();
        for project in self.scopes() {
            let Some(claude) = self.claude_dir(project) else { continue };
            let targets = self.mirror_targets(project, &claude);
            for file in skill_files(&claude).iter().filter(|file| file.enabled && is_kebab_name(&file.name)) {
                let scope = if project.is_some() { SkillScope::Project } else { SkillScope::User };
                let skill_ref = skill_ref(scope, project, &file.name);
                let mut copies = copies_of(&targets, &claude, &file.name).1;
                copies.retain(|(_, dir)| {
                    wanted.entry(dir.clone()).or_insert_with(|| skill_ref.clone()) == &skill_ref
                        && !is_there(dir)
                        && lock.owner(dir).is_none()
                });
                if copies.is_empty() {
                    continue;
                }
                // A source that cannot be read is told by the copying.
                let Ok(source) = self.source_files(project, &claude, &file.name) else { continue };
                for (provider, dir) in copies {
                    lock.set(&skill_ref, &provider, &dir, &source, false);
                }
            }
        }
    }

    /// Writes what is missing or out of date and removes the copies of skills that are gone. The first error, if any.
    fn update_mirrors(&self, lock: &mut Lock) -> Option<CatalogError> {
        let mut failed = None;
        let scopes: Vec<Option<&str>> = self.scopes().collect();
        // Two scopes can share a folder (a project in the home folder): the first one has it.
        let mut wanted: BTreeMap<PathBuf, String> = BTreeMap::new();
        for project in &scopes {
            let Some(claude) = self.claude_dir(*project) else { continue };
            let targets = self.mirror_targets(*project, &claude);
            for file in skill_files(&claude).iter().filter(|file| file.enabled && is_kebab_name(&file.name)) {
                let copies = copies_of(&targets, &claude, &file.name).1;
                if copies.is_empty() {
                    continue;
                }
                let scope = if project.is_some() { SkillScope::Project } else { SkillScope::User };
                let skill_ref = skill_ref(scope, *project, &file.name);
                let source = self.source_files(*project, &claude, &file.name);
                for (provider, dir) in copies {
                    if wanted.entry(dir.clone()).or_insert_with(|| skill_ref.clone()) != &skill_ref {
                        continue;
                    }
                    let Ok(source) = &source else { continue };
                    let written = match lock.status(Some(source), &dir) {
                        MirrorStatus::Missing => match self.write_copy(*project, &claude, &file.name, source, &dir) {
                            Ok(files) => Some(files),
                            Err(error) => {
                                failed.get_or_insert(error);
                                if !is_there(&dir) {
                                    lock.mirrors.retain(|mirror| mirror.dir != dir);
                                }
                                continue;
                            }
                        },
                        // Changed the same way on both sides, as a checkout does.
                        MirrorStatus::InSync => lock.owner(&dir).map(|_| source.clone()),
                        MirrorStatus::ModifiedLocally | MirrorStatus::Kept => None,
                    };
                    let owner = lock.owner(&dir);
                    let kept = written.is_none() && owner.is_some_and(|mirror| mirror.kept);
                    let Some(files) = written.or_else(|| owner.map(|mirror| mirror.files.clone())) else { continue };
                    if !lock.has(&skill_ref, &provider, &dir) || owner.is_some_and(|mirror| mirror.files != files) {
                        lock.set(&skill_ref, &provider, &dir, &files, kept);
                    }
                }
                if let Err(error) = source {
                    failed.get_or_insert(error);
                }
            }
        }

        for mirror in lock.mirrors.clone() {
            let Some((_, project, name)) = parse_skill_ref(&mirror.skill_ref) else { continue };
            let project = project.as_deref();
            if wanted.contains_key(&mirror.dir) || !scopes.contains(&project) {
                continue;
            }
            let Some(claude) = self.claude_dir(project) else { continue };
            // Skills that cannot be listed now are not gone.
            if fs::read_dir(skills_dir(&claude, true)).is_err_and(|e| e.kind() != io::ErrorKind::NotFound) {
                continue;
            }
            if is_there(&mirror.dir) {
                let known = self.context.skill_targets.iter().any(|target| target.provider == mirror.provider);
                // A provider that is off right now: its CLI may still run elsewhere.
                let waits = !known && skill_file(&claude, true, &name).is_some();
                if waits || !lock.is_clean(&mirror.dir, read_tree(&mirror.dir).ok().as_ref()) {
                    continue;
                }
                // The folder that was a copy may be the source by now.
                let is_source = mirror.dir.parent().is_some_and(|dir| self.is_claude_skills(dir));
                if !is_source && let Err(error) = self.remove_copy(project, &claude, &mirror.dir) {
                    failed.get_or_insert(error);
                    continue;
                }
            }
            lock.mirrors.retain(|other| *other != mirror);
        }
        failed
    }

    fn source_files(&self, project: Option<&str>, claude: &Path, name: &str) -> Result<Files, CatalogError> {
        let folder = skill_folder(claude, true, name);
        if project.is_some() {
            self.check_inside(project, claude, &folder)?;
        }
        let files = read_tree(&folder).map_err(|e| CatalogError::io(&folder, &e))?;
        if files.keys().any(|file| file.eq_ignore_ascii_case(SKILL_FILE)) {
            return Ok(files);
        }
        Err(CatalogError::new(CatalogErrorCode::Io, format!("{SKILL_FILE} leads out of {}", folder.display())))
    }

    /// Replaces `dir` by a copy of the skill and says what is in it.
    fn write_copy(
        &self,
        project: Option<&str>,
        claude: &Path,
        name: &str,
        source: &Files,
        dir: &Path,
    ) -> Result<Files, CatalogError> {
        self.check_copy(project, claude, dir)?;
        let from = skill_folder(claude, true, name);
        put_folder(dir, |staging| {
            copy_files(&from, source, staging)?;
            read_tree(staging)
        })
    }

    fn remove_copy(&self, project: Option<&str>, claude: &Path, dir: &Path) -> Result<(), CatalogError> {
        self.check_copy(project, claude, dir)?;
        // Moved first: a file in use then stops the whole removal instead of leaving half a skill.
        let old = hidden_sibling(dir);
        rename(dir, &old).map_err(|e| CatalogError::io(dir, &e))?;
        fs::remove_dir_all(&old).map_err(|e| CatalogError::io(&old, &e))
    }

    /// Nothing is written through a link in the place of a copy, nor outside the project.
    fn check_copy(&self, project: Option<&str>, claude: &Path, dir: &Path) -> Result<(), CatalogError> {
        if is_there(dir) && !is_real_dir(dir) {
            return Err(CatalogError::new(CatalogErrorCode::Io, format!("{} is a link or a file", dir.display())));
        }
        if project.is_some() { self.check_inside(project, claude, dir) } else { Ok(()) }
    }
}

/// The providers that read the skill where it is, and the folders of its copies.
fn copies_of(targets: &[Target], claude: &Path, name: &str) -> (Vec<String>, Vec<(String, PathBuf)>) {
    let source = skill_folder(claude, true, name);
    let (mut natives, mut copies) = (Vec::new(), Vec::new());
    for target in targets {
        match target.base.as_ref().map(|base| base.join(name)) {
            // Skill installers put the folder there and a link to it into the Claude folder.
            Some(dir) if !same_dir(&dir, &source) => copies.push((target.provider.clone(), dir)),
            _ => natives.push(target.provider.clone()),
        }
    }
    (natives, copies)
}

fn same_dir(a: &Path, b: &Path) -> bool {
    a == b || fs::canonicalize(a).is_ok_and(|a| fs::canonicalize(b).is_ok_and(|b| a == b))
}

fn is_there(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}

fn is_real_dir(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir())
}

/// The files of a skill. A link counts when it leads to a file of the same skill; any other is left out, so a copy never
/// carries files from elsewhere.
fn read_tree(root: &Path) -> io::Result<Files> {
    let real = fs::canonicalize(root)?;
    let mut files = Files::new();
    let mut bytes = 0;
    let mut dirs = vec![(root.to_owned(), String::new())];
    while let Some((dir, prefix)) = dirs.pop() {
        for entry in fs::read_dir(&dir)? {
            let entry = entry?;
            let name = entry.file_name().into_string().map_err(|_| io::Error::other("a file name is not valid Unicode"))?;
            if name == GIT || LITTER.contains(&name.as_str()) {
                continue;
            }
            let (path, relative) = (entry.path(), format!("{prefix}{name}"));
            let kind = entry.file_type()?;
            if kind.is_dir() {
                dirs.push((path, format!("{relative}/")));
                continue;
            }
            if kind.is_symlink() && !fs::canonicalize(&path).is_ok_and(|target| target.starts_with(&real) && target.is_file()) {
                continue;
            }
            let meta = fs::metadata(&path)?;
            if !meta.is_file() {
                continue;
            }
            bytes += meta.len();
            if bytes > MAX_BYTES || files.len() == MAX_FILES {
                return Err(io::Error::other("the skill is too large to copy"));
            }
            files.insert(relative, hash_of(&fs::read(&path)?));
        }
    }
    Ok(files)
}

/// Whether a copy holds something [`read_tree`] leaves out and unimux never writes: a repository, or a link.
fn holds_foreign(root: &Path) -> io::Result<bool> {
    let mut dirs = vec![root.to_owned()];
    while let Some(dir) = dirs.pop() {
        for entry in fs::read_dir(&dir)? {
            let entry = entry?;
            let (name, kind) = (entry.file_name(), entry.file_type()?);
            if name == GIT || !(kind.is_dir() || kind.is_file()) {
                return Ok(true);
            }
            if kind.is_dir() && !LITTER.iter().any(|litter| name == *litter) {
                dirs.push(entry.path());
            }
        }
    }
    Ok(false)
}

fn copy_files(from: &Path, files: &Files, to: &Path) -> io::Result<()> {
    for file in files.keys() {
        let target = to.join(file);
        fs::create_dir_all(target.parent().unwrap_or(to))?;
        fs::copy(from.join(file), target)?;
    }
    Ok(())
}

/// Fills a folder next to `dir` and puts it in the place of `dir` in one step, so no CLI ever sees half a skill.
fn put_folder<T>(dir: &Path, fill: impl FnOnce(&Path) -> io::Result<T>) -> Result<T, CatalogError> {
    let staging = hidden_sibling(dir);
    let put = || -> io::Result<T> {
        fs::create_dir_all(&staging)?;
        let result = fill(&staging)?;
        if !is_there(dir) {
            rename(&staging, dir)?;
            return Ok(result);
        }
        let old = hidden_sibling(dir);
        rename(dir, &old)?;
        if let Err(error) = rename(&staging, dir) {
            let _ = rename(&old, dir);
            return Err(error);
        }
        // The new copy is in place; what is left of the old one is hidden.
        let _ = fs::remove_dir_all(&old);
        Ok(result)
    };
    put().map_err(|e| {
        let _ = fs::remove_dir_all(&staging);
        CatalogError::io(dir, &e)
    })
}

/// A new name that no CLI takes for a skill.
fn hidden_sibling(dir: &Path) -> PathBuf {
    let name = dir.file_name().unwrap_or_default().to_string_lossy();
    temp_path_for(&dir.with_file_name(format!(".{name}")))
}

/// A virus scanner holds new files for a moment.
fn rename(from: &Path, to: &Path) -> io::Result<()> {
    let mut wait = Duration::from_millis(20);
    for _ in 0..5 {
        match fs::rename(from, to) {
            Err(error) if is_transient(&error) => thread::sleep(wait),
            result => return result,
        }
        wait *= 2;
    }
    fs::rename(from, to)
}

/// `<skill>-<project folder>` in the form of a skill name. A long skill name is cut, never the whole folder: with the name of
/// the user skill the copy would have no effect.
fn project_skill_name(skill: &str, root: &Path) -> String {
    let folder = root.file_name().unwrap_or_default().to_string_lossy().to_lowercase();
    let parts: Vec<&str> = folder.split(|c: char| !c.is_ascii_alphanumeric()).filter(|part| !part.is_empty()).collect();
    let slug = if parts.is_empty() { "project".to_owned() } else { parts.join("-") };
    let cut = |text: &str, max: usize| text.chars().take(max).collect::<String>().trim_end_matches('-').to_owned();
    let slug = cut(&slug, MAX_NAME / 2);
    let skill_part = cut(skill, MAX_NAME - 1 - slug.len());
    let name = format!("{skill_part}-{slug}");
    // A long name that ends with the folder itself comes back unchanged from the cut.
    if name == skill { format!("{}-{slug}", cut(skill, skill_part.len() - 1)) } else { name }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{CatalogContext, CatalogRoots};
    use MirrorStatus::*;
    use tempfile::TempDir;

    struct Setup {
        tmp: TempDir,
        s: CatalogStore,
        lock: PathBuf,
    }

    fn target(tmp: &TempDir, provider: &str, user: Option<&str>, project: Option<&str>) -> SkillTarget {
        SkillTarget {
            provider: provider.into(),
            user_dir: user.map(|dir| tmp.path().join(dir)),
            project_rel: project.map(str::to_owned),
        }
    }

    impl Setup {
        /// Codex reads the project folder, Gemini the one of the user.
        fn new() -> Setup {
            let tmp = tempfile::tempdir().unwrap();
            for dir in ["claude", "my proj"] {
                fs::create_dir_all(tmp.path().join(dir)).unwrap();
            }
            let s = CatalogStore::new(CatalogRoots {
                unimux_dir: tmp.path().join("data/agents"),
                user_claude_dir: Some(tmp.path().join("claude")),
                projects: vec![("p1".into(), tmp.path().join("my proj"))],
            });
            let lock = tmp.path().join("data/skills/lock.json");
            let setup = Setup { s, lock, tmp };
            setup.targets(&[("codex", None, Some(".agents/skills")), ("gemini", Some("home/.gemini/skills"), None)]);
            setup
        }

        fn targets(&self, targets: &[(&str, Option<&str>, Option<&str>)]) {
            let skill_targets = targets.iter().map(|(p, user, project)| target(&self.tmp, p, *user, *project)).collect();
            self.s.set_context(CatalogContext { skill_targets, ..Default::default() });
        }

        fn path(&self, path: &str) -> PathBuf {
            self.tmp.path().join(path)
        }

        fn write(&self, path: &str, text: &str) {
            let path = self.path(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }

        fn read(&self, path: &str) -> String {
            fs::read_to_string(self.path(path)).unwrap()
        }

        fn sync(&self) -> Vec<MirrorStatus> {
            self.s.sync_mirrors(&self.lock).unwrap().into_iter().map(|mirror| mirror.status).collect()
        }

        fn lock_json(&self) -> Value {
            serde_json::from_slice(&fs::read(&self.lock).unwrap()).unwrap()
        }
    }

    fn text(name: &str, body: &str) -> String {
        format!("---\nname: {name}\ndescription: Skill {name}.\n---\n{body}\n")
    }

    fn link(target: &Path, path: &Path) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        #[cfg(windows)]
        junction::create(target, path).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, path).unwrap();
    }

    const SOURCE: &str = "my proj/.claude/skills/x/SKILL.md";
    const COPY: &str = "my proj/.agents/skills/x/SKILL.md";
    const X: &str = "project:p1:x";

    #[test]
    fn copies_to_every_target_and_records_hashes() {
        let t = Setup::new();
        t.write(SOURCE, &text("x", "one"));
        t.write("my proj/.claude/skills/x/scripts/run.sh", "echo");
        t.write("my proj/.claude/skills/x/scripts/__pycache__/a.pyc", "x");
        t.write("claude/skills/lint/SKILL.md", &text("lint", "l"));
        t.write("claude/skills/No Name/SKILL.md", &text("x", "l"));
        assert_eq!(t.sync(), [InSync, InSync]);
        assert_eq!(t.read(COPY), text("x", "one"));
        assert_eq!(t.read("my proj/.agents/skills/x/scripts/run.sh"), "echo");
        assert!(!t.path("my proj/.agents/skills/x/scripts/__pycache__").exists());
        let copy = t.path("home/.gemini/skills/lint/SKILL.md");
        assert!(fs::symlink_metadata(&copy).unwrap().is_file());
        assert_eq!(fs::read_dir(t.path("my proj/.agents/skills")).unwrap().count(), 1, "nothing temporary is left");

        let lock = t.lock_json();
        assert_eq!(lock["version"], 1);
        let mirrors = lock["mirrors"].as_array().unwrap();
        let rows: Vec<_> = mirrors.iter().map(|m| (m["skillRef"].as_str().unwrap(), m["provider"].as_str().unwrap())).collect();
        assert_eq!(rows, [("user:lint", "gemini"), (X, "codex")]);
        assert_eq!(mirrors[1]["dir"], json!(t.path("my proj").join(".agents").join("skills").join("x")));
        let files = json!({ "SKILL.md": hash_of(text("x", "one").as_bytes()), "scripts/run.sh": hash_of(b"echo") });
        assert_eq!((&mirrors[1]["files"], &mirrors[1]["kept"]), (&files, &json!(false)));
        assert!(mirrors[1]["syncedAt"].as_i64().unwrap() > 0);

        let before = fs::read(&t.lock).unwrap();
        t.sync();
        assert_eq!(fs::read(&t.lock).unwrap(), before, "a sync without changes writes nothing");
        let all = t.s.list_skills(Some("p1"));
        assert_eq!(all.iter().map(|e| e.mirrors.len()).collect::<Vec<_>>(), [0, 1, 1]);
        assert_eq!(
            (&all[1].read_by[..], &all[2].read_by[..]),
            (&["claude", "gemini"].map(String::from)[..], &["claude", "codex"].map(String::from)[..])
        );
        assert_eq!(all[2], t.s.read_skill(X).unwrap().0);
    }

    #[test]
    fn source_change_updates_an_unmodified_mirror() {
        let t = Setup::new();
        t.write(SOURCE, &text("x", "one"));
        t.write("my proj/.claude/skills/x/old.txt", "old");
        t.sync();
        t.write(SOURCE, &text("x", "two"));
        fs::remove_file(t.path("my proj/.claude/skills/x/old.txt")).unwrap();
        assert_eq!(t.s.read_skill(X).unwrap().0.mirrors[0].status, Missing);
        assert_eq!(t.sync(), [InSync]);
        assert_eq!(t.read(COPY), text("x", "two"));
        assert!(!t.path("my proj/.agents/skills/x/old.txt").exists());

        // The same change on both sides needs no copy, and the lock follows it.
        for path in [SOURCE, COPY] {
            t.write(path, &text("x", "three"));
        }
        assert_eq!(t.sync(), [InSync]);
        t.write(SOURCE, &text("x", "four"));
        assert_eq!(t.sync(), [InSync]);
        assert_eq!(t.read(COPY), text("x", "four"));

        fs::remove_dir_all(t.path("my proj/.agents")).unwrap();
        assert_eq!(t.sync(), [InSync]);
        assert_eq!(t.read(COPY), text("x", "four"));
    }

    #[test]
    fn locally_modified_mirror_is_never_overwritten() {
        let t = Setup::new();
        t.write(SOURCE, &text("x", "one"));
        t.sync();
        t.write(COPY, &text("x", "local"));
        t.write(SOURCE, &text("x", "two"));
        assert_eq!(t.sync(), [ModifiedLocally]);
        assert_eq!(t.read(COPY), text("x", "local"));
        let entry = t.s.list_skills(Some("p1")).remove(0);
        assert_eq!((entry.mirrors[0].status, entry.read_by.len()), (ModifiedLocally, 2));

        // A new file is a change too, and so is a folder unimux never wrote.
        t.write("my proj/.claude/skills/y/SKILL.md", &text("y", "one"));
        t.write("my proj/.agents/skills/y/SKILL.md", &text("y", "mine"));
        t.write("my proj/.claude/skills/z/SKILL.md", &text("z", "one"));
        t.sync();
        t.write("my proj/.agents/skills/z/notes.md", "n");
        t.write("my proj/.claude/skills/z/SKILL.md", &text("z", "two"));
        assert_eq!(t.sync(), [ModifiedLocally; 3]);
        assert_eq!(t.read("my proj/.agents/skills/y/SKILL.md"), text("y", "mine"));
        assert_eq!(t.read("my proj/.agents/skills/z/SKILL.md"), text("z", "one"));
    }

    #[test]
    fn a_repository_or_a_link_in_a_copy_is_a_change() {
        let t = Setup::new();
        let names = ["git", "link", "litter"];
        let source = |name: &str| format!("my proj/.claude/skills/{name}/SKILL.md");
        let copy = |name: &str, file: &str| format!("my proj/.agents/skills/{name}/{file}");
        for name in names {
            t.write(&source(name), &text(name, "one"));
        }
        t.sync();
        t.write("docs/a.md", "a");
        t.write(&copy("git", ".git/HEAD"), "ref");
        link(&t.path("docs"), &t.path(&copy("link", "reference")));
        t.write(&copy("litter", "__pycache__/a.pyc"), "x");
        t.write(&copy("litter", ".DS_Store"), "x");
        for name in names {
            t.write(&source(name), &text(name, "two"));
        }
        let untouched = || {
            assert_eq!(t.read(&copy("git", ".git/HEAD")), "ref");
            assert_eq!(t.read(&copy("link", "reference/a.md")), "a");
            assert_eq!(["git", "link"].map(|name| t.read(&copy(name, "SKILL.md"))), ["git", "link"].map(|n| text(n, "one")));
        };
        assert_eq!(t.sync(), [ModifiedLocally, ModifiedLocally, InSync]);
        assert_eq!(t.read(&copy("litter", "SKILL.md")), text("litter", "two"));
        untouched();

        for name in names {
            t.s.set_skill_enabled(&format!("project:p1:{name}"), false).unwrap();
        }
        assert_eq!(t.sync(), [ModifiedLocally, ModifiedLocally]);
        untouched();
        fs::remove_dir_all(t.path("my proj/.claude")).unwrap();
        assert!(t.sync().is_empty());
        untouched();
    }

    #[test]
    fn resolve_overwrite_and_keep() {
        let t = Setup::new();
        t.write(SOURCE, &text("x", "one"));
        t.sync();
        t.write(COPY, &text("x", "local"));
        t.s.resolve_mirror(&t.lock, X, "codex", false).unwrap();
        assert_eq!(t.lock_json()["mirrors"][0]["kept"], true);
        t.write(SOURCE, &text("x", "two"));
        assert_eq!((t.sync(), t.sync()), (vec![Kept], vec![Kept]));
        assert_eq!(t.read(COPY), text("x", "local"));

        t.s.resolve_mirror(&t.lock, X, "codex", true).unwrap();
        assert_eq!(t.read(COPY), text("x", "two"));
        assert_eq!(t.lock_json()["mirrors"][0]["kept"], false);
        assert_eq!(t.sync(), [InSync]);
        for (r, provider) in [(X, "gemini"), (X, "claude"), ("project:p1:gone", "codex"), ("unimux:x", "codex")] {
            assert_eq!(t.s.resolve_mirror(&t.lock, r, provider, true).unwrap_err().code, CatalogErrorCode::NotFound, "{r}");
        }
    }

    #[test]
    fn disabled_or_deleted_source_removes_clean_mirrors_only() {
        let t = Setup::new();
        for name in ["clean", "edited", "kept", "mine"] {
            t.write(&format!("my proj/.claude/skills/{name}/SKILL.md"), &text(name, "one"));
        }
        // The user made this one, even though it is the same.
        t.write("my proj/.agents/skills/mine/SKILL.md", &text("mine", "one"));
        t.sync();
        for name in ["edited", "kept"] {
            t.write(&format!("my proj/.agents/skills/{name}/SKILL.md"), &text(name, "local"));
        }
        t.s.resolve_mirror(&t.lock, "project:p1:kept", "codex", false).unwrap();
        for name in ["clean", "edited", "kept", "mine"] {
            t.s.set_skill_enabled(&format!("project:p1:{name}"), false).unwrap();
        }
        assert_eq!(t.sync(), [ModifiedLocally, Kept]);
        let there = |name: &str| t.path(&format!("my proj/.agents/skills/{name}/SKILL.md")).exists();
        assert_eq!(["clean", "edited", "kept", "mine"].map(there), [false, true, true, true]);
        let edited = t.s.read_skill("project:p1:edited").unwrap().0;
        assert_eq!((edited.enabled, &edited.read_by[..]), (false, &["codex".to_owned()][..]), "Codex still loads it");

        // The decision survives, and an unmodified one comes back.
        t.s.set_skill_enabled("project:p1:kept", true).unwrap();
        t.s.set_skill_enabled("project:p1:clean", true).unwrap();
        assert_eq!(t.sync(), [InSync, ModifiedLocally, Kept]);
        // Overwriting with a disabled source removes the copy.
        t.s.resolve_mirror(&t.lock, "project:p1:edited", "codex", true).unwrap();
        assert!(!there("edited"));

        for name in ["clean", "kept"] {
            fs::remove_dir_all(t.path(&format!("my proj/.claude/skills/{name}"))).unwrap();
        }
        assert!(t.sync().is_empty());
        assert_eq!(["clean", "kept"].map(there), [false, true]);
        let left = t.lock_json()["mirrors"].as_array().unwrap().len();
        assert_eq!(left, 1, "only the kept one is still known");
    }

    #[test]
    fn a_folder_that_is_not_there_deletes_nothing() {
        let t = Setup::new();
        t.write("claude/skills/x/SKILL.md", &text("x", "one"));
        t.sync();
        fs::rename(t.path("claude"), t.path("unplugged")).unwrap();
        assert!(t.sync().is_empty());
        assert!(t.path("home/.gemini/skills/x/SKILL.md").exists());
        fs::rename(t.path("unplugged"), t.path("claude")).unwrap();
        assert_eq!(t.sync(), [InSync]);
    }

    #[test]
    fn providers_share_a_folder_and_may_read_the_source_itself() {
        let t = Setup::new();
        t.write("claude/skills/x/SKILL.md", &text("x", "one"));
        let shared = Some("home/.agents/skills");
        t.targets(&[("codex", shared, None), ("gemini", shared, None), ("opencode", Some("claude/skills"), None)]);
        assert_eq!(t.sync(), [InSync, InSync]);
        let entry = t.s.read_skill("user:x").unwrap().0;
        assert_eq!(entry.read_by, ["claude", "opencode", "codex", "gemini"]);
        assert_eq!(t.lock_json()["mirrors"].as_array().unwrap().len(), 2);
        t.write("home/.agents/skills/x/SKILL.md", &text("x", "local"));
        t.s.resolve_mirror(&t.lock, "user:x", "gemini", false).unwrap();
        assert_eq!(t.sync(), [Kept, Kept]);
        t.s.resolve_mirror(&t.lock, "user:x", "codex", true).unwrap();
        assert_eq!(t.sync(), [InSync, InSync]);

        // Codex moves on and Gemini stays; then Codex is off and Gemini moves on too.
        t.targets(&[("codex", Some("home/.codex/skills"), None), ("gemini", shared, None)]);
        t.sync();
        assert!(t.path("home/.agents/skills/x").exists() && t.path("home/.codex/skills/x").exists());
        t.targets(&[("gemini", Some("home/.gemini/skills"), None)]);
        t.sync();
        assert!(!t.path("home/.agents/skills/x").exists(), "nobody reads it any more");
        assert!(t.path("home/.codex/skills/x").exists());
        t.s.set_skill_enabled("user:x", false).unwrap();
        t.sync();
        assert!(!t.path("home/.codex/skills/x").exists() && !t.path("home/.gemini/skills/x").exists());
        assert_eq!(t.lock_json()["mirrors"], json!([]));
    }

    #[test]
    fn a_copy_that_became_the_source_stays() {
        let t = Setup::new();
        t.write("claude/skills/x/SKILL.md", &text("x", "one"));
        t.targets(&[("opencode", Some("home/.claude/skills"), None)]);
        assert_eq!(t.sync(), [InSync]);
        t.s.set_roots(CatalogRoots { user_claude_dir: Some(t.path("home/.claude")), ..Default::default() });
        assert!(t.sync().is_empty());
        assert_eq!(t.s.read_skill("user:x").unwrap().0.read_by, ["claude", "opencode"]);
        assert_eq!(t.lock_json()["mirrors"], json!([]));
    }

    #[test]
    fn a_new_copy_is_recorded_before_it_is_written() {
        let t = Setup::new();
        t.write(SOURCE, &text("x", "one"));
        t.write("my proj/.claude/skills/mine/SKILL.md", &text("mine", "one"));
        t.write("my proj/.agents/skills/mine/SKILL.md", &text("mine", "one"));
        // unimux ends between the plan and the copying, once before and once after the folder is in place.
        let quit_after_plan = || {
            t.s.set_mirror_lock(&t.lock);
            let mut lock = Lock::read(&t.lock).unwrap();
            t.s.view().plan_new_copies(&mut lock);
            lock.write(&t.lock).unwrap();
        };
        quit_after_plan();
        assert!(!t.path(COPY).exists());
        assert_eq!(t.lock_json()["mirrors"].as_array().unwrap().len(), 1, "the user's own folder stays the user's");
        assert_eq!(t.sync(), [InSync, InSync]);
        assert_eq!(t.read(COPY), text("x", "one"));

        fs::remove_file(&t.lock).unwrap();
        fs::remove_dir_all(t.path("my proj/.agents/skills/x")).unwrap();
        quit_after_plan();
        t.write(COPY, &text("x", "one"));
        t.write(SOURCE, &text("x", "two"));
        t.sync();
        assert_eq!(t.read(COPY), text("x", "two"), "the copy is still unimux's to update");
        t.s.set_skill_enabled(X, false).unwrap();
        t.sync();
        assert!(!t.path(COPY).exists(), "and to remove");
    }

    #[test]
    fn a_copy_that_could_not_be_written_is_not_recorded() {
        let t = Setup::new();
        t.write(SOURCE, &text("x", "one"));
        fs::create_dir_all(t.path("outside")).unwrap();
        link(&t.path("outside"), &t.path("my proj/.agents/skills"));
        assert!(t.s.sync_mirrors(&t.lock).is_err());
        assert_eq!(t.lock_json()["mirrors"], json!([]));
    }

    #[test]
    fn a_disabled_skill_says_who_still_reads_the_folder_of_an_installer() {
        let t = Setup::new();
        t.targets(&[("codex", Some("home/.agents/skills"), None)]);
        t.write("home/.agents/skills/tool/SKILL.md", &text("tool", "one"));
        link(&t.path("home/.agents/skills/tool"), &t.path("claude/skills/tool"));
        t.sync();
        t.s.set_skill_enabled("user:tool", false).unwrap();
        assert!(t.sync().is_empty(), "nothing to decide about");
        let entry = t.s.read_skill("user:tool").unwrap().0;
        assert_eq!((entry.enabled, &entry.read_by[..], entry.mirrors.len()), (false, &["codex".to_owned()][..], 0));
        assert!(t.path("home/.agents/skills/tool/SKILL.md").exists());
    }

    #[test]
    fn links_are_not_written_through_nor_copied() {
        let t = Setup::new();
        t.targets(&[("codex", Some("home/.agents/skills"), Some(".agents/skills"))]);
        // What skill installers do: the folder for all CLIs, and a link to it for Claude Code.
        t.write("home/.agents/skills/tool/SKILL.md", &text("tool", "one"));
        link(&t.path("home/.agents/skills/tool"), &t.path("claude/skills/tool"));
        assert!(t.sync().is_empty());
        assert_eq!(t.s.read_skill("user:tool").unwrap().0.read_by, ["claude", "codex"]);

        // A link inside a skill does not bring files from elsewhere into the copy.
        t.write("secret/key.txt", "k");
        t.write(SOURCE, &text("x", "one"));
        link(&t.path("secret"), &t.path("my proj/.claude/skills/x/data"));
        t.sync();
        assert!(t.path(COPY).exists() && !t.path("my proj/.agents/skills/x/data").exists());

        // A repository may bring the skills folder as a link that leads out of it.
        fs::remove_dir_all(t.path("my proj/.agents")).unwrap();
        fs::create_dir_all(t.path("outside")).unwrap();
        link(&t.path("outside"), &t.path("my proj/.agents/skills"));
        assert_eq!(t.s.sync_mirrors(&t.lock).unwrap_err().code, CatalogErrorCode::Io);
        assert_eq!(fs::read_dir(t.path("outside")).unwrap().count(), 0);
        assert_eq!(t.s.read_skill(X).unwrap().0.mirrors[0].status, Missing);

        // A link in the place of a copy stays what it is, also when the user asks to overwrite it.
        t.write("claude/skills/y/SKILL.md", &text("y", "one"));
        t.write("outside/y/SKILL.md", &text("y", "other"));
        link(&t.path("outside/y"), &t.path("home/.agents/skills/y"));
        assert_eq!(t.s.resolve_mirror(&t.lock, "user:y", "codex", true).unwrap_err().code, CatalogErrorCode::Io);
        assert_eq!(t.read("outside/y/SKILL.md"), text("y", "other"));
    }

    #[test]
    fn override_for_project_copies_a_user_skill() {
        let t = Setup::new();
        t.write("claude/skills/lint/SKILL.md", &text("lint", "Lint it."));
        t.write("claude/skills/lint/scripts/run.sh", "echo");
        let entry = t.s.override_skill_for_project("user:lint", "p1").unwrap();
        assert_eq!((entry.skill_ref.as_str(), entry.description.as_str()), ("project:p1:lint-my-proj", "Skill lint."));
        assert!(entry.problems.is_empty() && entry.enabled);
        assert_eq!(
            t.read("my proj/.claude/skills/lint-my-proj/SKILL.md"),
            text("lint-my-proj", "Lint it.").replace("Skill lint-my-proj", "Skill lint")
        );
        assert_eq!(t.read("my proj/.claude/skills/lint-my-proj/scripts/run.sh"), "echo");
        assert_eq!(t.read("claude/skills/lint/SKILL.md"), text("lint", "Lint it."));

        let code = |r: &str, project: &str| t.s.override_skill_for_project(r, project).unwrap_err().code;
        assert_eq!(code("user:lint", "p1"), CatalogErrorCode::Exists);
        assert_eq!(code("user:gone", "p1"), CatalogErrorCode::NotFound);
        assert_eq!(code("user:lint", "nope"), CatalogErrorCode::NotFound);
        assert_eq!(code(&entry.skill_ref, "p1"), CatalogErrorCode::Invalid);

        assert_eq!(project_skill_name("lint", Path::new("/a/Zażółć 2_x")), "lint-za-2-x");
        assert_eq!(project_skill_name("lint", Path::new("/a/ąę")), "lint-project");
        assert_eq!(project_skill_name(&"a".repeat(64), Path::new("/abc-def")), format!("{}-abc-def", "a".repeat(56)));
        let long = project_skill_name(&"a".repeat(64), Path::new(&format!("/{}", "b".repeat(80))));
        assert!(is_kebab_name(&long) && long.len() == MAX_NAME, "{long}");
        // A long skill name that already ends with the folder, also with a `-` right at the cut.
        for len in [55, 56] {
            let skill = format!("{}-abc-def", "a".repeat(len));
            let name = project_skill_name(&skill, Path::new("/abc-def"));
            assert_eq!(name, format!("{}-abc-def", "a".repeat(len - 1)), "{skill}");
            assert!(is_kebab_name(&name) && name != skill);
        }
    }

    #[test]
    fn extend_creates_a_skill_that_names_its_base() {
        let t = Setup::new();
        t.write(SOURCE, &text("x", "one"));
        let entry = t.s.extend_skill(X, "x-more").unwrap();
        assert_eq!((entry.skill_ref.as_str(), entry.description.as_str()), ("project:p1:x-more", "Extends x."));
        let (_, body) = t.s.read_skill(&entry.skill_ref).unwrap();
        assert!(body.ends_with("---\n\nUse the skill `x` first, then follow these additions:\n"), "{body}");
        let code = |r: &str, name: &str| t.s.extend_skill(r, name).unwrap_err().code;
        assert_eq!(code(X, "x-more"), CatalogErrorCode::Exists);
        assert_eq!(code(X, "../y"), CatalogErrorCode::Invalid);
        assert_eq!(code("user:gone", "y"), CatalogErrorCode::NotFound);
    }

    #[test]
    fn newer_lock_version_is_left_alone() {
        let t = Setup::new();
        let newer = r#"{"version":2,"mirrors":[{"new":"shape"}]}"#;
        t.write("data/skills/lock.json", newer);
        t.write(SOURCE, &text("x", "one"));
        assert_eq!(t.sync(), [Missing]);
        assert!(!t.path("my proj/.agents").exists());
        for overwrite in [true, false] {
            let error = t.s.resolve_mirror(&t.lock, X, "codex", overwrite).unwrap_err();
            assert_eq!(error.code, CatalogErrorCode::ReadOnly);
        }
        assert_eq!(t.read("data/skills/lock.json"), newer);
    }

    #[test]
    fn skills_that_cannot_be_listed_keep_their_copies() {
        let t = Setup::new();
        t.write(SOURCE, &text("x", "one"));
        t.sync();
        let (skills, aside) = (t.path("my proj/.claude/skills"), t.path("aside"));
        fs::rename(&skills, &aside).unwrap();
        // A file in its place: listing it fails, as a folder without access does.
        fs::write(&skills, "").unwrap();
        t.sync();
        assert_eq!(t.read(COPY), text("x", "one"));
        fs::remove_file(&skills).unwrap();
        t.sync();
        assert!(!t.path(COPY).exists(), "without the folder the skill is gone");
    }

    #[test]
    fn an_edited_copy_is_a_change() {
        let t = Setup::new();
        t.write(SOURCE, &text("x", "one"));
        t.sync();
        let before: Vec<_> = t.s.view().mirror_signature().collect();
        assert_eq!(before.len(), 1);
        t.write(COPY, &text("x", "longer"));
        assert_ne!(t.s.view().mirror_signature().collect::<Vec<_>>(), before);
    }
}
