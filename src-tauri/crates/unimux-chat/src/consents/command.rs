//! Reads one command of an agent: is it one simple call of a tool that a project is worked on with, or anything else?
//!
//! Two answers hang on it, so it fails closed: what runs without a question ([`rule_of`]), and what a yes to "such commands"
//! covers later. Whatever is not fully understood here - a second command, a variable, a redirect, a glob, an option that is not
//! listed - has no rule, and the user is asked. Programs that run what their arguments say (`node -e`, `npx`, `bash -c`, `env`,
//! `xargs`, `find -exec`, `git -c`) stand in no rule at all, nor does a script whose name says that it publishes or drops data.
use std::iter::Peekable;
use std::path::{Path, PathBuf};
use std::str::Chars;

use serde::{Deserialize, Serialize};

use super::place::{is_guarded_name, is_secret_name};

/// Who reads the text of a command.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Shell {
    Posix,
    PowerShell,
    /// The agent did not say: only what every shell reads the same way is understood.
    Unknown,
}

#[derive(Debug, PartialEq, Eq)]
struct Word {
    text: String,
    quoted: bool,
}

/// The words of a single command, `None` when it is not one or has anything a shell would replace.
fn words(text: &str, shell: Shell) -> Option<Vec<Word>> {
    let mut out: Vec<Word> = Vec::new();
    let mut chars = text.trim_matches(' ').chars().peekable();
    while let Some(first) = chars.next() {
        if first == ' ' {
            continue;
        }
        let mut word = String::new();
        let quoted = matches!(first, '"' | '\'');
        if quoted {
            word = quoted_text(&mut chars, first, shell)?;
        } else {
            // To PowerShell a leading @ opens a table or splats a variable.
            if first == '@' && shell != Shell::Posix || !is_bare(first, &word, shell) {
                return None;
            }
            word.push(first);
            while let Some(c) = chars.next_if(|c| *c != ' ') {
                // `--include="*.ts"`: the value of an option as a whole.
                if matches!(c, '"' | '\'') && shell == Shell::Posix && word.starts_with("--") && word.ends_with('=') {
                    word += &quoted_text(&mut chars, c, shell)?;
                } else if is_bare(c, &word, shell) {
                    word.push(c);
                } else {
                    return None;
                }
            }
        }
        out.push(Word { text: word, quoted });
    }
    Some(out).filter(|words| !words.is_empty())
}

/// The text up to the closing `quote`, which ends the word.
fn quoted_text(chars: &mut Peekable<Chars>, quote: char, shell: Shell) -> Option<String> {
    // To cmd a single quote is a letter.
    if quote == '\'' && shell == Shell::Unknown {
        return None;
    }
    let mut text = String::new();
    loop {
        match chars.next()? {
            c if c == quote => break,
            // Hides nothing before these.
            '\\' if quote == '"' && shell == Shell::Posix => {
                chars.peek().filter(|next| !matches!(next, '"' | '\\' | '$' | '`' | '\n'))?;
                text.push('\\');
            }
            c if is_text(c, quote, shell) => text.push(c),
            _ => return None,
        }
    }
    // PowerShell 5.1 writes the line for the program anew: it drops an empty text, and a backslash at the end hides its quote.
    if shell == Shell::PowerShell && (text.is_empty() || text.ends_with('\\')) {
        return None;
    }
    // `"a"b` and `'it''s'` read differently from shell to shell.
    chars.peek().is_none_or(|next| *next == ' ').then_some(text)
}

/// A letter that means itself outside quotes, behind the letters `before` of its word.
fn is_bare(c: char, before: &str, shell: Shell) -> bool {
    match c {
        _ if c.is_ascii_alphanumeric() => true,
        '_' | '.' | '/' | ':' | '=' | '+' | '-' | '@' => true,
        ',' | '%' => shell == Shell::Posix,
        '\\' => shell == Shell::PowerShell,
        // `HEAD~2`, `HEAD^`: a home folder only at the beginning of a path, a hidden letter only in cmd.
        '~' => !before.is_empty() && !before.ends_with([':', '=']),
        '^' => !before.is_empty() && shell != Shell::Unknown,
        // Whatever file it finds, its name stays behind the option.
        '*' => shell == Shell::Posix && FILE_PATTERNS.iter().any(|o| before.strip_prefix(o).is_some_and(|v| v.starts_with('='))),
        _ => false,
    }
}

/// A letter that means itself between two `quote`s.
fn is_text(c: char, quote: char, shell: Shell) -> bool {
    if !c.is_ascii() {
        // PowerShell also ends a text at a typographic quote.
        return shell == Shell::Posix && c.is_alphanumeric();
    }
    match c {
        '\n' => shell != Shell::Unknown,
        _ if c.is_ascii_control() => false,
        '$' | '`' | '!' => quote == '\'',
        '\\' => quote == '\'' || shell == Shell::PowerShell,
        // PowerShell 5.1 hands it to a program without hiding it: `'a" --pre "rm'` becomes three arguments.
        '"' => shell == Shell::Posix,
        '%' | '^' => shell != Shell::Unknown,
        _ => true,
    }
}

