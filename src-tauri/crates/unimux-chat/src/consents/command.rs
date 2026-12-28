//! Reads one command of an agent: is it one simple call of a tool that a project is worked on with, or anything else?
//!
//! Two answers hang on it, so it fails closed: what runs without a question ([`rule_of`]), and what a yes to "such commands"
//! covers later. Whatever is not fully understood here - a second command, a variable, a redirect, a glob, an option that is not
//! listed - has no rule, and the user is asked. Programs that run what their arguments say (`node -e`, `npx`, `bash -c`, `env`,
//! `xargs`, `find -exec`, `git -c`) stand in no rule at all.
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
            // To cmd a single quote is a letter.
            if first == '\'' && shell == Shell::Unknown {
                return None;
            }
            loop {
                match chars.next()? {
                    c if c == first => break,
                    c if is_text(c, first, shell) => word.push(c),
                    _ => return None,
                }
            }
            // `"a"b` and `'it''s'` read differently from shell to shell.
            if chars.peek().is_some_and(|next| *next != ' ') {
                return None;
            }
        } else {
            // To PowerShell a leading @ opens a table or splats a variable.
            if first == '@' && shell != Shell::Posix {
                return None;
            }
            word.push(Some(first).filter(|c| is_bare(*c, shell))?);
            while let Some(c) = chars.next_if(|c| *c != ' ') {
                word.push(Some(c).filter(|c| is_bare(*c, shell))?);
            }
        }
        out.push(Word { text: word, quoted });
    }
    Some(out).filter(|words| !words.is_empty())
}

/// A letter that means itself outside quotes.
fn is_bare(c: char, shell: Shell) -> bool {
    match c {
        _ if c.is_ascii_alphanumeric() => true,
        '_' | '.' | '/' | ':' | '=' | '+' | '-' | '@' => true,
        ',' | '%' => shell == Shell::Posix,
        '\\' => shell == Shell::PowerShell,
        _ => false,
    }
}

/// A letter that means itself between two `quote`s.
fn is_text(c: char, quote: char, shell: Shell) -> bool {
    if !c.is_ascii() {
        // PowerShell also ends a text at a typographic quote.
        return shell == Shell::Posix && c.is_alphanumeric();
    }
    let is_live = quote == '"' && matches!(c, '$' | '`' | '\\' | '!');
    !c.is_ascii_control() && !is_live && (shell != Shell::Unknown || !matches!(c, '%' | '^'))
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
    "-n", "-r", "-R", "-i", "-l", "-L", "-E", "-F", "-c", "-w", "-o", "-v", "-q", "-H", "-h", "-s", "-A", "-B", "-C", "-m", "-rn",
    "-rni", "-rin", "-nr", "-ri", "-rl", "-in", "-ni", "-nE", "-rnE", "-#",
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
    rule("git", &["diff"], DIFF, Rest::Words),
    rule("git", &["show"], &["--stat", "--name-only", "--name-status", "--oneline", "--no-color"], Rest::Words),
    rule("git", &["log"], &["--oneline", "--stat", "--graph", "--all", "--name-only", "--no-color", "--decorate", "-n", "-p", "-#"], Rest::Words),
    rule("git", &["blame"], &["-L", "-w"], Rest::Words),
    rule("git", &["branch"], &["--show-current", "--list", "-a", "-r", "-v", "-vv"], Rest::Nothing),
    rule("git", &["rev-parse"], &["--show-toplevel", "--abbrev-ref", "--short", "--verify"], Rest::Names),
    rule("git", &["ls-files"], &["-m", "-o", "-d", "--others", "--modified", "--exclude-standard"], Rest::Words),
    rule("git", &["add"], &["-A", "--all", "-u"], Rest::Words),
    rule("git", &["commit"], &["-m", "--message", "-a", "-am", "-q", "--quiet"], Rest::Text),
    rule("git", &["switch"], &["-c", "--create"], Rest::Names),
    rule("git", &["fetch"], &["--all", "--prune", "-p", "--tags", "--quiet", "-q"], Rest::Names),
    rule("ls", &[], &["-l", "-a", "-A", "-la", "-al", "-lah", "-lh", "-R", "-1", "-h", "-t", "-lt"], Rest::Words),
    rule("pwd", &[], &[], Rest::Nothing),
    rule("cat", &[], &["-n"], Rest::Words),
    rule("head", &[], &["-n", "-c", "-#"], Rest::Words),
    rule("tail", &[], &["-n", "-c", "-#"], Rest::Words),
    rule("wc", &[], &["-l", "-w", "-c"], Rest::Words),
    rule("echo", &[], &[], Rest::Text),
    rule("which", &[], &[], Rest::Names),
    rule("grep", &[], GREP, Rest::Text),
    rule("rg", &[], &["-n", "-i", "-l", "-g", "-t", "-F", "-w", "-c", "-o", "-A", "-B", "-C", "--files", "-#"], Rest::Text),
    rule("mkdir", &[], &["-p"], Rest::Words),
    rule("touch", &[], &[], Rest::Words),
    cmdlet("get-childitem", &["-path", "-recurse", "-force", "-filter", "-name", "-file", "-directory", "-depth"]),
    cmdlet("get-content", &["-path", "-raw", "-tail", "-totalcount"]),
    cmdlet("get-location", &[]),
    cmdlet("test-path", &["-path", "-pathtype"]),
    cmdlet("select-string", &["-path", "-pattern", "-simplematch", "-casesensitive"]),
];

