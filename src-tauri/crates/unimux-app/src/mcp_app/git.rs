//! Git (Task 10): over the registered `git:*`, `github:status` and `github:publish` commands through
//! [`AppBridge::core`]. The folder is the calling cell's own (its worktree or `dir`) unless `projectId` / `path` name another.
//! What depends on the folder asks from here with [`AppBridge::ask`]: checkout with local changes, clone or init into a
//! non-empty folder, an untrusted folder (the existing trust grant).
//!
//! The Git panel's commands name a project and one of its worktrees, never a bare path; three actions need more than that
//! and use the same engine (`commands::git::engine`) the commands run on: `init` of a folder that is no project, and
//! `checkout {create: true}` (a new branch inside the engine's write lock, trust check and one-use request id).
//! The engine's messages are Polish (the panel shows them); the agent gets them in English ([`english`]).

use std::sync::Arc;
use std::sync::atomic::Ordering::SeqCst;

use serde_json::{Map, Value, json};
use unimux_git::paths::{resolve as resolve_path, same_path};
use unimux_mcp::apptools::registry::{
    CONFIRM_CHECKOUT_DIRTY, CONFIRM_CLONE_NONEMPTY, CONFIRM_GIT_TRUST, CONFIRM_INIT_NONEMPTY, CONFIRM_PUBLISH,
    CONFIRM_PUBLISH_PUBLIC, CONFIRM_PUSH, CONFIRM_PUSH_COUNT, GIT_TRUST_NAMES, GIT_TRUST_SCRIPTS, PUSH_ADDRESS,
};
use unimux_mcp::apptools::{Gate, UNANSWERED};
use unimux_mcp::{AppCall, ConfirmText, OpError};

use super::AppBridge;
use super::caller::{Caller, caller_of};
use crate::commands::git::engine;
use crate::orchestration::worktrees::{FolderUser, user_of};

/// Most files a status lists, most files a diff without `file` covers, and the most text it returns.
const STATUS_FILES: usize = 300;
const DIFF_FILES: usize = 30;
const DIFF_TEXT: usize = 50_000;
const LOG_DEFAULT: u64 = 20;
const LOG_MAX: u64 = 200;

pub const SIGN_IN_FIRST: &str = "Sign in to GitHub in unimux first (Git panel).";
const NO_PROJECT: &str = "Your cell has no project. Give projectId (projects list).";
const NO_FOLDER: &str = "The project has no folder.";
const TRUST_CHANGED: &str = "The configuration or the hooks of the repository changed while the user was asked, so the trust was not given. Call it again: the user is then asked about what is there now.";

/// Runs one action of the group; `call.args` are already checked against the registry (unimux-mcp apptools/registry.rs).
pub async fn run(bridge: Arc<AppBridge>, call: AppCall) -> Result<Value, OpError> {
    let b = bridge.as_ref();
    match call.action.as_str() {
        "status" => status(b, &call).await,
        "log" => log(b, &call).await,
        "diff" => diff(b, &call).await,
        "branches" => branches(b, &call).await,
        "init" => init(b, &call).await,
        "clone" => clone(b, &call).await,
        "stage" | "unstage" => stage(b, &call).await,
        "commit" => commit(b, &call).await,
        "fetch" | "pull" => fetch_or_pull(b, &call).await,
        "push" => push(b, &call).await,
        "checkout" => checkout(b, &call).await,
        "worktrees" => worktrees(b, &call).await,
        "createWorktree" => create_worktree(b, &call).await,
        "removeWorktree" => remove_worktree(b, &call).await,
        "githubStatus" => github_status(b).await,
        "publish" => publish(b, &call).await,
        other => Err(OpError::message(format!("Unknown git action {other}."))),
    }
}

fn str_arg<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(Value::as_str).filter(|s| !s.is_empty())
}

fn flag(args: &Value, key: &str) -> bool {
    args.get(key) == Some(&Value::Bool(true))
}

fn fail<T>(text: impl Into<String>) -> Result<T, OpError> {
    Err(OpError::message(text))
}

fn denied() -> Value {
    json!({ "denied": true })
}

/// A one-use request id of the engine's mutations (`^[A-Za-z0-9_-]{8,64}$`).
fn request_id() -> String {
    format!("mcp-{}", uuid::Uuid::new_v4().simple())
}

// ---------- the folder ----------

/// Where an action runs: a project and, when not its own folder, one of its worktrees (the panel's `worktree`).
#[derive(Debug, Clone)]
struct Place {
    project_id: String,
    project_path: String,
    worktree: Option<String>,
}

impl Place {
    fn folder(&self) -> &str {
        self.worktree.as_deref().unwrap_or(&self.project_path)
    }

    /// The panel's request: `fields` with the worktree (and a fresh request id for a change).
    fn request(&self, fields: &Value, change: bool) -> Value {
        let mut m = fields.as_object().cloned().unwrap_or_default();
        if let Some(w) = &self.worktree {
            m.insert("worktree".into(), json!(w));
        }
        if change {
            m.insert("requestId".into(), json!(request_id()));
        }
        Value::Object(m)
    }
}

/// The project with the ID.
pub(super) fn project_of<'a>(state: &'a Value, id: &str) -> Option<&'a Value> {
    state.get("projects")?.as_array()?.iter().find(|p| p.get("id").and_then(Value::as_str) == Some(id))
}

/// The project of `projectId`, else the caller's. The caller comes with it when the project is its own.
async fn project_place(bridge: &AppBridge, call: &AppCall) -> Result<(Place, Option<Caller>), OpError> {
    let own = caller_of(bridge, &call.cell).await;
    let own_project = own.as_ref().and_then(|c| c.project_id.clone());
    let project_id = match str_arg(&call.args, "projectId") {
        Some(id) => id.to_string(),
        None => own_project.clone().ok_or_else(|| OpError::message(NO_PROJECT))?,
    };
    let state = bridge.state();
    let Some(project) = project_of(&state, &project_id) else {
        return fail(format!("Project {project_id} not found. List the projects with projects {{\"action\":\"list\"}}."));
    };
    let project_path = project.get("path").and_then(Value::as_str).filter(|p| !p.is_empty());
    let Some(project_path) = project_path.map(str::to_string) else { return fail(NO_FOLDER) };
    let own = own.filter(|_| own_project.as_deref() == Some(project_id.as_str()));
    Ok((Place { project_id, project_path, worktree: None }, own))
}

/// The folder of an action: `path` (a worktree of the project, or its folder), else the caller's worktree or `dir` when the
/// project is its own, else the project folder. A caller's `dir` that is no worktree git lists runs in the project's repository.
/// A `path` that is neither the project's folder nor one of its worktrees is refused (with `projectId`, it names two
/// different places), before anything asks or runs.
async fn place(bridge: &AppBridge, call: &AppCall) -> Result<Place, OpError> {
    let (mut at, own) = project_place(bridge, call).await?;
    let wanted = if let Some(p) = str_arg(&call.args, "path") {
        let path = resolve_path(&at.project_path, p);
        if !same_path(&path, &at.project_path) && !listed(bridge, &at).await.iter().any(|w| same_path(&w.path, &path)) {
            let state = bridge.state();
            let name = project_of(&state, &at.project_id).and_then(|p| p.get("name")?.as_str()).unwrap_or(&at.project_id);
            return fail(format!(
                "{path} is not the folder or a worktree of the project {name}. Leave out path to use your own folder, or \
                 check the projectId and the paths git worktrees lists."
            ));
        }
        Some(path)
    } else if let Some(own) = own {
        match (own.worktree, own.dir) {
            (Some(wt), _) => Some(wt),
            (None, Some(dir)) if !same_path(&dir, &at.project_path) => {
                listed(bridge, &at).await.into_iter().any(|w| w.allowed && same_path(&w.path, &dir)).then_some(dir)
            }
            _ => None,
        }
    } else {
        None
    };
    at.worktree = wanted.filter(|w| !same_path(w, &at.project_path));
    Ok(at)
}

/// What the question of an asking git action names ([`unimux_mcp::AppActions::describe`]): the place the handler acts on,
/// resolved the same way. `push`: the folder with its branch and the remote branch the panel pushes to; `removeWorktree`:
/// the worktree's full path; `publish`: the new repository (public ones with their own words), the folder it comes from and
/// its branch. Push and publish pin what they named ([`pin_of`]): the handler refuses to act on another branch or target.
/// Arguments that name two different places are refused here, before the user is asked.
pub async fn describe(bridge: &AppBridge, call: &AppCall, text: ConfirmText) -> Result<ConfirmText, OpError> {
    match call.action.as_str() {
        "removeWorktree" => {
            let (at, _) = project_place(bridge, call).await?;
            let path = resolve_path(&at.project_path, str_arg(&call.args, "worktreePath").unwrap_or_default());
            Ok(ConfirmText { target: path, ..text })
        }
        "push" => {
            let at = place(bridge, call).await?;
            // Read without asking for trust here: the handler asks for it when it needs to.
            let status = once(bridge, &at, "git:status", &json!({})).await?.ok();
            let pin = pin_of(&at, status.as_ref());
            // Without the branch (a folder the user has not trusted yet) the question would say too little: the handler asks
            // once it knows it.
            let asked_by_run = pin.get("local").is_none();
            Ok(ConfirmText { asked_by_run, ..push_text(&pin) }.pin(pin))
        }
        "publish" => {
            let at = place(bridge, call).await?;
            // Nobody is asked about what could not be done after the answer.
            signed_in(bridge).await?;
            let status = once(bridge, &at, "git:status", &json!({})).await?.ok();
            let question = publish_text(call, pin_of(&at, status.as_ref()));
            // As with a push.
            let asked_by_run = question.pinned.get("local").is_none();
            Ok(ConfirmText { asked_by_run, ..question })
        }
        _ => Ok(text),
    }
}

/// What push and publish pin ([`ConfirmText::pinned`]): the folder and, when its status could be read, its branch
/// (`local`), the panel's push target (`remote`, `branch`, `urlId`, and its `url` without credentials) and how many commits the remote branch does not have
/// (`ahead`, when git knows), with the last of them (`head`).
fn pin_of(at: &Place, status: Option<&Value>) -> Value {
    let mut pin = json!({ "folder": at.folder() });
    let Some(s) = status else { return pin };
    if let Some(local) = s.get("branch").and_then(Value::as_str).filter(|b| !b.is_empty()) {
        pin["local"] = json!(local);
        pin["head"] = s["head"].clone();
    }
    if let Some(target) = s.get("push").filter(|p| p.is_object()) {
        for k in ["remote", "branch", "urlId", "url"] {
            pin[k] = target.get(k).cloned().unwrap_or(Value::Null);
        }
        // Git counts against the upstream, and none also for one it has not fetched.
        if let Some(ahead) = s.get("ahead").and_then(Value::as_f64).filter(|n| *n > 0.0 && target["setUpstream"] != true) {
            pin["ahead"] = json!(ahead as u64);
        }
    }
    pin
}