/// What may stand behind the program besides the listed options.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Rest {
    Nothing,
    /// Plain words; none leads out of the folder.
    Words,
    /// The name of a script of the project, then plain words.
    Script,
    /// Names of branches and the like: no address, which git may run a program for.
    Names,
    /// Any quoted text: a message, a pattern.
    Text,
    /// A pattern, then words: the first quoted text is never a file.
    Search,
    /// Words, also `HEAD~2` and `main..HEAD^`.
    Revisions,
    /// Which lines `sed -n` prints (`1,20p`), then words.
    Lines,
}

#[derive(Debug)]
pub struct Rule {
    program: &'static str,
    sub: &'static [&'static str],
    /// `-#`: a number (`-20`).
    flags: &'static [&'static str],
    rest: Rest,
    /// What follows `--` goes to the tests or the script of the project.
    passes_on: bool,
    /// Only in PowerShell, where neither names nor options have a case.
    is_cmdlet: bool,
}

impl Rule {
    /// How the user reads it: `npm run`.
    pub fn name(&self) -> String {
        [&[self.program], self.sub].concat().join(" ")
    }

    /// The words name something of the project that does whatever it is written to do.
    fn runs_what_it_names(&self) -> bool {
        self.rest == Rest::Script || self.program == "make" || self.sub == ["run"]
    }
}

