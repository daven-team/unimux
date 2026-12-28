//! What the user allowed for good. A yes to a command holds for the same command in the same folder of the same project from
//! then on, in every chat and after a restart; a yes to edits holds for the files of the project, a yes to a tool for that tool.
//! One wider choice stands on the card where it is safe to give: the calls of one [`command::Rule`], which knows every word.
//! A yes to a script of the project is one to its text: when that changes, the user is asked again ([`scripts`]). What the
//! script calls may still change, by an agent that may edit the project too.
//!
//! The file lies in the data folder. Only the answer of the user to a card writes it and only Settings takes something out: no
//! tool of unimux reaches it, and no consent covers a file in that folder ([`place::Ground::has_file`]).
pub mod command;
pub mod place;
mod scripts;

use std::io;
use std::path::PathBuf;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use unimux_core::json_file::{copy_aside, write_private_file};
use unimux_mcp::apptools::more::MORE_TOOL;
use uuid::Uuid;

use self::command::{Place, Shell};
use self::place::Ground;
use crate::event::{ApprovalKind, ApprovalOption, ApprovalRequest, OptionKind};
use crate::notices;
use crate::redact::{mask, redact};

/// The option that allows more than what is asked now. No adapter knows it: [`Offer::answer`] says what the adapter hears.
pub const ALWAYS: &str = "unimux:always";
/// The option that allows only what is asked now, where the main one is remembered.
pub const ONCE: &str = "unimux:once";
/// The oldest go first beyond this many.
const MAX_CONSENTS: usize = 1000;
/// The newest texts of the scripts behind one consent.
const MAX_MARKS: usize = 500;
/// Nobody reads a longer command before they agree to it for good.
const MAX_COMMAND: usize = 4000;

/// What a consent covers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Allowed {
    /// This text and no other, in this folder, for this shell. `runs`: the marks of the scripts behind it ([`scripts`]), each
    /// as the user agreed to it.
    Command {
        command: String,
        shell: Shell,
        folder: String,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        runs: Vec<String>,
    },
    /// Every call of the rule with this name (`npm run`) in this folder, of the scripts with these marks.
    Commands {
        rule: String,
        folder: String,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        runs: Vec<String>,
    },
    /// The files of the project.
    Edits,
    /// `name` is how the card called it.
    Tool { provider: String, tool: String, name: String },
    /// One call of a tool that does what its arguments say, with just these.
    ToolCall { provider: String, tool: String, name: String, input: Value },
}

/// A consent as it is kept and as Settings lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Consent {
    pub id: String,
    pub project_id: String,
    /// The folder the project had: another one under the same id is another project.
    pub root: String,
    pub at: i64,
    #[serde(flatten)]
    pub allowed: Allowed,
}

/// The project a consent belongs to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Project {
    pub id: String,
    pub root: String,
}

pub struct ConsentStore {
    file: PathBuf,
    consents: Mutex<Vec<Consent>>,
}

impl ConsentStore {
    /// Reads `file`. A missing or broken one allows nothing; a broken one is kept aside.
    pub fn open(file: PathBuf) -> ConsentStore {
        let bytes = std::fs::read(&file).unwrap_or_default();
        let read = serde_json::from_slice::<Value>(&bytes).ok();
        if read.is_none() && !bytes.is_empty() {
            let _ = copy_aside(&file, &bytes);
        }
        let entries = read.as_ref().and_then(|read| read["consents"].as_array()).into_iter().flatten();
        let consents = entries.filter_map(|entry| serde_json::from_value(entry.clone()).ok()).collect();
        ConsentStore { file, consents: Mutex::new(consents) }
    }

    /// The newest first.
    pub fn list(&self) -> Vec<Consent> {
        self.consents.lock().iter().rev().cloned().collect()
    }

    fn holds(&self, project: &Project, allowed: &Allowed) -> bool {
        self.consents.lock().iter().any(|c| c.project_id == project.id && c.root == project.root && covers(&c.allowed, allowed))
    }

