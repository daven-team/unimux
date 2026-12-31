//! The schemas of the app tools, built from the registry: the JSON Schema of each group tool (tools/list), the zod check of
//! each action (strict: an unknown field is refused, so nothing an agent adds slips through) and the `help` text per group.

use std::collections::HashMap;
use std::sync::LazyLock;

use serde_json::{Map, Value, json};

use super::agents_help::AGENTS_HELP;
use super::dashboard_help::CARDS_HELP;
use super::registry::{APP_ACTIONS, BROWSER, CHAT_GROUP, COMPUTER, GROUPS, GroupDef, field_doc};
use super::wait_help::WAITS_HELP;
use super::workflow_help::STEPS_HELP;
use super::{ActionDef, FieldKind};
use crate::zod::{self, Pattern, Schema};

/// `^#[0-9a-fA-F]{6}$` or empty (clears the colour, as in the UI).
fn is_color_or_empty(s: &str) -> bool {
    let b = s.as_bytes();
    b.is_empty() || (b.len() == 7 && b[0] == b'#' && b[1..].iter().all(u8::is_ascii_hexdigit))
}
const COLOR: Pattern = Pattern { source: "^(#[0-9a-fA-F]{6})?$", test: is_color_or_empty };

/// Longest text field (a note's text: NOTE_LIMITS.text).
pub const TEXT_MAX: f64 = 200_000.0;

/// Longest document field (a dashboard page; the dashboard counts its bytes).
pub const DOC_MAX: f64 = 524_288.0;

const CHAT_HELP: &str = "PNG, JPG, GIF and WebP are drawn in the chat (up to 20 MB), every other file is a card the user opens or saves (up to 100 MB); make an SVG a PNG to have it drawn. unimux keeps its own copy, so you may delete the file. All files or none: an error names the path and the reason. A file from outside your folder, worktree and project, or one that may hold passwords, asks the user once. Your client may ask on its own as well.
ask leaves 1-4 questions open in the chat: questions:[{text, header?, options?, multiSelect?}], options are up to 6 of {label, description?}, the one you recommend first, and the user can always write an answer of their own. choices: the same as plain texts. It does not wait: end your turn after it, the answer comes as the next message of the user, maybe much later. One set at a time. Never ask for passwords or keys this way.";

fn zod_of(kind: FieldKind) -> Schema {
    match kind {
        FieldKind::Id => zod::string().min(1.0).max(128.0),
        FieldKind::Ref => zod::string().max(128.0),
        FieldKind::Name => zod::string().trim().min(1.0).max(140.0),
        FieldKind::Short => zod::string().max(2000.0),
        FieldKind::Text => zod::string().max(TEXT_MAX),
        FieldKind::Doc => zod::string().max(DOC_MAX),
        FieldKind::Path => zod::string().min(1.0).max(4096.0),
        FieldKind::Color => zod::string().regex(COLOR),
        FieldKind::Int => zod::int(),
        FieldKind::Bool => zod::boolean(),
        FieldKind::Strings => zod::array(zod::string().max(4096.0)).max(1000.0),
        FieldKind::Json => zod::unknown(),
        FieldKind::Questions | FieldKind::Objects => zod::array(zod::unknown()).max(1000.0),
        FieldKind::Choice(values) => zod::enumeration(values),
    }
}

fn json_of(kind: FieldKind) -> Map<String, Value> {
    let v = match kind {
        FieldKind::Int => json!({ "type": "integer" }),
        FieldKind::Bool => json!({ "type": "boolean" }),
        FieldKind::Strings => json!({ "type": "array", "items": { "type": "string" } }),
        FieldKind::Json => json!({ "type": "object" }),
        FieldKind::Questions => json!({ "type": "array", "items": {
            "type": "object",
            "properties": {
                "text": { "type": "string" },
                "header": { "type": "string" },
                "options": { "type": "array", "items": {
                    "type": "object",
                    "properties": { "label": { "type": "string" }, "description": { "type": "string" } },
                    "required": ["label"],
                } },
                "choices": { "type": "array", "items": { "type": "string" } },
                "multiSelect": { "type": "boolean" },
            },
            "required": ["text"],
        } }),
        FieldKind::Objects => json!({ "type": "array", "items": { "type": "object" } }),
        FieldKind::Choice(values) => json!({ "type": "string", "enum": values }),
        _ => json!({ "type": "string" }),
    };
    v.as_object().cloned().unwrap_or_default()
}