const fn rule(program: &'static str, sub: &'static [&'static str], flags: &'static [&'static str], rest: Rest) -> Rule {
    Rule { program, sub, flags, rest, passes_on: false, is_cmdlet: false }
}

/// A rule whose words after `--` reach the project's own code.
const fn passing(program: &'static str, sub: &'static [&'static str], flags: &'static [&'static str], rest: Rest) -> Rule {
    Rule { passes_on: true, ..rule(program, sub, flags, rest) }
}

const fn cmdlet(program: &'static str, flags: &'static [&'static str]) -> Rule {
    Rule { is_cmdlet: true, ..rule(program, &[], flags, Rest::Words) }
}

const NPM: &[&str] = &["-s", "--silent", "--if-present", "-w", "--workspace", "--workspaces", "-ws"];
const PNPM: &[&str] = &["-s", "--silent", "--if-present"];
const INSTALL: &[&str] = &["--ignore-scripts", "--no-audit", "--no-fund", "--frozen-lockfile", "--prefer-offline", "--silent"];
#[rustfmt::skip]
const CARGO: &[&str] = &[
    "--workspace", "--all", "-p", "--package", "--release", "-r", "--lib", "--bins", "--bin", "--tests", "--test", "--example",
    "--examples", "--all-targets", "--all-features", "--features", "-F", "--no-default-features", "--no-run", "--no-fail-fast",
    "--no-deps", "--offline", "--locked", "--frozen", "-q", "--quiet", "-v", "-vv", "--verbose", "-j", "--jobs", "--check",
    "--manifest-path", "--message-format", "--profile", "--keep-going",
];
const GO: &[&str] = &["-v", "-race", "-cover", "-count", "-run", "-short", "-timeout", "-o", "-failfast"];
const DOTNET: &[&str] = &["-c", "--configuration", "--no-restore", "--no-build", "--nologo", "-v", "--verbosity", "--filter"];
#[rustfmt::skip]
const PYTEST: &[&str] = &["-q", "-v", "-vv", "-x", "-s", "-k", "-m", "--maxfail", "--tb", "--lf", "--ff", "-n"];
#[rustfmt::skip]
const DIFF: &[&str] = &["--stat", "--cached", "--staged", "--name-only", "--name-status", "--shortstat", "--no-color", "-w", "--numstat"];
#[rustfmt::skip]
const GREP: &[&str] = &[
    "-n", "-r", "-R", "-i", "-l", "-L", "-E", "-F", "-c", "-w", "-o", "-v", "-q", "-H", "-h", "-s", "-A", "-B", "-C", "-m", "-#",
    "--include", "--exclude", "--exclude-dir",
];
/// Options of `grep` with names of files, `*` and all.
const FILE_PATTERNS: &[&str] = &["--include", "--exclude", "--exclude-dir"];
/// Programs whose short options may stand together (`-rn`).
const JOINS_FLAGS: &[&str] = &["ls", "grep", "sort", "wc"];
#[rustfmt::skip]
const LOG: &[&str] = &[
    "--oneline", "--stat", "--graph", "--all", "--name-only", "--name-status", "--no-color", "--decorate", "-n", "-p", "-#",
    "--format", "--pretty", "--since", "--until", "--author", "--date", "--max-count", "--reverse", "--follow",
];

/// What a project is worked on with: its own scripts, builds, tests and checks, looking around, and git without anything that
/// drops work or leaves the machine. No deletion, no install of something new, nothing that takes code as an argument.
///
/// Left out on purpose: `yarn run` and `bun run` also start any installed program or file; `npm run env` prints the
/// environment; `rg --pre`, `go test -exec`, `cargo --config`, `git -c`, `eslint -c` and `make CC=...` name programs to run.
#[rustfmt::skip]
const RULES: &[Rule] = &[
    passing("npm", &["run"], NPM, Rest::Script),
    passing("npm", &["run-script"], NPM, Rest::Script),
    passing("npm", &["test"], NPM, Rest::Words),
    passing("npm", &["t"], NPM, Rest::Words),
    rule("npm", &["ci"], INSTALL, Rest::Nothing),
    rule("npm", &["install"], INSTALL, Rest::Nothing),
    rule("npm", &["i"], INSTALL, Rest::Nothing),
    rule("npm", &["ls"], &["--all", "--depth"], Rest::Words),
    passing("pnpm", &["run"], PNPM, Rest::Script),
    passing("pnpm", &["test"], PNPM, Rest::Words),
    rule("pnpm", &["install"], INSTALL, Rest::Nothing),
    rule("pnpm", &["i"], INSTALL, Rest::Nothing),
    passing("yarn", &["test"], &[], Rest::Words),
    rule("yarn", &["install"], INSTALL, Rest::Nothing),
    rule("bun", &["test"], &["--watch", "--coverage", "--bail"], Rest::Words),
    rule("bun", &["install"], INSTALL, Rest::Nothing),
    passing("cargo", &["build"], CARGO, Rest::Words),
    passing("cargo", &["check"], CARGO, Rest::Words),
    passing("cargo", &["test"], CARGO, Rest::Words),
    passing("cargo", &["run"], CARGO, Rest::Words),
    passing("cargo", &["clippy"], CARGO, Rest::Words),
    passing("cargo", &["fmt"], CARGO, Rest::Words),
    rule("cargo", &["doc"], CARGO, Rest::Words),
    rule("cargo", &["tree"], CARGO, Rest::Words),
    rule("go", &["build"], GO, Rest::Words),
    rule("go", &["test"], GO, Rest::Words),
    rule("go", &["vet"], &[], Rest::Words),
    rule("go", &["fmt"], &[], Rest::Words),
    rule("go", &["mod", "tidy"], &[], Rest::Nothing),
    rule("dotnet", &["build"], DOTNET, Rest::Words),
    rule("dotnet", &["test"], DOTNET, Rest::Words),
    rule("dotnet", &["restore"], &[], Rest::Words),
    rule("dotnet", &["format"], &["--verify-no-changes"], Rest::Words),
    rule("make", &[], &["-j", "-k", "-n", "-B", "-s"], Rest::Names),
    rule("pytest", &[], PYTEST, Rest::Words),
    rule("ruff", &["check"], &["--fix", "--diff", "--quiet"], Rest::Words),
    rule("ruff", &["format"], &["--check", "--diff", "--quiet"], Rest::Words),
    rule("mypy", &[], &["--strict"], Rest::Words),
    rule("tsc", &[], &["--noEmit", "--build", "-b", "-p", "--project", "--pretty", "--watch", "-w"], Rest::Words),
    rule("eslint", &[], &["--fix", "--quiet", "--max-warnings", "--ext", "--cache"], Rest::Words),
    rule("prettier", &[], &["--check", "--write", "-c", "-w", "-l", "--list-different"], Rest::Words),
    rule("vitest", &["run"], &["-t", "--coverage", "--bail"], Rest::Words),
    rule("jest", &[], &["-t", "--coverage", "--runInBand", "-i", "-u", "--ci"], Rest::Words),
    rule("git", &["status"], &["-s", "--short", "-b", "--branch", "--porcelain", "-uno", "-uall"], Rest::Words),
    passing("git", &["diff"], DIFF, Rest::Revisions),
    passing("git", &["show"], &["--stat", "--name-only", "--name-status", "--oneline", "--no-color", "--format"], Rest::Revisions),
    passing("git", &["log"], LOG, Rest::Revisions),
    rule("git", &["blame"], &["-L", "-w"], Rest::Revisions),
    rule("git", &["stash", "list"], &[], Rest::Nothing),
    rule("git", &["branch"], &["--show-current", "--list", "-a", "-r", "-v", "-vv"], Rest::Nothing),
    rule("git", &["rev-parse"], &["--show-toplevel", "--abbrev-ref", "--short", "--verify"], Rest::Names),
    rule("git", &["ls-files"], &["-m", "-o", "-d", "--others", "--modified", "--exclude-standard"], Rest::Words),
    rule("git", &["add"], &["-A", "--all", "-u"], Rest::Words),
    rule("git", &["commit"], &["-m", "--message", "-a", "-am", "-q", "--quiet"], Rest::Text),
    rule("git", &["checkout", "-b"], &[], Rest::Names),
    rule("git", &["switch"], &["-c", "--create"], Rest::Names),
    rule("git", &["fetch"], &["--all", "--prune", "-p", "--tags", "--quiet", "-q"], Rest::Names),
    rule("ls", &[], &["-l", "-a", "-A", "-h", "-R", "-1", "-t", "-r", "-S", "-d", "-F"], Rest::Words),
    rule("pwd", &[], &[], Rest::Nothing),
    rule("cat", &[], &["-n"], Rest::Words),
    rule("head", &[], &["-n", "-c", "-#"], Rest::Words),
    rule("tail", &[], &["-n", "-c", "-#"], Rest::Words),
    rule("wc", &[], &["-l", "-w", "-c"], Rest::Words),
    rule("echo", &[], &[], Rest::Text),
    rule("which", &[], &[], Rest::Names),
    rule("grep", &[], GREP, Rest::Search),
    rule("rg", &[], &["-n", "-i", "-l", "-g", "-t", "-F", "-w", "-c", "-o", "-A", "-B", "-C", "--files", "-#"], Rest::Text),
    rule("find", &[], &["-name", "-iname", "-type", "-maxdepth", "-mindepth", "-path", "-not"], Rest::Text),
    rule("sort", &[], &["-n", "-r", "-u", "-h", "-V", "-f"], Rest::Words),
    rule("sed", &["-n"], &[], Rest::Lines),
    rule("mkdir", &[], &["-p"], Rest::Words),
    rule("touch", &[], &[], Rest::Words),
    cmdlet("get-childitem", &["-path", "-recurse", "-force", "-filter", "-name", "-file", "-directory", "-depth"]),
    cmdlet("get-content", &["-path", "-raw", "-tail", "-totalcount"]),
    cmdlet("get-location", &[]),
    cmdlet("test-path", &["-path", "-pathtype"]),
    cmdlet("select-object", &["-first", "-last", "-skip"]),
    cmdlet("select-string", &["-path", "-pattern", "-simplematch", "-casesensitive"]),
];

/// Options that take code or name a file with it, also for a script of the project that is only a program (`"tsx": "tsx"`).
#[rustfmt::skip]
const TAKES_CODE: &[&str] = &[
    "-e", "-p", "-c", "-C", "-r", "-m", "-x", "--eval", "--print", "--require", "--import", "--loader", "--experimental-loader", "--exec",
    "--command", "--call", "--config", "--plugin", "--pre", "--preload",
];

/// Words in the name of a script or a target that say it sends something out, or drops data.
#[rustfmt::skip]
const DOES_MORE: &[&str] = &[
    "push", "upload", "drop", "migrate", "migration", "migrations", "destroy", "seed", "wipe", "purge", "nuke",
    "rollback", "truncate", "uninstall", "teardown",
];

/// The parts of a name: `db:reset`, `publish-release` and `dbReset` have two.
pub(super) fn parts_of(text: &str) -> Vec<String> {
    let mut out = vec![String::new()];
    let mut was_lower = false;
    for c in text.chars() {
        if !c.is_alphanumeric() || c.is_uppercase() && was_lower {
            out.push(String::new());
        }
        was_lower = c.is_lowercase();
        out.last_mut().expect("never empty").extend(c.to_lowercase().filter(|c| c.is_alphanumeric()));
    }
    out
}

/// `predeploy`, `republish` and `autorelease` too.
fn is_sending(part: &str) -> bool {
    ["deploy", "publish", "release"].iter().any(|word| part.contains(word))
}

fn does_more(text: &str) -> bool {
    // A build of a kind, not a release. `resetdb` and `DBReset` are one part each.
    let says_so = |part: &String| {
        is_sending(part) || part.contains("reset") && !part.contains("preset") || DOES_MORE.contains(&part.as_str())
    };
    text != "--release" && parts_of(text).iter().any(says_so)
}

/// Scripts that are only another name of a program, which runs the file it is given.
const RUNS_FILES: &[&str] = &["node", "tsx", "ts-node", "vite-node", "bun", "deno", "python", "py", "sh", "bash", "zx", "esno"];
/// Endings of files that a test or a check is told to look at.
#[rustfmt::skip]
const FILE_ENDINGS: &[&str] = &[
    "ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts", "vue", "svelte", "json", "md", "mdx", "css", "scss", "less", "html", "py",
    "rs", "go", "java", "kt", "rb", "php", "cs", "yml", "yaml", "toml", "txt", "snap",
];

fn has_file_ending(text: &str) -> bool {
    text.rsplit_once('.').is_some_and(|(name, end)| !name.is_empty() && FILE_ENDINGS.contains(&end))
}

/// `src/publish.test.ts` is a test of it, whoever runs that, and `docs/releases/1.md` does nothing.
fn is_harmless_file(text: &str) -> bool {
    let is_test = has_file_ending(text) && [".test.", ".spec.", "_test."].iter().any(|mark| text.contains(mark));
    is_test || [".md", ".mdx", ".txt", ".snap"].iter().any(|end| text.ends_with(end))
}

/// Whether the command may publish, push or deploy, so that every single time is a new question.
pub fn sends_out(text: &str) -> bool {
    let words = text.split(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | ';' | '&' | '|' | '(' | ')'));
    words
        .filter(|word| *word != "--release" && !is_harmless_file(word))
        .flat_map(parts_of)
        .any(|part| is_sending(&part) || part == "push")
}

/// How a command reads: the shell, and the folder of the project as `/` writes it.
#[derive(Clone, Copy)]
struct Reader<'a> {
    shell: Shell,
    root: Option<&'a str>,
    /// Where the call runs.
    dir: Option<&'a Path>,
}

/// Where a command is run.
#[derive(Debug)]
pub struct Place {
    /// The folder of the project.
    pub root: PathBuf,
    pub dir: PathBuf,
}

/// A command that is one call in the end, taken apart.
#[derive(Debug)]
pub struct Read {
    /// `None`: it has words that no rule knows.
    pub rule: Option<&'static Rule>,
    /// Where a `cd` before it goes.
    pub into: Option<String>,
    pub words: Vec<String>,
}

/// Reads a command. Agents write three things around a call: `cd sub &&` before it, `2>&1` behind it, and a filter that shortens
/// what it says (`| tail -30`). None of them does anything by itself. `None` for any other command of more than one call.
pub fn read(text: &str, shell: Shell, place: Option<&Place>) -> Option<Read> {
    let root = place.and_then(|place| place.root.to_str()).map(written).map(|root| root.trim_end_matches('/').to_string());
    let mut steps = split(text, "&&");
    let last = steps.pop()?;
    let into = match steps.as_slice() {
        [] => None,
        [step] => match words(step, shell)?.as_slice() {
            // The `cd` of cmd stays on its drive.
            [cd, folder] if cd.text == "cd" && !cd.quoted && (shell != Shell::Unknown || !folder.text.contains(':')) => {
                Some(folder_of(&folder.text)?)
            }
            _ => return None,
        },
        _ => return None,
    };
    let dir = place.map(|place| place.dir.join(into.as_deref().unwrap_or("")));
    let reader = Reader { shell, root: root.as_deref().filter(|root| root.contains('/')), dir: dir.as_deref() };
    let mut calls = split(last, "|").into_iter();
    let words = words(quiet(calls.next()?, shell), shell)?;
    for filter in calls {
        let filter = self::words(quiet(filter, shell), shell)?;
        find(&filter, reader).filter(|rule| FILTERS.contains(&rule.program))?;
    }
    Some(Read { rule: find(&words, reader), into, words: words.into_iter().map(|word| word.text).collect() })
}

/// What only reads what the call before it says, or the files its words name.
const FILTERS: &[&str] = &["head", "tail", "grep", "wc", "sort", "select-object", "select-string"];

/// The rule that covers the command as a whole: it is one simple call, and every word of it is understood.
#[cfg(test)]
pub fn rule_of(text: &str, shell: Shell) -> Option<&'static Rule> {
    read(text, shell, None)?.rule
}

/// `text` at every `sign` outside quotes. A quote that is hidden by a backslash cuts it in the wrong place: such a part is none
/// that [`words`] understands.
fn split<'a>(text: &'a str, sign: &str) -> Vec<&'a str> {
    let (mut out, mut from, mut quote, mut skip) = (Vec::new(), 0, None, 0);
    for (at, c) in text.char_indices() {
        if at < skip {
            continue;
        }
        match quote {
            Some(open) if open == c => quote = None,
            Some(_) => {}
            None if matches!(c, '"' | '\'') => quote = Some(c),
            None if text[at..].starts_with(sign) => {
                out.push(&text[from..at]);
                from = at + sign.len();
                skip = from;
            }
            None => {}
        }
    }
    out.push(&text[from..]);
    out
}

