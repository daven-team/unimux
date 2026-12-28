//! What the user allowed for good. A yes to a command holds for the same command in the same folder of the same project from
//! then on, in every chat and after a restart; a yes to edits holds for the files of the project, a yes to a tool for that tool.
//! One wider choice stands on the card where it is safe to give: the calls of one [`command::Rule`], which knows every word.
//!
//! The file lies in the data folder. Only the answer of the user to a card writes it and only Settings takes something out: no
//! tool of unimux reaches it, and no consent covers a file in that folder ([`place::Ground::has_file`]).
pub mod command;
pub mod place;

use std::io;
use std::path::PathBuf;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use unimux_core::json_file::{copy_aside, write_private_file};
use unimux_mcp::apptools::more::MORE_TOOL;
use uuid::Uuid;

use self::command::Shell;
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
/// Nobody reads a longer command before they agree to it for good.
const MAX_COMMAND: usize = 4000;

/// What a consent covers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Allowed {
    /// This text and no other, in this folder, for this shell.
    Command { command: String, shell: Shell, folder: String },
    /// Every call of the rule with this name (`npm run`) in this folder.
    Commands { rule: String, folder: String },
    /// The files of the project.
    Edits,
    /// `name` is how the card called it.
    Tool { provider: String, tool: String, name: String },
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
        let consent = Consent {
            id: Uuid::new_v4().to_string(),
            project_id: project.id.clone(),
            root: project.root.clone(),
            at: now,
            allowed,
        };
        self.change(|consents| {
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
        _ => given == asked,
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

/// Fields of a command request that change nothing about what runs, or that the card shows as the command and its folder.
const HARMLESS: &[&str] = &[
    "command",
    "cwd",
    "reason",
    "description",
    "explanation",
    "timeout",
    "timeout_ms",
    "run_in_background",
    "is_background",
    "input",
];
/// Inputs with a program in them: a yes to the tool would be one to anything.
const CODE_FIELDS: &[&str] = &["command", "cmd", "code", "script", "expression", "javascript", "sql", "query_sql"];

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
                let Told { exact, rule, is_risky, has_secret } = told(request, asker)?;
                let is_ordinary = rule.is_some();
                if has_secret {
                    return Some(offer(vec![], vec![], is_ordinary));
                }
                let always = |allowed| (ALWAYS.to_string(), allowed);
                let gives = if is_risky {
                    vec![always(exact.clone())]
                } else {
                    [Some((once.clone(), exact.clone())), rule.clone().map(always)].into_iter().flatten().collect()
                };
                Some(offer([Some(exact), rule].into_iter().flatten().collect(), gives, is_ordinary))
            }
            ApprovalKind::FileChange => {
                let paths = changed_files(request)?;
                let is_inside = paths.iter().all(|path| asker.ground.has_file(path));
                is_inside.then(|| offer(vec![Allowed::Edits], vec![(once.clone(), Allowed::Edits)], true))
            }
            ApprovalKind::Tool => {
                let (tool, name) = tool_of(request, asker)?;
                let is_ordinary = asker.tool == Some("WebSearch");
                let allowed = Allowed::Tool { provider: asker.provider.into(), tool, name };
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
        if self.gives.is_empty() {
            return;
        }
        request.options.retain(|o| !matches!(o.kind, OptionKind::AllowSession | OptionKind::AllowAlways));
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

struct Told {
    exact: Allowed,
    rule: Option<Allowed>,
    is_risky: bool,
    has_secret: bool,
}

/// A command as consents know it; `None` when the request has more to it than the command and its folder.
fn told(request: &ApprovalRequest, asker: &Asker) -> Option<Told> {
    let details = request.details.as_object()?;
    let command = details.get("command")?.as_str().filter(|text| !text.trim().is_empty())?;
    let is_plain = |(name, value): (&String, &Value)| value.is_null() || HARMLESS.contains(&name.as_str());
    let input = &request.details["input"];
    if !details.iter().all(is_plain) || !(input.is_null() || input.as_object().is_some_and(|input| input.iter().all(is_plain))) {
        return None;
    }
    // The card shows a command of the input itself only when it is another one.
    if input["command"].as_str().is_some_and(|other| other != command) {
        return None;
    }
    let (folder, is_inside) = asker.ground.folder_of(request.details["cwd"].as_str())?;
    let shell = match asker.tool {
        Some("Bash") => Shell::Posix,
        Some("PowerShell") => Shell::PowerShell,
        _ => Shell::Unknown,
    };
    let rule = match command::unwrapped(command) {
        Some((shell, inner)) => command::rule_of(&inner, shell),
        None => command::rule_of(command, shell),
    };
    let rule = rule.filter(|_| is_inside).map(|rule| Allowed::Commands { rule: rule.name(), folder: folder.clone() });
    Some(Told {
        is_risky: rule.is_none() && command::is_risky(command),
        has_secret: command.len() > MAX_COMMAND || redact(command, asker.secrets) != command || mask(command) != command,
        exact: Allowed::Command { command: command.into(), shell, folder },
        rule,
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

/// The tool and what the card calls it; `None` for one that is only allowed once: a tool that runs what it is given, and those
/// of the CLI itself that reach any file. An ACP agent only sends a sentence of its own, which names nothing for good.
fn tool_of(request: &ApprovalRequest, asker: &Asker) -> Option<(String, String)> {
    let input = &request.details["input"];
    let (tool, name) = match asker.tool {
        Some(tool @ "WebSearch") => (tool.to_string(), tool.to_string()),
        Some("WebFetch") => {
            let host = host_of(input["url"].as_str()?)?;
            (format!("WebFetch {host}"), format!("WebFetch ({host})"))
        }
        Some(tool) => (tool.strip_prefix("mcp__").map(|_| tool.to_string())?, request.summary.clone()),
        // Codex names the tool of an MCP server (`codex/approval.rs`).
        None => {
            let named = request.details["tool"].as_str().filter(|_| request.details["server"].is_string())?;
            (named.to_string(), named.to_string())
        }
    };
    let has_code = CODE_FIELDS.iter().any(|field| !input[*field].is_null());
    // The first runs every other tool of unimux.
    if tool.contains(MORE_TOOL) || has_code {
        return None;
    }
    let is_group = tool.starts_with("mcp__unimux__") || tool.starts_with("unimux: ");
    match input["action"].as_str() {
        // A tool of unimux does many things: each of them is one of its own.
        Some(action) if is_group => Some((format!("{tool} {action}"), format!("{name} {action}"))),
        None if is_group && asker.tool.is_none() => None,
        _ => Some((tool, name)),
    }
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