    pub fn add(&self, project: &Project, allowed: Allowed, now: i64) -> io::Result<()> {
        if self.holds(project, &allowed) {
            return Ok(());
        }
        let is_here = |c: &Consent| c.project_id == project.id && c.root == project.root;
        let consent = Consent {
            id: Uuid::new_v4().to_string(),
            project_id: project.id.clone(),
            root: project.root.clone(),
            at: now,
            allowed,
        };
        self.change(|consents| {
            // The same words with another script behind them: one row, for both texts the user agreed to.
            let mut consent = consent;
            if let Some(at) = consents.iter().position(|c| is_here(c) && is_same_but_runs(&c.allowed, &consent.allowed)) {
                let old = consents.remove(at);
                add_runs(&mut consent.allowed, &old.allowed);
            }
            consents.push(consent);
            let extra = consents.len().saturating_sub(MAX_CONSENTS);
            consents.drain(..extra);
        })
    }

    pub fn remove(&self, id: &str) -> io::Result<()> {
        self.change(|consents| consents.retain(|c| c.id != id))
    }

    /// Nothing changes when it cannot be saved.
    fn change(&self, change: impl FnOnce(&mut Vec<Consent>)) -> io::Result<()> {
        let mut consents = self.consents.lock();
        let mut next = consents.clone();
        change(&mut next);
        if next != *consents {
            if let Some(folder) = self.file.parent() {
                std::fs::create_dir_all(folder)?;
            }
            write_private_file(&self.file, &serde_json::to_string_pretty(&json!({ "version": 1, "consents": next }))?)?;
            *consents = next;
        }
        Ok(())
    }
}

/// `name` of a tool is only what the card called it.
fn covers(given: &Allowed, asked: &Allowed) -> bool {
    match (given, asked) {
        (Allowed::Tool { provider, tool, .. }, Allowed::Tool { provider: p, tool: t, .. }) => (provider, tool) == (p, t),
        (Allowed::ToolCall { provider, tool, input, .. }, Allowed::ToolCall { provider: p, tool: t, input: i, .. }) => {
            (provider, tool, input) == (p, t, i)
        }
        _ => is_same_but_runs(given, asked) && runs(asked).iter().all(|mark| runs(given).contains(mark)),
    }
}

fn runs(allowed: &Allowed) -> &[String] {
    match allowed {
        Allowed::Command { runs, .. } | Allowed::Commands { runs, .. } => runs,
        _ => &[],
    }
}

fn is_same_but_runs(a: &Allowed, b: &Allowed) -> bool {
    let bare = |allowed: &Allowed| {
        let mut allowed = allowed.clone();
        if let Allowed::Command { runs, .. } | Allowed::Commands { runs, .. } = &mut allowed {
            runs.clear();
        }
        allowed
    };
    bare(a) == bare(b)
}

fn add_runs(to: &mut Allowed, from: &Allowed) {
    if let Allowed::Command { runs: marks, .. } | Allowed::Commands { runs: marks, .. } = to {
        let old: Vec<String> = runs(from).iter().filter(|mark| !marks.contains(mark)).cloned().collect();
        marks.extend(old);
        marks.truncate(MAX_MARKS);
    }
}

/// Where a request comes from.
pub struct Asker<'a> {
    pub ground: Ground,
    pub provider: &'a str,
    /// The tool of the CLI that asks by its own name; `None`: the request came in the protocol of the agent.
    pub tool: Option<&'a str>,
    /// The values of the session that may stand in no file.
    pub secrets: &'a [String],
}

/// What a request asks for, in the terms of consents.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Offer {
    /// Consents that cover it, the narrowest first.
    covered_by: Vec<Allowed>,
    /// What each option gives for good.
    gives: Vec<(String, Allowed)>,
    /// The option of the adapter that allows once.
    once: String,
    /// The Auto level does not ask for it.
    pub is_ordinary: bool,
}

/// Fields of a command request that change nothing about what runs, or that the card shows as the command and its folder; beside
/// them `input` with more of these.
const HARMLESS: &[&str] =
    &["command", "cwd", "reason", "description", "explanation", "timeout", "timeout_ms", "run_in_background", "is_background"];