/// Without the ending that sends the errors where the rest goes, or nowhere.
fn quiet(text: &str, shell: Shell) -> &str {
    let text = text.trim_matches(' ');
    let nowhere = text.strip_suffix(" 2>/dev/null").filter(|_| shell == Shell::Posix);
    text.strip_suffix(" 2>&1").or(nowhere).unwrap_or(text)
}

/// A path as `/` writes it; the `/d/x` of Git Bash is `D:/x`.
fn written(path: &str) -> String {
    let path = path.replace('\\', "/");
    if !cfg!(windows) {
        return path;
    }
    let path = path.strip_prefix("//?/").unwrap_or(&path);
    match path.as_bytes() {
        [b'/', drive, b'/', ..] if drive.is_ascii_alphabetic() => format!("{}:{}", *drive as char, &path[2..]),
        _ => path.to_string(),
    }
}

/// The folder of a `cd`; whether it lies in the project is for [`super::place::Ground`] to say.
fn folder_of(text: &str) -> Option<String> {
    let is_plain = text.bytes().all(|b| b.is_ascii_alphanumeric() || b" _./:@+-\\".contains(&b));
    let is_free = !text.split(['/', '\\']).any(|step| is_secret_name(step) || is_guarded_name(step));
    (is_plain && is_free && !text.starts_with('-')).then(|| written(text))
}

