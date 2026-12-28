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
const MANAGERS: &[&str] = &["npm", "pnpm", "yarn", "bun", "make"];
/// Options after which another folder or package is meant.
const ELSEWHERE: &[&str] = &[
    "-w",
    "-ws",
    "--workspace",
    "--workspaces",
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
    let is_manager = |word: &str| MANAGERS.iter().any(|manager| manager.eq_ignore_ascii_case(word));
    // `time npm test`: a program that is not known here may run the rest of its words.
    let is_known = |read: &&Read| read.rule.is_some() || !read.words.iter().skip(1).any(|word| is_manager(word));
    let Some(read) = read.filter(is_known) else {
        let is_letter = |c: char| c.is_alphanumeric() || matches!(c, '-' | '_');
        let words: Vec<&str> = text.split(|c: char| !is_letter(c)).collect();
        if !words.iter().any(|word| is_manager(word)) {
            return Some(Marks::default());
        }
        // Several calls: all they could run here. One that goes elsewhere could run anything.
        let moves = |word: &&str| MOVES.iter().any(|m| m.eq_ignore_ascii_case(word)) || ELSEWHERE.contains(word);
        if words.iter().any(moves) {
            return None;
        }
        let mut marks = Vec::new();
        if let Some(package) = package(dir, root) {
            marks.push(mark("package", &json!([package.get("scripts"), fields(DEPENDENCIES, &package)])));
        }
        marks.extend(makefile(dir));
        return (!marks.is_empty()).then(|| same(marks));
    };
    let mut words = read.words.iter().map(String::as_str);
    let program = words.next()?.replace('\\', "/").to_lowercase();
    let program = program.rsplit('/').next()?;
    let program = [".exe", ".cmd", ".ps1"].iter().find_map(|end| program.strip_suffix(end)).unwrap_or(program);
    if !MANAGERS.contains(&program) {
        return Some(Marks::default());
    }
    let own: Vec<&str> = words.take_while(|word| *word != "--").collect();
    if own
        .iter()
        .any(|word| ELSEWHERE.contains(&word.split('=').next().unwrap_or(word)) || program == "make" && word.starts_with("-f"))
    {
        return None;
    }
    if program == "make" {
        return makefile(dir).map(|mark| same(vec![mark]));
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
            let hooks: Map<String, Value> =
                INSTALL_HOOKS.iter().filter_map(|hook| Some((hook.to_string(), scripts?.get(*hook)?.clone()))).collect();
            Some(same(vec![mark("install", &json!([fields(DEPENDENCIES, package), hooks]))]))
        }
    }
}

fn fields(names: &[&str], of: &Map<String, Value>) -> Value {
    names.iter().map(|name| of.get(*name).cloned().unwrap_or_default()).collect()
}

/// A script with the two that npm runs around it.
fn script_mark(scripts: &Map<String, Value>, name: &str) -> String {
    mark("script", &json!([name, scripts.get(&format!("pre{name}")), scripts.get(name), scripts.get(&format!("post{name}"))]))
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

/// `make` takes the first of these.
fn makefile(dir: &Path) -> Option<String> {
    let file = ["GNUmakefile", "makefile", "Makefile"].iter().map(|name| dir.join(name)).find(|file| file.exists())?;
    Some(mark("make", &json!(text_of(&file)?)))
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