/// Inputs, at any depth, with a program or a query in them: a yes to the tool would be one to anything.
#[rustfmt::skip]
const CODE_FIELDS: &[&str] = &[
    "command", "commands", "cmd", "args", "argv", "code", "script", "expression", "javascript", "js", "sql", "query_sql", "query",
    "queries", "statement", "statements", "function", "eval", "program", "shell",
];
/// The same in the name of a tool (`browser_evaluate`).
#[rustfmt::skip]
const CODE_NAMES: &[&str] = &[
    "evaluate", "eval", "execute", "exec", "javascript", "js", "script", "code", "query", "sql", "shell", "bash", "powershell",
    "terminal", "command", "cmd", "run",
];

impl Offer {
    /// `None` for what is only ever allowed once, by its own options: plans, questions, access, files outside the project.
    pub fn of(request: &ApprovalRequest, asker: &Asker) -> Option<Offer> {
        if request.app.is_some() {
            return None;
        }
        // Of two ways to allow it once nobody knows which is the plain yes.
        let mut yes = request.options.iter().filter(|o| o.kind == OptionKind::AllowOnce);
        let once = yes.next().filter(|_| yes.next().is_none())?.id.clone();
        let offer = |covered_by, gives, is_ordinary| Offer { covered_by, gives, once: once.clone(), is_ordinary };
        match request.kind {
            ApprovalKind::Command => {
                let Told { exact, rule, wide, is_ordinary, is_risky } = told(request, asker)?;
                let Some(exact) = exact else { return Some(offer(vec![], vec![], is_ordinary)) };
                let always = |allowed| (ALWAYS.to_string(), allowed);
                let gives = if is_risky {
                    vec![always(exact.clone())]
                } else {
                    [Some((once.clone(), exact.clone())), wide.map(always)].into_iter().flatten().collect()
                };
                Some(offer([Some(exact), rule].into_iter().flatten().collect(), gives, is_ordinary))
            }
            ApprovalKind::FileChange => {
                let paths = changed_files(request)?;
                let is_inside = paths.iter().all(|path| asker.ground.has_file(path));
                is_inside.then(|| offer(vec![Allowed::Edits], vec![(once.clone(), Allowed::Edits)], true))
            }
            ApprovalKind::Tool => {
                let is_ordinary = asker.tool == Some("WebSearch");
                let allowed = tool_of(request, asker)?;
                Some(offer(vec![allowed.clone()], vec![(ALWAYS.into(), allowed)], is_ordinary))
            }
            _ => None,
        }
    }

    pub fn is_allowed(&self, store: &ConsentStore, project: &Project) -> bool {
        self.covered_by.iter().any(|allowed| store.holds(project, allowed))
    }

    /// The consent the user gives with `option`.
    pub fn given_by(&self, option: &str) -> Option<&Allowed> {
        self.gives.iter().find(|(id, _)| id == option).map(|(_, allowed)| allowed)
    }

    /// The option of the adapter that stands for `option`.
    pub fn answer(&self, option: String) -> String {
        if option == ALWAYS || option == ONCE { self.once.clone() } else { option }
    }

    /// It was allowed by another one: the answer to it gives nothing more.
    pub fn gives_nothing(&mut self) {
        self.gives.clear();
    }

    /// The option of the adapter for a yes without a question.
    pub fn once(&self) -> &str {
        &self.once
    }

    /// Puts what can be remembered on the card, in place of what the agent would remember by itself: that ends with the
    /// session, or stands in a file nobody shows the user.
    pub fn put_on(&self, request: &mut ApprovalRequest) {
        only_once(request);
        let more = |id: &str, label: &str, kind, param: Option<(&str, &str)>| ApprovalOption {
            id: id.into(),
            label: label.into(),
            kind,
            label_params: param.into_iter().map(|(name, value)| (name.to_string(), value.to_string())).collect(),
        };
        // Before the first no, in the order of their reach.
        let mut added = Vec::new();
        for (id, allowed) in &self.gives {
            let is_main = *id == self.once;
            let (label, param) = match allowed {
                Allowed::Command { .. } if is_main => (notices::ALLOW_AND_REMEMBER, None),
                Allowed::Command { .. } => (notices::ALWAYS_THIS_COMMAND, None),
                Allowed::Commands { rule, .. } => (notices::ALWAYS_COMMANDS, Some(("command", rule.as_str()))),
                Allowed::Edits => (notices::ALLOW_PROJECT_EDITS, None),
                Allowed::ToolCall { .. } => (notices::ALWAYS_THIS_CALL, None),
                Allowed::Tool { name, .. } => (notices::ALWAYS_TOOL, Some(("tool", name.as_str()))),
            };
            if is_main {
                if let Some(option) = request.options.iter_mut().find(|o| o.id == *id) {
                    (option.label, option.label_params) = (label.into(), Default::default());
                }
                if *allowed == Allowed::Edits {
                    added.push(more(ONCE, notices::ALLOW_ONCE, OptionKind::AllowOnce, None));
                }
            } else {
                added.push(more(id, label, OptionKind::AllowAlways, param));
            }
        }
        let at = request.options.iter().position(|o| !o.kind.allows()).unwrap_or(request.options.len());
        request.options.splice(at..at, added);
    }
}

