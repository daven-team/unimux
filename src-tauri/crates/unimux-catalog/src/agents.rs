//! Agent definition files: Claude Code's native subagent format (Markdown, YAML frontmatter `name`, `description`, `tools`,
//! `model`, `color`) with the unimux fields under the one key `unimux`. Keys unimux does not know are kept.
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use unimux_providers::is_effort;

use crate::frontmatter::{self, is_kebab_name};
use crate::problems::{CatalogProblem, ProblemCode};

/// Whether the unimux fields are written into the frontmatter. False only when Claude Code turns out to reject keys it does
/// not know; the store then writes them to `<stem>.unimux.json` next to the file.
pub const UNIMUX_FIELDS_IN_FRONTMATTER: bool = true;

const MAX_DESCRIPTION_CHARS: usize = 1024;
const KNOWN_KEYS: [&str; 6] = ["name", "description", "tools", "model", "color", "unimux"];
/// From the least to the most.
pub(crate) const PERMISSIONS: [&str; 3] = ["ask", "auto", "full"];

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentDefinition {
    /// Equals the file stem.
    pub name: String,
    pub description: String,
    /// `None` = every tool, an empty list = no tools.
    #[serde(default)]
    pub tools: Option<Vec<String>>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    /// The body of the file.
    pub instructions: String,
    #[serde(default)]
    pub unimux: Option<UnimuxAgentFields>,
    /// Top-level keys unimux does not know, in the order of the file.
    #[serde(default)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UnimuxAgentFields {
    pub provider: Option<String>,
    pub model: Option<String>,
    pub effort: Option<String>,
    /// `ask`, `auto` or `full`.
    pub permission: Option<String>,
    pub skills: Vec<String>,
    pub mcp_servers: Vec<String>,
    pub icon: Option<String>,
    pub color: Option<String>,
    /// What the user reads instead of the file name, which stays the identity of the agent.
    pub display_name: Option<String>,
    /// Its job in a few words, under the name.
    pub title: Option<String>,
    /// First tasks an empty chat offers.
    pub starters: Vec<String>,
    /// Names of the catalog agents a Claude session gets as subagents.
    pub subagents: Vec<String>,
    /// Only the servers of `mcp_servers`, none of the CLI's own.
    pub strict_mcp: Option<bool>,
    /// The ready agent it was made from, by its id; `face`: only its face came ready.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    /// The project it works in when nobody names one, by its id.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    /// Keys of the block unimux does not know (a newer unimux may write them), in the order of the file.
    pub extra: Map<String, Value>,
}

/// The names a definition may refer to.
#[derive(Debug, Clone, Default)]
pub struct KnownNames {
    pub providers: Vec<String>,
    pub skills: Vec<String>,
    pub mcp_servers: Vec<String>,
    pub agents: Vec<String>,
}

/// What is wrong with an agent file, and what it says nevertheless.
#[derive(Debug, Clone, PartialEq)]
pub struct AgentParseError {
    /// Everything the file says; `None` when a part of it could not be read, so nobody saves the rest over the file.
    pub def: Option<Box<AgentDefinition>>,
    pub problems: Vec<CatalogProblem>,
}

/// Reads an agent file. The error lists the structural problems only; references are checked by [`validate_agent`].
pub fn parse_agent(text: &str, file_stem: &str) -> Result<AgentDefinition, AgentParseError> {
    let (def, problems) = read_agent_text(text, file_stem);
    if problems.is_empty() {
        return Ok(def);
    }
    let whole = problems.iter().all(|p| p.code != ProblemCode::InvalidFrontmatter);
    Err(AgentParseError { def: whole.then(|| def.into()), problems })
}

