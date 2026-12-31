//! Consent to scripts. A script runs only while the sha256 over its exact command, the program behind it, the project folder
//! and the contents of its files is one the user allowed; any difference asks again. Its files are the project files the
//! command names and the code files beside them; what a script loads from other folders is not covered, and the question
//! says so.
//!
//! The consents are in `<data>/dashboard/consents.json` and nowhere in the project, so a script that came with a clone or a
//! pull never runs before it is allowed here.

use std::collections::HashMap;
use std::ffi::OsStr;
use std::fs::File;
use std::io::{self, Read as _};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest as _, Sha256};
use unimux_core::json_file::{ensure_private_dir, write_private_file};

use crate::scripts::{InterpreterError, resolve_interpreter_in};
use crate::store::read;

pub const FILE: &str = "consents.json";

// ---- script files -------------------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScriptPathError {
    /// An argument that names a file outside the project: a later change of it would go unseen.
    Outside(String),
    /// It cannot be told whether the argument names a file, or which one.
    Unreadable(String),
    /// It names code, but not which files run.
    Unresolved(String),
    /// A folder with more code files beside the script than [`MAX_CODE_FILES`].
    TooMany(String),
    /// The same for a folder that an argument names.
    TooManyNamed(String),
}

impl ScriptPathError {
    pub fn message(&self) -> String {
        match self {
            ScriptPathError::Outside(element) => {
                format!(
                    "{element} is outside the project. Keep the script and its files in the project, for example in .unimux/dashboard."
                )
            }
            ScriptPathError::Unreadable(element) => format!("{element} cannot be read."),
            ScriptPathError::Unresolved(element) => {
                format!(
                    "It cannot be told which files {element} runs. Name the script file itself, relative to the project folder."
                )
            }
            ScriptPathError::TooMany(folder) => format!(
                "{folder} has more than {MAX_CODE_FILES} code files, too many to show. Keep the script in a folder of its own, for example .unimux/dashboard/<name>."
            ),
            ScriptPathError::TooManyNamed(folder) => format!(
                "{folder} has more than {MAX_CODE_FILES} code files, too many to show. Name the script file itself, and let the script open a folder of data without an argument for it."
            ),
        }
    }
}

/// The code files of one folder that a consent can cover.
pub const MAX_CODE_FILES: usize = 100;

/// Files that programs run or load as code. Data (JSON too) is covered only when the command names it: a script may keep its
/// own data beside it.
const CODE_EXTENSIONS: [&str; 47] = [
    "js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx", "node", "wasm", "py", "pyw", "pyc", "pyd", "ps1", "psm1", "psd1", "sh",
    "bash", "rb", "pl", "pm", "php", "lua", "bat", "cmd", "so", "dll", "dylib", "zsh", "fish", "ksh", "go", "rs", "cs", "csx",
    "fsx", "kt", "kts", "java", "swift", "dart", "ex", "exs", "r", "jl", "vbs",
];

/// The files of the project that a command runs as far as that can be told, the program included: absolute, links resolved,
/// each one once. They are the files the consent covers: those the arguments name (also as `--option=file`, without their
/// extension, or by the folder they start), then the code files beside a script, unless that is the project folder itself.
/// An argument that names nothing (a flag, a name that does not exist, a folder without code) is left out.
pub fn script_files(argv: &[String], project_root: &Path) -> Result<Vec<PathBuf>, ScriptPathError> {
    let covered = project_files(argv, &canonical_root(project_root)?, project_root)?;
    Ok(covered.files.iter().map(|file| dunce::simplified(file).to_owned()).collect())
}

fn canonical_root(project_root: &Path) -> Result<PathBuf, ScriptPathError> {
    // Not `dunce`: it keeps the long form of some paths only, and then a file would not start with its own root.
    project_root.canonicalize().map_err(|_| ScriptPathError::Unreadable(project_root.display().to_string()))
}

/// What a consent to a command covers.
struct Covered {
    /// [`script_files`] as canonical paths, all of them under the canonical root.
    files: Vec<PathBuf>,
    /// The folders among the arguments, as they are written, that gave no file: whatever runs from them is not covered.
    uncovered: Vec<String>,
}

fn project_files(argv: &[String], canonical_root: &Path, project_root: &Path) -> Result<Covered, ScriptPathError> {
    let (mut files, mut uncovered) = (Vec::new(), Vec::new());
    for (at, element) in argv.iter().enumerate() {
        // A program without a folder comes from the PATH, whatever the project has under its name.
        if at == 0 && !element.contains(std::path::is_separator) {
            if let Place::File(file) = place(element, project_root, canonical_root)? {
                add(&mut files, file);
            }
            continue;
        }
        let value = element.split_once('=').filter(|_| element.starts_with('-')).map(|(_, value)| value);
        for name in [Some(element.as_str()), value].into_iter().flatten().filter(|name| !name.is_empty()) {
            for file in named_files(name, project_root, canonical_root, &mut uncovered)? {
                add(&mut files, file);
            }
        }
    }
    let mut folders: Vec<&Path> = files.iter().filter(|file| may_be_script(file)).filter_map(|file| file.parent()).collect();
    folders.retain(|folder| *folder != canonical_root);
    folders.sort_unstable();
    folders.dedup();
    let beside = folders.into_iter().map(|folder| code_files(folder, canonical_root)).collect::<Result<Vec<_>, _>>()?;
    for file in beside.into_iter().flatten() {
        add(&mut files, file);
    }
    Ok(Covered { files, uncovered })
}

fn add(files: &mut Vec<PathBuf>, file: PathBuf) {
    if !files.contains(&file) {
        files.push(file);
    }
}

fn is_code(file: &Path) -> bool {
    file.extension().is_some_and(|ext| CODE_EXTENSIONS.iter().any(|code| ext.eq_ignore_ascii_case(code)))
}

/// A file without an extension can be a script too: its first line names the program.
fn may_be_script(file: &Path) -> bool {
    file.extension().is_none() || is_code(file)
}

/// What a path is; canonical, and always inside the project.
enum Place {
    File(PathBuf),
    Folder(PathBuf),
    Nothing,
}

/// What `name` is for a script that works in `base`.
fn place(name: &str, base: &Path, canonical_root: &Path) -> Result<Place, ScriptPathError> {
    // Joined to the folder as it is given (the working folder of the script), so the system reads the name the same way.
    let path = locate(name, base).ok_or_else(|| ScriptPathError::Outside(name.to_owned()))?;
    look(&path, name, canonical_root)
}

