//! What a command runs that its own words do not say: the text behind `npm run build`, the Makefile of `make`, the packages and
//! the hooks of a bare install. A consent keeps marks (hashes) of it, and one that changed since is asked about again.
//!
//! Only that much. A script may call other files of the project, and an agent that may change them changes what the script does:
//! that is what a yes to edits and a yes to a script mean together, and what the Auto level is.
use std::path::Path;

use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use super::command::Read;

/// No package.json or Makefile that people write is longer.
const MAX_BYTES: u64 = 2 * 1024 * 1024;
const MANAGERS: &[&str] = &["npm", "pnpm", "yarn", "yarnpkg", "bun", "make", "gmake"];
/// What else runs scripts by their names: `node --run build`, `run-s lint test`, `concurrently "npm:lint"`.
const RUNNERS: &[&str] = &["--run", "run-s", "run-p", "npm-run-all", "npm-run-all2", "concurrently", "conc"];
/// What runs them in packages of its own choice.
const SPREADERS: &[&str] = &["turbo", "nx", "lerna", "workspace", "workspaces", "recursive", "multi"];
/// Options after which another folder or package is meant.
const ELSEWHERE: &[&str] = &[
    "-w",
    "-ws",
    "--workspace",
    "--workspaces",
    "--workspace-root",
    "--include-workspace-root",
    "-C",
    "--prefix",
    "--dir",
    "--cwd",
    "--directory",
    "--filter",
    "-F",
    "-r",
    "--recursive",
    "-f",
    "--file",
    "--makefile",
];
const MOVES: &[&str] = &["cd", "chdir", "pushd", "popd", "set-location", "push-location", "sl"];
const DEPENDENCIES: &[&str] = &[
    "dependencies",
    "devDependencies",
    "optionalDependencies",
    "peerDependencies",
    "overrides",
    "resolutions",
    "workspaces",
    "pnpm",
    "trustedDependencies",
    "packageManager",
];
const INSTALLS: &[&str] = &["install", "i", "ci", "add", "update", "up", "upgrade", "remove", "dedupe", "rebuild", "link"];
const INSTALL_HOOKS: &[&str] =
    &["preinstall", "install", "postinstall", "prepublish", "preprepare", "prepare", "postprepare", "dependencies"];

/// The marks of what a command runs.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Marks {
    /// What this command runs.
    pub own: Vec<String>,
    /// What every command of its rule may run now.
    pub all: Vec<String>,
}

fn same(marks: Vec<String>) -> Marks {
    Marks { own: marks.clone(), all: marks }
}

/// The marks of `text`, run in `dir` of the project in `root`; `read` when it is one call. `None`: it runs something that cannot
/// be found or read, so nothing about it can be kept.
pub fn marks_of(text: &str, read: Option<&Read>, dir: &Path, root: &Path) -> Option<Marks> {
    let direct = read.filter(|read| manager_of(read).is_some());
    let Some(read) = direct else {
        // A rule knows every word, and no other program with one starts a script.
        let is_other = read.is_some_and(|read| read.rule.is_some());
        return if is_other || !runs_scripts(text) { Some(Marks::default()) } else { everything(text, dir, root) };
    };
    let program = manager_of(read)?;
    let words = read.words.iter().skip(1).map(String::as_str);
    let own: Vec<&str> = words.take_while(|word| *word != "--").collect();
    if own.iter().any(|word| goes_elsewhere(word)) {
        return None;
    }
    if program.ends_with("make") {
        return makefile(dir, root).map(|mark| same(vec![mark]));
    }
    let mut names = own.into_iter().filter(|word| !word.starts_with('-'));
    let package = package(dir, root);
    let script = |name: &str| {
        let package = package.as_ref()?;
        let scripts = package.get("scripts")?.as_object()?;
        scripts.get(name)?.as_str()?;
        let all = scripts.keys().map(|name| script_mark(scripts, name)).collect();
        Some(Marks { own: vec![script_mark(scripts, name)], all })
    };
    match names.next() {
        Some("run" | "run-script" | "rum" | "urn") => script(names.next()?),
        Some("test" | "t" | "tst") if program == "bun" => Some(Marks::default()),
        Some("test" | "t" | "tst") => script("test").map(|marks| same(marks.own)),
        Some("ls" | "list" | "view" | "info" | "outdated" | "why" | "explain" | "audit" | "help" | "root" | "prefix") => {
            Some(Marks::default())
        }
        // Another package of the project, by its name.
        Some(name) if is_one_of(name, SPREADERS) => None,
        // `yarn` alone installs; so does the word, and whatever else a package manager does may run the hooks.
        name => {
            let package = package.as_ref()?;
            let scripts = package.get("scripts").and_then(Value::as_object);
            // `yarn build` and `npm start` are scripts too.
            if let Some(name) =
                name.filter(|name| !INSTALLS.contains(name) && scripts.is_some_and(|scripts| scripts.contains_key(*name)))
            {
                return script(name);
            }
            // `yarn run-s lint test`, `npm exec concurrently ...`: a program that may run any of them.
            if name.is_some_and(|name| !INSTALLS.contains(&name)) {
                return everything(text, dir, root);
            }
            let hooks: Map<String, Value> =
                INSTALL_HOOKS.iter().filter_map(|hook| Some((hook.to_string(), scripts?.get(*hook)?.clone()))).collect();
            Some(same(vec![mark("install", &json!([fields(DEPENDENCIES, package), hooks]))]))
        }
    }
}