fn find(words: &[Word], reader: Reader) -> Option<&'static Rule> {
    let (program, mut rest) = words.split_first()?;
    if program.quoted || program.text.contains(['/', '\\', ':', '=', '@', '%', ',', '~', '^']) {
        return None;
    }
    let lower = program.text.to_ascii_lowercase();
    let bare = [".exe", ".cmd"].iter().find_map(|end| lower.strip_suffix(end)).unwrap_or(&program.text);
    if bare == "git" && rest.first().is_some_and(|word| word.text == "--no-pager") {
        rest = &rest[1..];
    }
    RULES.iter().find(|rule| {
        let is_program =
            if rule.is_cmdlet { reader.shell == Shell::PowerShell && lower == rule.program } else { bare == rule.program };
        let has_sub = rest.len() >= rule.sub.len() && rule.sub.iter().zip(rest).all(|(sub, word)| *sub == word.text);
        is_program && has_sub && takes(rule, &rest[rule.sub.len()..], reader)
    })
}

/// Whether `rule` knows every one of `words`.
fn takes(rule: &Rule, words: &[Word], reader: Reader) -> bool {
    let mut is_behind = false;
    let mut names = 0;
    let mut script = None;
    let is_inside = |text: &str| reader.is_inside(rule, text);
    for Word { text, quoted } in words {
        if rule.runs_what_it_names() {
            // The words behind the name of the script are for it: one that is a file is what it works on.
            let takes_files = rule.program != "make" && script.is_none_or(|name| !RUNS_FILES.contains(&name));
            let is_behind_name = takes_files && (script.is_some() || is_behind);
            let is_free = |word: &str| !does_more(word) || is_behind_name && reader.is_file(word);
            let is_fine = text.split_once('=').map_or_else(|| is_free(text), |(name, value)| !does_more(name) && is_free(value));
            if !is_fine || rule.program == "make" && is_install(text) {
                return false;
            }
            if !text.starts_with('-') && !is_behind && rule.rest == Rest::Script {
                script.get_or_insert(text.as_str());
            }
        }
        if is_behind {
            let name = text.split('=').next().unwrap_or(text);
            // Also `-econsole.log`: a short option with its value stuck to it.
            let glued = !name.starts_with("--") && TAKES_CODE.iter().any(|o| o.len() == 2 && name.starts_with(o));
            // The npm.ps1 of Windows loses the two dashes: npm would read the options as its own.
            let is_lost =
                text.starts_with('-') && reader.shell != Shell::Posix && ["npm", "pnpm", "yarn"].contains(&rule.program);
            if glued || is_lost || TAKES_CODE.contains(&name) || !is_inside(text) {
                return false;
            }
        } else if text == "--" {
            if !rule.passes_on {
                return false;
            }
            is_behind = true;
        } else if text.starts_with('-') {
            if *quoted || !is_known_flag(rule, text, reader) {
                return false;
            }
        } else {
            names += 1;
            let is_first = names == 1;
            let fits = match rule.rest {
                Rest::Nothing => false,
                Rest::Words => is_inside(text),
                // `env` prints the environment, wherever npm looks for the name of the script.
                Rest::Script => is_inside(text) && text != "env",
                Rest::Names => is_inside(text) && is_name(text),
                // `find` only names what it finds.
                Rest::Text => is_inside(text) || *quoted && is_message(text) && (rule.program == "find" || !finds_secrets(text)),
                Rest::Search => is_inside(text) || *quoted && !finds_secrets(text) && (is_first || is_message(text)),
                Rest::Revisions => {
                    is_inside(text) || text != ".." && text.split("..").all(|name| name.is_empty() || is_inside(revision(name)))
                }
                Rest::Lines => {
                    if is_first {
                        is_range(text)
                    } else {
                        is_inside(text)
                    }
                }
            };
            if !fits {
                return false;
            }
        }
    }
    !matches!(rule.rest, Rest::Script | Rest::Lines) || names > 0
}