/// `name` is what an error calls the path.
fn look(path: &Path, name: &str, canonical_root: &Path) -> Result<Place, ScriptPathError> {
    let unreadable = |_| ScriptPathError::Unreadable(name.to_owned());
    let found = match path.canonicalize() {
        Ok(found) => found,
        Err(error) if names_nothing(&error) => return Ok(Place::Nothing),
        Err(error) => return Err(unreadable(error)),
    };
    let meta = found.metadata().map_err(unreadable)?;
    if !meta.is_file() && !meta.is_dir() {
        return Ok(Place::Nothing);
    }
    if !found.starts_with(canonical_root) {
        return Err(ScriptPathError::Outside(name.to_owned()));
    }
    Ok(if meta.is_file() { Place::File(found) } else { Place::Folder(found) })
}

/// The files an argument stands for. A folder without any is added to `uncovered`.
fn named_files(
    name: &str,
    project_root: &Path,
    canonical_root: &Path,
    uncovered: &mut Vec<String>,
) -> Result<Vec<PathBuf>, ScriptPathError> {
    if name.get(..5).is_some_and(|scheme| scheme.eq_ignore_ascii_case("file:")) {
        return Err(ScriptPathError::Unresolved(name.to_owned()));
    }
    let place = place(name, project_root, canonical_root)?;
    if let Place::File(file) = place {
        return Ok(vec![file]);
    }
    let mut files = with_extension(name, project_root, canonical_root)?;
    if let Place::Folder(folder) = place {
        let inside = folder_files(name, &folder, canonical_root)?;
        if inside.is_empty() && !uncovered.iter().any(|other| other == name) {
            uncovered.push(name.to_owned());
        }
        files.extend(inside);
    }
    Ok(files)
}

/// Every file `name` can mean once a program adds the extension itself (`node prs` runs `prs.js`).
fn with_extension(name: &str, base: &Path, canonical_root: &Path) -> Result<Vec<PathBuf>, ScriptPathError> {
    let mut files = Vec::new();
    for extension in CODE_EXTENSIONS.iter().chain(&["json"]) {
        if let Place::File(file) = place(&format!("{name}.{extension}"), base, canonical_root)? {
            files.push(file);
        }
    }
    Ok(files)
}

/// The files that run when a program gets the folder `name`: the ones it starts with, else all its code (a test runner).
fn folder_files(name: &str, folder: &Path, canonical_root: &Path) -> Result<Vec<PathBuf>, ScriptPathError> {
    let mut files = with_extension("index", folder, canonical_root)?;
    files.extend(with_extension("__main__", folder, canonical_root)?);
    if let Place::File(package) = place("package.json", folder, canonical_root)? {
        let unreadable = || ScriptPathError::Unreadable(dunce::simplified(&package).display().to_string());
        let json: Value = serde_json::from_slice(&read(&package).map_err(|_| unreadable())?).map_err(|_| unreadable())?;
        if let Some(main) = json["main"].as_str().filter(|main| !main.is_empty()) {
            match place(main, folder, canonical_root)? {
                Place::File(file) => files.push(file),
                other => {
                    files.extend(with_extension(main, folder, canonical_root)?);
                    if let Place::Folder(folder) = other {
                        files.extend(with_extension("index", &folder, canonical_root)?);
                    }
                }
            }
        }
        if !files.is_empty() {
            files.push(package);
        }
    }
    if !files.is_empty() {
        return Ok(files);
    }
    let code = code_files(folder, canonical_root).map_err(|error| match error {
        ScriptPathError::TooMany(_) => ScriptPathError::TooManyNamed(name.to_owned()),
        other => other,
    })?;
    // The code of the whole project is no script, and a script starts in the project folder anyway.
    if folder == canonical_root && !code.is_empty() {
        return Err(ScriptPathError::Unresolved(name.to_owned()));
    }
    Ok(code)
}

/// The code files right in a folder, in the order of their paths.
fn code_files(folder: &Path, canonical_root: &Path) -> Result<Vec<PathBuf>, ScriptPathError> {
    let shown = |path: &Path| dunce::simplified(path).display().to_string();
    let unreadable = |_| ScriptPathError::Unreadable(shown(folder));
    let mut files = Vec::new();
    for entry in folder.read_dir().map_err(unreadable)? {
        let path = entry.map_err(unreadable)?.path();
        if !is_code(&path) {
            continue;
        }
        if let Place::File(file) = look(&path, &shown(&path), canonical_root)? {
            files.push(file);
        }
        if files.len() > MAX_CODE_FILES {
            return Err(ScriptPathError::TooMany(shown(folder)));
        }
    }
    files.sort_unstable();
    Ok(files)
}

fn names_nothing(error: &io::Error) -> bool {
    use io::ErrorKind::{InvalidFilename, InvalidInput, NotADirectory, NotFound};
    matches!(error.kind(), NotFound | NotADirectory | InvalidFilename | InvalidInput)
}

#[cfg(unix)]
fn locate(element: &str, project_root: &Path) -> Option<PathBuf> {
    Some(project_root.join(element))
}

/// Where the script would find `element`; `None` for a network or device path away from the project. Those are refused without
/// a look: opening one would already send the user's sign-in to a server somebody else named.
#[cfg(windows)]
fn locate(element: &str, project_root: &Path) -> Option<PathBuf> {
    use std::path::{Component, Prefix};
    let path = Path::new(element);
    let prefix = |path: &Path| match path.components().next() {
        Some(Component::Prefix(prefix)) => Some(prefix.as_os_str().to_owned()),
        _ => None,
    };
    let Some(Component::Prefix(own)) = path.components().next() else { return Some(project_root.join(path)) };
    match own.kind() {
        Prefix::Disk(_) if path.has_root() => Some(path.to_owned()),
        // `D:file` is relative to the current folder of that drive: the project on its own drive, the top folder on another.
        Prefix::Disk(_) => {
            let rest: PathBuf = path.components().skip(1).collect();
            let same = prefix(project_root).is_some_and(|root| root.eq_ignore_ascii_case(own.as_os_str()));
            Some(if same { project_root.join(rest) } else { Path::new(own.as_os_str()).join(Component::RootDir).join(rest) })
        }
        _ => (prefix(project_root).as_deref() == Some(own.as_os_str())).then(|| path.to_owned()),
    }
}