/// [`parse_agent`] that keeps what it could read next to the problems. Without an `InvalidFrontmatter` problem the definition
/// holds everything the file says.
pub(crate) fn read_agent_text(text: &str, file_stem: &str) -> (AgentDefinition, Vec<CatalogProblem>) {
    let file = match frontmatter::split(text) {
        Ok(file) => file,
        Err(problem) => return (AgentDefinition { name: file_stem.to_owned(), ..Default::default() }, vec![problem]),
    };
    let mut keys = Fields { map: file.keys, prefix: "", problems: Vec::new() };
    let (name, description) = keys.identity(file_stem);
    let tools = keys.list("tools");
    let model = keys.text("model");
    let color = keys.text("color");
    let unimux = match keys.map.shift_remove("unimux") {
        None | Some(Value::Null) => None,
        Some(Value::Object(map)) => {
            let (fields, problems) = parse_unimux(map);
            keys.problems.extend(problems);
            Some(fields)
        }
        Some(other) => {
            keys.wrong_type("unimux", &other);
            None
        }
    };

    let def = AgentDefinition { name, description, tools, model, color, instructions: file.body, unimux, extra: keys.map };
    (def, keys.problems)
}

/// The longest name the window shows (`MAX_DISPLAY_NAME` in agentNames.ts).
const MAX_SHOWN_NAME: usize = 60;

/// A name of a file as the window shows it (`shortLine` in agentNames.ts): on one line, cut, and without characters that
/// nobody sees or that turn the text around. None when nothing is left.
pub fn shown_text(text: &str) -> Option<String> {
    let hides = |c: char| {
        c.is_control()
            || matches!(c, '\u{ad}' | '\u{600}'..='\u{605}' | '\u{61c}' | '\u{6dd}' | '\u{70f}' | '\u{180e}' | '\u{200b}'..='\u{200f}')
            || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}' | '\u{fff9}'..='\u{fffb}' | '\u{e0001}'..='\u{e007f}')
    };
    let line: String = text.split_whitespace().collect::<Vec<_>>().join(" ").chars().filter(|c| !hides(*c)).collect();
    let line = line.trim();
    if line.chars().count() <= MAX_SHOWN_NAME {
        return Some(line.to_owned()).filter(|line| !line.is_empty());
    }
    let start: String = line.chars().take(MAX_SHOWN_NAME - 1).collect();
    Some(format!("{}\u{2026}", start.trim_end()))
}

fn parse_unimux(map: Map<String, Value>) -> (UnimuxAgentFields, Vec<CatalogProblem>) {
    let mut keys = Fields { map, prefix: "unimux.", problems: Vec::new() };
    let fields = UnimuxAgentFields {
        provider: keys.text("provider"),
        model: keys.text("model"),
        // "High" is a level too: only small letters are one for the providers.
        effort: keys.text("effort").map(|effort| effort.to_ascii_lowercase()),
        permission: keys.text("permission"),
        skills: keys.list("skills").unwrap_or_default(),
        mcp_servers: keys.list("mcpServers").unwrap_or_default(),
        icon: keys.text("icon"),
        color: keys.text("color"),
        display_name: keys.text("displayName"),
        title: keys.text("title"),
        starters: keys.texts("starters").unwrap_or_default(),
        subagents: keys.list("subagents").unwrap_or_default(),
        strict_mcp: keys.flag("strictMcp"),
        from: None,
        project: None,
        extra: Map::new(),
    };
    // Only a text is one of these two; anything else is a key of somebody else, not a reason to call the file broken.
    let mut mark = |key: &str| {
        let text = keys.map.get(key).and_then(Value::as_str).filter(|text| !text.is_empty()).map(str::to_owned);
        if text.is_some() {
            keys.map.shift_remove(key);
        }
        text
    };
    let (from, project) = (mark("from"), mark("project"));
    (UnimuxAgentFields { from, project, extra: keys.map, ..fields }, keys.problems)
}

/// Takes typed values out of a frontmatter map and collects what does not fit.
pub(crate) struct Fields {
    pub(crate) map: Map<String, Value>,
    pub(crate) prefix: &'static str,
    pub(crate) problems: Vec<CatalogProblem>,
}

