//! `skills`: the skills of the user and of the projects over the commands of the page of the agents and skills (`skills:*`). An agent gives and
//! gets the description and the instructions of a skill; the rest of its frontmatter stays as it is. A skill is text that other
//! agents follow without another question, so the user agrees to every one that is written or turned on, with the text in front of
//! them. Settings > Agents may turn that question off for the caller's own project only.

use std::sync::Arc;

use serde::Deserialize;
use serde_json::{Map, Value, json};
use unimux_catalog::{
    CatalogProblem, CatalogStore, ProblemCode, SkillEntry, SkillScope, frontmatter, parse_skill_ref, skill_ref,
};
use unimux_mcp::apptools::Gate;
use unimux_mcp::apptools::registry::{
    CONFIRM_SKILL_CREATE, CONFIRM_SKILL_CREATE_USER, CONFIRM_SKILL_ENABLE, CONFIRM_SKILL_ENABLE_OUTSIDE, CONFIRM_SKILL_UPDATE,
    CONFIRM_SKILL_UPDATE_OUTSIDE, CONFIRM_SKILL_UPDATE_SHARED,
};
use unimux_mcp::{AppCall, ConfirmText, OpError};

use super::caller::caller_of;
use super::git::project_of;
use super::{AppBridge, not_implemented};

const NO_PROJECT: &str = "You have no project. Use scope user, or ask the user to add a project.";
const NO_FOLDER: &str = "Your project has no folder on this computer. Use scope user.";
const NOTHING: &str = "Give description, body or both.";
const BROKEN: &str = "The SKILL.md of this skill is broken; the user can repair it in unimux, on the page \"Agents and skills\".";
const NO_BIN: &str = "The bin of the computer did not take the skill, so nothing was deleted. The user can delete it in unimux.";
const CHANGED: &str = "The skill changed meanwhile. Read it again.";
const DESCRIPTION: &str = "description must have 1 to 1024 characters.";
const DESCRIPTION_MAX: usize = 1024;

pub async fn run(bridge: Arc<AppBridge>, call: AppCall) -> Result<Value, OpError> {
    let skill = arg(&call, "skillRef").unwrap_or_default();
    match call.action.as_str() {
        "list" => list(&bridge, &call).await,
        "read" => {
            let (entry, text) = read(&bridge, skill).await?;
            let mut view = view(&entry);
            view["body"] = json!(frontmatter::split(&text).map_or(text, |file| tidy(&file.body)));
            Ok(view)
        }
        "create" => create(&bridge, &call).await,
        "update" => update(&bridge, &call, skill).await,
        "enable" | "disable" => {
            let enabled = call.action == "enable";
            let mut shown = None;
            let (gate, key) = match in_own_project(&bridge, &call, skill).await {
                true => (Gate::Confirm, CONFIRM_SKILL_ENABLE),
                false => (Gate::AlwaysConfirm, CONFIRM_SKILL_ENABLE_OUTSIDE),
            };
            if enabled {
                let (entry, text) = read(&bridge, skill).await?;
                if entry.hash.is_empty() {
                    // Too large to read, so there is nothing to show.
                    return Err(OpError::message(BROKEN));
                }
                if !entry.enabled {
                    let question = ConfirmText::new(key, named(&bridge, skill).await?);
                    shown = Some((question.with_diff(CatalogStore::text_diff("", &text)), text));
                }
            }
            let (question, text) = shown.unzip();
            if !bridge.ask_if(&call, gate, question).await? {
                return Ok(json!({ "denied": true }));
            }
            if let Some(text) = text
                && read(&bridge, skill).await?.1 != text
            {
                return Err(OpError::message(CHANGED));
            }
            checked(bridge.core("skills:setEnabled", vec![json!(skill), json!(enabled)]).await?, skill)?;
            Ok(json!({ "skillRef": skill, "enabled": enabled }))
        }
        "delete" => {
            let (entry, _) = read(&bridge, skill).await?;
            checked(bridge.core("skills:remove", vec![json!(skill), json!(entry.hash)]).await?, skill)?;
            Ok(json!({ "deleted": true, "skillRef": skill }))
        }
        _ => Err(not_implemented()),
    }
}