/// The program of a command: a file of the project when it is written as a path, else a program on the PATH of
/// the script.
pub fn resolve_program(argv0: &str, project_root: &Path, path_var: Option<&OsStr>) -> Result<PathBuf, String> {
    if !argv0.contains(std::path::is_separator) {
        return resolve_interpreter_in(argv0, path_var).map_err(|error| error.message());
    }
    let found =
        canonical_root(project_root).and_then(|root| place(argv0, project_root, &root)).map_err(|error| error.message())?;
    let Place::File(file) = found else { return Err(format!("{argv0} is not a file of the project.")) };
    let program = dunce::simplified(&file).to_owned();
    let shim = program.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat"));
    if cfg!(windows) && shim { Err(InterpreterError::Shim(program).message()) } else { Ok(program) }
}

// ---- hash ---------------------------------------------------------------------------------------------------------

/// What the hash is taken over. Its JSON is a format: another field order or spelling withdraws every consent given so far.
#[derive(Serialize)]
struct Consented<'a> {
    v: u32,
    root: &'a str,
    interpreter: &'a str,
    argv: &'a [String],
    files: Vec<ConsentedFile>,
}

#[derive(Serialize)]
struct ConsentedFile {
    /// Relative to the root, with `/`.
    path: String,
    sha256: String,
}

/// The hash a consent is given for. A file outside the project is an error of the kind `PermissionDenied`.
pub fn consent_hash(argv: &[String], interpreter: &Path, project_root: &Path) -> io::Result<String> {
    Ok(hash_with(argv, interpreter, project_root, |file, _| hash_file(&mut File::open(file)?, |_| {}))?.0)
}

/// At most so much of one file, and of all files together, is shown in the question.
pub const MAX_SHOWN_FILE: usize = 262_144;
pub const MAX_SHOWN_TOTAL: usize = 1_048_576;

/// A script file as the question shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShownFile {
    /// Relative to the project, with `/`.
    pub path: String,
    /// Its start when `truncated`, nothing when `binary`.
    pub text: String,
    /// The size of the whole file.
    pub bytes: u64,
    pub truncated: bool,
    /// The bytes are no UTF-8 text.
    pub binary: bool,
}

/// What the question shows and the hash of it.
pub struct Preview {
    pub hash: String,
    pub files: Vec<ShownFile>,
    /// The folders the command names, as they are written, without any file that the consent covers.
    pub uncovered_folders: Vec<String>,
}

/// [`consent_hash`] with the files it covers. Both come from one read, so the hash is that of what the user sees.
pub fn consent_preview(argv: &[String], interpreter: &Path, project_root: &Path) -> io::Result<Preview> {
    let mut shown = Vec::new();
    let mut left = MAX_SHOWN_TOTAL;
    let (hash, uncovered_folders) = hash_with(argv, interpreter, project_root, |file, path| {
        let (mut start, mut bytes, room) = (Vec::new(), 0, left.min(MAX_SHOWN_FILE));
        let sha256 = hash_file(&mut File::open(file)?, |chunk| {
            bytes += chunk.len() as u64;
            start.extend_from_slice(&chunk[..chunk.len().min(room - start.len())]);
        })?;
        let truncated = bytes > start.len() as u64;
        let text = match String::from_utf8(start) {
            Ok(text) => Some(text),
            // The cut may go through a character.
            Err(e) if truncated && e.utf8_error().error_len().is_none() => {
                let valid = e.utf8_error().valid_up_to();
                let mut start = e.into_bytes();
                start.truncate(valid);
                String::from_utf8(start).ok()
            }
            Err(_) => None,
        };
        let binary = text.is_none();
        let text = text.unwrap_or_default();
        left -= text.len();
        shown.push(ShownFile { path: path.to_owned(), text, bytes, truncated, binary });
        Ok(sha256)
    })?;
    Ok(Preview { hash, files: shown, uncovered_folders })
}

/// The hash and [`Covered::uncovered`]. `file_hash` gets each file and its path relative to the root.
fn hash_with(
    argv: &[String],
    interpreter: &Path,
    project_root: &Path,
    mut file_hash: impl FnMut(&Path, &str) -> io::Result<String>,
) -> io::Result<(String, Vec<String>)> {
    let refused = |error: ScriptPathError| {
        let kind = match error {
            ScriptPathError::Outside(_) => io::ErrorKind::PermissionDenied,
            _ => io::ErrorKind::Other,
        };
        io::Error::new(kind, error.message())
    };
    let root = canonical_root(project_root).map_err(refused)?;
    let mut files = Vec::new();
    let covered = project_files(argv, &root, project_root).map_err(refused)?;
    for file in covered.files {
        let relative = file.strip_prefix(&root).map_err(io::Error::other)?;
        let parts = relative.iter().map(|part| text(Path::new(part))).collect::<io::Result<Vec<_>>>()?;
        let path = parts.join("/");
        let sha256 = file_hash(&file, &path)?;
        files.push(ConsentedFile { path, sha256 });
    }
    let consented = Consented { v: 1, root: text(dunce::simplified(&root))?, interpreter: text(interpreter)?, argv, files };
    Ok((hex(&Sha256::digest(serde_json::to_string(&consented)?)), covered.uncovered))
}

/// Exact or nothing: a lossy text could be the same for two different paths.
fn text(path: &Path) -> io::Result<&str> {
    path.to_str().ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, format!("{} is not valid Unicode", path.display())))
}