static ACTION_SCHEMAS: LazyLock<HashMap<(&'static str, &'static str), Schema>> = LazyLock::new(|| {
    APP_ACTIONS
        .iter()
        .map(|d| {
            let mut shape = vec![("action", zod::enumeration(&[d.action]))];
            for (name, kind, required) in d.fields {
                let s = zod_of(*kind);
                shape.push((*name, if *required { s } else { s.optional() }));
            }
            ((d.group, d.action), zod::object(shape))
        })
        .collect()
});

/// The argument check of an action.
pub fn action_schema(def: &ActionDef) -> &'static Schema {
    &ACTION_SCHEMAS[&(def.group, def.action)]
}

/// `addHost {label, address, port?, ...}` as `help` and the tool description write it.
pub fn signature(def: &ActionDef) -> String {
    if def.fields.is_empty() {
        return def.action.to_string();
    }
    let fields: Vec<String> =
        def.fields.iter().map(|(name, _, required)| if *required { name.to_string() } else { format!("{name}?") }).collect();
    format!("{} {{{}}}", def.action, fields.join(", "))
}

fn actions_of(group: &str) -> impl Iterator<Item = &'static ActionDef> + '_ {
    APP_ACTIONS.iter().filter(move |d| d.group == group)
}

/// The action names of a group in registry order.
pub fn action_names(group: &str) -> Vec<&'static str> {
    actions_of(group).map(|d| d.action).collect()
}

fn tool_of(g: &GroupDef) -> Value {
    let names = action_names(g.name);
    let mut properties = Map::new();
    properties.insert("action".into(), json!({ "type": "string", "enum": names }));
    for d in actions_of(g.name) {
        for (name, kind, _) in d.fields {
            if properties.contains_key(*name) {
                continue;
            }
            let mut p = json_of(*kind);
            if let Some(doc) = field_doc(g.name, name) {
                p.insert("description".into(), json!(doc));
            }
            properties.insert((*name).into(), Value::Object(p));
        }
    }
    let description =
        format!("{} Actions: {}. help {{topic:\"{}\"}} lists each action's fields.", g.intro, names.join(", "), g.name);
    json!({
        "name": g.name,
        "description": description,
        "inputSchema": { "type": "object", "properties": properties, "required": ["action"] },
        // The app asks the user itself before anything destructive or outward (the same dialog for Claude and Codex), so
        // the hints do not make a client ask a second time.
        "annotations": { "readOnlyHint": false, "destructiveHint": false, "openWorldHint": false },
    })
}

static GROUP_TOOLS: LazyLock<Vec<Value>> = LazyLock::new(|| GROUPS.iter().map(tool_of).collect());

/// The tools/list entries of every group, in [`GROUPS`] order.
pub fn group_tools() -> &'static [Value] {
    &GROUP_TOOLS
}

/// The tools/list entry of a group.
pub fn group_tool(name: &str) -> Option<&'static Value> {
    group_tools().iter().find(|t| t["name"] == name)
}

/// The definition of the group that only the layer of the control has ([`crate::computer`]).
pub fn computer_tool() -> Value {
    tool_of(&COMPUTER)
}

/// Its `help` text.
pub fn computer_help() -> String {
    help_of(&COMPUTER)
}

/// The same for the group of web pages ([`crate::browser`]).
pub fn browser_tool() -> Value {
    tool_of(&BROWSER)
}

pub fn browser_help() -> String {
    help_of(&BROWSER)
}

/// The `help` text of a group: one line per action with its fields, the gates and one example (for `dashboard` the card
/// bodies too).
pub fn help(group: &str) -> Option<String> {
    GROUPS.iter().find(|g| g.name == group).map(help_of)
}

fn help_of(g: &GroupDef) -> String {
    let group = g.name;
    let mut lines = vec![g.intro.to_string()];
    for d in actions_of(group) {
        let note = match d.gate {
            super::Gate::Confirm | super::Gate::AlwaysConfirm => " (the user confirms in unimux)",
            _ => "",
        };
        lines.push(format!("{}{note}", signature(d)));
    }
    if group == "dashboard" {
        lines.push(CARDS_HELP.to_string());
    }
    if group == "workflows" {
        lines.push(STEPS_HELP.to_string());
    }
    if group == "agents" {
        lines.push(AGENTS_HELP.to_string());
    }
    if group == "waits" {
        lines.push(WAITS_HELP.to_string());
    }
    if group == CHAT_GROUP {
        lines.push(CHAT_HELP.to_string());
    }
    lines.push(format!("A denied confirmation returns {{\"denied\":true}}: tell the user, do not retry. Example: {}", g.example));
    lines.join("\n")
}