/// `make install` writes outside the project.
fn is_install(target: &str) -> bool {
    parts_of(target).iter().any(|part| part == "install")
}

/// Whether a pattern of file names is meant for files with secrets.
fn finds_secrets(pattern: &str) -> bool {
    let name = pattern.rsplit('/').next().unwrap_or(pattern).trim_matches('*');
    pattern.contains('*') && (is_secret_name(name) || is_guarded_name(name))
}

fn is_known_flag(rule: &Rule, text: &str, reader: Reader) -> bool {
    let (name, value) = text.split_once('=').map_or((text, None), |(name, value)| (name, Some(value)));
    let is_number = name.len() > 1 && name[1..].bytes().all(|b| b.is_ascii_digit());
    let lower = name.to_ascii_lowercase();
    let is_listed = |name: &str| rule.flags.iter().any(|flag| if rule.is_cmdlet { *flag == lower } else { *flag == name });
    let is_joined = JOINS_FLAGS.contains(&rule.program)
        && name.len() > 2
        && name[1..].chars().all(|c| c.is_ascii_alphanumeric() && is_listed(&format!("-{c}")));
    let is_value = |value: &str| {
        // git is a program that gets the value as it stands; a `.cmd` would read it once more.
        let is_plain = value.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.*/-".contains(&b));
        // Such files may be left out, not looked for.
        let is_secret = is_secret_name(value.trim_matches('*')) || is_guarded_name(value) || value.starts_with('.');
        match name {
            "--include" => is_plain && !is_secret,
            _ if FILE_PATTERNS.contains(&name) => is_plain,
            _ => reader.is_inside(rule, value) || rule.program == "git" && is_message(value),
        }
    };
    (is_listed(name) || is_joined || is_number && rule.flags.contains(&"-#")) && value.is_none_or(is_value)
}