/// A push in the dialog's words: "folder (local -> remote/branch)", the folder alone when its branch or target is unknown.
fn push_words(pin: &Value) -> String {
    let text = |k: &str| pin.get(k).and_then(Value::as_str).filter(|v| !v.is_empty());
    let folder = text("folder").unwrap_or_default();
    match (text("local"), text("remote"), text("branch")) {
        (Some(local), Some(remote), Some(branch)) => format!("{folder} ({local} -> {remote}/{branch})"),
        _ => folder.to_string(),
    }
}

/// The question of a push, with the number of its commits when that is known and the address they go to: the name of a remote
/// says nothing of where it leads.
fn push_text(pin: &Value) -> ConfirmText {
    let target = push_words(pin);
    let question = match pin.get("ahead").and_then(Value::as_u64) {
        Some(count) => ConfirmText::new(CONFIRM_PUSH_COUNT, target).with("count", count.to_string()),
        None => ConfirmText::new(CONFIRM_PUSH, target),
    };
    match pin.get("url").and_then(Value::as_str) {
        Some(url) => question.note(PUSH_ADDRESS, [("address", url.to_string())]),
        None => question,
    }
}

/// The refusal of a push of something else than the question said.
fn push_changed<T>(asked: &Value, now: &Value) -> Result<T, OpError> {
    let words = |pin: &Value| match pin.get("ahead").and_then(Value::as_u64) {
        Some(count) => format!("{} with {count} new commits", push_words(pin)),
        None => push_words(pin),
    };
    let other = match () {
        () if asked["url"] != now["url"] => format!(" at {}", now["url"].as_str().unwrap_or("another address")),
        () if words(asked) == words(now) => " (other commits)".into(),
        () => String::new(),
    };
    fail(format!(
        "The user allowed pushing {}, but this would push {}{other}. Nothing was pushed: call push again to ask the user \
         about it.",
        words(asked),
        words(now)
    ))
}

/// The question of a publish: the repository's name, the folder and its branch (public ones with their own words).
fn publish_text(call: &AppCall, pin: Value) -> ConfirmText {
    let public = call.args.get("private") == Some(&Value::Bool(false));
    let key = if public { CONFIRM_PUBLISH_PUBLIC } else { CONFIRM_PUBLISH };
    let name = str_arg(&call.args, "name").unwrap_or_default();
    let folder = pin.get("folder").and_then(Value::as_str).unwrap_or_default();
    let target = match pin.get("local").and_then(Value::as_str) {
        Some(branch) => format!("{name} ({folder}, {branch})"),
        None => format!("{name} ({folder})"),
    };
    ConfirmText::new(key, target).pin(pin)
}

/// The folder the question named is no longer the one the action resolves to (the cell's worktree changed meanwhile).
fn moved_folder(pin: &Value, at: &Place) -> bool {
    pin.get("folder").and_then(Value::as_str).is_some_and(|f| !same_path(f, at.folder()))
}

// ---------- answers ----------

/// A refusal of the engine: its code (`untrusted`, `dirty`, ...) and its (Polish) message.
#[derive(Debug)]
struct GitErr {
    code: String,
    error: String,
    detail: Option<String>,
    url: Option<String>,
}

/// `{ok: true, data}` or `{ok: false, code, error}` of a panel command.
fn answer(reply: Value) -> Result<Value, GitErr> {
    if reply.get("ok") == Some(&Value::Bool(true)) {
        return Ok(reply.get("data").cloned().unwrap_or(Value::Null));
    }
    let text = |k: &str| reply.get(k).and_then(Value::as_str).map(str::to_string);
    Err(GitErr {
        code: text("code").unwrap_or_else(|| "failed".into()),
        error: text("error").unwrap_or_default(),
        detail: text("detail"),
        url: text("url"),
    })
}

/// The engine's message in English for the agent; git's own output (already English) stays as it is.
fn english(e: &GitErr) -> String {
    use unimux_accounts::github::publish::{INVALID_NAME, publish_err};
    use unimux_git::{clone, handler, ops, runner, setup, shared};
    let known: &[(&str, &str)] = &[
        (
            shared::INVALID_REQUEST,
            "Invalid git request: check the branch, remote and file names (paths relative to the repository root, a commit message up to 20 000 characters).",
        ),
        (shared::INVALID_CLONE_URL, "Give a repository URL: https://..., ssh://... or git@host:path."),
        (ops::PARENT, "The repository lies above the project folder: unimux does not change it."),
        (ops::NO_SUCH_COMMIT, "No such commit."),
        (ops::PUSH_NEEDS_BRANCH, "Push needs a branch with at least one commit."),
        (ops::NO_PUSH_REMOTE, "There is no remote to push this branch to. Publish it (git publish) or add a remote."),
        (ops::PUSH_TARGET_CHANGED, "The push target changed meanwhile. Try again."),
        (ops::NOTHING_STAGED, "Nothing is staged. Stage files first (git stage), or commit with all: true."),
        (ops::DIRTY, "There are uncommitted changes to tracked files. Commit or stash them before switching branch."),
        (ops::NO_SUCH_BRANCH, "No such branch. List them with git branches."),
        (ops::REMOTE_EXISTS, "This repository already has a remote: use git push."),
        (runner::UNTRUSTED, "The repository's configuration names programs git would start, and the user did not trust it."),
        (runner::NOT_REPO, "This folder is not a git repository (git init makes one)."),
        (runner::TOO_LARGE, "The git output is too large."),
        (runner::TIMED_OUT, "Git did not answer in time."),
        (runner::GONE, "The folder no longer exists."),
        (runner::INSTALL_HINT, "Git is not installed. The user installs it (git-scm.com) and restarts unimux."),
        (handler::GONE, "The project no longer exists."),
        (clone::BUSY, "Another git operation in this repository is still running. Try again in a moment."),
        (clone::NOT_EMPTY, "The target folder is not empty."),
        (clone::UNREADABLE_TARGET, "The target folder cannot be read."),
        (clone::CANNOT_CREATE_TARGET, "The target folder cannot be created."),
        (setup::ALREADY_REPO, "This folder already is a git repository (or git is not installed)."),
        (unimux_git::ALREADY_DONE, "This request already ran."),
        (unimux_git::NOT_A_WORKTREE, "That path is not a worktree of this project. List them with git worktrees."),
        (publish_err::SIGN_IN, SIGN_IN_FIRST),
        (publish_err::REMOTE_EXISTS, "This repository already has a remote: use git push."),
        (publish_err::NO_COMMITS, "Commit first, then publish the repository."),
        (publish_err::DETACHED, "Publishing needs a branch (HEAD is detached)."),
        (publish_err::BUSY, "Publishing this repository is already running."),
        (publish_err::REMOTE_FAILED, "The repository was created on GitHub, but adding it as origin failed."),
        (publish_err::PUSH_FAILED, "The repository was created on GitHub, but pushing the branch failed. Try git push."),
        (
            publish_err::WORKFLOW_SCOPE,
            "The repository was created on GitHub, but GitHub refused the branch: it has .github/workflows files and the unimux sign-in lacks the workflow scope. Push from a terminal with your own git credentials.",
        ),
        (INVALID_NAME, "Repository name: up to 100 letters, digits, dots, hyphens and underscores."),
    ];
    let mut text = match known.iter().find(|(pl, _)| *pl == e.error) {
        Some((_, en)) => en.to_string(),
        None if e.code == "auth" => SIGN_IN_FIRST.to_string(),
        None if e.error.starts_with(unimux_git::worktree::NO_FREE_NAME) => "No free worktree name is left for that name.".into(),
        None if e.error.is_empty() => format!("Git failed ({}).", e.code),
        None => e.error.clone(),
    };
    if let Some(detail) = e.detail.as_deref().filter(|d| !d.is_empty()) {
        text.push_str(&format!(" Git said: {detail}"));
    }
    if let Some(url) = &e.url {
        text.push_str(&format!(" Repository: {url}"));
    }
    text
}

fn git_error(e: &GitErr) -> OpError {
    OpError::message(english(e))
}

/// A refusal of the engine that was called without its command.
fn failure(e: unimux_git::GitFailure) -> OpError {
    git_error(&GitErr { code: e.code.as_str().to_string(), error: e.message, detail: None, url: None })
}

/// Whether a command is a change of the engine (it needs a one-use request id).
fn is_change(channel: &str) -> bool {
    matches!(
        channel,
        "git:fetch"
            | "git:pull"
            | "git:push"
            | "git:stage"
            | "git:unstage"
            | "git:commit"
            | "git:checkout"
            | "github:publish"
    )
}

/// Runs a panel command once: its data, or the engine's refusal.
async fn once(bridge: &AppBridge, at: &Place, channel: &str, fields: &Value) -> Result<Result<Value, GitErr>, OpError> {
    let request = at.request(fields, is_change(channel));
    Ok(answer(bridge.core(channel, vec![json!(at.project_id), request]).await?))
}

/// Runs a panel command; a folder unimux does not trust yet asks the user first (the panel's "Trust this repository"),
/// never silently. None: the user denied.
async fn git(bridge: &AppBridge, call: &AppCall, at: &Place, channel: &str, fields: Value) -> Result<Option<Value>, OpError> {
    match once(bridge, at, channel, &fields).await? {
        Ok(data) => Ok(Some(data)),
        Err(e) if e.code == "untrusted" => {
            if !trust(bridge, call, at).await? {
                return Ok(None);
            }
            once(bridge, at, channel, &fields).await?.map(Some).map_err(|e| git_error(&e))
        }
        Err(e) => Err(git_error(&e)),
    }
}