impl Fields {
    /// The name, which has to be `expected`, and the description; agents and skills share the rules.
    pub(crate) fn identity(&mut self, expected: &str) -> (String, String) {
        let before = self.problems.len();
        let name = self.text("name").unwrap_or_default();
        if self.problems.len() == before {
            if !is_kebab_name(&name) {
                self.problem(ProblemCode::NameFormat, "name", name.as_str());
            }
            if !name.is_empty() && name != expected {
                self.problem(ProblemCode::NameMismatch, "name", name.as_str());
            }
        }
        let before = self.problems.len();
        let description = self.text("description").unwrap_or_default();
        let chars = description.chars().count();
        if self.problems.len() == before && (description.trim().is_empty() || chars > MAX_DESCRIPTION_CHARS) {
            self.problem(ProblemCode::DescriptionLength, "description", chars.to_string());
        }
        (name, description)
    }

    fn problem(&mut self, code: ProblemCode, key: &str, detail: impl Into<String>) {
        self.problems.push(CatalogProblem::new(code, Some(&format!("{}{key}", self.prefix)), detail));
    }

    fn wrong_type(&mut self, key: &str, value: &Value) {
        self.problem(ProblemCode::InvalidFrontmatter, key, value.to_string());
    }

    /// A text; an unquoted number (`name: 123`) counts as its text.
    fn text(&mut self, key: &str) -> Option<String> {
        match self.map.shift_remove(key)? {
            Value::Null => None,
            Value::String(s) => Some(s),
            Value::Number(n) => Some(n.to_string()),
            other => {
                self.wrong_type(key, &other);
                None
            }
        }
    }

    /// A YAML list of texts; one text is a list of one, whatever commas it has.
    fn texts(&mut self, key: &str) -> Option<Vec<String>> {
        if let Some(value) = self.map.get_mut(key).filter(|value| value.is_string()) {
            *value = Value::Array(vec![value.take()]);
        }
        self.list(key)
    }

    /// A YAML list of texts or one comma text.
    fn list(&mut self, key: &str) -> Option<Vec<String>> {
        match self.map.shift_remove(key)? {
            Value::Null => None,
            Value::String(s) => Some(split_commas(&s)),
            Value::Array(items) => {
                let texts: Option<Vec<String>> = items
                    .iter()
                    .map(|item| match item {
                        Value::String(s) => Some(s.clone()),
                        Value::Number(n) => Some(n.to_string()),
                        _ => None,
                    })
                    .collect();
                if texts.is_none() {
                    self.wrong_type(key, &Value::Array(items));
                }
                texts
            }
            other => {
                self.wrong_type(key, &other);
                None
            }
        }
    }

    fn flag(&mut self, key: &str) -> Option<bool> {
        match self.map.shift_remove(key)? {
            Value::Null => None,
            Value::Bool(b) => Some(b),
            other => {
                self.wrong_type(key, &other);
                None
            }
        }
    }
}

/// Splits at the commas outside parentheses: `Read, Bash(git log:*, git diff:*)` is two tools.
pub(crate) fn split_commas(text: &str) -> Vec<String> {
    let mut depth = 0usize;
    text.split(|c| {
        match c {
            '(' => depth += 1,
            ')' => depth = depth.saturating_sub(1),
            _ => {}
        }
        c == ',' && depth == 0
    })
    .map(str::trim)
    .filter(|part| !part.is_empty())
    .map(str::to_owned)
    .collect()
}

/// The file text of a definition: the known keys, the kept keys, then the `unimux` block.
pub fn render_agent(def: &AgentDefinition) -> String {
    let mut keys = Map::new();
    keys.insert("name".into(), def.name.clone().into());
    keys.insert("description".into(), def.description.clone().into());
    if let Some(tools) = &def.tools {
        keys.insert("tools".into(), render_tools(tools));
    }
    for (key, value) in [("model", &def.model), ("color", &def.color)] {
        if let Some(value) = value {
            keys.insert(key.into(), value.clone().into());
        }
    }
    for (key, value) in &def.extra {
        if !KNOWN_KEYS.contains(&key.as_str()) {
            keys.insert(key.clone(), value.clone());
        }
    }
    if UNIMUX_FIELDS_IN_FRONTMATTER && let Some(unimux) = &def.unimux {
        keys.insert("unimux".into(), render_unimux(unimux));
    }
    frontmatter::join(&keys, &def.instructions)
}

/// Comma text like Claude Code writes it; a YAML list when the text would not read back as the same tools.
fn render_tools(tools: &[String]) -> Value {
    let text = tools.join(", ");
    if tools.is_empty() || split_commas(&text) != tools { tools.to_vec().into() } else { text.into() }
}