/// The package manager or `make` that a call starts.
fn manager_of(read: &Read) -> Option<&'static str> {
    let program = read.words.first()?.replace('\\', "/").to_lowercase();
    let program = program.rsplit('/').next()?;
    let program = [".exe", ".cmd", ".ps1"].iter().find_map(|end| program.strip_suffix(end)).unwrap_or(program);
    MANAGERS.iter().find(|manager| **manager == program).copied()
}

/// The words of any text, also of one in quotes: `bash -c "npm run build"`.
fn words_in(text: &str) -> impl Iterator<Item = &str> {
    text.split(|c: char| !c.is_alphanumeric() && !matches!(c, '-' | '_')).filter(|word| !word.is_empty())
}

fn is_one_of(word: &str, names: &[&str]) -> bool {
    names.iter().any(|name| name.eq_ignore_ascii_case(word))
}

fn runs_scripts(text: &str) -> bool {
    words_in(text).any(|word| [MANAGERS, RUNNERS, SPREADERS].iter().any(|names| is_one_of(word, names)))
}

/// An option that means another folder or package: also shortened, as npm takes it (`--workspac`), or with its value stuck to it.
fn goes_elsewhere(word: &str) -> bool {
    let name = word.split('=').next().unwrap_or(word);
    let is_short = name.len() > 3 && name.starts_with("--") && ELSEWHERE.iter().any(|option| option.starts_with(name));
    let is_glued = !name.starts_with("--") && ["-C", "-F", "-f", "-w"].iter().any(|option| name.starts_with(option));
    ELSEWHERE.contains(&name) || is_short || is_glued
}

/// The marks of a text that may run anything of the package and the Makefile here; `None` when it may go elsewhere.
fn everything(text: &str, dir: &Path, root: &Path) -> Option<Marks> {
    let moves = |word: &str| is_one_of(word, MOVES) || is_one_of(word, SPREADERS) || goes_elsewhere(word);
    if words_in(text).any(moves) {
        return None;
    }
    let mut marks: Vec<String> = makefile(dir, root).into_iter().collect();
    if let Some(package) = package(dir, root) {
        marks.push(mark("package", &json!([package.get("scripts"), fields(DEPENDENCIES, &package)])));
    }
    (!marks.is_empty()).then(|| same(marks))
}

fn fields(names: &[&str], of: &Map<String, Value>) -> Value {
    names.iter().map(|name| of.get(*name).cloned().unwrap_or_default()).collect()
}

/// A script with the two that npm runs around it, and with all the others when one of the three calls scripts itself.
fn script_mark(scripts: &Map<String, Value>, name: &str) -> String {
    let around = [format!("pre{name}"), name.to_string(), format!("post{name}")].map(|name| scripts.get(&name));
    let calls = around.iter().flatten().any(|text| text.as_str().is_some_and(runs_scripts));
    mark("script", &json!([name, around, calls.then_some(scripts)]))
}

/// The package.json that a package manager started in `dir` finds, up to the folder of the project.
fn package(dir: &Path, root: &Path) -> Option<Map<String, Value>> {
    let file =
        dir.ancestors().take_while(|at| at.starts_with(root)).map(|at| at.join("package.json")).find(|file| file.exists())?;
    let text = text_of(&file)?;
    match serde_json::from_str(text.trim_start_matches('\u{feff}')) {
        Ok(Value::Object(package)) => Some(package),
        _ => None,
    }
}

/// `make` takes the first of these. One that calls scripts is marked with them.
fn makefile(dir: &Path, root: &Path) -> Option<String> {
    let file = ["GNUmakefile", "makefile", "Makefile"].iter().map(|name| dir.join(name)).find(|file| file.exists())?;
    let text = text_of(&file)?;
    let scripts = package(dir, root).filter(|_| runs_scripts(&text)).and_then(|package| package.get("scripts").cloned());
    Some(mark("make", &json!([text, scripts])))
}

fn text_of(file: &Path) -> Option<String> {
    let is_short = std::fs::metadata(file).is_ok_and(|meta| meta.is_file() && meta.len() <= MAX_BYTES);
    is_short.then(|| std::fs::read_to_string(file).ok()).flatten()
}

fn mark(kind: &str, value: &Value) -> String {
    let hash = Sha256::digest(json!([kind, value]).to_string());
    hash.iter().take(16).map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(test)]
#[path = "scripts_tests.rs"]
mod tests;
