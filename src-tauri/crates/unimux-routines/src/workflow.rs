//! Workflows: lists of steps with conditions, branches and approvals. The JSON shapes are mirrored in `src/shared/workflows.ts`.

use crate::condition::{is_variable_name, parse_condition};
use crate::model::ScriptRef;
use crate::outputs::{parse_outputs, value_text};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashSet};
use unimux_core::utf16::js_trim;

const MAX_STEPS: usize = 100;
/// Branches inside branches.
const MAX_NESTING: usize = 4;

// Polish keys of `src/shared/orchestrationMessages.ts`.
const NO_NAME: &str = "Nazwa jest wymagana.";
const NO_PROMPT: &str = "Polecenie jest wymagane.";
const NO_TARGET: &str = "Wybierz agenta albo profil CLI.";
const NO_SCRIPT: &str = "Skrypt jest wymagany.";
const SAME_ID: &str = "Każdy krok musi mieć inny identyfikator.";
const TOO_MANY_STEPS: &str = "Przepływ pracy może mieć najwyżej 100 kroków.";
const TOO_DEEP: &str = "Rozgałęzienia można zagnieździć najwyżej 4 razy.";
const BAD_CONDITION: &str = "Niepoprawny warunek.";
const BAD_OUTPUTS: &str = "Niepoprawna lista odpowiedzi (nazwa: typ).";
const BAD_VARIABLE: &str = "Niepoprawna nazwa zmiennej.";
const CELL_OUTPUTS: &str = "Kroki dla komórki CLI nie mają typowanych odpowiedzi.";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Workflow {
    pub id: String,
    pub name: String,
    pub project_id: String,
    /// 0 until it is saved for the first time.
    #[serde(default)]
    pub version: u32,
    pub steps: Vec<Step>,
    #[serde(default)]
    pub trigger: Trigger,
    /// The variables a run is asked for at its start.
    #[serde(default)]
    pub inputs: Vec<String>,
    /// Its runs work in the folder of the project, also while another run is open there: never in a worktree, which has only
    /// what is committed.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub in_project_folder: bool,
    #[serde(default)]
    pub updated_at: i64,
    /// Where the user put the steps on the canvas, by the id of the step or [`TRIGGER_PLACE`]; the others lie where the canvas
    /// puts them. Says nothing about the runs, so a change of it is no new version.
    #[serde(default, deserialize_with = "places", skip_serializing_if = "BTreeMap::is_empty")]
    pub layout: BTreeMap<String, Place>,
}

/// The trigger in [`Workflow::layout`].
pub const TRIGGER_PLACE: &str = "trigger";

/// A place on the canvas, in whole pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Place {
    pub x: i32,
    pub y: i32,
}

/// Leaves out what is no place and never fails: a broken place must not cost the workflow. Rounds like `normalizeLayout` of
/// `src/shared/workflows.ts`.
fn places<'de, D: Deserializer<'de>>(from: D) -> Result<BTreeMap<String, Place>, D::Error> {
    let raw = Value::deserialize(from)?;
    let whole = |value: &Value| {
        let whole = (value.as_f64()? + 0.5).floor();
        (f64::from(i32::MIN)..=f64::from(i32::MAX)).contains(&whole).then_some(whole as i32)
    };
    let place = |raw: &Value| Some(Place { x: whole(&raw["x"])?, y: whole(&raw["y"])? });
    Ok(raw.as_object().into_iter().flatten().filter_map(|(id, raw)| Some((id.clone(), place(raw)?))).collect())
}

/// "manual", "routine:<id>" or "wait:<name>" in JSON.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub enum Trigger {
    #[default]
    Manual,
    Routine(String),
    Wait(String),
}

impl From<Trigger> for String {
    fn from(trigger: Trigger) -> String {
        match trigger {
            Trigger::Manual => "manual".into(),
            Trigger::Routine(id) => format!("routine:{id}"),
            Trigger::Wait(name) => format!("wait:{name}"),
        }
    }
}

impl TryFrom<String> for Trigger {
    type Error = String;