/// Only the fields that are set, then the kept keys.
fn render_unimux(fields: &UnimuxAgentFields) -> Value {
    let mut value = serde_json::to_value(fields).expect("plain fields serialize");
    if let Value::Object(map) = &mut value {
        map.shift_remove("extra");
        let kept: Vec<_> = fields.extra.iter().filter(|(key, _)| !map.contains_key(*key)).collect();
        map.retain(|_, v| !v.is_null() && v.as_array().is_none_or(|items| !items.is_empty()));
        map.extend(kept.into_iter().map(|(key, value)| (key.clone(), value.clone())));
    }
    value
}

/// The references of a definition that nothing here knows: provider, effort, permission, skills, MCP servers, subagents.
pub fn validate_agent(def: &AgentDefinition, known: &KnownNames) -> Vec<CatalogProblem> {
    let mut problems = Vec::new();
    let Some(u) = &def.unimux else { return problems };
    if let Some(provider) = u.provider.as_ref().filter(|p| !known.providers.contains(p)) {
        problems.push(CatalogProblem::new(ProblemCode::UnknownProvider, Some("unimux.provider"), provider));
    }
    if let Some(effort) = u.effort.as_ref().filter(|e| !is_effort(e)) {
        problems.push(CatalogProblem::new(ProblemCode::BadEffort, Some("unimux.effort"), effort));
    }
    if let Some(permission) = u.permission.as_ref().filter(|p| !PERMISSIONS.contains(&p.as_str())) {
        problems.push(CatalogProblem::new(ProblemCode::BadPermission, Some("unimux.permission"), permission));
    }
    for (code, field, names, known) in [
        (ProblemCode::UnknownSkill, "unimux.skills", &u.skills, &known.skills),
        (ProblemCode::UnknownMcpServer, "unimux.mcpServers", &u.mcp_servers, &known.mcp_servers),
        (ProblemCode::UnknownSubagent, "unimux.subagents", &u.subagents, &known.agents),
    ] {
        let unknown = names.iter().filter(|name| !known.contains(name));
        problems.extend(unknown.map(|name| CatalogProblem::new(code, Some(field), name)));
    }
    problems
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::problems::ProblemCode;

    const EXAMPLE: &str = r##"---
name: reviewer
description: Reviews diffs for correctness and style before merge.
model: sonnet
tools: Read, Grep, Glob, Bash
unimux:
  provider: claude
  model: claude-sonnet-4-5      # full model id when provider is not claude
  effort: medium
  permission: ask               # ask | auto | full (full only set by the user)
  skills: [git-review, repo-conventions]
  mcpServers: [github, linear]
  icon: shield
  color: "#8fb8ff"
---
You review changes ...
"##;

    #[test]
    fn parses_the_spec_example() {
        let d = parse_agent(EXAMPLE, "reviewer").unwrap();
        assert_eq!(d.name, "reviewer");
        assert_eq!(d.tools.as_deref().unwrap(), ["Read", "Grep", "Glob", "Bash"]);
        assert_eq!(d.model.as_deref(), Some("sonnet"));
        let u = d.unimux.as_ref().unwrap();
        assert_eq!((u.provider.as_deref(), u.permission.as_deref()), (Some("claude"), Some("ask")));
        assert_eq!(u.model.as_deref(), Some("claude-sonnet-4-5"));
        assert_eq!(u.skills, ["git-review", "repo-conventions"]);
        assert_eq!(u.mcp_servers, ["github", "linear"]);
        assert_eq!(u.color.as_deref(), Some("#8fb8ff"));
        assert_eq!(d.instructions, "You review changes ...\n");
    }

    #[test]
    fn unknown_keys_round_trip() {
        let text = "---\nname: a\ndescription: d\npermissionMode: plan\nhooks:\n  x: 1\n---\nbody\n";
        let d = parse_agent(text, "a").unwrap();
        assert_eq!(d.extra["permissionMode"], "plan");
        assert_eq!(parse_agent(&render_agent(&d), "a").unwrap(), d);
    }

    #[test]
    fn unknown_unimux_keys_round_trip() {
        let text = "---\nname: a\ndescription: d\nunimux:\n  budget:\n    usd: 5\n  provider: codex\n  extra: [x]\n  note: null\n---\nbody\n";
        let mut d = parse_agent(text, "a").unwrap();
        assert_eq!(d.unimux.as_ref().unwrap().extra.keys().collect::<Vec<_>>(), ["budget", "extra", "note"]);
        assert_eq!(parse_agent(&render_agent(&d), "a").unwrap(), d);
        // The way over IPC to the editor and back.
        let back: AgentDefinition = serde_json::from_value(serde_json::to_value(&d).unwrap()).unwrap();
        assert_eq!(back, d);
        // A kept key never stands in for a field, also not for one that is not set.
        let extra = &mut d.unimux.as_mut().unwrap().extra;
        extra.insert("provider".into(), "claude".into());
        extra.insert("permission".into(), "full".into());
        let u = parse_agent(&render_agent(&d), "a").unwrap().unimux.unwrap();
        assert_eq!((u.provider.as_deref(), u.permission), (Some("codex"), None));
    }

    #[test]
    fn a_project_is_a_text_and_anything_else_stays_a_key_of_somebody_else() {
        let read = |project: &str| {
            parse_agent(
                &format!("---\nname: a\ndescription: d\nunimux:\n  provider: codex\n  project: {project}\n---\nbody\n"),
                "a",
            )
            .unwrap()
        };
        let d = read("p1");
        let u = d.unimux.as_ref().unwrap();
        assert_eq!((u.project.as_deref(), u.extra.is_empty()), (Some("p1"), true));
        assert!(render_agent(&d).contains("  project: p1\n"));
        assert_eq!(serde_json::from_value::<AgentDefinition>(serde_json::to_value(&d).unwrap()).unwrap(), d);
        let other = read("{ id: 1 }");
        assert_eq!(other.unimux.as_ref().unwrap().project, None);
        assert_eq!(parse_agent(&render_agent(&other), "a").unwrap(), other);
    }

    #[test]
    fn render_writes_known_keys_first_lf_and_tools_as_text() {
        let out = render_agent(&parse_agent(EXAMPLE, "reviewer").unwrap());
        assert!(out.starts_with("---\nname: reviewer\ndescription: Reviews diffs"));
        assert!(out.contains("\ntools: Read, Grep, Glob, Bash\n"));
        assert!(!out.contains('\r') && !out.starts_with('\u{feff}'));
    }

    #[test]
    fn crlf_and_bom_parse() {
        let text = format!("\u{feff}{}", EXAMPLE.replace('\n', "\r\n"));
        assert_eq!(parse_agent(&text, "reviewer").unwrap(), parse_agent(EXAMPLE, "reviewer").unwrap());
    }

    #[test]
    fn tools_accepts_comma_text_and_list() {
        let a = parse_agent("---\nname: a\ndescription: d\ntools: [Read, Bash]\n---\n", "a").unwrap();
        assert_eq!(a.tools.unwrap(), ["Read", "Bash"]);
    }

    #[test]
    fn structural_problems() {
        let codes = |t: &str, stem: &str| parse_agent(t, stem).unwrap_err().problems.iter().map(|p| p.code).collect::<Vec<_>>();
        assert_eq!(codes("no frontmatter", "a"), [ProblemCode::InvalidFrontmatter]);
        assert_eq!(codes("---\nname: b\ndescription: d\n---\n", "a"), [ProblemCode::NameMismatch]);
        assert_eq!(codes("---\nname: Rev_1\ndescription: d\n---\n", "Rev_1"), [ProblemCode::NameFormat]);
        assert_eq!(codes("---\nname: a\ndescription: \"\"\n---\n", "a"), [ProblemCode::DescriptionLength]);
        let long = format!("---\nname: a\ndescription: {}\n---\n", "x".repeat(1025));
        assert_eq!(codes(&long, "a"), [ProblemCode::DescriptionLength]);
    }

    #[test]
    fn a_readable_file_keeps_its_definition_next_to_the_problems() {
        let long = "x".repeat(1025);
        for (name, description) in [("b", "d"), ("Rev_1", "d"), ("a", ""), ("a", long.as_str())] {
            let text = format!("---\nname: {name}\ndescription: '{description}'\ntools: Read\nmaxTurns: 5\n---\nbody\n");
            let def = parse_agent(&text, "a").unwrap_err().def.unwrap();
            assert_eq!((def.name.as_str(), def.description.as_str()), (name, description));
            assert_eq!(
                (def.tools.unwrap(), &def.extra["maxTurns"], def.instructions.as_str()),
                (vec!["Read".into()], &5.into(), "body\n")
            );
        }
        for unread in ["no frontmatter", "---\nname: a\ndescription: d\nmodel: [x]\n---\nbody"] {
            assert_eq!(parse_agent(unread, "a").unwrap_err().def, None, "{unread}");
        }
    }

    #[test]
    fn validate_reports_unknown_references() {
        let d = parse_agent(
            "---\nname: a\ndescription: d\nunimux:\n  provider: nope\n  effort: --dangerous\n  permission: root\n  skills: [x]\n  mcpServers: [y]\n  subagents: [z]\n---\n",
            "a",
        )
        .unwrap();
        let known = KnownNames { providers: vec!["claude".into()], skills: vec![], mcp_servers: vec![], agents: vec![] };
        let codes: Vec<_> = validate_agent(&d, &known).iter().map(|p| p.code).collect();
        assert_eq!(
            codes,
            [
                ProblemCode::UnknownProvider,
                ProblemCode::BadEffort,
                ProblemCode::BadPermission,
                ProblemCode::UnknownSkill,
                ProblemCode::UnknownMcpServer,
                ProblemCode::UnknownSubagent
            ]
        );
    }

    /// A whole definition with values YAML could misread: text that looks like another type, a comma inside one tool rule, a
    /// line that looks like the closing fence.
    #[test]
    fn full_definition_round_trips() {
        let mut extra = serde_json::Map::new();
        extra.insert("zeta".into(), serde_json::json!({ "list": [1, 2.5, true, null, "no"], "text": "a: b # c" }));
        extra.insert("alpha".into(), serde_json::json!("007"));
        let d = AgentDefinition {
            name: "123".into(),
            description: "Use when: you're \"stuck\"\n---\n\n- zażółć gęślą\n".into(),
            tools: Some(vec!["Read".into(), "Bash(git log:*, git diff:*)".into(), "mcp__x__y".into()]),
            model: Some("inherit".into()),
            color: Some("blue".into()),
            instructions: "\n# Title\n\n---\nname: not frontmatter\n---\n\nno newline at the end".into(),
            unimux: Some(UnimuxAgentFields {
                provider: Some("codex".into()),
                model: Some("5.10".into()),
                effort: Some("high".into()),
                permission: Some("auto".into()),
                skills: vec!["true".into()],
                mcp_servers: vec!["github".into()],
                icon: Some("shield".into()),
                color: Some("#8fb8ff".into()),
                display_name: Some("Recenzent: kodu".into()),
                title: Some("yes".into()),
                starters: vec!["Check my changes, then the tests".into(), "# no comment".into()],
                subagents: vec!["helper".into()],
                strict_mcp: Some(true),
                from: Some("bug-hunter".into()),
                project: Some("12".into()),
                extra: serde_json::Map::from_iter([("newer".into(), serde_json::json!({ "on": true }))]),
            }),
            extra,
        };
        let text = render_agent(&d);
        let back = parse_agent(&text, "123").unwrap();
        assert_eq!(back, d, "{text}");
        assert_eq!(back.extra.keys().collect::<Vec<_>>(), ["zeta", "alpha"]);
        assert!(text.contains("\n  strictMcp: true\n"), "{text}");
        assert!(text.find("\nalpha:").unwrap() < text.find("\nunimux:").unwrap(), "{text}");
    }

    /// The name, the job and the first tasks are optional, and a file without them is written back without them.
    #[test]
    fn face_fields_are_read_and_left_out_when_empty() {
        let text = "---\nname: a\ndescription: d\nunimux:\n  displayName: Code reviewer\n  title: Finds real problems\n  starters: Check my changes, please\n---\n";
        let u = parse_agent(text, "a").unwrap().unimux.unwrap();
        assert_eq!((u.display_name.as_deref(), u.title.as_deref()), (Some("Code reviewer"), Some("Finds real problems")));
        assert_eq!((u.starters.as_slice(), u.extra.is_empty()), (&["Check my changes, please".to_owned()][..], true));

        let old = parse_agent(EXAMPLE, "reviewer").unwrap();
        assert_eq!(old.unimux.as_ref().unwrap().starters, Vec::<String>::new());
        let written = render_agent(&old);
        assert!(["displayName", "title", "starters"].iter().all(|key| !written.contains(key)), "{written}");
    }

    /// No tools is not the same as no `tools` key (Claude Code: every tool).
    #[test]
    fn empty_tools_stay_empty() {
        let none = parse_agent("---\nname: a\ndescription: d\ntools:\n---\n", "a").unwrap();
        assert_eq!(none.tools, None);
        let empty = parse_agent("---\nname: a\ndescription: d\ntools: []\n---\n", "a").unwrap();
        assert_eq!(empty.tools.as_deref(), Some(&[][..]));
        assert_eq!(parse_agent(&render_agent(&empty), "a").unwrap(), empty);
    }

    #[test]
    fn wrong_field_types_name_the_field() {
        let fields = |t: &str| {
            let e = parse_agent(t, "a").unwrap_err();
            e.problems.into_iter().map(|p| (p.code, p.field.unwrap_or_default())).collect::<Vec<_>>()
        };
        let bad = |f: &str| (ProblemCode::InvalidFrontmatter, f.to_owned());
        assert_eq!(fields("---\nname: a\ndescription: d\nmodel: [x]\n---\n"), [bad("model")]);
        assert_eq!(fields("---\nname: a\ndescription: d\nunimux: codex\n---\n"), [bad("unimux")]);
        assert_eq!(
            fields("---\nname: a\ndescription: d\nunimux:\n  skills: 5\n  strictMcp: maybe\n---\n"),
            [bad("unimux.skills"), bad("unimux.strictMcp")]
        );
        assert_eq!(
            fields("---\nmodel: x\n---\n"),
            [(ProblemCode::NameFormat, "name".to_owned()), (ProblemCode::DescriptionLength, "description".to_owned())]
        );
    }

    #[test]
    fn a_file_keeps_the_ready_agent_it_was_made_from() {
        let file = |from: &str| format!("---\nname: a\ndescription: d\nunimux:\n  provider: claude\n  from: {from}\n---\nBody\n");
        let def = parse_agent(&file("code-reviewer"), "a").unwrap();
        assert_eq!(def.unimux.as_ref().unwrap().from.as_deref(), Some("code-reviewer"));
        assert_eq!(serde_json::to_value(&def).unwrap()["unimux"]["from"], "code-reviewer");
        assert_eq!(parse_agent(&render_agent(&def), "a").unwrap(), def);
        // Anything else is kept as it is, and the file is not broken by it.
        let def = parse_agent(&file("[1, 2]"), "a").unwrap();
        assert_eq!(def.unimux.as_ref().unwrap().from, None);
        assert!(render_agent(&def).contains("from:"), "{}", render_agent(&def));
        assert!(serde_json::to_value(UnimuxAgentFields::default()).unwrap().get("from").is_none());
    }

    #[test]
    fn json_is_camel_case_and_tolerates_missing_fields() {
        let d: AgentDefinition = serde_json::from_str(
            r#"{"name":"a","description":"d","instructions":"","unimux":{"mcpServers":["x"],"strictMcp":true}}"#,
        )
        .unwrap();
        let u = d.unimux.as_ref().unwrap();
        assert_eq!((u.mcp_servers.as_slice(), u.strict_mcp), (&["x".to_owned()][..], Some(true)));
        assert_eq!(serde_json::to_value(&d).unwrap()["unimux"]["subagents"], serde_json::json!([]));
        assert_eq!(serde_json::to_value(ProblemCode::FullIgnoredInProject).unwrap(), "fullIgnoredInProject");
    }
}