/// What the dialog and Activity call a skill: its name, with the project of a project's skill (the user may have one of the
/// same name). A skill that is not there is refused before the user is asked about it.
pub async fn named(bridge: &AppBridge, skill: &str) -> Result<String, OpError> {
    let answer = bridge.core("skills:read", vec![json!(skill)]).await?;
    let Some((_, project, name)) = parse_skill_ref(skill).filter(|_| answer["code"] != "notFound") else {
        return Err(not_found(skill));
    };
    let state = bridge.state();
    let project = project.and_then(|id| project_of(&state, &id)?.get("name")?.as_str().map(str::to_string));
    Ok(project.map_or(name.clone(), |project| format!("{name} ({project})")))
}

fn arg<'a>(call: &'a AppCall, key: &str) -> Option<&'a str> {
    call.args.get(key).and_then(Value::as_str)
}

fn not_found(skill: &str) -> OpError {
    OpError::message(format!("Skill not found: {skill}. Skill refs come from skills list."))
}

fn exists(skill: &str) -> OpError {
    OpError::message(format!("{skill} exists already (it may be turned off)."))
}

fn check_description(description: &str) -> Result<(), OpError> {
    let fits = !description.is_empty() && description.chars().count() <= DESCRIPTION_MAX;
    if fits { Ok(()) } else { Err(OpError::message(DESCRIPTION)) }
}

/// The fields of a `CatalogResult`; its refusal in words the agent can act on.
fn checked(answer: Value, skill: &str) -> Result<Value, OpError> {
    if answer["ok"] == true {
        return Ok(answer);
    }
    Err(match answer["code"].as_str().unwrap_or_default() {
        "notFound" => not_found(skill),
        "exists" => exists(skill),
        "conflict" => OpError::message(CHANGED),
        "invalid" => {
            let problems = Vec::<CatalogProblem>::deserialize(&answer["problems"]).unwrap_or_default();
            OpError::message(problems.first().map_or(BROKEN.to_string(), problem))
        }
        "readOnly" => OpError::message(BROKEN),
        "noBin" => OpError::message(NO_BIN),
        _ => OpError::message("The files of the skill could not be changed."),
    })
}

fn problem(problem: &CatalogProblem) -> String {
    match problem.code {
        ProblemCode::NameFormat => {
            format!("{} is no skill name: use lower-case letters, digits and single hyphens, at most 64.", problem.detail)
        }
        ProblemCode::DescriptionLength => DESCRIPTION.into(),
        ProblemCode::TooLarge => "The skill is too large (at most 1 MB).".into(),
        _ => BROKEN.into(),
    }
}

async fn read(bridge: &AppBridge, skill: &str) -> Result<(SkillEntry, String), OpError> {
    let mut answer = checked(bridge.core("skills:read", vec![json!(skill)]).await?, skill)?;
    let text = answer["text"].as_str().unwrap_or_default().to_string();
    Ok((entry_of(answer["entry"].take())?, text))
}

fn entry_of(entry: Value) -> Result<SkillEntry, OpError> {
    serde_json::from_value(entry).map_err(|_| OpError::message("The skill could not be read."))
}

/// A skill as agents see it: no file paths and no copies.
fn view(entry: &SkillEntry) -> Value {
    let mut view = json!({
        "skillRef": entry.skill_ref,
        "name": entry.name,
        "scope": entry.scope,
        "description": entry.description,
        "enabled": entry.enabled,
    });
    if !entry.used_by.is_empty() {
        view["usedBy"] = json!(entry.used_by);
    }
    if !entry.problems.is_empty() {
        view["problems"] = entry.problems.iter().map(|p| json!(p.code)).collect();
    }
    view
}