/// Options that take code or name a file with it, also for a script of the project that is only a program (`"tsx": "tsx"`).
#[rustfmt::skip]
const TAKES_CODE: &[&str] = &[
    "-e", "-p", "-c", "-r", "-m", "-x", "--eval", "--print", "--require", "--import", "--loader", "--experimental-loader", "--exec",
    "--command", "--call", "--config", "--plugin", "--pre", "--preload",
];

/// The rule that covers the command as a whole: it is one simple call, and every word of it is understood.
pub fn rule_of(text: &str, shell: Shell) -> Option<&'static Rule> {
    let words = words(text, shell)?;
    let (program, rest) = words.split_first()?;
    if program.quoted || program.text.contains(['/', '\\', ':', '=', '@', '%', ',']) {
        return None;
    }
    let lower = program.text.to_ascii_lowercase();
    let bare = [".exe", ".cmd"].iter().find_map(|end| lower.strip_suffix(end)).unwrap_or(&program.text);
    RULES.iter().find(|rule| {
        let is_program = if rule.is_cmdlet { shell == Shell::PowerShell && lower == rule.program } else { bare == rule.program };
        let has_sub = rest.len() >= rule.sub.len() && rule.sub.iter().zip(rest).all(|(sub, word)| *sub == word.text);
        is_program && has_sub && takes(rule, &rest[rule.sub.len()..])
    })
}

/// Whether `rule` knows every one of `words`.
fn takes(rule: &Rule, words: &[Word]) -> bool {
    let mut is_behind = false;
    let mut names = 0;
    for Word { text, quoted } in words {
        if is_behind {
            let name = text.split('=').next().unwrap_or(text);
            // Also `-econsole.log`: a short option with its value stuck to it.
            let glued = !name.starts_with("--") && TAKES_CODE.iter().any(|o| o.len() == 2 && name.starts_with(o));
            if glued || TAKES_CODE.contains(&name) || !is_inside(text) {
                return false;
            }
        } else if text == "--" {
            if !rule.passes_on {
                return false;
            }
            is_behind = true;
        } else if text.starts_with('-') {
            if *quoted || !is_known_flag(rule, text) {
                return false;
            }
        } else {
            names += 1;
            let fits = match rule.rest {
                Rest::Nothing => false,
                Rest::Words => is_inside(text),
                Rest::Script => is_inside(text) && !(names == 1 && text == "env"),
                Rest::Names => is_name(text),
                Rest::Text => is_inside(text) || *quoted && is_message(text),
            };
            if !fits {
                return false;
            }
        }
    }
    rule.rest != Rest::Script || names > 0
}

fn is_known_flag(rule: &Rule, text: &str) -> bool {
    let (name, value) = text.split_once('=').map_or((text, None), |(name, value)| (name, Some(value)));
    let is_number = name.len() > 1 && name[1..].bytes().all(|b| b.is_ascii_digit());
    let lower = name.to_ascii_lowercase();
    let is_listed = rule.flags.iter().any(|flag| if rule.is_cmdlet { *flag == lower } else { *flag == name });
    (is_listed || is_number && rule.flags.contains(&"-#")) && value.is_none_or(is_inside)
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
    let is_rooted = |word: &str| word.starts_with(['/', '\\', '~']) || word.contains(":/") || word.contains(":\\");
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
    "token", "secret", "secrets", "password", "credential", "credentials", "env", "printenv",
];

pub fn is_risky(text: &str) -> bool {
    let lower = text.to_lowercase();
    let is_for_all = lower.split_whitespace().any(|word| word == "-g");
    is_for_all || lower.split(|c: char| !c.is_alphanumeric()).any(|word| RISKY.contains(&word))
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