fn hash_file(file: &mut File, mut seen: impl FnMut(&[u8])) -> io::Result<String> {
    let mut hasher = Sha256::new();
    let mut buffer = vec![0; 65_536];
    loop {
        match file.read(&mut buffer) {
            Ok(0) => return Ok(hex(&hasher.finalize())),
            Ok(n) => {
                hasher.update(&buffer[..n]);
                seen(&buffer[..n]);
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(error) => return Err(error),
        }
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// [`consent_hash`] for the check before every run: a file is read again only when its size or time changed, or when its hash
/// is `max_age` old. The age catches a change that kept the size and put the time back.
pub struct HashCache {
    max_age: Duration,
    files: Mutex<HashMap<PathBuf, CachedHash>>,
}

struct CachedHash {
    len: u64,
    modified: SystemTime,
    hashed_at: Instant,
    sha256: String,
}

impl HashCache {
    pub fn new(max_age: Duration) -> HashCache {
        HashCache { max_age, files: Mutex::default() }
    }

    pub fn consent_hash(&self, argv: &[String], interpreter: &Path, project_root: &Path) -> io::Result<String> {
        Ok(hash_with(argv, interpreter, project_root, |file, _| self.file_hash(file))?.0)
    }

    fn file_hash(&self, path: &Path) -> io::Result<String> {
        let mut file = File::open(path)?;
        // Both taken before the read, so a change during it is seen the next time.
        let (meta, hashed_at) = (file.metadata()?, Instant::now());
        let (len, modified) = (meta.len(), meta.modified()?);
        let fresh = |cached: &CachedHash| cached.hashed_at.elapsed() < self.max_age;
        if let Some(cached) = self.files.lock().get(path)
            && fresh(cached)
            && (cached.len, cached.modified) == (len, modified)
        {
            return Ok(cached.sha256.clone());
        }
        let sha256 = hash_file(&mut file, |_| {})?;
        let mut files = self.files.lock();
        files.retain(|_, cached| fresh(cached));
        files.insert(path.to_owned(), CachedHash { len, modified, hashed_at, sha256: sha256.clone() });
        Ok(sha256)
    }
}

// ---- store --------------------------------------------------------------------------------------------------------

/// One consent of the user. `hash` and `subject` decide whether a script may run; the rest tells what it was given for.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsentRecord {
    pub hash: String,
    /// `card:<id>`, `routine:<id>` or `workflow:<workflowId>:<stepId>`.
    pub subject: String,
    pub argv: Vec<String>,
    pub interpreter: String,
    pub project_root: String,
    pub granted_at: i64,
}

pub struct ConsentStore {
    dir: PathBuf,
    read_only: bool,
    state: Mutex<Consents>,
}

struct Consents {
    list: Vec<ConsentRecord>,
    /// The file still holds a consent that was taken back: its write failed.
    behind: bool,
}

impl ConsentStore {
    /// Reads `dir/consents.json` (nothing is created). The file of a newer version, and one that cannot be read, allows nothing
    /// and is never written. A damaged file allows nothing either; the next consent replaces it.
    pub fn open(dir: &Path) -> ConsentStore {
        let (consents, read_only) = load(&dir.join(FILE));
        ConsentStore { dir: dir.to_owned(), read_only, state: Mutex::new(Consents { list: consents, behind: false }) }
    }

    pub fn read_only(&self) -> bool {
        self.read_only
    }

    /// Whether the user allowed this content for this subject. A consent for one card says nothing about another card with the
    /// same command.
    pub fn allowed(&self, subject: &str, hash: &str) -> bool {
        self.state.lock().list.iter().any(|consent| consent.subject == subject && consent.hash == hash)
    }

    /// The program and its path that the consent of the subject names.
    pub fn program_of(&self, subject: &str) -> Option<(String, String)> {
        let state = self.state.lock();
        let consent = state.list.iter().find(|consent| consent.subject == subject)?;
        Some((consent.argv.first()?.clone(), consent.interpreter.clone()))
    }

    /// The hash the subject has a consent for.
    pub fn hash_of(&self, subject: &str) -> Option<String> {
        self.state.lock().list.iter().find(|consent| consent.subject == subject).map(|consent| consent.hash.clone())
    }

    /// When the consent of the subject was given (ms since the epoch).
    pub fn granted_at(&self, subject: &str) -> Option<i64> {
        self.state.lock().list.iter().find(|consent| consent.subject == subject).map(|consent| consent.granted_at)
    }

    /// Replaces the consent the subject had: going back to an earlier script asks again. Holds only once it is written.
    pub fn grant(&self, record: ConsentRecord) -> io::Result<()> {
        let granted_at = record.granted_at;
        self.grant_at(record, || granted_at)
    }

    /// [`ConsentStore::grant`] with the time taken once nobody can find the consent missing any more.
    pub fn grant_at(&self, record: ConsentRecord, granted_at: impl FnOnce() -> i64) -> io::Result<()> {
        let mut state = self.state.lock();
        let record = ConsentRecord { granted_at: granted_at(), ..record };
        let mut next: Vec<_> = state.list.iter().filter(|consent| consent.subject != record.subject).cloned().collect();
        next.push(record);
        self.write(&next)?;
        *state = Consents { list: next, behind: false };
        Ok(())
    }

    /// Takes the consent back at once, also when the file cannot be written. The next call, for any subject, writes it then.
    pub fn revoke_subject(&self, subject: &str) -> io::Result<()> {
        let mut state = self.state.lock();
        let before = state.list.len();
        state.list.retain(|consent| consent.subject != subject);
        if state.list.len() == before && !state.behind && !self.read_only {
            return Ok(());
        }
        let written = self.write(&state.list);
        state.behind = written.is_err();
        written
    }

    fn write(&self, consents: &[ConsentRecord]) -> io::Result<()> {
        if self.read_only {
            let reason = format!("{FILE} was written by a newer unimux or cannot be read");
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, reason));
        }
        ensure_private_dir(&self.dir)?;
        let file = serde_json::json!({ "version": 1, "consents": consents });
        write_private_file(&self.dir.join(FILE), &file.to_string())
    }
}