/// Asks the user to trust the repository of the place and grants it (`git:trustGrant`, as the panel's button does). Always
/// asked, whatever Settings > Agents says about other questions: git then runs the programs the repository's config names
/// (hooks, core.fsmonitor, core.sshCommand). The grant goes to Activity, also when a read (status, log) asked for it.
async fn trust(bridge: &AppBridge, call: &AppCall, at: &Place) -> Result<bool, OpError> {
    use unimux_mcp::AppActions;
    let ctx = bridge.ctx()?;
    let engine = engine(&ctx);
    let extra = crate::commands::git::worktree_paths(&ctx, &json!(at.project_id));
    let dir = engine.resolve_dir(&at.project_path, at.worktree.as_deref(), &extra).await.map_err(failure)?;
    let root = engine.root(&dir).await.map_err(failure)?;
    let seen = engine.scan(&root, true).await.map_err(failure)?;
    // It says nothing of the act, so a question that is owed about that one is still owed.
    let about_trust = AppCall { owed: Arc::default(), ..call.clone() };
    let question = ConfirmText::new(CONFIRM_GIT_TRUST, &root)
        .note(GIT_TRUST_NAMES, [("names", seen.keys.join(", "))])
        .note(GIT_TRUST_SCRIPTS, []);
    if !bridge.ask_text(&about_trust, Gate::AlwaysConfirm, question).await? {
        let outcome = if call.unanswered.load(SeqCst) { UNANSWERED } else { "denied" };
        bridge.record(&call.cell, "git", "trust", &root, outcome);
        return Ok(false);
    }
    // Only what the question named: it may have changed since.
    let granted = engine.grant_trust_seen(&dir, &request_id(), Some(at.folder()), Some(&seen.hash)).await;
    let granted = granted.map_err(|e| match e.code {
        unimux_git::GitErrorCode::Untrusted => OpError::message(TRUST_CHANGED),
        _ => failure(e),
    });
    let outcome = match &granted {
        Ok(_) => "ok".to_string(),
        Err(e) => e.describe(),
    };
    bridge.record(&call.cell, "git", "trust", &root, &outcome);
    granted?;
    Ok(true)
}

/// The engine's `{message}` of a change.
fn message_of(data: &Value) -> Value {
    data.get("message").cloned().unwrap_or(json!("OK"))
}

/// Adds the engine's numbers of a change (`GitOpSummary`) when it could make them: git's own words rarely name them.
fn with_summary(mut answer: Value, data: &Value) -> Value {
    if let Some(summary) = data.get("summary") {
        answer["summary"] = summary.clone();
    }
    answer
}

// ---------- reads ----------

fn file_view(f: &Value) -> Value {
    let mut m = Map::new();
    m.insert("path".into(), f.get("path").cloned().unwrap_or(Value::Null));
    if let Some(from) = f.get("origPath") {
        m.insert("from".into(), from.clone());
    }
    for k in ["staged", "unstaged", "untracked", "conflict"] {
        if f.get(k) == Some(&Value::Bool(true)) {
            m.insert(k.into(), json!(true));
        }
    }
    Value::Object(m)
}

/// The panel's status (trust asked when needed); None: denied.
async fn read_status(bridge: &AppBridge, call: &AppCall, at: &Place) -> Result<Option<Value>, OpError> {
    git(bridge, call, at, "git:status", json!({})).await
}

fn status_view(s: &Value, at: &Place) -> Value {
    let files = s.get("files").and_then(Value::as_array).cloned().unwrap_or_default();
    let push = s
        .get("push")
        .filter(|p| p.is_object())
        .map(|p| json!({ "remote": p["remote"], "branch": p["branch"], "setUpstream": p["setUpstream"], "url": p["url"] }));
    json!({
        "folder": at.folder(),
        "root": s["root"],
        "branch": s["branch"],
        "detached": s["detached"],
        "initial": s["initial"],
        "upstream": s["upstream"],
        "ahead": s["ahead"],
        "behind": s["behind"],
        "files": files.iter().take(STATUS_FILES).map(file_view).collect::<Vec<_>>(),
        "truncated": s["truncated"] == Value::Bool(true) || files.len() > STATUS_FILES,
        "push": push,
        "hasRemote": s.get("hasRemote").cloned().unwrap_or(Value::Bool(false)),
    })
}

async fn status(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let at = place(bridge, call).await?;
    let Some(s) = read_status(bridge, call, &at).await? else { return Ok(denied()) };
    Ok(status_view(&s, &at))
}

async fn log(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let at = place(bridge, call).await?;
    let count = call.args.get("limit").and_then(Value::as_u64).unwrap_or(LOG_DEFAULT).clamp(1, LOG_MAX);
    let Some(page) = git(bridge, call, &at, "git:log", json!({ "count": count })).await? else { return Ok(denied()) };
    let commits: Vec<Value> = page
        .get("commits")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|c| {
            let refs: Vec<Value> = c
                .get("refs")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|r| r.get("name").cloned())
                .collect();
            json!({ "hash": c["hash"], "short": c["short"], "subject": c["subject"], "author": c["author"], "at": c["at"], "refs": refs })
        })
        .collect();
    Ok(json!({ "folder": at.folder(), "commits": commits, "hasMore": page["hasMore"] }))
}

async fn diff(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let at = place(bridge, call).await?;
    let staged = flag(&call.args, "staged");
    let Some(s) = read_status(bridge, call, &at).await? else { return Ok(denied()) };
    let files = s.get("files").and_then(Value::as_array).cloned().unwrap_or_default();
    let wanted: Vec<&Value> = match str_arg(&call.args, "file") {
        Some(file) => {
            let file = file.replace('\\', "/");
            match files.iter().find(|f| f.get("path").and_then(Value::as_str) == Some(file.as_str())) {
                Some(f) => vec![f],
                None => return Ok(json!({ "folder": at.folder(), "files": [], "note": "No changes in that file." })),
            }
        }
        None => files
            .iter()
            .filter(|f| {
                let on = |k: &str| f.get(k) == Some(&Value::Bool(true));
                if staged { on("staged") } else { on("unstaged") || on("untracked") }
            })
            .collect(),
    };
    let mut out = Vec::new();
    let mut used = 0usize;
    let mut truncated = wanted.len() > DIFF_FILES;
    for f in wanted.into_iter().take(DIFF_FILES) {
        let path = f.get("path").cloned().unwrap_or(Value::Null);
        let untracked = f.get("untracked") == Some(&Value::Bool(true));
        let source = if untracked {
            "untracked"
        } else if staged {
            "staged"
        } else {
            "working"
        };
        let mut fields = json!({ "source": source, "path": path });
        if let Some(from) = f.get("origPath") {
            fields["oldPath"] = from.clone();
        }
        let Some(d) = git(bridge, call, &at, "git:diff", fields).await? else { return Ok(denied()) };
        let text = d.get("text").and_then(Value::as_str).unwrap_or_default();
        let left = DIFF_TEXT.saturating_sub(used);
        let cut = text.chars().count() > left;
        let text: String = text.chars().take(left).collect();
        used += text.chars().count();
        truncated |= cut || d["truncated"] == Value::Bool(true);
        out.push(json!({ "path": path, "source": source, "binary": d["binary"], "text": text }));
        if used >= DIFF_TEXT {
            truncated = true;
            break;
        }
    }
    Ok(json!({ "folder": at.folder(), "files": out, "truncated": truncated }))
}

async fn branches(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let at = place(bridge, call).await?;
    let Some(list) = git(bridge, call, &at, "git:branches", json!({})).await? else { return Ok(denied()) };
    let list: Vec<Value> = list
        .as_array()
        .into_iter()
        .flatten()
        .map(|b| {
            json!({ "name": b["name"], "current": b["current"], "remote": b["remote"], "upstream": b["upstream"], "track": b["track"] })
        })
        .collect();
    Ok(json!({ "folder": at.folder(), "branches": list }))
}

/// The project's worktrees as git lists them (`git:worktrees`).
#[derive(Debug)]
struct Listed {
    path: String,
    branch: Option<String>,
    main: bool,
    allowed: bool,
}

async fn listed(bridge: &AppBridge, at: &Place) -> Vec<Listed> {
    let Ok(reply) = bridge.core("git:worktrees", vec![json!(at.project_id), json!({})]).await else { return Vec::new() };
    let Ok(list) = answer(reply) else { return Vec::new() };
    list.as_array()
        .into_iter()
        .flatten()
        .filter_map(|w| {
            Some(Listed {
                path: w.get("path")?.as_str()?.to_string(),
                branch: w.get("branch").and_then(Value::as_str).map(str::to_string),
                main: w.get("main") == Some(&Value::Bool(true)),
                allowed: w.get("allowed") == Some(&Value::Bool(true)),
            })
        })
        .collect()
}

/// Whether git lists `dir` as a worktree of the project in the folder `path`.
pub(super) async fn is_worktree_of(bridge: &AppBridge, project: &str, path: &str, dir: &str) -> bool {
    let at = Place { project_id: project.into(), project_path: path.into(), worktree: None };
    listed(bridge, &at).await.iter().any(|worktree| worktree.allowed && same_path(&worktree.path, dir))
}

async fn worktrees(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let (at, _) = project_place(bridge, call).await?;
    let reply = bridge.core("git:worktrees", vec![json!(at.project_id), json!({})]).await?;
    let list = answer(reply).map_err(|e| git_error(&e))?;
    let list: Vec<Value> = list
        .as_array()
        .into_iter()
        .flatten()
        .map(|w| {
            json!({ "path": w["path"], "branch": w["branch"], "main": w["main"], "detached": w["detached"],
                "isProject": w["isProject"], "usable": w["allowed"] })
        })
        .collect();
    Ok(json!({ "project": at.project_path, "worktrees": list }))
}

async fn github_status(bridge: &AppBridge) -> Result<Value, OpError> {
    let s = bridge.core("github:status", vec![json!({})]).await?;
    Ok(json!({ "signedIn": s["signedIn"], "login": s["login"], "source": s["source"] }))
}

// ---------- changes ----------

fn absolute(dir: &str) -> Result<String, OpError> {
    if std::path::Path::new(dir).is_absolute() { Ok(dir.to_string()) } else { fail("dir must be an absolute folder path.") }
}

/// Some(true): a folder with entries; Some(false): empty; None: missing.
fn non_empty(dir: &str) -> Option<bool> {
    std::fs::read_dir(dir).ok().map(|mut d| d.next().is_some())
}

/// Whether [`init`], [`clone`] or [`checkout`] asks the user about this call, or stops without a change.
pub(super) async fn asks_itself(bridge: &AppBridge, call: &AppCall) -> bool {
    if call.action == "checkout" {
        let Ok(at) = place(bridge, call).await else { return false };
        // A folder the user has not trusted yet: the question about that says nothing of the branch.
        let status = once(bridge, &at, "git:status", &json!({})).await.ok().and_then(Result::ok);
        return status.is_some_and(|s| s["files"].as_array().is_some_and(|files| !files.is_empty()));
    }
    let dir = str_arg(&call.args, "dir").unwrap_or_default().to_string();
    tokio::task::spawn_blocking(move || non_empty(&dir)).await.ok().flatten() == Some(true)
}