async fn own_project(bridge: &AppBridge, call: &AppCall) -> Option<String> {
    caller_of(bridge, &call.cell).await?.project_id
}

/// Whether the skill belongs to the project of the caller: there it works for its own project, everywhere else for others.
async fn in_own_project(bridge: &AppBridge, call: &AppCall, skill: &str) -> bool {
    let project = parse_skill_ref(skill).and_then(|(_, project, _)| project);
    project.is_some() && project == own_project(bridge, call).await
}

/// The project of `projectId`, by default the caller's.
pub(super) async fn project_arg(bridge: &AppBridge, call: &AppCall) -> Result<Option<String>, OpError> {
    match arg(call, "projectId").filter(|id| !id.is_empty() && *id != "current") {
        Some(id) if project_of(&bridge.state(), id).is_none() => {
            Err(OpError::message(format!("Project {id} not found. Project IDs come from projects list.")))
        }
        Some(id) => Ok(Some(id.to_string())),
        None => Ok(own_project(bridge, call).await),
    }
}

/// The user's skills and those of the project named, by default the caller's.
async fn list(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let project = project_arg(bridge, call).await?;
    let entries = bridge.core("skills:list", vec![json!(project)]).await?;
    let entries: Vec<SkillEntry> = serde_json::from_value(entries).unwrap_or_default();
    Ok(json!({ "skills": entries.iter().map(view).collect::<Vec<_>>() }))
}

/// Instructions without the empty lines around them.
fn tidy(body: &str) -> String {
    body.replace("\r\n", "\n").trim_start_matches('\n').trim_end().to_string()
}

/// A `SKILL.md` as the page of the agents and skills lays it out.
fn file_text(keys: &Map<String, Value>, body: &str) -> String {
    frontmatter::join(keys, &format!("\n{body}\n"))
}

async fn create(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let (name, description) = (arg(call, "name").unwrap_or_default(), arg(call, "description").unwrap_or_default().trim());
    let new_ref = match arg(call, "scope") {
        Some("user") => skill_ref(SkillScope::User, None, name),
        _ => {
            let project = own_project(bridge, call).await.ok_or_else(|| OpError::message(NO_PROJECT))?;
            let state = bridge.state();
            if project_of(&state, &project).is_some_and(|p| p["path"].as_str().unwrap_or_default().is_empty()) {
                return Err(OpError::message(NO_FOLDER));
            }
            skill_ref(SkillScope::Project, Some(&project), name)
        }
    };
    if parse_skill_ref(&new_ref).is_none() {
        return Err(OpError::message(problem(&CatalogProblem::new(ProblemCode::NameFormat, Some("name"), name))));
    }
    let keys = [("name", name), ("description", description)].map(|(key, value)| (key.to_string(), json!(value)));
    let text = file_text(&keys.into_iter().collect(), &tidy(arg(call, "body").unwrap_or_default()));
    // What the save would refuse is refused before the user is asked.
    check_description(description)?;
    if bridge.core("skills:read", vec![json!(new_ref)]).await?["code"] != "notFound" {
        return Err(exists(&new_ref));
    }
    let (gate, key) = match in_own_project(bridge, call, &new_ref).await {
        true => (Gate::Confirm, CONFIRM_SKILL_CREATE),
        false => (Gate::AlwaysConfirm, CONFIRM_SKILL_CREATE_USER),
    };
    let question = ConfirmText::new(key, name).with_diff(CatalogStore::text_diff("", &text));
    if !bridge.ask_text(call, gate, question).await? {
        return Ok(json!({ "denied": true }));
    }
    let answer = bridge.core("skills:save", vec![json!(new_ref), json!(text), Value::Null]).await?;
    if answer["code"] == "notFound" {
        return Err(OpError::message(NO_FOLDER));
    }
    Ok(view(&entry_of(checked(answer, &new_ref)?["entry"].take())?))
}