/// Takes what the agent itself would keep off the card, unless it has no other yes.
fn only_once(request: &mut ApprovalRequest) {
    if request.options.iter().any(|o| o.kind == OptionKind::AllowOnce) {
        request.options.retain(|o| !matches!(o.kind, OptionKind::AllowSession | OptionKind::AllowAlways));
    }
}

/// A request that no consent can cover: to publish or push is asked about every time, also within a session of Codex.
pub fn put_nothing_on(request: &mut ApprovalRequest) {
    if request.kind == ApprovalKind::Command && request.details["command"].as_str().is_none_or(command::sends_out) {
        only_once(request);
    }
}

struct Told {
    /// `None`: nothing about it is ever kept.
    exact: Option<Allowed>,
    /// The rule that covers it now, and what a yes to all its commands gives.
    rule: Option<Allowed>,
    wide: Option<Allowed>,
    is_ordinary: bool,
    is_risky: bool,
}

/// A command as consents know it; `None` when the request has more to it than the command and its folder.
fn told(request: &ApprovalRequest, asker: &Asker) -> Option<Told> {
    let details = request.details.as_object()?;
    let command = details.get("command")?.as_str().filter(|text| !text.trim().is_empty())?;
    let is_plain = |(name, value): (&String, &Value)| value.is_null() || HARMLESS.contains(&name.as_str());
    let input = &request.details["input"];
    let is_known = |(name, value): (&String, &Value)| is_plain((name, value)) || name == "input";
    if !details.iter().all(is_known) || !(input.is_null() || input.as_object().is_some_and(|input| input.iter().all(is_plain))) {
        return None;
    }
    // The card shows a command of the input itself only when it is another one.
    if input["command"].as_str().is_some_and(|other| other != command) {
        return None;
    }
    let shell = match asker.tool {
        Some("Bash") => Shell::Posix,
        Some("PowerShell") => Shell::PowerShell,
        _ => Shell::Unknown,
    };
    let ground = &asker.ground;
    let (inner_shell, inner) = command::unwrapped(command).unwrap_or_else(|| (shell, command.to_string()));
    let cwd = request.details["cwd"].as_str();
    let place = Place { root: ground.folder().into(), dir: ground.dir(cwd, None) };
    let read = command::read(&inner, inner_shell, Some(&place));
    let (folder, _) = ground.folder_of(&ground.dir(cwd, None))?;
    // Where the call itself runs, behind its `cd`.
    let dir = ground.dir(cwd, read.as_ref().and_then(|read| read.into.as_deref()));
    let place = ground.folder_of(&dir).filter(|(_, is_inside)| *is_inside);
    let rule = read.as_ref().and_then(|read| read.rule).zip(place);
    let is_risky = rule.is_none() && command::is_risky(command);
    let is_kept_off = command.len() > MAX_COMMAND
        || redact(command, asker.secrets) != command
        || mask(command) != command
        || rule.is_none() && command::sends_out(command);
    let marks = scripts::marks_of(&inner, read.as_ref(), &dir, ground.folder()).filter(|_| !is_kept_off);
    let of_rule = |runs: &Vec<String>| {
        rule.as_ref().map(|(rule, (folder, _))| Allowed::Commands {
            rule: rule.name(),
            folder: folder.clone(),
            runs: runs.clone(),
        })
    };
    Some(Told {
        rule: marks.as_ref().and_then(|marks| of_rule(&marks.own)),
        wide: marks.as_ref().and_then(|marks| of_rule(&marks.all)),
        exact: marks.map(|marks| Allowed::Command { command: command.into(), shell, folder, runs: marks.own }),
        is_ordinary: rule.is_some(),
        is_risky,
    })
}