/// `HEAD` of `HEAD~2` and `HEAD^`.
fn revision(text: &str) -> &str {
    if text.contains(['~', '^']) { text.trim_end_matches(|c: char| c.is_ascii_digit() || matches!(c, '~' | '^')) } else { text }
}

/// `1,20p`: any other script of `sed` may write files.
fn is_range(text: &str) -> bool {
    let is_number = |text: &str| !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit());
    text.strip_suffix('p')
        .is_some_and(|lines| lines.split_once(',').map_or(is_number(lines), |(a, b)| is_number(a) && is_number(b)))
}

impl Reader<'_> {
    /// A file, by the ending of its name or because it is there.
    fn is_file(self, text: &str) -> bool {
        has_file_ending(text) || text.contains(['/', '\\']) && self.dir.is_some_and(|dir| dir.join(written(text)).exists())
    }

    /// [`is_inside`], also for the whole path of a file of the project.
    fn is_inside(self, rule: &Rule, text: &str) -> bool {
        // The rest of a path of the project; its beginning may have any letters.
        let inside = self.root.and_then(|root| {
            let path = written(text);
            let has_root = path
                .get(..root.len())
                .is_some_and(|start| if cfg!(windows) { start.eq_ignore_ascii_case(root) } else { start == root });
            path.get(root.len()..).filter(|rest| has_root && (rest.is_empty() || rest.starts_with('/'))).map(str::to_string)
        });
        if let Some(rest) = inside {
            return rest.trim_start_matches('/').is_empty() || is_inside(rest.trim_start_matches('/'));
        }
        // PowerShell has drives that are no disk: `env:` holds the keys, `HKCU:` the registry.
        let has_drives =
            self.shell != Shell::Posix && (rule.is_cmdlet || ["ls", "cat", "mkdir", "touch", "sort"].contains(&rule.program));
        is_inside(text) && !(has_drives && text.contains(':'))
    }
}

fn is_name(text: &str) -> bool {
    is_inside(text) && !text.contains([':', '@', '=', '\\', '%', ','])
}

/// A plain word that, read as a path or an address, stays in the folder, and names no file with secrets or settings that
/// decide what runs. Only plain letters: a `.cmd` of Windows reads its arguments once more.
fn is_inside(text: &str) -> bool {
    let is_plain = text.bytes().all(|b| b.is_ascii_alphanumeric() || b"_./:=@,+-\\".contains(&b));
    let is_rooted = |path: &str| path.starts_with(['/', '\\']) || path.as_bytes().get(1) == Some(&b':');
    // `--out=../x` and `a:/etc` name a path behind the sign.
    let parts = || text.split(['=', ',']);
    let steps = || text.split(['/', '\\', '=', ',', ':']);
    is_plain
        && !text.is_empty()
        && !text.contains("://")
        && !text.contains(":/")
        && !text.contains(":\\")
        && !parts().any(is_rooted)
        && !steps().any(|step| step == ".." || is_secret_name(step) || is_guarded_name(step))
}