/// How [`update`] asks: about a skill outside the caller's project, one that another agent uses too, or any other.
async fn update_gate(bridge: &AppBridge, call: &AppCall, skill: &str, entry: &SkillEntry) -> (Gate, &'static str) {
    let own = caller_of(bridge, &call.cell).await.and_then(|c| c.agent_ref);
    if !in_own_project(bridge, call, skill).await {
        (Gate::AlwaysConfirm, CONFIRM_SKILL_UPDATE_OUTSIDE)
    } else if entry.used_by.iter().any(|agent| Some(agent) != own.as_ref()) {
        (Gate::Confirm, CONFIRM_SKILL_UPDATE_SHARED)
    } else {
        (Gate::Confirm, CONFIRM_SKILL_UPDATE)
    }
}

/// The gate of the question that [`create`], [`update`] or `enable` asks about this call, if it asks one.
pub(super) async fn asks_itself(bridge: &AppBridge, call: &AppCall) -> Option<Gate> {
    let gate = |is_own| if is_own { Gate::Confirm } else { Gate::AlwaysConfirm };
    if call.action == "create" {
        return Some(gate(arg(call, "scope") != Some("user")));
    }
    let skill = arg(call, "skillRef").unwrap_or_default();
    let (entry, _) = read(bridge, skill).await.ok()?;
    match call.action.as_str() {
        "update" => Some(update_gate(bridge, call, skill, &entry).await.0),
        _ => (!entry.enabled).then_some(gate(in_own_project(bridge, call, skill).await)),
    }
}