/// Every file a request wants to change; `None` when it does not name them all, wants a whole folder, or deletes.
fn changed_files(request: &ApprovalRequest) -> Option<Vec<&str>> {
    let details = &request.details;
    if !details["grantRoot"].is_null() {
        return None;
    }
    let changes = details["changes"].as_array().filter(|changes| !changes.is_empty())?;
    if changes.iter().any(|c| c["kind"] == "delete") {
        return None;
    }
    let changed = changes.iter().flat_map(|c| [Some(&c["path"]), Some(&c["oldPath"]).filter(|old| !old.is_null())]).flatten();
    let paths = changed.chain(details["paths"].as_array().into_iter().flatten());
    paths.map(Value::as_str).collect::<Option<Vec<_>>>().filter(|paths| !paths.is_empty())
}

/// The tool; `None` for one that is only allowed once: those of the CLI itself that reach any file, and one of unimux that runs
/// what it is given. An ACP agent only sends a sentence of its own, which names nothing for good.
fn tool_of(request: &ApprovalRequest, asker: &Asker) -> Option<Allowed> {
    let input = &request.details["input"];
    let provider = asker.provider.to_string();
    let (tool, name) = match asker.tool {
        Some(tool @ "WebSearch") => return Some(Allowed::Tool { provider, tool: tool.into(), name: tool.into() }),
        Some("WebFetch") => {
            let host = host_of(input["url"].as_str()?)?;
            return Some(Allowed::Tool { provider, tool: format!("WebFetch {host}"), name: format!("WebFetch ({host})") });
        }
        Some(tool) => (tool.strip_prefix("mcp__").map(|_| tool.to_string())?, request.summary.clone()),
        // Codex names the tool of an MCP server (`codex/approval.rs`).
        None => {
            let named = request.details["tool"].as_str().filter(|_| request.details["server"].is_string())?;
            (named.to_string(), named.to_string())
        }
    };
    let is_group = tool.starts_with("mcp__unimux__") || tool.starts_with("unimux: ");
    let has_code = has_code(&tool, input);
    // The first runs every other tool of unimux.
    if tool.contains(MORE_TOOL) || is_group && has_code {
        return None;
    }
    if has_code {
        let text = input.to_string();
        let is_open = text.len() <= MAX_COMMAND && redact(&text, asker.secrets) == text && mask(&text) == text;
        return is_open.then(|| Allowed::ToolCall { provider, tool, name, input: input.clone() });
    }
    match input["action"].as_str() {
        // A tool of unimux does many things: each of them is one of its own.
        Some(action) if is_group => {
            Some(Allowed::Tool { provider, tool: format!("{tool} {action}"), name: format!("{name} {action}") })
        }
        None if is_group && asker.tool.is_none() => None,
        _ => Some(Allowed::Tool { provider, tool, name }),
    }
}

/// Whether a tool does what its arguments say: by its own name, without that of its server, or by theirs.
fn has_code(tool: &str, input: &Value) -> bool {
    fn holds_code(input: &Value) -> bool {
        match input {
            Value::Object(fields) => fields.iter().any(|(name, value)| {
                !value.is_null() && CODE_FIELDS.iter().any(|field| field.eq_ignore_ascii_case(name)) || holds_code(value)
            }),
            Value::Array(all) => all.iter().any(holds_code),
            _ => false,
        }
    }
    let name = tool.rsplit("__").next().unwrap_or(tool);
    let name = name.rsplit(": ").next().unwrap_or(name);
    command::parts_of(name).iter().any(|part| CODE_NAMES.contains(&part.as_str())) || holds_code(input)
}

/// The host of a plain web address.
fn host_of(url: &str) -> Option<String> {
    let rest = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://"))?;
    let host = rest.split(['/', '?', '#']).next()?;
    let is_plain = !host.is_empty() && host.bytes().all(|b| b.is_ascii_alphanumeric() || b".-:".contains(&b));
    is_plain.then(|| host.to_ascii_lowercase())
}

#[cfg(test)]
mod tests;