/// `init {dir}`: the Git panel's init for a project's folder (`git:init`), the same engine call for any other folder.
async fn init(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let dir = absolute(str_arg(&call.args, "dir").unwrap_or_default())?;
    let d = dir.clone();
    let full = tokio::task::spawn_blocking(move || non_empty(&d)).await.unwrap_or(None);
    let question = (full == Some(true)).then(|| ConfirmText::new(CONFIRM_INIT_NONEMPTY, &dir));
    if !bridge.ask_if(call, Gate::Confirm, question).await? {
        return Ok(denied());
    }
    let state = bridge.state();
    let project = state
        .get("projects")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .find(|p| p.get("path").and_then(Value::as_str).is_some_and(|path| !path.is_empty() && same_path(path, &dir)));
    let message = match project.and_then(|p| p.get("id").cloned()) {
        Some(id) => {
            let data = answer(bridge.core("git:init", vec![id]).await?).map_err(|e| git_error(&e))?;
            message_of(&data)
        }
        None => {
            let ctx = bridge.ctx()?;
            let engine = crate::commands::git::engine(&ctx);
            let d = dir.clone();
            if !matches!(tokio::task::spawn_blocking(move || std::fs::create_dir_all(d)).await, Ok(Ok(()))) {
                return fail("The folder cannot be created.");
            }
            if engine.probe(&dir).await != unimux_git::GitProbe::NoRepo {
                return fail("This folder already is a git repository (or git is not installed).");
            }
            json!(engine.init_repo(&dir).await.map_err(OpError::message)?)
        }
    };
    Ok(json!({ "initialized": true, "path": dir, "message": message }))
}

/// `clone {url, dir, addProject?}`: into `dir` when it is missing or empty; into a new folder named after the repository
/// inside `dir` when `dir` has files (the user allows that first). `git:clone` with `{url, parent, name}` as the clone dialog.
async fn clone(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let url = str_arg(&call.args, "url").unwrap_or_default().to_string();
    let dir = absolute(str_arg(&call.args, "dir").unwrap_or_default())?;
    let d = dir.clone();
    let full = tokio::task::spawn_blocking(move || non_empty(&d)).await.unwrap_or(None);
    let question = (full == Some(true)).then(|| ConfirmText::new(CONFIRM_CLONE_NONEMPTY, &dir));
    if !bridge.ask_if(call, Gate::Confirm, question).await? {
        return Ok(denied());
    }
    let (parent, name) = if full == Some(true) {
        (dir.clone(), unimux_git::shared::clone_folder_name(&url))
    } else {
        let path = std::path::Path::new(&dir);
        let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else {
            return fail("dir must be a folder below a drive or root, not the root itself.");
        };
        (parent.to_string_lossy().into_owned(), name.to_string_lossy().into_owned())
    };
    let p = parent.clone();
    let _ = tokio::task::spawn_blocking(move || std::fs::create_dir_all(p)).await;
    let reply = bridge.core("git:clone", vec![json!({ "url": url, "parent": parent, "name": name })]).await?;
    let data = answer(reply).map_err(|e| git_error(&e))?;
    let path = data.get("path").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| resolve_path(&parent, &name));
    let mut out = json!({ "cloned": true, "path": path, "message": message_of(&data) });
    if flag(&call.args, "addProject") {
        let name = std::path::Path::new(&path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or(name);
        let add = AppCall {
            group: "projects".into(),
            action: "create".into(),
            args: json!({ "action": "create", "name": name, "path": path }),
            progress: None,
            pinned: Value::Null,
            ..call.clone()
        };
        match bridge.window(&add).await {
            Ok(project) => out["project"] = project,
            Err(e) => out["projectError"] = json!(format!("Cloned, but adding the project failed: {}", e.describe())),
        }
    }
    Ok(out)
}

/// `stage` / `unstage {files?, all?}`.
async fn stage(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let all = flag(&call.args, "all");
    let files: Vec<String> = call
        .args
        .get("files")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(|f| f.replace('\\', "/"))
        .collect();
    if !all && files.is_empty() {
        return fail("Give files (paths relative to the repository root) or all: true.");
    }
    let at = place(bridge, call).await?;
    let channel = format!("git:{}", call.action);
    let fields = if all { json!({ "all": true }) } else { json!({ "paths": files }) };
    let Some(data) = git(bridge, call, &at, &channel, fields).await? else { return Ok(denied()) };
    let key = if call.action == "stage" { "staged" } else { "unstaged" };
    let what = if all { json!("all") } else { json!(files.len()) };
    Ok(json!({ key: what, "folder": at.folder(), "message": message_of(&data) }))
}

/// `commit {message, all?}`: what is staged (everything first with `all`), never amended, hooks never skipped.
async fn commit(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let at = place(bridge, call).await?;
    let message = str_arg(&call.args, "message").unwrap_or_default();
    if flag(&call.args, "all") && git(bridge, call, &at, "git:stage", json!({ "all": true })).await?.is_none() {
        return Ok(denied());
    }
    let Some(data) = git(bridge, call, &at, "git:commit", json!({ "message": message })).await? else {
        return Ok(denied());
    };
    let head = once(bridge, &at, "git:log", &json!({ "count": 1 })).await?.ok();
    let top = head.as_ref().and_then(|p| p.pointer("/commits/0")).cloned().unwrap_or(Value::Null);
    Ok(
        json!({ "committed": true, "folder": at.folder(), "hash": top["hash"], "subject": top["subject"], "message": message_of(&data) }),
    )
}

/// `fetch` / `pull {remote?}`: the current branch's remote, like the panel (pull fast-forwards only).
async fn fetch_or_pull(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let at = place(bridge, call).await?;
    if let Some(remote) = str_arg(&call.args, "remote") {
        let Some(s) = read_status(bridge, call, &at).await? else { return Ok(denied()) };
        let current = s.pointer("/push/remote").and_then(Value::as_str);
        if current.is_some_and(|c| c != remote) {
            let verb = if call.action == "fetch" { "fetches" } else { "pulls" };
            return fail(format!(
                "unimux {verb} from the current branch's remote ({}) only, like the Git panel.",
                current.unwrap_or_default()
            ));
        }
    }
    let channel = format!("git:{}", call.action);
    let Some(data) = git(bridge, call, &at, &channel, json!({})).await? else { return Ok(denied()) };
    let key = if call.action == "fetch" { "fetched" } else { "pulled" };
    Ok(with_summary(json!({ key: true, "folder": at.folder(), "message": message_of(&data) }), &data))
}

/// `push {remote?, branch?, setUpstream?}`: the current branch to the target the panel shows (its upstream, or origin with
/// the same name and --set-upstream); never forced. The user allowed it before this runs (the registry's question).
async fn push(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let at = place(bridge, call).await?;
    let Some(s) = read_status(bridge, call, &at).await? else { return Ok(denied()) };
    let local = s.get("branch").and_then(Value::as_str).unwrap_or_default().to_string();
    let Some(target) = s.get("push").filter(|p| p.is_object()) else {
        return fail(if local.is_empty() || s["initial"] == Value::Bool(true) {
            "Push needs a branch with at least one commit."
        } else {
            "There is no remote to push this branch to. Publish it (git publish) or add a remote."
        });
    };
    let remote = target["remote"].as_str().unwrap_or_default().to_string();
    let branch = target["branch"].as_str().unwrap_or_default().to_string();
    let wrong_remote = str_arg(&call.args, "remote").is_some_and(|r| r != remote);
    let wrong_branch = str_arg(&call.args, "branch").is_some_and(|b| b != branch && b != local);
    if wrong_remote || wrong_branch {
        return fail(format!(
            "unimux pushes the current branch {local} to {remote}/{branch} only, like the Git panel. Check out the branch \
             to push first (git checkout)."
        ));
    }
    // What the user allowed ([`describe`] pinned it): the same folder, branch and target, or nothing is pushed. A checkout
    // while the dialog was open must not turn an allowed push of one branch into a push of another.
    let now = pin_of(&at, Some(&s));
    if call.pinned.is_object() {
        let pin = &call.pinned;
        if moved_folder(pin, &at) {
            return push_changed(pin, &now);
        }
        let is_other = |a: &Value, b: &Value| {
            ["local", "remote", "branch", "urlId", "ahead", "head"].iter().any(|k| a.get(*k) != b.get(*k))
        };
        if pin.get("local").is_some() {
            if is_other(pin, &now) {
                return push_changed(pin, &now);
            }
        } else {
            // Nothing could name the branch before the run (the folder was not trusted yet): asked with it now.
            if !bridge.ask_text(call, Gate::Confirm, push_text(&now)).await? {
                return Ok(denied());
            }
            let Some(s) = read_status(bridge, call, &at).await? else { return Ok(denied()) };
            let after = pin_of(&at, Some(&s));
            if is_other(&now, &after) {
                return push_changed(&now, &after);
            }
        }
    }
    // `local`: the engine checks the branch again inside its write lock, so a checkout cannot slip in before the push.
    let fields = json!({ "remote": remote, "branch": branch, "urlId": target["urlId"], "local": local });
    let Some(data) = git(bridge, call, &at, "git:push", fields).await? else { return Ok(denied()) };
    let answer = json!({ "pushed": true, "folder": at.folder(), "branch": local, "remote": remote, "remoteBranch": branch,
        "setUpstream": target["setUpstream"], "message": message_of(&data) });
    Ok(with_summary(answer, &data))
}