/// Writes a new description or new instructions when the user agrees, with the change in front of them; the hash makes sure that nothing else was changed
/// meanwhile.
async fn update(bridge: &AppBridge, call: &AppCall, skill: &str) -> Result<Value, OpError> {
    let (new_description, new_body) = (arg(call, "description").map(str::trim), arg(call, "body").map(tidy));
    if new_description.is_none() && new_body.is_none() {
        return Err(OpError::message(NOTHING));
    }
    let (entry, text) = read(bridge, skill).await?;
    let mut file = frontmatter::split(&text).map_err(|_| OpError::message(BROKEN))?;
    if entry.problems.iter().any(|p| matches!(p.code, ProblemCode::NameMismatch | ProblemCode::InvalidFrontmatter)) {
        return Err(OpError::message(BROKEN));
    }
    // What the save would refuse is refused before the user is asked.
    let description = new_description.unwrap_or(&entry.description);
    check_description(description)?;
    let body = new_body.filter(|body| *body != tidy(&file.body));
    let next = if description != entry.description {
        file.keys.insert("description".into(), json!(description));
        body.map_or_else(|| frontmatter::join(&file.keys, &file.body), |body| file_text(&file.keys, &body))
    } else {
        // The frontmatter stays as its author wrote it, comments and all.
        let Some(body) = body else {
            let agreed = bridge.ask_if(call, Gate::Confirm, None).await?;
            return Ok(if agreed { view(&entry) } else { json!({ "denied": true }) });
        };
        match text.strip_suffix(file.body.as_str()) {
            Some(head) => format!("{head}\n{body}\n"),
            None => file_text(&file.keys, &body),
        }
    };

    let (gate, key) = update_gate(bridge, call, skill, &entry).await;
    let question = ConfirmText::new(key, named(bridge, skill).await?).with_diff(CatalogStore::text_diff(&text, &next));
    if !bridge.ask_text(call, gate, question).await? {
        return Ok(json!({ "denied": true }));
    }
    let answer = bridge.core("skills:save", vec![json!(skill), json!(next), json!(entry.hash)]).await?;
    Ok(view(&entry_of(checked(answer, skill)?["entry"].take())?))
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use unimux_core::dev_overrides::DevOverrides;
    use unimux_mcp::AppActions;
    use unimux_mcp::apptools::{APP_ACTIONS, find};

    use super::*;
    use crate::chat_wiring::tests::{TestContext, test_context_with};
    use crate::mcp_app::tests::{Sent, bridge_over, call, last, sent_event, state};

    struct Lab {
        ctx: TestContext,
        bridge: Arc<AppBridge>,
        sent: Sent,
        root: PathBuf,
    }

    /// The cell `plain` runs the agent `unimux:builder` in the project `p`, whose folder is there.
    fn lab() -> Lab {
        let ctx = test_context_with(DevOverrides::default(), state());
        let root = ctx.data_dir.join("zażółć gęślą");
        std::fs::create_dir_all(&root).unwrap();
        change(&ctx, |s| {
            s["projects"][0]["path"] = json!(root);
            s["projects"][0]["tabs"][0]["cells"][0]["agentRef"] = json!("unimux:builder");
        });
        let (bridge, sent) = bridge_over(&ctx, &[crate::commands::catalog::register]);
        Lab { ctx, bridge, sent, root }
    }

    fn change(ctx: &TestContext, f: impl Fn(&mut Value)) {
        let next = |s: &Value| {
            let mut s = s.clone();
            f(&mut s);
            Ok(s)
        };
        ctx.state.change(next, None, false).unwrap();
    }

    /// An agent of the unimux folder that names the skills.
    fn write_agent(lab: &Lab, name: &str, skills: &str) {
        let dir = lab.ctx.data_dir.join("agents");
        std::fs::create_dir_all(&dir).unwrap();
        let text = format!("---\nname: {name}\ndescription: Works.\nunimux:\n  skills: [{skills}]\n---\nWork.\n");
        std::fs::write(dir.join(format!("{name}.md")), text).unwrap();
    }

    async fn run(lab: &Lab, args: Value) -> Result<Value, OpError> {
        let call = call("skills", args["action"].as_str().unwrap(), args.clone());
        let def = find("skills", &call.action).expect("the action is registered");
        lab.bridge.run(call, def).await
    }

    /// Runs an action that asks: the question and the outcome after `allow`.
    async fn asked(lab: &Lab, args: Value, allow: bool) -> (Value, Result<Value, OpError>) {
        lab.sent.lock().clear();
        let answer = async {
            let question = sent_event(&lab.sent, "mcp:confirm").await;
            lab.bridge.dialogs.answer_confirm(question["id"].as_str().unwrap(), allow);
            question
        };
        let (result, question) = tokio::join!(run(lab, args), answer);
        (question, result)
    }

    fn lint(lab: &Lab) -> PathBuf {
        lab.root.join(".claude/skills/lint/SKILL.md")
    }

    /// A skill `lint` of the project with a comment in its frontmatter.
    const LINT: &str = "---\nname: lint # ours\ndescription: Lints.\nallowed-tools: Read\n---\n\nold line\n";
    const LINT_REF: &str = "project:p:lint";

    fn write_lint(lab: &Lab) {
        std::fs::create_dir_all(lint(lab).parent().unwrap()).unwrap();
        std::fs::write(lint(lab), LINT).unwrap();
    }

    #[tokio::test]
    async fn skills_create_defaults_to_the_callers_project() {
        let lab = lab();
        let args = json!({ "action": "create", "name": "run-checks", "description": " Use: before a commit ", "body": "\n1. Test\r\n2. Lint\n\n" });
        let (question, made) = asked(&lab, args.clone(), true).await;
        assert_eq!((&question["actionKey"], &question["target"]), (&json!(CONFIRM_SKILL_CREATE), &json!("run-checks")));
        assert!(question["diff"].as_str().unwrap().contains("\n+1. Test\n+2. Lint\n"), "{question}");
        lab.sent.lock().clear();
        assert_eq!(
            made.unwrap(),
            json!({ "skillRef": "project:p:run-checks", "name": "run-checks", "scope": "project",
                "description": "Use: before a commit", "enabled": true })
        );
        let file = std::fs::read_to_string(lab.root.join(".claude/skills/run-checks/SKILL.md")).unwrap();
        assert_eq!(file, "---\nname: run-checks\ndescription: 'Use: before a commit'\n---\n\n1. Test\n2. Lint\n");
        assert!(run(&lab, args.clone()).await.unwrap_err().describe().contains("exists already"));

        for (key, value, words) in [("name", "Run Checks", "no skill name"), ("description", " ", "1 to 1024")] {
            let mut bad = args.clone();
            bad["name"] = json!("other");
            bad[key] = json!(value);
            let error = run(&lab, bad).await.unwrap_err().describe();
            assert!(error.contains(words), "{error}");
        }
        change(&lab.ctx, |s| s["projects"][0]["path"] = json!(""));
        assert_eq!(run(&lab, args).await, Err(OpError::message(NO_FOLDER)));
        assert!(last(&lab.sent, "mcp:confirm").is_none());
    }

    /// A skill of the user or of another project reaches agents the caller has nothing to do with: asked with the whole
    /// change, also with the questions of Settings > Agents turned off.
    #[tokio::test]
    async fn skills_outside_the_own_project_always_ask_with_a_diff() {
        let lab = lab();
        let other = lab.ctx.data_dir.join("other");
        std::fs::create_dir_all(&other).unwrap();
        change(&lab.ctx, |s| {
            s["settings"]["agentToolsConfirm"] = json!(false);
            s["projects"].as_array_mut().unwrap().push(json!({ "id": "q", "name": "Other", "path": other, "tabs": [] }));
        });
        let denied = Ok(json!({ "denied": true }));
        let file = lab.ctx.data_dir.join("home/.claude/skills/run-checks/SKILL.md");
        let create = json!({ "action": "create", "name": "run-checks", "description": "Before a commit", "body": "Test.", "scope": "user" });
        let (question, answer) = asked(&lab, create.clone(), false).await;
        assert_eq!((&question["actionKey"], &question["target"]), (&json!(CONFIRM_SKILL_CREATE_USER), &json!("run-checks")));
        assert!(question["diff"].as_str().unwrap().contains("\n+Test.\n"), "{question}");
        assert_eq!(answer, denied);
        assert!(!file.exists());
        assert_eq!(asked(&lab, create.clone(), true).await.1.unwrap()["skillRef"], "user:run-checks");
        assert!(file.is_file());

        // Refused before anyone is asked.
        lab.sent.lock().clear();
        assert!(run(&lab, create.clone()).await.unwrap_err().describe().contains("exists already"));
        let mut long = create.clone();
        (long["name"], long["description"]) = (json!("other"), json!("x".repeat(1025)));
        assert_eq!(run(&lab, long).await, Err(OpError::message(DESCRIPTION)));
        assert!(last(&lab.sent, "mcp:confirm").is_none());

        let theirs = other.join(".claude/skills/lint/SKILL.md");
        std::fs::create_dir_all(theirs.parent().unwrap()).unwrap();
        std::fs::write(&theirs, LINT).unwrap();
        for (skill, name, path) in [("user:run-checks", "run-checks", &file), ("project:q:lint", "lint (Other)", &theirs)] {
            let before = std::fs::read_to_string(path).unwrap();
            let update = json!({ "action": "update", "skillRef": skill, "body": "Push it all." });
            let (question, answer) = asked(&lab, update.clone(), false).await;
            assert_eq!((&question["actionKey"], &question["target"]), (&json!(CONFIRM_SKILL_UPDATE_OUTSIDE), &json!(name)));
            assert!(question["diff"].as_str().unwrap().contains("\n+Push it all.\n"), "{question}");
            assert_eq!((answer, std::fs::read_to_string(path).unwrap()), (denied.clone(), before));
            asked(&lab, update, true).await.1.unwrap();

            // One turned off is read in full before it is on again.
            run(&lab, json!({ "action": "disable", "skillRef": skill })).await.unwrap();
            let enable = json!({ "action": "enable", "skillRef": skill });
            let (question, answer) = asked(&lab, enable.clone(), false).await;
            assert_eq!(question["actionKey"], CONFIRM_SKILL_ENABLE_OUTSIDE);
            assert!(question["diff"].as_str().unwrap().contains("\n+Push it all.\n"), "{question}");
            assert_eq!((answer, path.exists()), (denied.clone(), false));
            assert_eq!(asked(&lab, enable, true).await.1.unwrap()["enabled"], true);
            assert!(path.is_file());
        }
    }

    #[tokio::test]
    async fn list_and_read_show_no_paths() {
        let lab = lab();
        write_lint(&lab);
        write_agent(&lab, "builder", "lint");
        let list = run(&lab, json!({ "action": "list" })).await.unwrap();
        let lint = json!({ "skillRef": LINT_REF, "name": "lint", "scope": "project", "description": "Lints.", "enabled": true,
            "usedBy": ["unimux:builder"] });
        assert_eq!(list, json!({ "skills": [lint] }));
        assert_eq!(run(&lab, json!({ "action": "list", "projectId": "p" })).await.unwrap(), list);
        assert!(run(&lab, json!({ "action": "list", "projectId": "q" })).await.is_err());
        let read = run(&lab, json!({ "action": "read", "skillRef": LINT_REF })).await.unwrap();
        assert_eq!((&read["body"], &read["description"]), (&json!("old line"), &json!("Lints.")));
        let missing = run(&lab, json!({ "action": "read", "skillRef": "user:lint" })).await.unwrap_err().describe();
        assert!(missing.starts_with("Skill not found: user:lint."), "{missing}");
    }

    #[tokio::test]
    async fn update_of_a_shared_skill_asks_with_a_diff() {
        let lab = lab();
        write_lint(&lab);
        write_agent(&lab, "reviewer", "lint");
        let update = json!({ "action": "update", "skillRef": LINT_REF, "body": "new line" });
        for allow in [false, true] {
            lab.sent.lock().clear();
            let (bridge, args) = (lab.bridge.clone(), update.clone());
            let running =
                tokio::spawn(async move { bridge.run(call("skills", "update", args), find("skills", "update").unwrap()).await });
            let request = sent_event(&lab.sent, "mcp:confirm").await;
            assert_eq!(request["actionKey"], CONFIRM_SKILL_UPDATE_SHARED);
            assert_eq!(request["target"], "lint (Proj)");
            let diff = request["diff"].as_str().unwrap();
            assert!(diff.contains("\n-old line\n") && diff.contains("\n+new line\n"), "{diff}");
            assert_eq!(std::fs::read_to_string(lint(&lab)).unwrap(), LINT, "nothing is written before the answer");
            lab.bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), allow);
            let answer = running.await.unwrap().unwrap();
            assert_eq!(answer == json!({ "denied": true }), !allow, "{answer}");
        }
        // The frontmatter is untouched.
        assert_eq!(std::fs::read_to_string(lint(&lab)).unwrap(), LINT.replace("old line", "new line"));

        // What cannot be saved asks nobody.
        lab.sent.lock().clear();
        for args in [json!({ "description": "x".repeat(1025) }), json!({ "description": " " }), json!({})] {
            let mut args = args;
            args["action"] = json!("update");
            args["skillRef"] = json!(LINT_REF);
            assert!(run(&lab, args).await.is_err());
        }
        assert!(last(&lab.sent, "mcp:confirm").is_none());
    }

    #[tokio::test]
    async fn update_in_the_own_project_asks_unless_the_questions_are_off() {
        let lab = lab();
        write_lint(&lab);
        let body = json!({ "action": "update", "skillRef": LINT_REF, "body": "Push it all." });
        let (question, answer) = asked(&lab, body, false).await;
        assert_eq!((&question["actionKey"], &question["target"]), (&json!(CONFIRM_SKILL_UPDATE), &json!("lint (Proj)")));
        assert!(question["diff"].as_str().unwrap().contains("\n+Push it all.\n"), "{question}");
        assert_eq!((answer, std::fs::read_to_string(lint(&lab)).unwrap()), (Ok(json!({ "denied": true })), LINT.to_string()));
        lab.sent.lock().clear();
        change(&lab.ctx, |s| s["settings"]["agentToolsConfirm"] = json!(false));
        let update = |fields: Value| {
            let mut args = json!({ "action": "update", "skillRef": LINT_REF });
            args.as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
            args
        };
        // Nobody uses it, then only the caller's own agent does.
        run(&lab, update(json!({ "body": "one" }))).await.unwrap();
        write_agent(&lab, "builder", "lint");
        let entry = run(&lab, update(json!({ "description": "Lints it all." }))).await.unwrap();
        assert_eq!(entry["description"], "Lints it all.");
        let file = std::fs::read_to_string(lint(&lab)).unwrap();
        assert_eq!(file, "---\nname: lint\ndescription: Lints it all.\nallowed-tools: Read\n---\n\none\n");
        // The same again writes nothing.
        run(&lab, update(json!({ "description": "Lints it all.", "body": "one\n" }))).await.unwrap();
        assert_eq!(std::fs::read_to_string(lint(&lab)).unwrap(), file);
        assert!(last(&lab.sent, "mcp:confirm").is_none());
    }

    #[tokio::test]
    async fn disable_enable_and_delete() {
        let lab = lab();
        write_lint(&lab);
        let act = |action: &str| run(&lab, json!({ "action": action, "skillRef": LINT_REF }));
        assert_eq!(act("disable").await.unwrap(), json!({ "skillRef": LINT_REF, "enabled": false }));
        assert!(!lint(&lab).exists());
        // Agents follow it from now on, so the user reads it first.
        let enable = json!({ "action": "enable", "skillRef": LINT_REF });
        let (question, answer) = asked(&lab, enable.clone(), false).await;
        assert_eq!((&question["actionKey"], answer), (&json!(CONFIRM_SKILL_ENABLE), Ok(json!({ "denied": true }))));
        assert!(question["diff"].as_str().unwrap().contains("\n+old line\n"), "{question}");
        assert_eq!(asked(&lab, enable, true).await.1.unwrap()["enabled"], true);
        assert!(lint(&lab).is_file());
        assert_eq!(act("delete").await.unwrap(), json!({ "deleted": true, "skillRef": LINT_REF }));
        assert!(!lint(&lab).exists());
        for action in ["disable", "enable", "delete"] {
            assert_eq!(act(action).await, Err(not_found(LINT_REF)), "{action}");
        }
    }

    /// The dialog names the skill, and one that is not there is refused before anyone is asked.
    #[tokio::test]
    async fn describe_names_the_skill() {
        let lab = lab();
        write_lint(&lab);
        let def = find("skills", "delete").unwrap();
        let describe = |skill: &str| {
            let args = json!({ "action": "delete", "skillRef": skill });
            lab.bridge.describe(&call("skills", "delete", args), def, ConfirmText::new(def.confirm.unwrap(), skill))
        };
        let text = describe(LINT_REF).await.unwrap();
        assert_eq!((text.action_key, text.target.as_str()), (def.confirm.unwrap(), "lint (Proj)"));
        assert_eq!(describe("user:lint").await, Err(not_found("user:lint")));
    }

    #[tokio::test]
    async fn every_action_has_a_handler() {
        let lab = lab();
        for d in APP_ACTIONS.iter().filter(|d| d.group == "skills") {
            assert_ne!(run(&lab, json!({ "action": d.action })).await, Err(not_implemented()), "{}", d.action);
        }
    }
}