/// The consents of the file and whether it is read-only.
fn load(file: &Path) -> (Vec<ConsentRecord>, bool) {
    let bytes = match read(file) {
        Ok(bytes) => bytes,
        Err(error) => return (Vec::new(), error.kind() != io::ErrorKind::NotFound),
    };
    let Ok(raw) = serde_json::from_slice::<Value>(&bytes) else { return (Vec::new(), false) };
    let version = raw["version"].as_f64().unwrap_or(0.0);
    let consents = match raw["consents"].as_array() {
        Some(list) if version == 1.0 => list.iter().filter_map(|item| ConsentRecord::deserialize(item).ok()).collect(),
        _ => Vec::new(),
    };
    (consents, version > 1.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    const NODE: &str = "/usr/bin/node";
    const SCRIPT: &str = ".unimux/dashboard/prs.js";

    /// A temp folder holding the project root `proj` (so `../evil.js` stays inside the temp folder).
    struct Proj {
        _tmp: tempfile::TempDir,
        root: PathBuf,
    }

    impl Proj {
        fn path(&self) -> &Path {
            &self.root
        }

        fn script(&self) -> PathBuf {
            self.root.join(SCRIPT)
        }

        fn hash(&self, list: &[&str]) -> io::Result<String> {
            consent_hash(&argv(list), Path::new(NODE), &self.root)
        }
    }

    fn project() -> Proj {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("proj");
        std::fs::create_dir_all(root.join(".unimux/dashboard")).unwrap();
        std::fs::write(root.join(SCRIPT), "console.log(7)").unwrap();
        Proj { _tmp: tmp, root }
    }

    fn argv(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    fn link_dir(target: &Path, link: &Path) {
        #[cfg(windows)]
        junction::create(target, link).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, link).unwrap();
    }

    fn record(hash: &str, subject: &str) -> ConsentRecord {
        ConsentRecord {
            hash: hash.into(),
            subject: subject.into(),
            argv: argv(&["node", SCRIPT]),
            interpreter: NODE.into(),
            project_root: "/p".into(),
            granted_at: 1,
        }
    }

    #[test]
    fn preview_shows_what_the_hash_covers() {
        let p = project();
        let long = "\u{105}".repeat(MAX_SHOWN_FILE / 2) + "x";
        std::fs::write(p.root.join("long.txt"), format!("x{long}")).unwrap();
        std::fs::write(p.root.join("logo.bin"), [0x89, 0x50, 0xff, 0x00]).unwrap();
        let list = ["node", SCRIPT, "long.txt", "logo.bin", "--all"];
        let Preview { hash, files, .. } = consent_preview(&argv(&list), Path::new(NODE), p.path()).unwrap();
        assert_eq!(hash, p.hash(&list).unwrap());
        let script = ShownFile { path: SCRIPT.into(), text: "console.log(7)".into(), bytes: 14, truncated: false, binary: false };
        assert_eq!(files[0], script);
        // The cut never splits a character.
        assert_eq!((files[1].text.len(), files[1].bytes), (MAX_SHOWN_FILE - 1, MAX_SHOWN_FILE as u64 + 2));
        assert!(files[1].truncated && !files[1].binary);
        assert!(files[2].binary && files[2].text.is_empty() && files[2].bytes == 4);
        assert_eq!(files.len(), 3);
        std::fs::write(p.root.parent().unwrap().join("evil.js"), "x").unwrap();
        let outside = consent_preview(&argv(&["node", "../evil.js"]), Path::new(NODE), p.path());
        assert_eq!(outside.err().unwrap().kind(), io::ErrorKind::PermissionDenied);
    }

    #[test]
    fn preview_stops_at_the_total() {
        let p = project();
        let names: Vec<String> = (0..6).map(|n| format!("{n}.txt")).collect();
        for name in &names {
            std::fs::write(p.root.join(name), "x".repeat(MAX_SHOWN_FILE)).unwrap();
        }
        let files = consent_preview(&names, Path::new(NODE), p.path()).unwrap().files;
        assert_eq!(files.iter().map(|f| f.text.len()).sum::<usize>(), MAX_SHOWN_TOTAL);
        assert_eq!(files.iter().filter(|f| f.truncated).count(), 2);
    }

    // ---- files

    #[test]
    fn script_files_are_the_regular_files_among_the_arguments() {
        let p = project();
        std::fs::write(p.path().join("data.csv"), "a,b").unwrap();
        let absolute = p.script().to_string_lossy().into_owned();
        let code = "console.log('a b?*|<>')".repeat(500);
        let list =
            ["node", "-e", &code, "", ".", ".unimux", "no/such.js", "data.csv", "https://example.com/x?y=1", SCRIPT, &absolute];
        let files = script_files(&argv(&list), p.path()).unwrap();
        let names: Vec<_> = files.iter().map(|file| file.file_name().unwrap().to_str().unwrap()).collect();
        assert_eq!(names, ["data.csv", "prs.js"]);
        assert!(files.iter().all(|file| file.is_absolute() && file.is_file()));
    }

    #[test]
    fn files_outside_the_project_are_refused() {
        let p = project();
        let outside = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(p.path().parent().unwrap().join("evil.js"), "x").unwrap();
        // A folder next to the project whose name only starts the same.
        let sibling = p.path().parent().unwrap().join("proj-evil");
        std::fs::create_dir(&sibling).unwrap();
        std::fs::write(sibling.join("evil.js"), "x").unwrap();
        link_dir(&sibling, &p.path().join(".unimux/dashboard/link"));

        for element in [outside.path().to_str().unwrap(), "../evil.js", "../proj-evil/evil.js", ".unimux/dashboard/link/evil.js"]
        {
            let list = argv(&["node", element]);
            assert_eq!(script_files(&list, p.path()), Err(ScriptPathError::Outside(element.into())));
            assert_eq!(p.hash(&["node", element]).unwrap_err().kind(), io::ErrorKind::PermissionDenied);
            assert!(resolve_program(element, p.path(), None).is_err());
        }
    }

    #[test]
    fn a_link_that_stays_in_the_project_counts_as_its_target() {
        let p = project();
        link_dir(&p.path().join(".unimux/dashboard"), &p.path().join("cards"));
        let files = script_files(&argv(&["node", "cards/prs.js", SCRIPT]), p.path()).unwrap();
        assert_eq!(files.len(), 1);
        assert!(files[0].ends_with(SCRIPT));
    }

    /// Ways to name a file that Windows understands and a plain join would miss or resolve elsewhere.
    #[cfg(windows)]
    #[test]
    fn windows_spellings_of_a_path_do_not_hide_the_file() {
        let p = project();
        let root = p.path().to_str().unwrap();
        let (drive, rest) = root.split_at(2);
        for element in [
            ".unimux\\dashboard\\PRS.JS".to_owned(),
            format!("{SCRIPT}. "),
            // Relative to the current folder of the drive, which is the project for the script.
            format!("{drive}{SCRIPT}"),
            format!("{rest}\\{SCRIPT}"),
        ] {
            let files = script_files(&argv(&["node", &element]), p.path()).unwrap();
            assert!(files.len() == 1 && files[0].ends_with(SCRIPT), "{element}");
        }
        // Network and device paths are refused without a look at them.
        for element in ["\\\\host.invalid\\share\\evil.js", "//host.invalid/share/evil.js", "\\\\.\\pipe\\x", "\\\\?\\C:\\x.js"] {
            assert_eq!(script_files(&argv(&["node", element]), p.path()), Err(ScriptPathError::Outside(element.into())));
        }
    }

    #[test]
    fn programs_are_bare_names_or_files_of_the_project() {
        let p = project();
        // Only what the PATH of the script has, wherever unimux itself finds more.
        let tools = tempfile::tempdir().unwrap();
        let node = tools.path().join(if cfg!(windows) { "node.exe" } else { "node" });
        std::fs::write(&node, "x").unwrap();
        #[cfg(unix)]
        std::fs::set_permissions(&node, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        assert_eq!(resolve_program("node", p.path(), Some(tools.path().as_os_str())), Ok(node));
        assert!(resolve_program("node", p.path(), Some(p.path().as_os_str())).unwrap_err().contains("not found"));
        assert!(resolve_program(SCRIPT, p.path(), None).unwrap().ends_with(SCRIPT));
        assert!(resolve_program("./missing", p.path(), None).unwrap_err().contains("./missing"));
        assert!(resolve_program("./.unimux", p.path(), None).is_err());
        // A file of the project is never taken for a bare name.
        std::fs::write(p.path().join("only-in-the-project"), "x").unwrap();
        assert!(resolve_program("only-in-the-project", p.path(), None).is_err());
        #[cfg(windows)]
        {
            std::fs::write(p.path().join("run.CMD"), "@echo off").unwrap();
            assert!(resolve_program("./run.CMD", p.path(), None).unwrap_err().contains("Windows shell"));
        }
    }

    /// A folder on the PATH that is a link: of fnm, another one for every shell that starts, or of a Nix profile, which leads
    /// to another folder after every change of the profile.
    #[cfg(unix)]
    #[test]
    fn another_link_or_another_target_of_the_link_keeps_the_consent() {
        use std::os::unix::fs::{PermissionsExt as _, symlink};
        let p = project();
        let tools = tempfile::tempdir().unwrap();
        let bin_of = |version: &str| {
            let bin = tools.path().join(version).join("bin");
            std::fs::create_dir_all(&bin).unwrap();
            std::fs::write(bin.join("volta"), "x").unwrap();
            std::fs::set_permissions(bin.join("volta"), std::fs::Permissions::from_mode(0o755)).unwrap();
            // The program itself keeps the name it is started with.
            symlink("volta", bin.join("node")).unwrap();
            bin
        };
        let consented = |version: &str, link: &str| {
            let link = tools.path().join(link);
            std::fs::create_dir_all(link.parent().unwrap()).unwrap();
            let _ = std::fs::remove_file(&link);
            symlink(tools.path().join(version), &link).unwrap();
            let node = resolve_program("node", p.path(), Some(link.join("bin").as_os_str())).unwrap();
            let hash = consent_hash(&argv(&["node", SCRIPT]), &node, p.path()).unwrap();
            (node, hash)
        };
        let bin = bin_of("v22");
        let first = consented("v22", "fnm_multishells/1_100");
        assert_eq!(first.0, bin.canonicalize().unwrap().join("node"));
        assert_eq!(consented("v22", "fnm_multishells/2_200"), first);

        bin_of("store-1");
        bin_of("store-2");
        let first = consented("store-1", "nix-profile");
        assert_eq!(first.0, tools.path().join("nix-profile/bin/node"));
        assert_eq!(consented("store-2", "nix-profile"), first);
    }

    /// Writes files of the project, their folders included.
    fn write(p: &Proj, files: &[(&str, &str)]) {
        for (path, text) in files {
            let file = p.path().join(path);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, text).unwrap();
        }
    }

    /// The covered files relative to the project, with `/`.
    fn covered(p: &Proj, list: &[&str]) -> Vec<String> {
        let preview = consent_preview(&argv(list), Path::new(NODE), p.path()).unwrap();
        preview.files.into_iter().map(|file| file.path).collect()
    }

    #[test]
    fn a_script_named_without_its_extension_or_in_an_option_is_covered() {
        let p = project();
        write(&p, &[("hooks/pre.mjs", "1"), ("data/conf.json", "{}")]);
        assert_eq!(covered(&p, &["node", ".unimux/dashboard/prs"]), [SCRIPT]);
        assert_eq!(covered(&p, &["node", "--import=./hooks/pre.mjs", SCRIPT]), ["hooks/pre.mjs", SCRIPT]);
        assert_eq!(covered(&p, &["node", "--require=./hooks/pre", "--config=data/conf"]), ["hooks/pre.mjs", "data/conf.json"]);
        assert!(covered(&p, &["node", "--format=json", "--empty=", "--url=https://example.com/a"]).is_empty());
        std::fs::write(p.path().parent().unwrap().join("evil.js"), "x").unwrap();
        for element in ["--import=../evil.js", "../evil", "--import=../evil", ".."] {
            assert!(matches!(script_files(&argv(&["node", element]), p.path()), Err(ScriptPathError::Outside(_))), "{element}");
        }
        for element in ["file:///x/evil.js", "--import=FILE:///x/evil.js"] {
            assert!(
                matches!(script_files(&argv(&["node", element]), p.path()), Err(ScriptPathError::Unresolved(_))),
                "{element}"
            );
        }
        // The program is the one on the PATH, not the file of the project with the same name.
        write(&p, &[("node.js", "x"), ("node/index.js", "x")]);
        assert!(covered(&p, &["node", "--version"]).is_empty());
    }

    #[test]
    fn a_folder_stands_for_the_files_it_starts() {
        let p = project();
        write(&p, &[("card/index.js", "1"), ("card/lib.js", "2"), ("card/notes.md", "3"), ("tool/__main__.py", "4")]);
        assert_eq!(covered(&p, &["node", "card"]), ["card/index.js", "card/lib.js"]);
        assert_eq!(covered(&p, &["python", "tool/"]), ["tool/__main__.py"]);
        write(&p, &[("pack/package.json", r#"{"main":"./dist/run"}"#), ("pack/dist/run.js", "5"), ("pack/dist/a.js", "6")]);
        assert_eq!(covered(&p, &["node", "./pack"]), ["pack/dist/run.js", "pack/package.json", "pack/dist/a.js"]);
        // Without a start file all its code can run.
        write(&p, &[("tests/a.test.js", "7"), ("tests/b.test.js", "8")]);
        assert_eq!(covered(&p, &["node", "--test", "tests"]), ["tests/a.test.js", "tests/b.test.js"]);

        std::fs::write(p.path().parent().unwrap().join("evil.js"), "x").unwrap();
        write(&p, &[("out/package.json", r#"{"main":"../../evil.js"}"#), ("odd/package.json", "{")]);
        assert!(matches!(script_files(&argv(&["node", "out"]), p.path()), Err(ScriptPathError::Outside(_))));
        assert!(matches!(script_files(&argv(&["node", "odd"]), p.path()), Err(ScriptPathError::Unreadable(_))));
        // The project folder: only when it says what it starts.
        write(&p, &[("vite.config.ts", "9")]);
        assert_eq!(script_files(&argv(&["node", "."]), p.path()), Err(ScriptPathError::Unresolved(".".into())));
        write(&p, &[("index.js", "10")]);
        assert_eq!(covered(&p, &["node", "."]), ["index.js"]);
    }

    #[test]
    fn a_folder_without_a_covered_file_is_told() {
        let p = project();
        write(&p, &[("tests/unit/a.test.js", "1"), ("data/repos.json", "[]"), ("asm/run.asm", "2"), ("card/index.js", "3")]);
        let told = |list: &[&str]| {
            let preview = consent_preview(&argv(list), Path::new(NODE), p.path()).unwrap();
            (preview.files.into_iter().map(|file| file.path).collect::<Vec<_>>(), preview.uncovered_folders)
        };
        let (files, folders) = told(&["node", "--test", "tests", "--dir=./asm", "tests", "data/repos.json"]);
        assert_eq!((files, folders), (vec!["data/repos.json".to_owned()], vec!["tests".to_owned(), "./asm".to_owned()]));
        assert_eq!(told(&["node", "card", "missing", "--all"]), (vec!["card/index.js".to_owned()], vec![]));
    }

    #[test]
    fn the_code_of_other_languages_is_covered_too() {
        let p = project();
        write(&p, &[("tools/prs/main.go", "1"), ("tools/prs/util.go", "2"), ("cards/run.zsh", "3"), ("cards/lib.zsh", "4")]);
        assert_eq!(covered(&p, &["go", "run", "./tools/prs"]), ["tools/prs/main.go", "tools/prs/util.go"]);
        assert_eq!(covered(&p, &["zsh", "cards/run.zsh"]), ["cards/run.zsh", "cards/lib.zsh"]);
    }

    #[test]
    fn code_beside_the_script_belongs_to_the_consent() {
        let p = project();
        let hash = || p.hash(&["node", SCRIPT]).unwrap();
        let alone = hash();
        write(&p, &[(".unimux/dashboard/cache.json", "{}"), (".unimux/dashboard/sub/deep.js", "1"), ("other.js", "2")]);
        assert_eq!(hash(), alone, "data and other folders are not covered");
        write(&p, &[(".unimux/dashboard/lib.mjs", "1")]);
        let added = hash();
        assert_ne!(added, alone);
        assert_eq!(covered(&p, &["node", SCRIPT]), [SCRIPT, ".unimux/dashboard/lib.mjs"]);
        write(&p, &[(".unimux/dashboard/lib.mjs", "2")]);
        assert!(hash() != added && hash() != alone);
        std::fs::remove_file(p.path().join(".unimux/dashboard/lib.mjs")).unwrap();
        assert_eq!(hash(), alone);
        // Not in the project folder itself, and not beside a file that is only data.
        assert_eq!(covered(&p, &["node", "other.js"]), ["other.js"]);
        assert_eq!(covered(&p, &["node", ".unimux/dashboard/cache.json"]), [".unimux/dashboard/cache.json"]);
    }

    #[test]
    fn a_folder_with_too_much_code_is_refused() {
        let p = project();
        for n in 0..MAX_CODE_FILES {
            write(&p, &[(&format!(".unimux/dashboard/{n}.js"), "x")]);
        }
        let refused = script_files(&argv(&["node", SCRIPT]), p.path()).unwrap_err();
        assert!(
            matches!(&refused, ScriptPathError::TooMany(_)) && refused.message().contains("folder of its own"),
            "{refused:?}"
        );
        // Named as an argument: another folder for the script would not help.
        write(&p, &[("loc/loc.py", "x")]);
        let refused = script_files(&argv(&["python", "loc/loc.py", ".unimux/dashboard"]), p.path()).unwrap_err();
        assert_eq!(refused, ScriptPathError::TooManyNamed(".unimux/dashboard".into()));
        assert!(refused.message().contains("without an argument"));
    }

    // ---- hash

    #[test]
    fn hash_changes_with_argv_interpreter_root_and_file_contents() {
        let p = project();
        let list = argv(&["node", SCRIPT]);
        let h1 = p.hash(&["node", SCRIPT]).unwrap();
        assert_eq!(h1, p.hash(&["node", SCRIPT]).unwrap());
        assert_ne!(h1, p.hash(&["node", SCRIPT, "--all"]).unwrap());
        assert_ne!(h1, consent_hash(&list, Path::new("/opt/node"), p.path()).unwrap());
        std::fs::write(p.script(), "console.log(8)").unwrap();
        assert_ne!(h1, p.hash(&["node", SCRIPT]).unwrap());
        // The same file in another clone.
        assert_ne!(h1, project().hash(&["node", SCRIPT]).unwrap());
    }

    /// The format of version 1: a change here would silently withdraw every consent given so far.
    #[test]
    fn hash_is_over_the_documented_json() {
        let p = project();
        let root = dunce::canonicalize(p.path()).unwrap();
        let json = format!(
            r#"{{"v":1,"root":{},"interpreter":"/usr/bin/node","argv":["node",".unimux/dashboard/prs.js"],"files":[{{"path":".unimux/dashboard/prs.js","sha256":"{}"}}]}}"#,
            serde_json::to_string(root.to_str().unwrap()).unwrap(),
            hex(&Sha256::digest("console.log(7)")),
        );
        assert_eq!(p.hash(&["node", SCRIPT]).unwrap(), hex(&Sha256::digest(json)));
    }

    #[test]
    fn hash_cache_gives_the_same_hash_and_sees_a_changed_file() {
        let p = project();
        let cache = HashCache::new(Duration::from_secs(3_600));
        let list = argv(&["node", SCRIPT]);
        let cached = || cache.consent_hash(&list, Path::new(NODE), p.path()).unwrap();
        assert_eq!(cached(), p.hash(&["node", SCRIPT]).unwrap());

        // Within the age, a file with the same size and time is not read again.
        let old = cached();
        let modified = std::fs::metadata(p.script()).unwrap().modified().unwrap();
        let set_modified = |time| std::fs::File::options().write(true).open(p.script()).unwrap().set_modified(time).unwrap();
        std::fs::write(p.script(), "console.log(9)").unwrap();
        set_modified(modified);
        assert_eq!(cached(), old);

        set_modified(modified + Duration::from_secs(2));
        assert_eq!(cached(), p.hash(&["node", SCRIPT]).unwrap());
        std::fs::write(p.script(), "console.log(10)").unwrap();
        set_modified(modified + Duration::from_secs(2));
        assert_eq!(cached(), p.hash(&["node", SCRIPT]).unwrap());
    }

    #[test]
    fn hash_cache_rehashes_after_max_age_even_when_mtime_is_restored() {
        let p = project();
        let file = p.script();
        let cache = HashCache::new(Duration::ZERO);
        let a = argv(&["node", SCRIPT]);
        let h1 = cache.consent_hash(&a, Path::new(NODE), p.path()).unwrap();
        let mtime = std::fs::metadata(&file).unwrap().modified().unwrap();
        std::fs::write(&file, "console.log(9)").unwrap();
        std::fs::File::options().write(true).open(&file).unwrap().set_modified(mtime).unwrap();
        assert_ne!(h1, cache.consent_hash(&a, Path::new(NODE), p.path()).unwrap());
    }

    // ---- store

    #[test]
    fn consent_store_round_trips_and_keeps_newer_versions_untouched() {
        let d = tempfile::tempdir().unwrap();
        let s = ConsentStore::open(d.path());
        s.grant(record("ab", "card:a")).unwrap();
        assert!(ConsentStore::open(d.path()).allowed("card:a", "ab"));
        assert_eq!((s.granted_at("card:a"), s.granted_at("card:b")), (Some(1), None));
        // Only for the card it was given for.
        assert!(!s.allowed("card:b", "ab"));
        s.revoke_subject("card:a").unwrap();
        assert!(!ConsentStore::open(d.path()).allowed("card:a", "ab"));

        let text = "{\"version\":2,\"consents\":[{\"hash\":\"cd\"}]}";
        std::fs::write(d.path().join(FILE), text).unwrap();
        let newer = ConsentStore::open(d.path());
        assert!(newer.read_only() && !newer.allowed("card:a", "cd"));
        assert!(newer.grant(record("x", "card:b")).is_err());
        assert!(newer.revoke_subject("card:b").is_err());
        assert!(!newer.allowed("card:b", "x"));
        assert_eq!(std::fs::read_to_string(d.path().join(FILE)).unwrap(), text);
    }

    #[test]
    fn a_new_consent_replaces_the_one_of_the_same_subject() {
        let d = tempfile::tempdir().unwrap();
        // The folder is made by the first write, not by the read.
        let folder = d.path().join("dashboard");
        let s = ConsentStore::open(&folder);
        assert!(!folder.exists());
        s.grant(record("old", "card:a")).unwrap();
        s.grant(record("other", "card:b")).unwrap();
        s.grant(record("new", "card:a")).unwrap();
        for store in [&s, &ConsentStore::open(&folder)] {
            let asked = [("card:a", "old"), ("card:b", "other"), ("card:a", "new")];
            assert_eq!(asked.map(|(subject, hash)| store.allowed(subject, hash)), [false, true, true]);
        }
        let file: Value = serde_json::from_slice(&std::fs::read(folder.join(FILE)).unwrap()).unwrap();
        assert_eq!(file["version"], 1);
        assert_eq!((&file["consents"][0]["projectRoot"], &file["consents"][0]["grantedAt"]), (&"/p".into(), &1.into()));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            assert_eq!(std::fs::metadata(folder.join(FILE)).unwrap().permissions().mode() & 0o777, 0o600);
        }
    }

    #[test]
    fn a_damaged_file_allows_nothing_and_a_new_consent_can_be_given() {
        let d = tempfile::tempdir().unwrap();
        for damaged in ["{\"version\":1,\"consents\":[", "", "[]", "{\"consents\":[{\"hash\":\"ab\"}, 1]}"] {
            std::fs::write(d.path().join(FILE), damaged).unwrap();
            let s = ConsentStore::open(d.path());
            assert!(!s.read_only() && !s.allowed("card:a", "ab"), "{damaged}");
            s.grant(record("ab", "card:a")).unwrap();
            assert!(ConsentStore::open(d.path()).allowed("card:a", "ab"));
        }
    }

    #[test]
    fn a_failed_write_grants_nothing_but_still_revokes() {
        let d = tempfile::tempdir().unwrap();
        let folder = d.path().join("dashboard");
        let s = ConsentStore::open(&folder);
        s.grant(record("ab", "card:a")).unwrap();
        std::fs::remove_dir_all(&folder).unwrap();
        // A file where the folder belongs: nothing can be written into it.
        std::fs::write(&folder, "x").unwrap();
        assert!(s.grant(record("cd", "card:b")).is_err());
        assert!(s.allowed("card:a", "ab") && !s.allowed("card:b", "cd"));
        assert!(s.revoke_subject("card:a").is_err());
        assert!(!s.allowed("card:a", "ab"));
    }

    #[test]
    fn a_revoke_whose_write_failed_is_written_by_the_next_call() {
        let d = tempfile::tempdir().unwrap();
        let (folder, away) = (d.path().join("dashboard"), d.path().join("away"));
        type Call = fn(&ConsentStore) -> io::Result<()>;
        let calls: [Call; 3] =
            [|s| s.revoke_subject("card:a"), |s| s.revoke_subject("card:other"), |s| s.grant(record("cd", "card:b"))];
        for call in calls {
            let s = ConsentStore::open(&folder);
            s.grant(record("ab", "card:a")).unwrap();
            // A file where the folder belongs, for as long as the writes have to fail.
            std::fs::rename(&folder, &away).unwrap();
            std::fs::write(&folder, "x").unwrap();
            assert!(s.revoke_subject("card:a").is_err());
            assert!(call(&s).is_err(), "still not written");
            std::fs::remove_file(&folder).unwrap();
            std::fs::rename(&away, &folder).unwrap();
            assert!(ConsentStore::open(&folder).allowed("card:a", "ab"), "the file is behind");

            call(&s).unwrap();
            assert!(!s.allowed("card:a", "ab") && !ConsentStore::open(&folder).allowed("card:a", "ab"));
        }
    }
}