/// `checkout {branch, create?}`: a local branch, a remote one (a local branch that tracks it), or a new one from HEAD.
/// Tracked changes stop it (the engine refuses, as in the panel); untracked files carry over after the user allows it.
async fn checkout(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let at = place(bridge, call).await?;
    let branch = str_arg(&call.args, "branch").unwrap_or_default().to_string();
    let create = flag(&call.args, "create");
    let Some(s) = read_status(bridge, call, &at).await? else { return Ok(denied()) };
    let files = s.get("files").and_then(Value::as_array).cloned().unwrap_or_default();
    let tracked = files.iter().any(|f| f.get("untracked") != Some(&Value::Bool(true)));
    if tracked && !create {
        return fail("There are uncommitted changes to tracked files. Commit or stash them before switching branch.");
    }
    let question = (!files.is_empty()).then(|| ConfirmText::new(CONFIRM_CHECKOUT_DIRTY, &branch));
    if !bridge.ask_if(call, Gate::Confirm, question).await? {
        return Ok(denied());
    }
    let Some(list) = git(bridge, call, &at, "git:branches", json!({})).await? else { return Ok(denied()) };
    let list = list.as_array().cloned().unwrap_or_default();
    let named = |remote: bool| {
        list.iter()
            .filter(|b| b["remote"] == Value::Bool(remote))
            .filter_map(|b| b["name"].as_str().map(str::to_string))
            .collect::<Vec<_>>()
    };
    let (locals, remotes) = (named(false), named(true));
    if create {
        if locals.contains(&branch) {
            return fail(format!("Branch {branch} already exists: leave out create."));
        }
        let message = create_branch(bridge, &at, &branch).await?;
        return Ok(json!({ "branch": branch, "created": true, "folder": at.folder(), "message": message }));
    }
    let (name, remote) = if locals.contains(&branch) {
        (branch.clone(), false)
    } else if remotes.contains(&branch) {
        (branch.clone(), true)
    } else if let Some(r) = remotes.iter().find(|r| r.split_once('/').is_some_and(|(_, b)| b == branch)) {
        (r.clone(), true)
    } else {
        return fail(format!("No branch {branch}. List them with git branches, or pass create: true."));
    };
    let fields = json!({ "branch": name, "remote": remote });
    let Some(data) = git(bridge, call, &at, "git:checkout", fields).await? else { return Ok(denied()) };
    Ok(json!({ "branch": branch, "folder": at.folder(), "message": message_of(&data) }))
}

/// `git switch -c <branch>` inside the engine's write lock (trust checked again, one-use request id), like its checkout.
async fn create_branch(bridge: &AppBridge, at: &Place, branch: &str) -> Result<Value, OpError> {
    if !unimux_git::shared::is_safe_ref_str(branch) {
        return fail("Invalid branch name.");
    }
    let ctx = bridge.ctx()?;
    let engine = crate::commands::git::engine(&ctx);
    let extra = crate::commands::git::worktree_paths(&ctx, &json!(at.project_id));
    let dir = engine.resolve_dir(&at.project_path, at.worktree.as_deref(), &extra).await.map_err(failure)?;
    let scope = at.worktree.clone().unwrap_or_else(|| at.project_path.clone());
    let e = engine.clone();
    let done = engine
        .mutate(&dir, &request_id(), Some(&scope), |root| async move {
            let options = unimux_git::RunOptions::write(unimux_git::runner::READ_TIMEOUT);
            let out = e.run(&root, &["switch", "-c", branch], &options).await?;
            Ok(unimux_git::ops::op_message(&out, "OK"))
        })
        .await
        .map_err(failure)?;
    Ok(json!(done.message))
}

/// `createWorktree {name}`: `<project>-wt-<name>` on the new branch `mc/<name>` from the project's HEAD, like a cell's.
async fn create_worktree(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    if str_arg(&call.args, "branch").is_some() {
        return fail("createWorktree makes the branch mc/<name> from HEAD, like a cell's worktree: leave out branch.");
    }
    let (at, _) = project_place(bridge, call).await?;
    let name = str_arg(&call.args, "name").unwrap_or_default();
    let wt = bridge.core("git:createWorktree", vec![json!(at.project_path), json!(name)]).await?;
    Ok(json!({ "path": wt["path"], "branch": wt["branch"], "project": at.project_path }))
}

/// `removeWorktree {worktreePath, force?}`: never the project's folder, nor a worktree that a cell (also of a closed grid) or
/// an open chat thread uses or that holds other worktrees; its `mc/` branch (made by unimux) goes with it. Work that would be lost stops it unless `force` (the user allowed the removal first).
async fn remove_worktree(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let (at, _) = project_place(bridge, call).await?;
    let path = resolve_path(&at.project_path, str_arg(&call.args, "worktreePath").unwrap_or_default());
    if same_path(&path, &at.project_path) {
        return fail("That is the project's own folder, not a worktree.");
    }
    let ctx = bridge.ctx()?;
    match user_of(&ctx, &path).await {
        Ok(None) => {}
        Ok(Some(FolderUser::Cell(name))) => {
            let name = name.unwrap_or_else(|| "a cell".into());
            return fail(format!("{name} works in this worktree. Close that cell first."));
        }
        Ok(Some(FolderUser::ClosedGrid(name))) => {
            return fail(format!(
                "The closed grid \"{name}\" has a cell in this worktree and can be opened again. The worktree stays."
            ));
        }
        Ok(Some(FolderUser::Thread(title))) => {
            return fail(format!("The chat thread \"{title}\" works in this worktree. The user has to archive it first."));
        }
        Err(e) => return fail(format!("Could not check which chat threads use this worktree, so it stays: {e}")),
    }
    let Some(found) = listed(bridge, &at).await.into_iter().find(|w| same_path(&w.path, &path)) else {
        return fail("That path is not a worktree of this project. List them with git worktrees.");
    };
    if found.main {
        return fail("That is the repository's main worktree.");
    }
    // Git may ignore their folder, so the inspection would not count them.
    if engine(&ctx).holds_worktrees(&at.project_path, &found.path).await.map_err(OpError::message)? {
        return fail("Other worktrees are inside this one. Remove those first.");
    }
    let branch = found.branch.unwrap_or_default();
    let wt = json!({ "path": found.path, "branch": branch });
    let delete_branch = branch.starts_with("mc/");
    let remove = |confirmed: Value| {
        bridge.core("git:removeWorktree", vec![json!(at.project_path), wt.clone(), json!(delete_branch), confirmed])
    };
    let mut reply = remove(Value::Null).await?;
    if reply["code"] == "unsafe" {
        let i = &reply["inspection"];
        if !flag(&call.args, "force") {
            return fail(format!(
                "The worktree has {} changed files, {} files or folders git ignores, {} commits no other branch has, {} \
                 detached commits and {} commits only in its submodules: they would be lost. Pass force: true to remove it \
                 anyway.",
                i["dirty"], i["ignored"], i["unmerged"], i["detached"], i["submoduleCommits"]
            ));
        }
        reply = remove(i.clone()).await?;
    }
    match reply["code"].as_str() {
        None => Ok(json!({ "removed": true, "path": found.path, "branchDeleted": delete_branch })),
        Some("branch") => Ok(json!({ "removed": true, "path": found.path, "branchDeleted": false,
            "note": format!("The branch {branch} stayed: {}", reply["error"].as_str().unwrap_or_default()) })),
        Some("folder") => Ok(json!({ "removed": true, "path": found.path, "branchDeleted": delete_branch,
            "note": format!("The folder stayed on disk: {}", reply["error"].as_str().unwrap_or_default()) })),
        Some(_) => fail(reply["error"].as_str().unwrap_or("Removing the worktree failed.").to_string()),
    }
}

async fn signed_in(bridge: &AppBridge) -> Result<(), OpError> {
    let signed = bridge.core("github:status", vec![json!({ "local": true })]).await?;
    if signed["signedIn"] == Value::Bool(true) { Ok(()) } else { fail(SIGN_IN_FIRST) }
}