/// Quoted text that names no file outside the folder: it may be one as well as a message or a pattern.
fn is_message(text: &str) -> bool {
    let steps = text.split(|c: char| c.is_whitespace() || matches!(c, '/' | '\\' | '=' | ','));
    // `C:..` is a folder of another drive, `a:` the beginning of a sentence.
    let is_drive = |word: &str| word.len() > 2 && word.as_bytes()[1] == b':';
    let is_rooted =
        |word: &str| word.starts_with(['/', '\\', '~']) || word.contains(":/") || word.contains(":\\") || is_drive(word);
    !text.split_whitespace().any(is_rooted)
        && !steps.into_iter().any(|step| step == ".." || is_secret_name(step) || is_guarded_name(step))
}

/// Words that say a command may delete, publish or change the machine. Such a command is only remembered when the user says so
/// in so many words. It decides no permission: what stands in no rule is asked about anyway.
#[rustfmt::skip]
const RISKY: &[&str] = &[
    "rm", "rmdir", "rd", "ri", "del", "erase", "unlink", "shred", "delete", "remove", "uninstall", "destroy", "drop", "truncate",
    "prune", "purge", "clean", "reset", "restore", "force", "hard", "push", "publish", "deploy", "release", "upload", "merge", "sudo",
    "doas", "runas", "su", "format", "mkfs", "diskpart", "dd", "shutdown", "reboot", "reg", "regedit", "sc", "netsh", "setx", "chmod",
    "chown", "icacls", "takeown", "kill", "pkill", "killall", "taskkill", "stop", "curl", "wget", "iwr", "irm", "iex", "invoke", "eval",
    "ssh", "scp", "sftp", "rsync", "crontab", "schtasks", "systemctl", "launchctl", "winget", "choco", "scoop", "brew", "apt", "global",
    "checkout", "discard", "stash", "revert", "rebase", "apply", "down", "mv", "move", "mi", "migrate", "seed", "wipe",
    "token", "secret", "secrets", "password", "credential", "credentials", "env", "printenv",
];

pub fn is_risky(text: &str) -> bool {
    let lower = text.to_lowercase();
    let is_for_all = lower.split_whitespace().any(|word| word == "-g");
    // Where it writes to is no name of a program, but what stood there is gone.
    let writes = lower.replace("2>&1", "").replace(">/dev/null", "").contains('>');
    is_for_all || writes || lower.split(|c: char| !c.is_alphanumeric()).any(|word| RISKY.contains(&word))
}

/// The command inside `<shell> -c "<command>"`, as Codex writes every one of its own, with its shell. Only a shell of the
/// system by its whole path: one of the same name somewhere else may be any program.
pub fn unwrapped(text: &str) -> Option<(Shell, String)> {
    let args = split_args(text)?;
    let (shell, args) = args.split_first()?;
    let path = shell.replace('\\', "/").to_lowercase();
    let name = path.rsplit('/').next()?;
    const POSIX: [&str; 6] = [
        "/bin/",
        "/usr/bin/",
        "/usr/local/bin/",
        "/opt/homebrew/bin/",
        "c:/program files/git/bin/",
        "c:/program files/git/usr/bin/",
    ];
    const POWERSHELL: [&str; 2] = ["c:/windows/system32/windowspowershell/v1.0/", "c:/program files/powershell/7/"];
    let is_in = |folders: &[&str]| folders.iter().any(|folder| path == format!("{folder}{name}"));
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match (name, args.as_slice()) {
        ("bash" | "zsh" | "sh" | "bash.exe" | "sh.exe", ["-c" | "-lc", script]) if is_in(&POSIX) => {
            Some((Shell::Posix, script.to_string()))
        }
        ("powershell.exe" | "pwsh.exe", ["-Command", script] | ["-NoProfile", "-Command", script]) if is_in(&POWERSHELL) => {
            Some((Shell::PowerShell, script.to_string()))
        }
        _ => None,
    }
}

/// Arguments joined the way of a POSIX shell, taken apart again.
fn split_args(text: &str) -> Option<Vec<String>> {
    let (mut out, mut word): (Vec<String>, Option<String>) = (Vec::new(), None);
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        match c {
            ' ' => out.extend(word.take()),
            '\'' => {
                let word = word.get_or_insert_default();
                loop {
                    match chars.next()? {
                        '\'' => break,
                        c => word.push(c),
                    }
                }
            }
            '"' => {
                let word = word.get_or_insert_default();
                loop {
                    match chars.next()? {
                        '"' => break,
                        '\\' => match chars.next()? {
                            c @ ('"' | '\\' | '$' | '`') => word.push(c),
                            c => word.extend(['\\', c]),
                        },
                        c => word.push(c),
                    }
                }
            }
            '\\' => word.get_or_insert_default().push(chars.next()?),
            // Outside quotes these are no part of a joined argument.
            '$' | '`' | ';' | '&' | '|' | '<' | '>' | '(' | ')' | '\n' | '\r' => return None,
            c => word.get_or_insert_default().push(c),
        }
    }
    out.extend(word);
    Some(out)
}

#[cfg(test)]
#[path = "command_tests.rs"]
mod tests;