    fn try_from(text: String) -> Result<Trigger, String> {
        match text.split_once(':') {
            None if text == "manual" => Ok(Trigger::Manual),
            Some(("routine", id)) if !js_trim(id).is_empty() => Ok(Trigger::Routine(id.into())),
            Some(("wait", name)) if !js_trim(name).is_empty() => Ok(Trigger::Wait(name.into())),
            _ => Err(format!("unknown trigger \"{text}\"")),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Step {
    /// `outputs` declares the typed answers, see [`parse_outputs`].
    Prompt {
        id: String,
        #[serde(default)]
        title: String,
        target: PromptTarget,
        template: String,
        #[serde(default)]
        outputs: String,
    },
    /// False ends the run.
    Condition {
        id: String,
        #[serde(default)]
        title: String,
        expr: String,
    },
    /// The user decides; a rejection ends the run.
    Approval {
        id: String,
        #[serde(default)]
        title: String,
        text: String,
    },
    Notify {
        id: String,
        #[serde(default)]
        title: String,
        text: String,
    },
    /// `output` names the variable that takes the last line of the script's output.
    Script {
        id: String,
        #[serde(default)]
        title: String,
        script: ScriptRef,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        output: Option<String>,
    },
    Branch {
        id: String,
        #[serde(default)]
        title: String,
        expr: String,
        #[serde(default)]
        then_steps: Vec<Step>,
        #[serde(default)]
        else_steps: Vec<Step>,
    },
}

impl Step {
    pub fn id(&self) -> &str {
        match self {
            Step::Prompt { id, .. }
            | Step::Condition { id, .. }
            | Step::Approval { id, .. }
            | Step::Notify { id, .. }
            | Step::Script { id, .. }
            | Step::Branch { id, .. } => id,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum PromptTarget {
    Agent { agent_ref: String },
    Cell { profile_id: String },
}

/// Puts the variables into `{{name}}`. A name without a variable stays as written, and what a variable brings in is not
/// searched for names again.
pub fn render_template(template: &str, vars: &BTreeMap<String, Value>) -> String {
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(at) = rest.find("{{") {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        if let Some((value, after)) = placeholder(rest, vars) {
            out.push_str(&value_text(value));
            rest = after;
        } else {
            // Only one brace: `{{{name}}}` is a value in braces.
            out.push('{');
            rest = &rest[1..];
        }
    }
    out + rest
}

/// Whether [`render_template`] would put `value` for `{{name}}` into the template.
pub(crate) fn mentions(template: &str, name: &str, value: &Value) -> bool {
    let only = BTreeMap::from([(name.to_string(), value.clone())]);
    template.char_indices().any(|(at, _)| placeholder(&template[at..], &only).is_some())
}

/// The variable of the `{{name}}` that `text` starts with, and what follows it.
fn placeholder<'a, 'v>(text: &'a str, vars: &'v BTreeMap<String, Value>) -> Option<(&'v Value, &'a str)> {
    let (name, after) = place(text)?;
    Some((vars.get(name)?, after))
}

fn place(text: &str) -> Option<(&str, &str)> {
    let inner = text.strip_prefix("{{")?.trim_start_matches(' ');
    let end = inner.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))?;
    let after = inner[end..].trim_start_matches(' ').strip_prefix("}}")?;
    Some((&inner[..end], after))
}

/// The variables that `step` itself reads; those of the steps inside a branch are theirs.
pub(crate) fn variables_of(step: &Step) -> BTreeSet<String> {
    match step {
        Step::Prompt { template: text, .. } | Step::Approval { text, .. } | Step::Notify { text, .. } => {
            let names = text.match_indices('{').filter_map(|(at, _)| place(&text[at..]));
            names.map(|(name, _)| name).filter(|name| is_variable_name(name)).map(str::to_string).collect()
        }
        // One that cannot be read fails with its reason when it is tried.
        Step::Condition { expr, .. } | Step::Branch { expr, .. } => {
            parse_condition(expr).map(|condition| condition.variables()).unwrap_or_default()
        }
        Step::Script { .. } => BTreeSet::new(),
    }
}

/// `Err` is a Polish message key.
pub fn validate_workflow(w: &Workflow) -> Result<(), String> {
    check(!is_blank(&w.name), NO_NAME)?;
    check(w.inputs.iter().all(|name| is_variable_name(name)), BAD_VARIABLE)?;
    validate_steps(&w.steps, 0, &mut HashSet::new())?;
    Ok(())
}

fn check(ok: bool, key: &'static str) -> Result<(), &'static str> {
    if ok { Ok(()) } else { Err(key) }
}

fn is_blank(text: &str) -> bool {
    js_trim(text).is_empty()
}

fn validate_steps<'a>(steps: &'a [Step], nesting: usize, ids: &mut HashSet<&'a str>) -> Result<(), &'static str> {
    check(nesting <= MAX_NESTING, TOO_DEEP)?;
    for step in steps {
        check(!is_blank(step.id()) && ids.insert(step.id()), SAME_ID)?;
        check(ids.len() <= MAX_STEPS, TOO_MANY_STEPS)?;
        match step {
            Step::Prompt { target, template, outputs, .. } => {
                check(!is_blank(template), NO_PROMPT)?;
                let (PromptTarget::Agent { agent_ref: target_id } | PromptTarget::Cell { profile_id: target_id }) = target;
                check(!is_blank(target_id), NO_TARGET)?;
                check(is_blank(outputs) || matches!(target, PromptTarget::Agent { .. }), CELL_OUTPUTS)?;
                check(parse_outputs(outputs).is_ok(), BAD_OUTPUTS)?;
            }
            Step::Condition { expr, .. } => check(parse_condition(expr).is_ok(), BAD_CONDITION)?,
            Step::Script { script, output, .. } => {
                check(script.argv.first().is_some_and(|program| !is_blank(program)) && !is_blank(&script.project_id), NO_SCRIPT)?;
                check(output.as_deref().is_none_or(is_variable_name), BAD_VARIABLE)?;
            }
            Step::Branch { expr, then_steps, else_steps, .. } => {
                check(parse_condition(expr).is_ok(), BAD_CONDITION)?;
                check(nesting < MAX_NESTING, TOO_DEEP)?;
                validate_steps(then_steps, nesting + 1, ids)?;
                validate_steps(else_steps, nesting + 1, ids)?;
            }
            Step::Approval { .. } | Step::Notify { .. } => {}
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn wf(steps: Vec<Step>) -> Workflow {
        Workflow {
            id: "w".into(),
            name: "Release".into(),
            project_id: "p".into(),
            version: 1,
            steps,
            trigger: Trigger::Manual,
            inputs: vec![],
            in_project_folder: false,
            updated_at: 0,
            layout: BTreeMap::new(),
        }
    }

    #[test]
    fn the_layout_comes_back_and_a_broken_place_costs_nothing_else() {
        let plain = serde_json::to_value(wf(vec![])).unwrap();
        assert!(plain.get("layout").is_none());
        let read = |layout: Value| {
            let mut raw = plain.clone();
            raw["layout"] = layout;
            serde_json::to_value(serde_json::from_value::<Workflow>(raw).unwrap()).unwrap()
        };
        let whole = json!({ "a": { "x": -40, "y": 0 }, "trigger": { "x": 1, "y": 2 } });
        assert_eq!(read(whole.clone())["layout"], whole);
        let mixed =
            json!({ "a": { "x": 1.5, "y": -1.5, "z": 3 }, "b": { "x": "1", "y": 2 }, "c": 5, "d": { "x": 1e12, "y": 0 } });
        assert_eq!(read(mixed)["layout"], json!({ "a": { "x": 2, "y": -1 } }));
        assert!([json!(null), json!([]), json!("x"), json!({})].into_iter().all(|raw| read(raw) == plain));
    }

    fn notify(id: &str) -> Step {
        Step::Notify { id: id.into(), title: "t".into(), text: "x".into() }
    }

    fn branch(id: &str, then_steps: Vec<Step>, else_steps: Vec<Step>) -> Step {
        Step::Branch { id: id.into(), title: "t".into(), expr: "ok".into(), then_steps, else_steps }
    }

    fn step(value: Value) -> Step {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn trigger_json_and_validation() {
        assert_eq!(serde_json::to_value(Trigger::Routine("r1".into())).unwrap(), json!("routine:r1"));
        assert_eq!(serde_json::from_value::<Trigger>(json!("wait:deploy")).unwrap(), Trigger::Wait("deploy".into()));
        let dup = wf(vec![notify("a"), notify("a")]);
        assert_eq!(validate_workflow(&dup), Err("Każdy krok musi mieć inny identyfikator.".into()));
        let cell_outputs = wf(vec![Step::Prompt {
            id: "p".into(),
            title: "t".into(),
            target: PromptTarget::Cell { profile_id: "claude".into() },
            template: "x".into(),
            outputs: "a: text".into(),
        }]);
        assert_eq!(validate_workflow(&cell_outputs), Err("Kroki dla komórki CLI nie mają typowanych odpowiedzi.".into()));
        assert_eq!(
            render_template(
                "Fix {{title}} in {{files}} {{nope}}",
                &[("title".to_string(), json!("login")), ("files".to_string(), json!(["a", "b"]))].into()
            ),
            "Fix login in a, b {{nope}}"
        );
    }

    #[test]
    fn triggers() {
        for text in ["manual", "routine:r1", "wait:a:b"] {
            let trigger: Trigger = serde_json::from_value(json!(text)).unwrap();
            assert_eq!(serde_json::to_value(trigger).unwrap(), text);
        }
        for text in ["", "manual:", "routine", "routine:", "wait: ", "cron:x"] {
            assert!(serde_json::from_value::<Trigger>(json!(text)).is_err(), "{text}");
        }
    }

    #[test]
    fn json_shape() {
        let written = json!({
            "id": "w", "name": "W", "projectId": "p", "version": 3, "trigger": "manual", "inputs": ["branch"], "updatedAt": 5,
            "steps": [
                {"kind": "prompt", "id": "a", "title": "A", "target": {"kind": "agent", "agentRef": "builtin:claude"}, "template": "x", "outputs": ""},
                {"kind": "branch", "id": "b", "title": "B", "expr": "ok",
                 "thenSteps": [{"kind": "script", "id": "c", "title": "C", "script": {"argv": ["node", "c.js"], "projectId": "p"}, "output": "last"}],
                 "elseSteps": [{"kind": "prompt", "id": "d", "title": "D", "target": {"kind": "cell", "profileId": "claude"}, "template": "y", "outputs": ""}]},
                {"kind": "condition", "id": "e", "title": "E", "expr": "ok"},
                {"kind": "approval", "id": "f", "title": "F", "text": "go?"}
            ]
        });
        let workflow: Workflow = serde_json::from_value(written.clone()).unwrap();
        assert_eq!(serde_json::to_value(&workflow).unwrap(), written);
        let in_folder = Workflow { in_project_folder: true, ..workflow.clone() };
        assert_eq!(serde_json::to_value(&in_folder).unwrap()["inProjectFolder"], true);
        assert_eq!(validate_workflow(&workflow), Ok(()));
        let least: Workflow = serde_json::from_value(json!({"id": "w", "name": "W", "projectId": "p", "steps": []})).unwrap();
        assert_eq!((least.version, &least.trigger, validate_workflow(&least)), (0, &Trigger::Manual, Ok(())));
    }

    #[test]
    fn what_a_broken_workflow_is_told() {
        let prompt = |target: Value, template: &str, outputs: &str| {
            step(json!({"kind": "prompt", "id": "a", "target": target, "template": template, "outputs": outputs}))
        };
        let agent = json!({"kind": "agent", "agentRef": "builtin:claude"});
        let script = |argv: Value, output: Value| {
            step(json!({"kind": "script", "id": "a", "script": {"argv": argv, "projectId": "p"}, "output": output}))
        };
        for (step, key) in [
            (notify(" "), SAME_ID),
            (branch("a", vec![notify("a")], vec![]), SAME_ID),
            (branch("a", vec![notify("b")], vec![notify("b")]), SAME_ID),
            (step(json!({"kind": "condition", "id": "a", "expr": "x >"})), BAD_CONDITION),
            (step(json!({"kind": "branch", "id": "a", "expr": ""})), BAD_CONDITION),
            (prompt(agent.clone(), " ", ""), NO_PROMPT),
            (prompt(json!({"kind": "agent", "agentRef": ""}), "x", ""), NO_TARGET),
            (prompt(agent, "x", "a: colour"), BAD_OUTPUTS),
            (script(json!([]), Value::Null), NO_SCRIPT),
            (script(json!(["node"]), json!("my value")), BAD_VARIABLE),
        ] {
            assert_eq!(validate_workflow(&wf(vec![step.clone()])), Err(key.into()), "{step:?}");
        }
        assert_eq!(validate_workflow(&Workflow { name: " ".into(), ..wf(vec![]) }), Err(NO_NAME.into()));
        assert_eq!(validate_workflow(&Workflow { inputs: vec!["a-b".into()], ..wf(vec![]) }), Err(BAD_VARIABLE.into()));
    }

    #[test]
    fn size_limits_count_the_steps_of_branches() {
        let many = |from: usize, to: usize| (from..to).map(|i| notify(&format!("n{i}"))).collect::<Vec<_>>();
        let sized = |last: usize| wf([vec![branch("b", many(0, 40), many(40, 80))], many(80, last)].concat());
        assert_eq!(validate_workflow(&sized(99)), Ok(()));
        assert_eq!(validate_workflow(&sized(100)), Err(TOO_MANY_STEPS.into()));
        let nested =
            |levels: usize| wf(vec![(0..levels).fold(notify("n"), |inner, i| branch(&format!("b{i}"), vec![], vec![inner]))]);
        assert_eq!(validate_workflow(&nested(4)), Ok(()));
        assert_eq!(validate_workflow(&nested(5)), Err(TOO_DEEP.into()));
    }

    #[test]
    fn templates() {
        let vars: BTreeMap<String, Value> =
            [("a", json!("{{b}}")), ("b", json!("B")), ("yes", json!(true)), ("none", Value::Null), ("n", json!(2.0))]
                .map(|(name, value)| (name.to_string(), value))
                .into();
        for (template, want) in [
            ("{{a}}", "{{b}}"),
            ("{{ b }}{{b}}", "BB"),
            ("{{{b}}}", "{B}"),
            ("{{ {{b}} }}", "{{ B }}"),
            ("[{{none}}] {{yes}} {{n}}", "[] yes 2"),
            ("{{b", "{{b"),
            ("{{b}", "{{b}"),
            ("{{}} żółć {{b}}", "{{}} żółć B"),
        ] {
            assert_eq!(render_template(template, &vars), want);
        }
    }
}