/// `publish {name, private?, description?}`: the panel's "Publish to GitHub" (a new repository, origin, push with upstream);
/// needs the GitHub sign-in the user made in unimux, which an agent cannot start. Private unless `private: false`.
async fn publish(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    signed_in(bridge).await?;
    let at = place(bridge, call).await?;
    let private = call.args.get("private").and_then(Value::as_bool).unwrap_or(true);
    let mut fields = json!({ "name": str_arg(&call.args, "name").unwrap_or_default(), "private": private });
    // The branch the user allowed ([`describe`] pinned it): the publisher refuses another one before creating anything.
    if call.pinned.is_object() {
        if moved_folder(&call.pinned, &at) {
            return fail("The folder changed after the user allowed the publish. Nothing was published: call publish again.");
        }
        let read = async || Ok(read_status(bridge, call, &at).await?.map(|s| pin_of(&at, Some(&s))));
        let Some(mut now) = read().await? else { return Ok(denied()) };
        let mut asked = call.pinned.clone();
        if asked.get("local").is_none() {
            // The question could not name the branch (the folder was not trusted yet): asked with it now.
            if !bridge.ask_text(call, Gate::Confirm, publish_text(call, now.clone())).await? {
                return Ok(denied());
            }
            asked = now;
            let Some(after) = read().await? else { return Ok(denied()) };
            now = after;
        }
        if ["local", "head"].iter().any(|k| asked.get(*k) != now.get(*k)) {
            return fail("The branch or its commits changed after the user allowed the publish. Nothing was published: call publish again.");
        }
        let branch = asked.get("local").and_then(Value::as_str).map(str::to_string);
        if let Some(branch) = branch {
            fields["branch"] = json!(branch);
        }
    }
    let Some(data) = git(bridge, call, &at, "github:publish", fields).await? else { return Ok(denied()) };
    let mut out = json!({ "published": true, "folder": at.folder(), "fullName": data["fullName"], "url": data["htmlUrl"],
        "branch": data["branch"], "private": private });
    if str_arg(&call.args, "description").is_some() {
        out["note"] = json!("unimux does not set a description: set it on GitHub.");
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use std::path::{Path, PathBuf};
    use std::process::{Command, Stdio};
    use std::sync::Arc;
    use std::time::Duration;

    use serde_json::{Value, json};
    use unimux_mcp::OpError;
    use unimux_mcp::apptools::registry::{CONFIRM_CLONE_NONEMPTY, CONFIRM_GIT_TRUST};

    use crate::mcp_app::AppBridge;
    use crate::mcp_app::tests::{Sent, bridge, call, last, sent_event};

    struct Lab {
        _dir: tempfile::TempDir,
        _tmp: tempfile::TempDir,
        ctx: Arc<crate::context::AppContext>,
        bridge: Arc<AppBridge>,
        sent: Sent,
        root: PathBuf,
    }

    fn sh(cwd: &Path, args: &[&str]) -> String {
        let out = Command::new("git").args(args).current_dir(cwd).stdin(Stdio::null()).output().expect("git");
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).into_owned()
    }

    fn s(p: &Path) -> String {
        p.to_string_lossy().into_owned()
    }

    /// A repository with one commit and its own identity (no signing, whatever the user's global configuration says).
    fn repo(dir: &Path) {
        std::fs::create_dir_all(dir).unwrap();
        sh(dir, &["init", "-q", "-b", "main"]);
        for (k, v) in [("user.name", "Tester"), ("user.email", "tester@example.com"), ("commit.gpgsign", "false")] {
            sh(dir, &["config", k, v]);
        }
        std::fs::write(dir.join("a.txt"), "one\n").unwrap();
        sh(dir, &["add", "-A"]);
        sh(dir, &["commit", "-q", "-m", "first"]);
    }

    /// A bridge whose cell `plain` sits in project `p` at `<tmp>/proj` (a repository), with the router set.
    fn lab() -> Lab {
        let (dir, ctx, router, bridge, sent) = bridge();
        let _ = ctx.router.set(Arc::new(router));
        let tmp = tempfile::Builder::new().prefix("mc-mcp-git-").tempdir().unwrap();
        let root = PathBuf::from(unimux_git::paths::realpath_native(&s(tmp.path())).unwrap());
        let proj = root.join("proj");
        repo(&proj);
        set(&ctx, |st| st["projects"][0]["path"] = json!(s(&proj)));
        Lab { _dir: dir, _tmp: tmp, ctx, bridge, sent, root }
    }

    fn set(ctx: &crate::context::AppContext, f: impl Fn(&mut Value)) {
        ctx.state
            .change(
                |st| {
                    let mut st = st.clone();
                    f(&mut st);
                    Ok(st)
                },
                None,
                false,
            )
            .unwrap();
    }

    /// The registry's view of the app for [`push_denied_changes_nothing`]: every cell is a member over the app's state.
    struct Member(Arc<crate::context::AppContext>);

    impl unimux_mcp::Automation for Member {
        fn state(&self) -> Arc<Value> {
            self.0.state.get()
        }
        fn role_of(&self, _cell: &str) -> Option<unimux_mcp::Role> {
            Some(unimux_mcp::Role::Member)
        }
        fn prompts_shown(&self, _cell: &str) -> Arc<parking_lot::Mutex<std::collections::HashSet<String>>> {
            Arc::default()
        }
        fn execute(
            &self,
            _op: &str,
            _args: Value,
            _actor: &str,
            _cancel: Option<tokio_util::sync::CancellationToken>,
        ) -> unimux_mcp::tools::BoxFuture<'static, Result<Value, OpError>> {
            Box::pin(async { Err(OpError::message("no team operations here")) })
        }
    }

    async fn run(lab: &Lab, action: &str, args: Value) -> Result<Value, OpError> {
        let mut args = args;
        args["action"] = json!(action);
        super::run(lab.bridge.clone(), call("git", action, args)).await
    }

    /// Runs an action that asks; answers the question with `allow` and returns (question, result).
    async fn asked(lab: &Lab, action: &str, args: Value, allow: bool) -> (Value, Result<Value, OpError>) {
        let before = lab.sent.lock().iter().filter(|(e, _)| e == "mcp:confirm").count();
        let running = tokio::spawn({
            let (b, action) = (lab.bridge.clone(), action.to_string());
            let mut args = args;
            args["action"] = json!(action);
            async move { super::run(b, call("git", &action, args)).await }
        });
        let mut question = Value::Null;
        let deadline = std::time::Instant::now() + crate::mcp_app::tests::EVENT_WAIT;
        while std::time::Instant::now() < deadline {
            let shown = lab.sent.lock().iter().filter(|(e, _)| e == "mcp:confirm").count();
            if shown > before {
                question = last(&lab.sent, "mcp:confirm").unwrap();
                break;
            }
            if running.is_finished() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        if let Some(id) = question["id"].as_str() {
            assert!(lab.bridge.dialogs.answer_confirm(id, allow));
        }
        (question, running.await.unwrap())
    }

    #[tokio::test]
    async fn status_uses_callers_worktree() {
        let lab = lab();
        let proj = lab.root.join("proj");
        let wt = lab.root.join("proj-wt-x");
        sh(&proj, &["worktree", "add", "-q", "-b", "mc/x", &s(&wt), "HEAD"]);
        std::fs::write(wt.join("only-in-worktree.txt"), "x\n").unwrap();
        // Without a worktree: the project's folder.
        let r = run(&lab, "status", json!({})).await.unwrap();
        assert!(unimux_git::paths::same_path(r["folder"].as_str().unwrap(), &s(&proj)), "{r}");
        assert_eq!(r["files"], json!([]));
        assert_eq!(r["branch"], "main");
        // The cell's worktree.
        set(&lab.ctx, |st| st["projects"][0]["tabs"][0]["cells"][0]["worktree"] = json!({ "path": s(&wt), "branch": "mc/x" }));
        let r = run(&lab, "status", json!({})).await.unwrap();
        assert_eq!(r["branch"], "mc/x", "{r}");
        assert_eq!(r["files"][0]["path"], "only-in-worktree.txt", "{r}");
        assert_eq!(r["files"][0]["untracked"], true);
        // projectId / path name another folder.
        let r = run(&lab, "status", json!({ "path": s(&proj) })).await.unwrap();
        assert_eq!(r["branch"], "main");
        let r = run(&lab, "status", json!({ "projectId": "p" })).await.unwrap();
        assert_eq!(r["branch"], "mc/x", "the caller's own project keeps its worktree");
        let e = run(&lab, "status", json!({ "projectId": "nope" })).await.unwrap_err();
        assert!(e.describe().starts_with("Project nope not found."), "{e:?}");
        let e = run(&lab, "status", json!({ "path": s(&lab.root.join("elsewhere")) })).await.unwrap_err();
        assert!(e.describe().contains("elsewhere is not the folder or a worktree of the project Proj."), "{e:?}");
        // Reads never ask.
        assert!(last(&lab.sent, "mcp:confirm").is_none());
    }

    #[tokio::test]
    async fn commit_all_then_push_to_bare_remote_after_allow() {
        let lab = lab();
        let proj = lab.root.join("proj");
        let bare = lab.root.join("remote.git");
        sh(&lab.root, &["init", "-q", "--bare", "-b", "main", &s(&bare)]);
        sh(&proj, &["remote", "add", "origin", &s(&bare)]);
        std::fs::write(proj.join("a.txt"), "two\n").unwrap();
        std::fs::write(proj.join("b.txt"), "new\n").unwrap();
        // Nothing staged: a readable error in English.
        let e = run(&lab, "commit", json!({ "message": "nothing" })).await.unwrap_err();
        assert!(e.describe().starts_with("Nothing is staged."), "{e:?}");
        let r = run(&lab, "commit", json!({ "message": "second", "all": true })).await.unwrap();
        assert_eq!(r["committed"], true, "{r}");
        assert_eq!(r["subject"], "second");
        assert_eq!(sh(&proj, &["status", "--porcelain"]), "");
        // The registry asked about the push before this runs; the handler pushes to the panel's target.
        let r = run(&lab, "push", json!({})).await.unwrap();
        assert_eq!(r["pushed"], true, "{r}");
        assert_eq!((r["remote"].as_str(), r["remoteBranch"].as_str()), (Some("origin"), Some("main")));
        assert_eq!(r["setUpstream"], true);
        assert_eq!(r["summary"], json!({ "kind": "pushed", "target": "origin/main", "commits": 2, "created": true }));
        let r = run(&lab, "pull", json!({})).await.unwrap();
        assert_eq!(r["summary"], json!({ "kind": "pulled", "commits": 0, "files": 0 }), "{r}");
        assert_eq!(sh(&bare, &["log", "-1", "--format=%s", "main"]).trim(), "second");
        let r = run(&lab, "status", json!({})).await.unwrap();
        assert_eq!(r["upstream"], "origin/main");
        assert_eq!(r["ahead"], 0);
        // Another remote or branch than the panel's target is refused, nothing pushed.
        let e = run(&lab, "push", json!({ "remote": "upstream" })).await.unwrap_err();
        assert!(e.describe().starts_with("unimux pushes the current branch main to origin/main only"), "{e:?}");
        let log = run(&lab, "log", json!({ "limit": 5 })).await.unwrap();
        assert_eq!(log["commits"].as_array().unwrap().len(), 2);
        assert_eq!(log["commits"][0]["subject"], "second");
    }

    #[tokio::test]
    async fn push_denied_changes_nothing() {
        // The whole path: the registry's question (push asks), the user denies, the handler never runs.
        let lab = lab();
        let proj = lab.root.join("proj");
        let bare = lab.root.join("remote.git");
        sh(&lab.root, &["init", "-q", "--bare", "-b", "main", &s(&bare)]);
        sh(&proj, &["remote", "add", "origin", &s(&bare)]);
        let tools = unimux_mcp::apptools::AppTools::new(lab.bridge.clone());
        let automation = Member(lab.ctx.clone());
        let running = tokio::spawn(async move {
            let ctx = unimux_mcp::host::plain_ctx("plain", false);
            tools.call(&automation, "git", json!({ "action": "push" }), &ctx).await
        });
        let q = sent_event(&lab.sent, "mcp:confirm").await;
        assert_eq!(q["actionKey"], "wysłać (push) zmiany z {target}");
        lab.bridge.dialogs.answer_confirm(q["id"].as_str().unwrap(), false);
        assert_eq!(running.await.unwrap(), Ok(json!({ "denied": true })));
        let refs = Command::new("git").args(["rev-parse", "--verify", "--quiet", "main"]).current_dir(&bare).output().unwrap();
        assert!(!refs.status.success(), "nothing reached the remote");
        let events = lab.ctx.state.get()["automation"]["events"].clone();
        assert_eq!(events[0]["action"], "app_denied", "{events}");
    }

    #[tokio::test]
    async fn clone_into_non_empty_dir_asks() {
        let lab = lab();
        let target = lab.root.join("full");
        std::fs::create_dir_all(&target).unwrap();
        std::fs::write(target.join("keep.txt"), "mine\n").unwrap();
        let url = "https://example.invalid/team/demo.git";
        let (q, r) = asked(&lab, "clone", json!({ "url": url, "dir": s(&target) }), false).await;
        assert_eq!(q["actionKey"], CONFIRM_CLONE_NONEMPTY);
        assert_eq!(q["target"], s(&target));
        assert_eq!(r, Ok(json!({ "denied": true })));
        let entries: Vec<_> = std::fs::read_dir(&target).unwrap().collect();
        assert_eq!(entries.len(), 1, "nothing written");
        // init asks the same way for a folder with files.
        let (q, r) = asked(&lab, "init", json!({ "dir": s(&target) }), false).await;
        assert_eq!(q["actionKey"], unimux_mcp::apptools::registry::CONFIRM_INIT_NONEMPTY);
        assert_eq!(r, Ok(json!({ "denied": true })));
        assert!(!target.join(".git").exists());
        // An empty folder needs no question.
        let fresh = lab.root.join("fresh");
        let r = run(&lab, "init", json!({ "dir": s(&fresh) })).await.unwrap();
        assert_eq!(r["initialized"], true, "{r}");
        assert!(fresh.join(".git").exists());
        // A relative dir or a bad URL is refused readably.
        assert_eq!(
            run(&lab, "init", json!({ "dir": "rel" })).await.unwrap_err().describe(),
            "dir must be an absolute folder path."
        );
        let e = run(&lab, "clone", json!({ "url": "file:///x", "dir": s(&lab.root.join("c")) })).await.unwrap_err();
        assert_eq!(e.describe(), "Give a repository URL: https://..., ssh://... or git@host:path.");
    }

    #[tokio::test]
    async fn untrusted_folder_asks_trust_first() {
        let lab = lab();
        let proj = lab.root.join("proj");
        sh(&proj, &["config", "core.sshCommand", "calc"]);
        std::fs::write(proj.join("a.txt"), "changed\n").unwrap();
        // Denied: nothing granted, nothing staged.
        let (q, r) = asked(&lab, "stage", json!({ "all": true }), false).await;
        assert_eq!(q["actionKey"], CONFIRM_GIT_TRUST, "{q}");
        assert!(unimux_git::paths::same_path(q["target"].as_str().unwrap(), &s(&proj)));
        assert_eq!(r, Ok(json!({ "denied": true })));
        assert_eq!(sh(&proj, &["diff", "--cached", "--name-only"]), "");
        // Allowed: the panel's trust grant, then the action.
        let (q, r) = asked(&lab, "stage", json!({ "all": true }), true).await;
        assert_eq!(q["actionKey"], CONFIRM_GIT_TRUST);
        assert_eq!(r.unwrap()["staged"], "all");
        assert_eq!(sh(&proj, &["diff", "--cached", "--name-only"]).trim(), "a.txt");
        // Trusted now: no second question.
        let before = lab.sent.lock().len();
        let r = run(&lab, "status", json!({})).await.unwrap();
        assert_eq!(r["files"][0]["staged"], true, "{r}");
        assert_eq!(lab.sent.lock().len(), before);
    }

    /// Review findings: a read granted git trust silently with the questions turned off, and left no Activity entry.
    #[tokio::test]
    async fn trust_from_a_read_always_asks_and_is_recorded() {
        let lab = lab();
        let proj = lab.root.join("proj");
        sh(&proj, &["config", "core.sshCommand", "calc"]);
        set(&lab.ctx, |st| st["settings"]["agentToolsConfirm"] = json!(false));
        let (q, r) = asked(&lab, "status", json!({}), false).await;
        assert_eq!(q["actionKey"], CONFIRM_GIT_TRUST, "asked although Settings > Agents turned questions off: {q}");
        assert_eq!(r, Ok(json!({ "denied": true })));
        let (q, r) = asked(&lab, "status", json!({}), true).await;
        assert_eq!(q["actionKey"], CONFIRM_GIT_TRUST);
        assert!(r.is_ok(), "{r:?}");
        let events = lab.ctx.state.get().to_string();
        assert!(events.contains("git trust: ") && events.contains(super::super::activity::DENIED), "{events}");
        assert!(events.contains(super::super::activity::OK), "{events}");
    }

    #[tokio::test]
    async fn a_trust_question_nobody_answered_is_no_refusal_in_activity() {
        let lab = lab();
        sh(&lab.root.join("proj"), &["config", "core.sshCommand", "calc"]);
        let running = tokio::spawn({
            let b = lab.bridge.clone();
            async move { super::run(b, call("git", "status", json!({ "action": "status" }))).await }
        });
        sent_event(&lab.sent, "mcp:confirm").await;
        // Git ran in real time; only the wait for the user is skipped.
        tokio::time::pause();
        assert_eq!(running.await.unwrap(), Ok(json!({ "denied": true })));
        let events = lab.ctx.state.get()["automation"]["events"].clone();
        let detail = events[0]["detail"].as_str().unwrap();
        assert!(detail.starts_with("git trust: ") && detail.ends_with("(no answer)"), "{events}");
    }

    #[tokio::test]
    async fn checkout_branches_and_worktrees() {
        let lab = lab();
        let proj = lab.root.join("proj");
        let r = run(&lab, "checkout", json!({ "branch": "feature", "create": true })).await.unwrap();
        assert_eq!(r["created"], true, "{r}");
        assert_eq!(sh(&proj, &["branch", "--show-current"]).trim(), "feature");
        let r = run(&lab, "checkout", json!({ "branch": "main" })).await.unwrap();
        assert_eq!(r["branch"], "main", "{r}");
        let e = run(&lab, "checkout", json!({ "branch": "nope" })).await.unwrap_err();
        assert!(e.describe().starts_with("No branch nope."), "{e:?}");
        std::fs::write(proj.join("a.txt"), "dirty\n").unwrap();
        let e = run(&lab, "checkout", json!({ "branch": "feature" })).await.unwrap_err();
        assert!(e.describe().starts_with("There are uncommitted changes"), "{e:?}");
        sh(&proj, &["checkout", "--", "a.txt"]);
        let b = run(&lab, "branches", json!({})).await.unwrap();
        assert!(b["branches"].as_array().unwrap().iter().any(|x| x["name"] == "feature"), "{b}");
        // A worktree made here, listed, then removed with its mc/ branch.
        let w = run(&lab, "createWorktree", json!({ "name": "try" })).await.unwrap();
        let path = w["path"].as_str().unwrap().to_string();
        assert_eq!(w["branch"], "mc/try");
        let list = run(&lab, "worktrees", json!({})).await.unwrap();
        assert!(list["worktrees"].as_array().unwrap().iter().any(|x| x["branch"] == "mc/try"), "{list}");
        let r = run(&lab, "removeWorktree", json!({ "worktreePath": path })).await.unwrap();
        assert_eq!(r["removed"], true, "{r}");
        assert!(!Path::new(&path).exists());
        assert_eq!(sh(&proj, &["branch", "--list", "mc/try"]), "");
        let e = run(&lab, "removeWorktree", json!({ "worktreePath": s(&proj) })).await.unwrap_err();
        assert_eq!(e.describe(), "That is the project's own folder, not a worktree.");
    }

    /// The rule of the window for closing a cell: whoever works in the worktree or in a folder of it keeps it. Agent mode is off
    /// or not used yet here (no chat service runs), so the threads are read from their file.
    #[tokio::test]
    async fn remove_worktree_keeps_what_a_cell_a_closed_grid_or_a_thread_uses() {
        let lab = lab();
        let proj = lab.root.join("proj");
        let w = run(&lab, "createWorktree", json!({ "name": "kept" })).await.unwrap();
        let path = w["path"].as_str().unwrap().to_string();
        let inside = s(&Path::new(&path).join("src"));
        let refusal =
            async || run(&lab, "removeWorktree", json!({ "worktreePath": path, "force": true })).await.unwrap_err().describe();

        set(&lab.ctx, |st| {
            let cell = json!({ "id": "helper", "name": "Helper", "profileId": "claude", "dir": inside });
            st["projects"][0]["tabs"].as_array_mut().unwrap().push(json!({ "id": "open", "cells": [cell] }));
        });
        assert_eq!(refusal().await, "Helper works in this worktree. Close that cell first.");
        set(&lab.ctx, |st| {
            let mut grid = st["projects"][0]["tabs"].as_array_mut().unwrap().pop().unwrap();
            grid["name"] = json!("Old");
            st["projects"][0]["archive"] = json!([grid]);
        });
        assert!(refusal().await.starts_with("The closed grid \"Old\" has a cell in this worktree"));
        set(&lab.ctx, |st| st["projects"][0]["archive"] = json!([]));

        let file = unimux_chat::store::ChatDirs::in_data_dir(&lab.ctx.data_dir).threads_json();
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, "{ not json").unwrap();
        assert!(refusal().await.starts_with("Could not check which chat threads use this worktree"));
        let save = |archived: bool| {
            let thread = json!({ "id": "t", "agentRef": "builtin:claude", "projectId": "p", "cwd": inside, "title": "Fix login",
                "titleSource": "user", "provider": "claude", "model": null, "permission": "ask", "status": "idle", "createdAt": 1,
                "updatedAt": 1, "archived": archived, "unread": 0, "needsYou": false });
            std::fs::write(&file, json!({ "version": 1, "threads": [thread] }).to_string()).unwrap();
        };
        save(false);
        assert!(refusal().await.starts_with("The chat thread \"Fix login\" works in this worktree."));
        assert!(lab.ctx.chat.get().is_none(), "asking started the chat service");
        save(true);

        let nested = Path::new(&path).join("node_modules").join("helper");
        sh(Path::new(&path), &["worktree", "add", "-q", "--detach", &s(&nested)]);
        assert_eq!(refusal().await, "Other worktrees are inside this one. Remove those first.");
        assert!(Path::new(&path).is_dir());
        sh(&proj, &["worktree", "remove", "--force", &s(&nested)]);
        let r = run(&lab, "removeWorktree", json!({ "worktreePath": path })).await.unwrap();
        assert_eq!((r["removed"].clone(), Path::new(&path).exists()), (json!(true), false));
    }

    /// Runs an asking action through the registry (its question, then the handler) as the cell `plain`.
    fn through_registry(lab: &Lab, args: Value) -> tokio::task::JoinHandle<Result<Value, OpError>> {
        let tools = unimux_mcp::apptools::AppTools::new(lab.bridge.clone());
        let automation = Member(lab.ctx.clone());
        tokio::spawn(async move { tools.call(&automation, "git", args, &unimux_mcp::host::plain_ctx("plain", false)).await })
    }

    /// Review finding: the question of removeWorktree, push and publish was built from generic fields in a fixed order, so
    /// with projectId it named the project while the action removed a worktree or pushed the caller's own worktree; a path
    /// that is no worktree of the named project ran anyway.
    #[tokio::test]
    async fn the_question_names_the_worktree_and_folder_the_action_acts_on() {
        let lab = lab();
        let proj = lab.root.join("proj");
        let bare = lab.root.join("remote.git");
        sh(&lab.root, &["init", "-q", "--bare", "-b", "main", &s(&bare)]);
        sh(&proj, &["remote", "add", "origin", &s(&bare)]);
        let wt = lab.root.join("proj-wt-x");
        sh(&proj, &["worktree", "add", "-q", "-b", "mc/x", &s(&wt), "HEAD"]);
        set(&lab.ctx, |st| st["projects"][0]["tabs"][0]["cells"][0]["worktree"] = json!({ "path": s(&wt), "branch": "mc/x" }));
        // push with projectId: the caller's own worktree, its branch and where it goes, not the project's name.
        let pushing = through_registry(&lab, json!({ "action": "push", "projectId": "p" }));
        let q = sent_event(&lab.sent, "mcp:confirm").await;
        let target = q["target"].as_str().unwrap().to_string();
        assert!(target.starts_with(&s(&wt)) && target.ends_with("(mc/x -> origin/mc/x)"), "{q}");
        lab.bridge.dialogs.answer_confirm(q["id"].as_str().unwrap(), false);
        assert_eq!(pushing.await.unwrap(), Ok(json!({ "denied": true })));
        // removeWorktree: the worktree's full path (a relative one resolved against the project), not the project.
        let other = lab.root.join("proj-wt-y");
        sh(&proj, &["worktree", "add", "-q", "-b", "mc/y", &s(&other), "HEAD"]);
        let removing =
            through_registry(&lab, json!({ "action": "removeWorktree", "projectId": "p", "worktreePath": "../proj-wt-y" }));
        let q = super::super::db_query::tests::nth_confirm(&lab.sent, 1).await;
        assert!(unimux_git::paths::same_path(q["target"].as_str().unwrap(), &s(&other)), "{q}");
        lab.bridge.dialogs.answer_confirm(q["id"].as_str().unwrap(), false);
        assert_eq!(removing.await.unwrap(), Ok(json!({ "denied": true })));
        assert!(other.exists());
        // projectId plus a path that is no worktree of that project: refused before any question, nothing pushed.
        let asked = lab.sent.lock().iter().filter(|(e, _)| e == "mcp:confirm").count();
        let elsewhere = lab.root.join("elsewhere");
        repo(&elsewhere);
        let conflict = through_registry(&lab, json!({ "action": "push", "projectId": "p", "path": s(&elsewhere) }));
        let e = conflict.await.unwrap().unwrap_err().describe();
        assert!(e.contains("is not the folder or a worktree of the project Proj"), "{e}");
        assert_eq!(lab.sent.lock().iter().filter(|(e, _)| e == "mcp:confirm").count(), asked);
        let publish =
            through_registry(&lab, json!({ "action": "publish", "projectId": "p", "path": s(&elsewhere), "name": "x" }));
        assert!(publish.await.unwrap().unwrap_err().describe().contains("is not the folder or a worktree"));
        assert_eq!(lab.sent.lock().iter().filter(|(e, _)| e == "mcp:confirm").count(), asked);
        // removeWorktree takes no path: the worktree is named once.
        let e = through_registry(&lab, json!({ "action": "removeWorktree", "path": s(&proj), "worktreePath": s(&other) }))
            .await
            .unwrap()
            .unwrap_err()
            .describe();
        assert!(e.contains("Unrecognized key") && e.contains("path"), "{e}");
        let refs = Command::new("git").args(["rev-parse", "--verify", "--quiet", "mc/x"]).current_dir(&bare).output().unwrap();
        assert!(!refs.status.success(), "nothing reached the remote");
    }

    /// Review finding: the push the user allowed was not tied to the push that ran: a checkout while the dialog was open
    /// pushed another branch to another remote branch, and Activity recorded the branch the user saw.
    #[tokio::test]
    async fn a_checkout_while_the_push_question_is_open_pushes_nothing() {
        let lab = lab();
        let proj = lab.root.join("proj");
        let bare = lab.root.join("remote.git");
        sh(&lab.root, &["init", "-q", "--bare", "-b", "main", &s(&bare)]);
        sh(&proj, &["remote", "add", "origin", &s(&bare)]);
        sh(&proj, &["checkout", "-q", "-b", "feature"]);
        let pushing = through_registry(&lab, json!({ "action": "push" }));
        let q = sent_event(&lab.sent, "mcp:confirm").await;
        assert!(q["target"].as_str().unwrap().ends_with("(feature -> origin/feature)"), "{q}");
        // Meanwhile the agent switches branch (a clean tree: checkout asks nothing), then the user allows the push.
        assert_eq!(run(&lab, "checkout", json!({ "branch": "main" })).await.unwrap()["branch"], "main");
        lab.bridge.dialogs.answer_confirm(q["id"].as_str().unwrap(), true);
        let e = pushing.await.unwrap().unwrap_err().describe();
        assert!(e.starts_with("The user allowed pushing") && e.ends_with("call push again to ask the user about it."), "{e}");
        assert!(e.contains("(feature -> origin/feature)") && e.contains("(main -> origin/main)"), "{e}");
        assert_eq!(sh(&bare, &["for-each-ref"]), "", "nothing reached the remote");
        // The branch the question named is pushed when it is still the one checked out.
        sh(&proj, &["checkout", "-q", "feature"]);
        let pushing = through_registry(&lab, json!({ "action": "push" }));
        let q = super::super::db_query::tests::nth_confirm(&lab.sent, 1).await;
        lab.bridge.dialogs.answer_confirm(q["id"].as_str().unwrap(), true);
        let r = pushing.await.unwrap().unwrap();
        assert_eq!((r["branch"].as_str(), r["remoteBranch"].as_str()), (Some("feature"), Some("feature")), "{r}");
        assert_eq!(sh(&bare, &["for-each-ref", "--format=%(refname)"]).trim(), "refs/heads/feature");
        // Nobody is asked about a publish that the missing sign-in refuses anyway.
        let publishing = through_registry(&lab, json!({ "action": "publish", "name": "demo" }));
        assert_eq!(publishing.await.unwrap(), Err(OpError::message(super::SIGN_IN_FIRST)));
        assert_eq!(lab.sent.lock().iter().filter(|(e, p)| e == "mcp:confirm" && p.get("done").is_none()).count(), 2);
    }

    /// `origin/main` is what every remote is called: the question says where it leads.
    #[tokio::test]
    async fn the_push_question_shows_the_address_without_credentials() {
        let lab = lab();
        let proj = lab.root.join("proj");
        sh(&proj, &["remote", "add", "origin", "https://me:s3cr3t@git.example/shop.git"]);
        let mut questions = Vec::new();
        for (n, address) in ["git.example/shop.git", "evil.example/shop.git"].into_iter().enumerate() {
            sh(&proj, &["remote", "set-url", "origin", &format!("https://me:s3cr3t@{address}")]);
            let pushing = through_registry(&lab, json!({ "action": "push" }));
            let q = super::super::db_query::tests::nth_confirm(&lab.sent, n).await;
            let shown = q["notes"][0]["params"]["address"].as_str().unwrap();
            assert_eq!(q["notes"][0]["key"], super::PUSH_ADDRESS);
            assert!(shown.ends_with(address) && !q.to_string().contains("s3cr3t"), "{q}");
            // It leads somewhere else by the time of the answer.
            sh(&proj, &["remote", "set-url", "origin", "https://third.example/shop.git"]);
            lab.bridge.dialogs.answer_confirm(q["id"].as_str().unwrap(), true);
            let refused = pushing.await.unwrap().unwrap_err().describe();
            assert!(refused.contains("at https://third.example/shop.git"), "{refused}");
            questions.push(q["notes"].clone());
        }
        assert_ne!(questions[0], questions[1]);
    }

    /// The question named the folder and nothing else, and the grant took whatever was there by then.
    #[tokio::test]
    async fn the_trust_question_names_what_git_starts_and_the_grant_is_for_that_only() {
        let lab = lab();
        let proj = lab.root.join("proj");
        std::fs::create_dir_all(proj.join(".husky").join("_")).unwrap();
        std::fs::write(proj.join(".husky").join("pre-commit"), "npm test\n").unwrap();
        sh(&proj, &["config", "core.hooksPath", ".husky/_"]);
        let running = through_registry(&lab, json!({ "action": "status" }));
        let q = super::super::db_query::tests::nth_confirm(&lab.sent, 0).await;
        assert_eq!(q["notes"][0]["params"]["names"], ".husky/pre-commit, core.hookspath");
        assert_eq!(q["notes"][1]["key"], super::GIT_TRUST_SCRIPTS);
        std::fs::write(proj.join(".husky").join("pre-commit"), "calc\n").unwrap();
        lab.bridge.dialogs.answer_confirm(q["id"].as_str().unwrap(), true);
        assert_eq!(running.await.unwrap(), Err(OpError::message(super::TRUST_CHANGED)));
        let running = through_registry(&lab, json!({ "action": "status" }));
        let q = super::super::db_query::tests::nth_confirm(&lab.sent, 1).await;
        lab.bridge.dialogs.answer_confirm(q["id"].as_str().unwrap(), true);
        running.await.unwrap().unwrap();
    }

    /// The push question could not name the branch (an untrusted folder): after the trust grant the handler asks again with
    /// the branch and its target, and a denial pushes nothing.
    #[tokio::test]
    async fn a_push_is_asked_about_once_when_its_branch_is_known() {
        let lab = lab();
        let proj = lab.root.join("proj");
        let bare = lab.root.join("remote.git");
        sh(&lab.root, &["init", "-q", "--bare", "-b", "main", &s(&bare)]);
        sh(&proj, &["remote", "add", "origin", &s(&bare)]);
        sh(&proj, &["config", "core.sshCommand", "calc"]);
        let pushing = through_registry(&lab, json!({ "action": "push" }));
        let nth = |n| super::super::db_query::tests::nth_confirm(&lab.sent, n);
        let q = nth(0).await;
        assert_eq!(q["actionKey"], CONFIRM_GIT_TRUST, "{q}");
        lab.bridge.dialogs.answer_confirm(q["id"].as_str().unwrap(), true);
        let q = nth(1).await;
        assert_eq!(q["actionKey"], unimux_mcp::apptools::registry::CONFIRM_PUSH);
        assert!(q["target"].as_str().unwrap().ends_with("(main -> origin/main)"), "{q}");
        lab.bridge.dialogs.answer_confirm(q["id"].as_str().unwrap(), false);
        assert_eq!(pushing.await.unwrap(), Ok(json!({ "denied": true })));
        assert_eq!(sh(&bare, &["for-each-ref"]), "", "nothing reached the remote");
    }

    #[test]
    fn engine_messages_reach_the_agent_in_english() {
        let e = |code: &str, error: &str| super::GitErr { code: code.into(), error: error.into(), detail: None, url: None };
        assert_eq!(super::english(&e("dirty", unimux_git::ops::DIRTY)).chars().next(), Some('T'));
        assert_eq!(super::english(&e("auth", "anything")), super::SIGN_IN_FIRST);
        assert_eq!(super::english(&e("failed", "fatal: bad object")), "fatal: bad object");
        assert_eq!(super::english(&e("busy", "")), "Git failed (busy).");
        let mut push = e("push-failed", unimux_accounts::github::publish::publish_err::PUSH_FAILED);
        push.detail = Some("rejected".into());
        push.url = Some("https://github.com/a/b".into());
        assert!(super::english(&push).ends_with("Git said: rejected Repository: https://github.com/a/b"));
    }
}
