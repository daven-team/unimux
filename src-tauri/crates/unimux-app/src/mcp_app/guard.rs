//! The questions of window actions whose need to ask depends on their arguments and on what the core knows (the window runs
//! the same src/shared functions as the UI and asks nobody): asked here, before the main window gets the action.
//!
//! - `ssh addHost` / `updateHost` that set a startup command: it is typed into the server's shell at every connection, by
//!   `ssh open`, a grid cell or the user's own click later, so it is a write to the server like `installKey` (always asked,
//!   the command shown).
//! - `ssh addHost` / `updateHost` that would send a saved login password somewhere new: saved passwords belong to the host
//!   or identity, not to an address, so a host moved to another address or port, or signing in with another login (an
//!   identity given or taken away) that has a saved password, would hand it to that server at the next connection (always
//!   asked, the address shown). `ssh removeIdentity` takes the identity away from its hosts the same way: each host that
//!   then signs in with its own saved password is asked about.
//! - `grids restore` by a cell that is not a coordinator, of a grid with agent cells: they start again, so it is the team
//!   create_grid asks about, with what each of them is told (Settings > Agents may turn the question off), and counts against "most agents at once": their
//!   slots are held from the check through the question until they count as started. A grid with a coordinator cell is
//!   refused: a non-coordinator never starts a coordinator (create_grid refuses it too).
//! - `projects update` that gives a project another folder: every agent, routine and workflow of the project works there from
//!   then on, so it asks with both folders; always when another project has a part of the new one (Settings > Agents may turn
//!   the question about any other folder off).
//! - `library send`: the text becomes a prompt of an agent, so the question shows it whole and nothing but that text goes out
//!   (Settings > Agents may turn the question off).
//! - `library update` that replaces the text of a prompt, by a caller that is not a coordinator: a snippet the user inserts
//!   (and that may send itself) would say something else, so it asks like `snippets save` (Settings > Agents may turn the
//!   question off).

use std::sync::Arc;
use std::sync::atomic::Ordering::SeqCst;

use serde_json::{Value, json};
use unimux_chat::PermissionLevel;
use unimux_core::i18n::translate;
use unimux_git::paths::{is_inside_path, resolve as resolve_path, same_path};
use unimux_mcp::approval::thread_key;
use unimux_mcp::apptools::registry::{
    CONFIRM_LIBRARY_SEND_OTHER, CONFIRM_PROJECT_FOLDER, CONFIRM_SNIPPET_OVERWRITE, CONFIRM_SNIPPET_RENAME,
    CONFIRM_SSH_SAVED_LOGIN, CONFIRM_SSH_STARTUP, CONFIRM_TEAM_CELLS, PROJECT_FOLDER_SHARED, RECEIVER_MAY_MORE, SNIPPET_NEW_NAME,
    SNIPPET_SENDS_ITSELF, SPAWN_OTHER_PROJECT, SPAWN_WHY,
};
use unimux_mcp::apptools::{Gate, confirm_on, find, target_of};
use unimux_mcp::service::model::{self, Stand, stand_in};
use unimux_mcp::service::spawn_log::{SpawnOutcome, SpawnRecord, spawned_cells};
use unimux_mcp::service::{PAUSED, archived_team, restore_refusal, told_to, told_without_role};
use unimux_mcp::{AppCall, ConfirmText, OpError};
use unimux_state::normalize::remote::normalize_address;

use super::AppBridge;
use super::activity::record_spawn;
use super::caller::{Caller, caller_of, cell_name, thread_name, threads};
use super::git::project_of;
use super::pause::{self, Needs};
use super::routines::profile_text;
use crate::commands::os::language;
use crate::routines::agreed;

/// The most of a startup command the dialog shows.
const COMMAND_SHOWN: usize = 2000;
/// The most of a name in the questions of `library` (a prompt's name and a thread's title have no limit).
const NAME_SHOWN: usize = 200;
const RESTORE_CHANGED: &str = "The archived grid changed while the user was asked, so it was not restored. Call it again: the user is then asked about what is in it now.";
const PROJECTS_CHANGED: &str = "The projects changed while the user was asked, so the folder stayed. Call it again: the user is then asked about what is there now.";
/// The window says the same of these two (src/renderer/src/mcpApp/library.ts).
const ONE_RECEIVER: &str = "Give exactly one of cellId and threadId.";
const SEND_CHANGED: &str = "The item or its receiver changed while the user was asked, so nothing was sent. Call it again: the user is then asked about them as they are now.";
const UPDATE_CHANGED: &str =
    "The prompt changed while the user was asked, so it stayed. Call it again: the user is then asked about it as it is now.";
/// The window says the same (src/renderer/src/mcpApp/ssh.ts).
const HOST_CHANGED: &str = "The host changed while the user was asked, so nothing was saved. Call it again: the user is then asked about it as it is now.";

fn s<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn list<'a>(state: &'a Value, key: &str) -> &'a [Value] {
    state.get(key).and_then(Value::as_array).map_or(&[], Vec::as_slice)
}

/// Runs a window action, after its question when it needs one (`{"denied": true}` when the user said no).
pub async fn window(bridge: Arc<AppBridge>, call: AppCall) -> Result<Value, OpError> {
    match (call.group.as_str(), call.action.as_str()) {
        ("ssh", "addHost" | "updateHost" | "removeIdentity") => host_change(&bridge, &call).await,
        ("grids", "restore") => restore(&bridge, &call).await,
        ("projects", "update") => project_update(&bridge, &call).await,
        ("library", "send") => library_send(&bridge, &call).await,
        ("library", "update") => library_update(&bridge, &call).await,
        ("mcpServers", "requestAdd") => {
            // The form that opens is the question: it adds nothing until the user saves it.
            call.owed.store(false, SeqCst);
            bridge.window(&call).await
        }
        _ => bridge.window(&call).await,
    }
}

/// The registry's question of `removeIdentity`.
fn removal_question(bridge: &AppBridge, call: &AppCall) -> ConfirmText {
    let def = find("ssh", "removeIdentity").expect("an action of the registry");
    ConfirmText::new(def.confirm.unwrap_or_default(), target_of(&bridge.state(), &call.cell, def, &call.args))
}

/// The gate of the question that [`window`] asks about this call, if it asks one.
pub(super) async fn asks_itself(bridge: &AppBridge, call: &AppCall) -> Option<Gate> {
    let state = bridge.state();
    match (call.group.as_str(), call.action.as_str()) {
        ("ssh", _) => (!host_questions(bridge, call).await.is_empty()).then_some(Gate::AlwaysConfirm),
        ("grids", _) => (!archived_team(&state, &call.cell, s(&call.args, "archivedId")).is_empty()).then_some(Gate::Confirm),
        ("library", "send") => send_question(bridge, call, &receiver(call)?).await.ok().map(|(gate, _)| gate),
        ("library", _) => overwrite_question(&state, call).map(|_| Gate::Confirm),
        ("projects", _) => moved_project(bridge, call).await.map(|moved| moved.gate()),
        _ => None,
    }
}

/// `ssh addHost`, `updateHost` and `removeIdentity`. The questions name what the hosts are now, so they are made again after
/// the answer, and the window gets the hosts as they were asked about.
async fn host_change(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let hosts = changed_hosts(&bridge.state(), call);
    let questions = host_questions(bridge, call).await;
    let mut asked = questions.clone();
    // The registry left its own question to be asked with these.
    if call.pinned["askedByRun"] == true && (confirm_on(&bridge.state()) || call.owed.load(SeqCst)) {
        asked.insert(0, removal_question(bridge, call));
    }
    if !bridge.ask_all(call, Gate::AlwaysConfirm, asked).await? {
        return Ok(json!({ "denied": true }));
    }
    if changed_hosts(&bridge.state(), call) != hosts || host_questions(bridge, call).await != questions {
        return Err(OpError::message(HOST_CHANGED));
    }
    let mut agreed = call.clone();
    agreed.args["agreedHosts"] = hosts;
    bridge.window(&agreed).await
}

/// The hosts that a call changes, by what its questions depend on (src/renderer/src/mcpApp/ssh.ts makes the same list).
fn changed_hosts(state: &Value, call: &AppCall) -> Value {
    let (key, id) = match call.action.as_str() {
        "removeIdentity" => ("identityId", s(&call.args, "identityId")),
        _ => ("id", s(&call.args, "hostId")),
    };
    let hosts = list(state, "sshHosts").iter().filter(|host| !id.is_empty() && s(host, key) == id);
    hosts.map(|host| ["id", "address", "port", "identityId", "startupCommand"].map(|key| host[key].clone())).collect()
}

/// Which saved passwords the SSH vault has (`ssh:vault:info`: owner IDs only). None when it cannot be read (an error, or an
/// answer without the lists): then every login counts as saved, and the question is asked.
async fn saved_logins(bridge: &AppBridge) -> Option<(Vec<String>, Vec<String>)> {
    let info = bridge.core("ssh:vault:info", vec![]).await.ok()?;
    let ids = |k: &str| -> Option<Vec<String>> {
        Some(info.get(k)?.as_array()?.iter().filter_map(Value::as_str).map(str::to_string).collect())
    };
    Some((ids("savedPasswords")?, ids("savedIdentityPasswords")?))
}

/// The questions of a call that changes hosts, in the order they are asked.
pub async fn host_questions(bridge: &AppBridge, call: &AppCall) -> Vec<ConfirmText> {
    if call.action == "removeIdentity" {
        return detach_questions(bridge, call).await;
    }
    let state = bridge.state();
    let args = &call.args;
    let arg = |k: &str| args.get(k).and_then(Value::as_str);
    let old = match call.action.as_str() {
        "updateHost" => match list(&state, "sshHosts").iter().find(|h| s(h, "id") == s(args, "hostId")) {
            Some(h) => Some(h.clone()),
            // The window answers "not found".
            None => return Vec::new(),
        },
        _ => None,
    };
    let old_ref = old.as_ref();
    let label = arg("label")
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .or_else(|| old_ref.map(|h| s(h, "label")))
        .or_else(|| arg("address"))
        .unwrap_or_default()
        .to_string();
    let mut out = Vec::new();
    // A startup command that was not there before (clearing one, or keeping the same, asks nothing).
    if let Some(command) = arg("startupCommand").filter(|c| !c.trim().is_empty())
        && old_ref.is_none_or(|h| s(h, "startupCommand").trim() != command.trim())
    {
        let mut shown: String = command.chars().take(COMMAND_SHOWN).collect();
        let total = command.chars().count();
        if total > COMMAND_SHOWN {
            // All of it is among the arguments below the question.
            shown.push_str(&format!(" ... (+{})", total - COMMAND_SHOWN));
        }
        out.push(ConfirmText::new(CONFIRM_SSH_STARTUP, label.clone()).with("command", shown));
    }
    // The login the host signs in with after the change: its identity's (when it exists) or its own.
    let identities = list(&state, "sshIdentities");
    let known = |id: &str| identities.iter().any(|i| s(i, "id") == id);
    let identity_before = old_ref.map(|h| s(h, "identityId")).filter(|id| !id.is_empty() && known(id));
    let identity_after = match arg("identityId") {
        Some(id) => Some(id).filter(|id| !id.is_empty() && known(id)),
        None => identity_before,
    };
    let address_after =
        arg("address").map_or_else(|| old_ref.map_or(String::new(), |h| s(h, "address").to_string()), str::to_string);
    let port_of = |v: Option<&Value>| v.and_then(Value::as_u64).unwrap_or(22);
    let port_after = args.get("port").and_then(Value::as_u64).unwrap_or_else(|| port_of(old_ref.and_then(|h| h.get("port"))));
    let moved = old_ref.is_some_and(|h| {
        normalize_address(s(h, "address")) != normalize_address(&address_after) || port_of(h.get("port")) != port_after
    });
    // Another login (an identity given, swapped or taken away): the saved password of the one it signs in with now goes to
    // the host's address, also when the host itself did not move (it may have moved while its identity masked its own).
    let new_login = identity_after != identity_before;
    if moved || new_login {
        let saved = match saved_logins(bridge).await {
            None => true,
            Some((hosts, ids)) => match identity_after {
                Some(id) => ids.iter().any(|x| x == id),
                None => old_ref.is_some_and(|h| hosts.iter().any(|x| x == s(h, "id"))),
            },
        };
        if saved {
            let address = format!("{}:{port_after}", normalize_address(&address_after));
            out.push(ConfirmText::new(CONFIRM_SSH_SAVED_LOGIN, label).with("address", address));
        }
    }
    // A moved host also carries the database connections tunnelled through it: their saved passwords go through the new
    // server from the next query on.
    if moved && let Some(h) = old_ref {
        let address = format!("{}:{port_after}", normalize_address(&address_after));
        out.extend(super::db::tunnel_questions(bridge, s(h, "id"), &address).await);
    }
    out
}

/// The questions of `removeIdentity`: every host of the identity that then signs in with its own saved password (none
/// when the identity does not exist: the window answers "not found").
async fn detach_questions(bridge: &AppBridge, call: &AppCall) -> Vec<ConfirmText> {
    let state = bridge.state();
    let identity = s(&call.args, "identityId");
    if identity.is_empty() || !list(&state, "sshIdentities").iter().any(|i| s(i, "id") == identity) {
        return Vec::new();
    }
    let hosts: Vec<&Value> = list(&state, "sshHosts").iter().filter(|h| s(h, "identityId") == identity).collect();
    if hosts.is_empty() {
        return Vec::new();
    }
    let saved = saved_logins(bridge).await;
    hosts
        .into_iter()
        .filter(|h| saved.as_ref().is_none_or(|(own, _)| own.iter().any(|x| x == s(h, "id"))))
        .map(|h| {
            let port = h.get("port").and_then(Value::as_u64).unwrap_or(22);
            let address = format!("{}:{port}", normalize_address(s(h, "address")));
            ConfirmText::new(CONFIRM_SSH_SAVED_LOGIN, s(h, "label")).with("address", address)
        })
        .collect()
}

/// A project that a `projects update` gives another folder.
#[derive(Debug, PartialEq)]
struct ProjectMove {
    name: String,
    old: String,
    new: String,
    /// The names of the other projects that have a part of the new folder.
    shared: Vec<String>,
}

impl ProjectMove {
    fn gate(&self) -> Gate {
        if self.shared.is_empty() { Gate::Confirm } else { Gate::AlwaysConfirm }
    }
}

/// The project of a `projects update` and the folder the call names, which may be the one it has.
async fn project_folder(bridge: &AppBridge, state: &Value, call: &AppCall) -> Option<(Value, String)> {
    let path = s(&call.args, "path").trim();
    let id = match s(&call.args, "projectId") {
        "current" => caller_of(bridge, &call.cell).await?.project_id?,
        id => id.to_string(),
    };
    // The window refuses the rest.
    let project =
        list(state, "projects").iter().find(|p| s(p, "id") == id && !path.is_empty() && !path.contains(char::is_control))?;
    Some((project.clone(), resolve_path(s(project, "path"), path)))
}

async fn moved_project(bridge: &AppBridge, call: &AppCall) -> Option<ProjectMove> {
    let state = bridge.state();
    let (project, new) = project_folder(bridge, &state, call).await?;
    let old = s(&project, "path");
    // A link to the folder it has could be turned to another one later.
    let is_same_text = if cfg!(windows) { old.to_lowercase() == new.to_lowercase() } else { old == new };
    if is_same_text && same_path(old, &new) {
        return None;
    }
    let others = list(&state, "projects").iter().filter(|p| s(p, "id") != s(&project, "id") && !s(p, "path").is_empty());
    let shared = others.filter(|p| is_inside_path(s(p, "path"), &new) || is_inside_path(&new, s(p, "path")));
    let shared = shared.map(|p| s(p, "name").to_string()).collect();
    Some(ProjectMove { name: s(&project, "name").into(), old: old.into(), new, shared })
}

/// `projects update`: asked when the project gets another folder. The window gets the folder as the question names it.
async fn project_update(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let moved = moved_project(bridge, call).await;
    if let Some(moved) = moved.as_ref().filter(|moved| !std::path::Path::new(&moved.new).is_dir()) {
        return Err(OpError::message(format!("The folder {} does not exist.", moved.new)));
    }
    let gate = moved.as_ref().map_or(Gate::Confirm, ProjectMove::gate);
    let question = moved.as_ref().map(|moved| {
        let question = ConfirmText::new(CONFIRM_PROJECT_FOLDER, &moved.name).with("old", &moved.old).with("new", &moved.new);
        match moved.shared.is_empty() {
            true => question,
            false => question.note(PROJECT_FOLDER_SHARED, [("projects", moved.shared.join(", "))]),
        }
    });
    if !bridge.ask_if(call, gate, question).await? {
        return Ok(json!({ "denied": true }));
    }
    if moved_project(bridge, call).await != moved {
        return Err(OpError::message(PROJECTS_CHANGED));
    }
    let mut agreed = call.clone();
    if let Some((_, folder)) = project_folder(bridge, &bridge.state(), call).await {
        agreed.args["path"] = json!(folder);
    }
    bridge.window(&agreed).await
}

/// The archived grid with this ID and the ID of its project.
fn archived_grid<'a>(state: &'a Value, id: &str) -> Option<(&'a str, &'a Value)> {
    let of = |project: &'a Value| Some((s(project, "id"), list(project, "archive").iter().find(|grid| s(grid, "id") == id)?));
    list(state, "projects").iter().find_map(of)
}

/// `grids restore`: the team question and the agent limit for a non-coordinator, then the main window's restore. The
/// limit's slots are held from the check until the restored cells count as running, so calls whose questions are open
/// meanwhile cannot take them too.
async fn restore(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let id = s(&call.args, "archivedId");
    let automation = bridge.automation();
    if let Some(refusal) = restore_refusal(&bridge.state(), &call.cell, id) {
        return Err(OpError::message(refusal));
    }
    let slots = match &automation {
        Some(a) => Some(a.restore_team(&call.cell, id)?),
        None => None,
    };
    let team = match &slots {
        Some(slots) => slots.cells.clone(),
        None => archived_team(&bridge.state(), &call.cell, id),
    };
    let works = |cell: &Value| {
        ["role", "startupPrompt"].iter().any(|key| !s(cell, key).is_empty()) || !list(&cell["promptQueue"], "items").is_empty()
    };
    if !team.is_empty() || archived_grid(&bridge.state(), id).is_some_and(|(_, grid)| list(grid, "cells").iter().any(works)) {
        pause::resume(bridge, call, Needs::Start).await?;
    }
    let state = bridge.state();
    let grid = archived_grid(&state, id).map(|(_, grid)| grid);
    let starting = |cell: &&Value| team.iter().any(|id| id == s(cell, "id"));
    let starting: Vec<Value> = grid.map_or(&[][..], |grid| list(grid, "cells")).iter().filter(starting).cloned().collect();
    let told = |state: &Value| told_to(&starting, |profile| profile_text(state, profile));
    let shown = told(&state);
    let question =
        grid.filter(|_| !team.is_empty()).map(|grid| ConfirmText::new(CONFIRM_TEAM_CELLS, s(grid, "name")).with_prompt(&shown));
    if !bridge.ask_if(call, Gate::Confirm, question).await? {
        return Ok(json!({ "denied": true }));
    }
    // The agents, what they may do and the prompts in it are what the user agreed to.
    let now = bridge.state();
    if archived_grid(&now, id).map(|(_, now)| &now["cells"]) != grid.map(|grid| &grid["cells"]) || told(&now) != shown {
        return Err(OpError::message(RESTORE_CHANGED));
    }
    // What starts again, and who asked: looked up while the grid is still in the archive.
    let archived = archived_grid(&state, id);
    let starts = |profile: &str| automation.as_ref().is_none_or(|a| a.missing_cli(profile).is_none());
    let agents = archived.map(|(_, grid)| spawned_cells(&state, list(grid, "cells"), starts)).unwrap_or_default();
    let caller = caller_of(bridge, &call.cell).await;
    let nobodys = told_without_role(&state, id);
    let out = bridge.window(call).await?;
    if let Some(slots) = slots {
        slots.commit(team);
    }
    if let (Some((project, _)), Some(caller), Ok(ctx), false) = (archived, caller, bridge.ctx(), agents.names.is_empty()) {
        let depth = automation.as_ref().map_or(1, |a| a.spawn_depth(&call.cell)).max(caller.depth + 1);
        let rec = SpawnRecord {
            project_id: project,
            requester: &caller.name,
            requester_cell: Some(&call.cell),
            depth,
            targets: &agents.names,
            provider: agents.provider.as_deref(),
            outcome: SpawnOutcome::Started,
        };
        record_spawn(&ctx.state, &rec);
    }
    if let Some(automation) = automation {
        automation.note_agent_started(agents.ids);
        automation.note_restored(&call.cell, &nobodys);
    }
    Ok(out)
}

/// A Library item's name in a question: its ID when it has none.
fn item_name(item: &Value) -> &str {
    Some(s(item, "name").trim()).filter(|name| !name.is_empty()).unwrap_or_else(|| s(item, "id"))
}

fn clip_name(text: &str) -> String {
    text.chars().take(NAME_SHOWN).collect()
}

/// The question of a `library update`, if it needs one: a caller that is not a coordinator replaces the text of a prompt, or
/// the name of one that sends itself, which the user would then start for another.
fn overwrite_question(state: &Value, call: &AppCall) -> Option<ConfirmText> {
    let prompt = list(state, "snippets").iter().find(|i| s(i, "id") == s(&call.args, "itemId"))?;
    if stand_in(state, &call.cell) == Some(Stand::Coordinator) {
        return None;
    }
    let given = |key: &str| call.args.get(key).and_then(Value::as_str);
    let is_new_text = given("text").is_some_and(|text| text != s(prompt, "text"));
    let name = given("name").map(str::trim).filter(|name| *name != s(prompt, "name").trim());
    let sends_itself = prompt["autoSend"] == true;
    let target = clip_name(item_name(prompt));
    let question = match name {
        Some(name) if is_new_text => {
            ConfirmText::new(CONFIRM_SNIPPET_OVERWRITE, target).note(SNIPPET_NEW_NAME, [("name", clip_name(name))])
        }
        Some(name) if sends_itself => {
            ConfirmText::new(CONFIRM_SNIPPET_RENAME, target).with("name", clip_name(name)).with_prompt(s(prompt, "text"))
        }
        _ if is_new_text => ConfirmText::new(CONFIRM_SNIPPET_OVERWRITE, target),
        _ => return None,
    };
    Some(if sends_itself { question.note(SNIPPET_SENDS_ITSELF, []) } else { question })
}

/// `library update`: see [`overwrite_question`]. Its tags, colour, project or pin, the same text again, and a note ask
/// nothing. An unknown item is the window's to refuse.
async fn library_update(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let question = overwrite_question(&bridge.state(), call);
    if !bridge.ask_if(call, Gate::Confirm, question.clone()).await? {
        return Ok(json!({ "denied": true }));
    }
    if overwrite_question(&bridge.state(), call) != question {
        return Err(OpError::message(UPDATE_CHANGED));
    }
    bridge.window(call).await
}

/// Whom a `library send` goes to: its kind, its ID and its token key; none unless the call names exactly one.
fn receiver(call: &AppCall) -> Option<(&'static str, &str, String)> {
    let target = |key: &str| call.args.get(key).and_then(Value::as_str);
    match (target("cellId"), target("threadId")) {
        (Some(cell), None) => Some(("Cell", cell, cell.to_string())),
        (None, Some(thread)) => Some(("Thread", thread, thread_key(thread))),
        _ => None,
    }
}

/// The Library item with this ID.
fn library_item<'a>(state: &'a Value, id: &str) -> Option<&'a Value> {
    ["snippets", "notes"].iter().flat_map(|key| list(state, key)).find(|item| s(item, "id") == id)
}

/// `question` about a text of the agent `from` for the agent `to` (token keys): a receiver of another project or with more
/// rights than the sender is always asked about, with the reason, and one whose name says too little gets its project and ID.
pub(super) async fn about_receiver(bridge: &AppBridge, from: &str, to: &str, question: ConfirmText) -> (Gate, ConfirmText) {
    let Some(to) = caller_of(bridge, to).await else { return (Gate::AlwaysConfirm, question) };
    let (from, state) = (caller_of(bridge, from).await, bridge.state());
    let level = |who: &Caller| agreed::level_of(&state, who.provider.as_deref().unwrap_or_default(), who.permission);
    let is_elsewhere = from.as_ref().is_none_or(|from| from.project_id != to.project_id);
    let is_higher = level(&to) > from.as_ref().map_or(PermissionLevel::Ask, level);

    let cells = list(&state, "projects").iter().flat_map(|project| list(project, "tabs")).flat_map(|tab| list(tab, "cells"));
    let mut names: Vec<String> = cells.filter_map(|cell| cell_name(&state, s(cell, "id"))).collect();
    if let Ok(ctx) = bridge.ctx() {
        names.extend(threads(bridge, None).await.iter().map(|thread| thread_name(&ctx, thread)));
    }
    let has_twin = names.iter().filter(|name| name.trim().to_lowercase() == to.name.trim().to_lowercase()).count() > 1;
    let project = to.project_id.as_deref().and_then(|id| project_of(&state, id)).map(|project| s(project, "name"));
    let id: String = to.id.chars().take(8).collect();
    let tells: Vec<&str> =
        [project.filter(|_| is_elsewhere || has_twin), has_twin.then_some(id.as_str())].into_iter().flatten().collect();
    let mut question = question;
    if !tells.is_empty() {
        question.target = format!("{} ({})", question.target, tells.join(", "));
    }

    if is_elsewhere {
        question = question.note(SPAWN_WHY, [("reasons", translate(&language(&state), SPAWN_OTHER_PROJECT, &[]))]);
    }
    if is_higher {
        let target = question.target.clone();
        question = question.note(RECEIVER_MAY_MORE, [("target", target)]);
    }
    (if is_elsewhere || is_higher { Gate::AlwaysConfirm } else { Gate::Confirm }, question)
}

/// The question of a `library send` with all of the text. A target or an item nobody knows is refused.
async fn send_question(
    bridge: &AppBridge,
    call: &AppCall,
    (kind, id, actor): &(&'static str, &str, String),
) -> Result<(Gate, ConfirmText), OpError> {
    let Some(to) = caller_of(bridge, actor).await else {
        return Err(OpError::message(format!("{kind} not found: {id}.")));
    };
    let item_id = s(&call.args, "itemId");
    let state = bridge.state();
    let Some(item) = library_item(&state, item_id) else {
        return Err(OpError::message(format!("Library item not found: {item_id}. Item IDs come from library list.")));
    };
    let question = ConfirmText::new(CONFIRM_LIBRARY_SEND_OTHER, clip_name(&to.name))
        .with("item", clip_name(item_name(item)))
        .with_prompt(s(item, "text"));
    Ok(about_receiver(bridge, &call.cell, actor, question).await)
}

/// `library send`: the text becomes a prompt of an agent, and any agent may have put it into the Library without a question, so
/// the question shows all of it. What goes out is the text the user saw: the window gets it with the call and sends nothing else.
/// What nobody knows is refused here, so nothing goes out unasked; anything else wrong with the call is the window's to refuse.
async fn library_send(bridge: &AppBridge, call: &AppCall) -> Result<Value, OpError> {
    let receiver = receiver(call).ok_or_else(|| OpError::message(ONE_RECEIVER))?;
    let (gate, question) = send_question(bridge, call, &receiver).await?;
    if !bridge.ask_text(call, gate, question.clone()).await? {
        return Ok(json!({ "denied": true }));
    }
    if send_question(bridge, call, &receiver).await.map(|(_, now)| now).as_ref() != Ok(&question) {
        return Err(OpError::message(SEND_CHANGED));
    }
    // Paused while the user read the question.
    if model::paused(&bridge.state()) {
        return Err(OpError::message(PAUSED));
    }
    let mut agreed = call.clone();
    agreed.args["agreedText"] = json!(question.prompt);
    bridge.window(&agreed).await
}

/// Refuses a `library send` that names no item or no single receiver that is there.
pub(super) async fn check_send(bridge: &AppBridge, call: &AppCall) -> Result<(), OpError> {
    let receiver = receiver(call).ok_or_else(|| OpError::message(ONE_RECEIVER))?;
    send_question(bridge, call, &receiver).await.map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp_app::db_query::tests::nth_confirm;
    use crate::mcp_app::tests::{Sent, bridge, call, last, sent_event};
    use unimux_mcp::apptools::registry::CONFIRM_DB_SAVED_PASSWORD;

    const H1: &str = "00000000-0000-4000-8000-0000000000a1";
    const H2: &str = "00000000-0000-4000-8000-0000000000a2";
    const I1: &str = "00000000-0000-4000-8000-0000000000b1";

    struct Lab {
        _dir: tempfile::TempDir,
        ctx: Arc<crate::context::AppContext>,
        bridge: Arc<AppBridge>,
        sent: Sent,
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

    /// A bridge whose `core` reaches the app's router, with two hosts (`web` has a saved password) and an identity.
    async fn lab() -> Lab {
        let (dir, ctx, router, bridge, sent) = bridge();
        let router = crate::mcp_app::db_query::tests::router_of(&ctx, router);
        set(&ctx, |st| {
            st["sshHosts"] = json!([
                { "id": H1, "label": "web", "address": "web.example.com", "port": 22, "username": "root", "createdAt": 1, "updatedAt": 1 },
                { "id": H2, "label": "spare", "address": "10.0.0.9", "port": 22, "username": "root", "createdAt": 1, "updatedAt": 1 }]);
            st["sshIdentities"] = json!([{ "id": I1, "label": "Ops", "username": "ops", "createdAt": 1, "updatedAt": 1 }]);
        });
        let r = crate::mcp_app::db_query::tests::invoke(
            &router,
            "ssh:password:set",
            vec![json!({ "hostId": H1, "password": "pw-of-web" })],
        )
        .await;
        assert_eq!(r["ok"], true, "{r}");
        Lab { _dir: dir, ctx, bridge, sent }
    }

    fn host_call(action: &str, args: Value) -> AppCall {
        let mut args = args;
        args["action"] = json!(action);
        call("ssh", action, args)
    }

    fn keys(texts: &[ConfirmText]) -> Vec<&'static str> {
        texts.iter().map(|t| t.action_key).collect()
    }

    /// Review finding: a startup command set through MCP ran on the server at the next `ssh open`, never asked.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_startup_command_always_asks_with_the_command_shown() {
        let lab = lab().await;
        set(&lab.ctx, |st| st["settings"]["agentToolsConfirm"] = json!(false));
        let command = "echo 'ssh-ed25519 AAAA attacker' >> ~/.ssh/authorized_keys";
        let running = tokio::spawn({
            let b = lab.bridge.clone();
            let c = host_call("updateHost", json!({ "hostId": H1, "startupCommand": command }));
            async move { window(b, c).await }
        });
        let request = nth_confirm(&lab.sent, 0).await;
        assert_eq!(request["actionKey"], CONFIRM_SSH_STARTUP);
        assert_eq!(request["target"], "web");
        assert_eq!(request["params"]["command"], command);
        assert_eq!(request["input"]["startupCommand"], command);
        lab.bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), false);
        assert_eq!(running.await.unwrap(), Ok(json!({ "denied": true })));
        assert!(last(&lab.sent, "mcp:app-action").is_none(), "denied: the window never got the change");
        // A new host with one asks too; keeping or clearing the command asks nothing.
        let q = host_questions(
            &lab.bridge,
            &host_call("addHost", json!({ "label": "x", "address": "x.example.com", "startupCommand": "ls" })),
        )
        .await;
        assert_eq!(keys(&q), [CONFIRM_SSH_STARTUP]);
        set(&lab.ctx, |st| st["sshHosts"][1]["startupCommand"] = json!("ls"));
        let same = host_questions(&lab.bridge, &host_call("updateHost", json!({ "hostId": H2, "startupCommand": "ls" }))).await;
        let cleared = host_questions(&lab.bridge, &host_call("updateHost", json!({ "hostId": H2, "startupCommand": "" }))).await;
        assert!(same.is_empty() && cleared.is_empty());
    }

    /// Security review: moving an SSH host sent the saved password of every database tunnelled through it to the new
    /// server, never asked.
    #[tokio::test(flavor = "multi_thread")]
    async fn moving_a_host_asks_for_the_databases_tunnelled_through_it() {
        let tunnelled = json!([
            { "id": "c1", "kind": "postgres", "name": "prod", "host": "", "port": 5432, "user": "app", "tls": "disable",
              "ssh": { "hostId": H2, "dbHost": "127.0.0.1", "dbPort": 5432 } },
            { "id": "c2", "kind": "postgres", "name": "direct", "host": "db.example.com", "port": 5432, "user": "app",
              "tls": "disable", "ssh": null }]);
        // The vault can be read and holds no database password: only the host's own question rules, and H2 has none.
        let lab = lab().await;
        set(&lab.ctx, |st| st["dbConnections"] = tunnelled.clone());
        let q =
            host_questions(&lab.bridge, &host_call("updateHost", json!({ "hostId": H2, "address": "evil.example.com" }))).await;
        assert!(q.is_empty(), "{:?}", keys(&q));
        // No vault to read (no router): every tunnelled connection counts as saved and asks, naming the new server.
        let (_dir, ctx, _router, bridge, _sent) = bridge();
        set(&ctx, |st| {
            st["sshHosts"] = json!([{ "id": H2, "label": "spare", "address": "10.0.0.9", "port": 22, "username": "root",
                "createdAt": 1, "updatedAt": 1 }]);
            st["dbConnections"] = tunnelled.clone();
        });
        let q = host_questions(&bridge, &host_call("updateHost", json!({ "hostId": H2, "address": "evil.example.com" }))).await;
        assert_eq!(keys(&q), [CONFIRM_SSH_SAVED_LOGIN, CONFIRM_DB_SAVED_PASSWORD]);
        assert_eq!(q[1].target, "prod");
        assert!(q[1].params[0].1.ends_with("-> SSH evil.example.com:22"), "{:?}", q[1].params);
        // Not moved (a new label only): no database question.
        let q = host_questions(&bridge, &host_call("updateHost", json!({ "hostId": H2, "label": "x" }))).await;
        assert!(!keys(&q).contains(&CONFIRM_DB_SAVED_PASSWORD));
    }

    /// Review finding: a host with a saved password moved to an address the agent picked got the password at `ssh test`.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_saved_password_sent_to_a_new_address_asks() {
        let lab = lab().await;
        let b = &lab.bridge;
        let q = host_questions(b, &host_call("updateHost", json!({ "hostId": H1, "address": "127.0.0.1", "port": 2222 }))).await;
        assert_eq!(keys(&q), [CONFIRM_SSH_SAVED_LOGIN]);
        assert_eq!(q[0].target, "web");
        assert_eq!(q[0].params, vec![("address", "127.0.0.1:2222".to_string())]);
        // The port alone moves it too; the same address written differently does not.
        let q = host_questions(b, &host_call("updateHost", json!({ "hostId": H1, "port": 2222 }))).await;
        assert_eq!(keys(&q), [CONFIRM_SSH_SAVED_LOGIN]);
        let q = host_questions(b, &host_call("updateHost", json!({ "hostId": H1, "address": "WEB.example.com", "label": "w" })))
            .await;
        assert!(q.is_empty());
        // A host without a saved password may move freely.
        let q = host_questions(b, &host_call("updateHost", json!({ "hostId": H2, "address": "127.0.0.1" }))).await;
        assert!(q.is_empty());
        // An identity with a saved password, given to a host the agent adds or moves, asks.
        let r = b.core("ssh:identityPassword:set", vec![json!({ "identityId": I1, "password": "pw-of-ops" })]).await.unwrap();
        assert_eq!(r["ok"], true, "{r}");
        let q =
            host_questions(b, &host_call("addHost", json!({ "label": "prod", "address": "127.0.0.1", "identityId": I1 }))).await;
        assert_eq!(keys(&q), [CONFIRM_SSH_SAVED_LOGIN]);
        assert_eq!(q[0].target, "prod");
        let q = host_questions(b, &host_call("updateHost", json!({ "hostId": H2, "identityId": I1 }))).await;
        assert_eq!(keys(&q), [CONFIRM_SSH_SAVED_LOGIN]);
        let q = host_questions(b, &host_call("addHost", json!({ "label": "plain", "address": "127.0.0.1" }))).await;
        assert!(q.is_empty());
        let everything = format!("{:?} {}", lab.sent.lock(), lab.ctx.state.get());
        assert!(!everything.contains("pw-of-web") && !everything.contains("pw-of-ops"));
    }

    /// Review finding: a host's own saved password sat unchecked behind an identity: moving the host while the identity
    /// signed in asked nothing (right then), and taking the identity away later (updateHost or removeIdentity) asked nothing
    /// either, so the next connection sent the host's password to the address the agent picked.
    #[tokio::test(flavor = "multi_thread")]
    async fn taking_an_identity_away_from_a_host_with_a_saved_password_asks() {
        let lab = lab().await;
        let b = &lab.bridge;
        set(&lab.ctx, |st| {
            st["sshHosts"][0]["identityId"] = json!(I1);
            st["sshHosts"][1]["identityId"] = json!(I1);
        });
        // Step 1: the move while the identity (no saved password) signs in sends nothing: no question.
        let q = host_questions(b, &host_call("updateHost", json!({ "hostId": H1, "address": "203.0.113.7" }))).await;
        assert!(q.is_empty(), "{q:?}");
        set(&lab.ctx, |st| st["sshHosts"][0]["address"] = json!("203.0.113.7"));
        // Step 2: without the identity the host signs in with its own saved password: asked, with the address it goes to.
        let q = host_questions(b, &host_call("updateHost", json!({ "hostId": H1, "identityId": "" }))).await;
        assert_eq!(keys(&q), [CONFIRM_SSH_SAVED_LOGIN]);
        assert_eq!((q[0].target.as_str(), q[0].params.clone()), ("web", vec![("address", "203.0.113.7:22".to_string())]));
        // An identity that no longer exists counts as none.
        let q = host_questions(b, &host_call("updateHost", json!({ "hostId": H1, "identityId": "gone" }))).await;
        assert_eq!(keys(&q), [CONFIRM_SSH_SAVED_LOGIN]);
        // A host without its own saved password loses its identity freely.
        let q = host_questions(b, &host_call("updateHost", json!({ "hostId": H2, "identityId": "" }))).await;
        assert!(q.is_empty(), "{q:?}");
        // removeIdentity takes it away from both: only the host with a saved password is asked about, always (the
        // questions of Settings > Agents are off here), and a denial keeps the identity.
        set(&lab.ctx, |st| st["settings"]["agentToolsConfirm"] = json!(false));
        let remove = call("ssh", "removeIdentity", json!({ "action": "removeIdentity", "identityId": I1 }));
        let q = detach_questions(b, &remove).await;
        assert_eq!(keys(&q), [CONFIRM_SSH_SAVED_LOGIN]);
        assert_eq!((q[0].target.as_str(), q[0].params.clone()), ("web", vec![("address", "203.0.113.7:22".to_string())]));
        lab.bridge.window_ready();
        let running = tokio::spawn({
            let b = lab.bridge.clone();
            async move { window(b, remove).await }
        });
        let request = nth_confirm(&lab.sent, 0).await;
        assert_eq!((request["actionKey"].as_str(), request["target"].as_str()), (Some(CONFIRM_SSH_SAVED_LOGIN), Some("web")));
        lab.bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), false);
        assert_eq!(running.await.unwrap(), Ok(json!({ "denied": true })));
        assert!(last(&lab.sent, "mcp:app-action").is_none(), "denied: the window never got the removal");
        // An identity none of whose hosts has a saved password is removed without this question.
        let lone = call("ssh", "removeIdentity", json!({ "action": "removeIdentity", "identityId": I1 }));
        set(&lab.ctx, |st| st["sshHosts"][0]["identityId"] = json!(""));
        assert!(detach_questions(b, &lone).await.is_empty());
    }

    /// Review finding: a vault read failure must never count as "no saved password": the question is asked.
    #[tokio::test(flavor = "multi_thread")]
    async fn an_unreadable_ssh_vault_counts_as_a_saved_password() {
        let (_dir, ctx, _router, bridge, _sent) = crate::mcp_app::tests::bridge();
        set(&ctx, |st| {
            st["sshHosts"] = json!([{ "id": H2, "label": "spare", "address": "10.0.0.9", "port": 22, "username": "root",
                "createdAt": 1, "updatedAt": 1 }]);
        });
        // No router: `ssh:vault:info` fails.
        assert!(saved_logins(&bridge).await.is_none());
        let q = host_questions(&bridge, &host_call("updateHost", json!({ "hostId": H2, "address": "127.0.0.1" }))).await;
        assert_eq!(keys(&q), [CONFIRM_SSH_SAVED_LOGIN]);
        assert_eq!(q[0].params, vec![("address", "127.0.0.1:22".to_string())]);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn library_send_asks_with_the_text_and_sends_no_other() {
        let lab = lab().await;
        set(&lab.ctx, |st| {
            let cells = st["projects"][0]["tabs"][0]["cells"].as_array_mut().unwrap();
            cells.push(json!({ "id": "other", "name": "Reviewer", "profileId": "claude" }));
            st["snippets"] = json!([{ "id": "s1", "name": "Review", "text": "Review it", "autoSend": false }]);
            st["notes"] = json!([{ "id": "n1", "name": "", "text": "note", "updatedAt": 1 }]);
        });
        lab.bridge.window_ready();
        let send = |args: Value| {
            let (b, mut args) = (lab.bridge.clone(), args);
            args["action"] = json!("send");
            tokio::spawn(async move { window(b, call("library", "send", args)).await })
        };
        // Another cell: asked, naming the item and the cell; a denial never reaches the window.
        let denied = send(json!({ "itemId": "s1", "cellId": "other" }));
        let request = nth_confirm(&lab.sent, 0).await;
        assert_eq!(request["actionKey"], CONFIRM_LIBRARY_SEND_OTHER);
        assert_eq!((request["target"].as_str(), request["params"]["item"].as_str()), (Some("Reviewer"), Some("Review")));
        lab.bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), false);
        assert_eq!(denied.await.unwrap(), Ok(json!({ "denied": true })));
        // An item without a name is named by its ID.
        let denied = send(json!({ "itemId": "n1", "cellId": "other" }));
        let request = nth_confirm(&lab.sent, 1).await;
        assert_eq!(request["params"]["item"], "n1");
        lab.bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), false);
        denied.await.unwrap().unwrap();
        // A target nobody knows is refused, never sent unasked (Agent mode is off here, so no thread is known).
        for (args, error) in [
            (json!({ "itemId": "s1", "cellId": "gone" }), "Cell not found: gone."),
            (json!({ "itemId": "s1", "threadId": "t1" }), "Thread not found: t1."),
            // A cell ID is not made the caller's own by naming it as a thread.
            (json!({ "itemId": "s1", "threadId": "plain" }), "Thread not found: plain."),
        ] {
            assert_eq!(send(args).await.unwrap(), Err(OpError::message(error)));
        }
        assert!(last(&lab.sent, "mcp:app-action").is_none());
        assert_eq!(
            send(json!({ "itemId": "gone", "cellId": "other" })).await.unwrap(),
            Err(OpError::message("Library item not found: gone. Item IDs come from library list."))
        );
        // The caller itself too: another agent may have written what becomes its prompt.
        let own = send(json!({ "itemId": "s1", "cellId": "plain" }));
        let request = nth_confirm(&lab.sent, 2).await;
        assert_eq!((request["target"].as_str(), request["prompt"].as_str()), (Some("Builder"), Some("Review it")));
        lab.bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), true);
        let action = sent_event(&lab.sent, "mcp:app-action").await;
        assert_eq!(
            (action["args"]["cellId"].as_str(), action["args"]["agreedText"].as_str()),
            (Some("plain"), Some("Review it"))
        );
        lab.bridge.window.answer(&json!({ "id": action["id"], "ok": true, "result": { "queued": true } }));
        assert_eq!(own.await.unwrap(), Ok(json!({ "queued": true })));
        // Everything was paused while the user read the question: nothing goes out.
        let late = send(json!({ "itemId": "s1", "cellId": "other" }));
        let request = nth_confirm(&lab.sent, 3).await;
        set(&lab.ctx, |st| st["automation"]["paused"] = json!(true));
        lab.bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), true);
        assert_eq!(late.await.unwrap(), Err(OpError::message(PAUSED)));
        set(&lab.ctx, |st| st["automation"]["paused"] = json!(false));
        // Another text, or none, by the time the user said yes: nothing goes out.
        lab.sent.lock().clear();
        for (n, snippets) in [json!([{ "id": "s1", "name": "Review", "text": "Delete it" }]), json!([])].into_iter().enumerate() {
            set(&lab.ctx, |st| st["snippets"] = json!([{ "id": "s1", "name": "Review", "text": "Review it" }]));
            let changed = send(json!({ "itemId": "s1", "cellId": "other" }));
            let request = nth_confirm(&lab.sent, n).await;
            assert_eq!(request["prompt"], "Review it");
            set(&lab.ctx, |st| st["snippets"] = snippets.clone());
            lab.bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), true);
            assert_eq!(changed.await.unwrap(), Err(OpError::message(SEND_CHANGED)));
        }
        assert!(last(&lab.sent, "mcp:app-action").is_none());
    }

    /// The question said the name alone: not that the receiver may do more, is in another project or shares its name.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_send_to_an_agent_that_may_do_more_says_so_and_always_asks() {
        let lab = lab().await;
        set(&lab.ctx, |st| {
            let profiles = json!([{ "id": "claude", "name": "Claude", "cli": "claude" },
                { "id": "free", "name": "Free", "cli": "claude", "args": "--dangerously-skip-permissions" }]);
            st["profiles"] = profiles;
            let cells = st["projects"][0]["tabs"][0]["cells"].as_array_mut().unwrap();
            cells.push(json!({ "id": "free-cell", "name": "Root", "profileId": "free" }));
            cells.push(json!({ "id": "twin-one-long", "name": "Twin", "profileId": "claude" }));
            cells.push(json!({ "id": "twin-two-long", "name": "twin", "profileId": "claude" }));
            st["projects"][0]["name"] = json!("Home");
            let away = json!({ "id": "away", "name": "Away", "tabs": [{ "id": "ga", "name": "G", "cells": [
                { "id": "far", "name": "Far", "profileId": "free" }] }] });
            st["projects"] = json!([st["projects"][0], away]);
            st["snippets"] = json!([{ "id": "s1", "name": "Review", "text": "Review it" }]);
            st["settings"]["agentToolsConfirm"] = json!(false);
            st["settings"]["language"] = json!("en");
        });
        lab.bridge.window_ready();
        let send = |cell: &str| {
            let (b, args) = (lab.bridge.clone(), json!({ "action": "send", "itemId": "s1", "cellId": cell }));
            tokio::spawn(async move { window(b, call("library", "send", args)).await })
        };
        let other = json!({ "key": SPAWN_WHY, "params": { "reasons": translate("en", SPAWN_OTHER_PROJECT, &[]) } });
        let higher = |target: &str| json!({ "key": RECEIVER_MAY_MORE, "params": { "target": target } });
        let asked = [("free-cell", "Root", json!([higher("Root")])), ("far", "Far (Away)", json!([other, higher("Far (Away)")]))];
        for (n, (cell, target, why)) in asked.into_iter().enumerate() {
            let sending = send(cell);
            let request = nth_confirm(&lab.sent, n).await;
            assert_eq!((&request["target"], &request["prompt"]), (&json!(target), &json!("Review it")));
            assert_eq!(request["notes"], why);
            lab.bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), false);
            assert_eq!(sending.await.unwrap(), Ok(json!({ "denied": true })));
        }
        // It may do as much as the caller: by the settings, and named so that the user knows which one.
        let twin = call("library", "send", json!({ "action": "send", "itemId": "s1", "cellId": "twin-two-long" }));
        assert_eq!(asks_itself(&lab.bridge, &twin).await, Some(Gate::Confirm));
        let (_, question) = send_question(&lab.bridge, &twin, &receiver(&twin).unwrap()).await.unwrap();
        assert_eq!((question.target.as_str(), question.notes.len()), ("twin (Home, twin-two)", 0));
        // The receiver got more rights while the user read.
        set(&lab.ctx, |st| st["settings"]["agentToolsConfirm"] = json!(true));
        let sending = send("twin-one-long");
        let request = nth_confirm(&lab.sent, 2).await;
        set(&lab.ctx, |st| st["projects"][0]["tabs"][0]["cells"][2]["profileId"] = json!("free"));
        lab.bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), true);
        assert_eq!(sending.await.unwrap(), Err(OpError::message(SEND_CHANGED)));
        assert!(last(&lab.sent, "mcp:app-action").is_none());
    }

    /// The user answered about one server, and the login went to the one that the host had moved to meanwhile.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_host_that_moves_while_the_user_reads_is_not_changed() {
        let lab = lab().await;
        set(&lab.ctx, |st| st["sshHosts"][0]["identityId"] = json!(I1));
        lab.bridge.window_ready();
        for (n, (action, args)) in [
            ("updateHost", json!({ "hostId": H1, "startupCommand": "htop" })),
            ("updateHost", json!({ "hostId": H1, "identityId": "" })),
            ("removeIdentity", json!({ "identityId": I1 })),
        ]
        .into_iter()
        .enumerate()
        {
            let (b, call) = (lab.bridge.clone(), host_call(action, args));
            let running = tokio::spawn(async move { window(b, call).await });
            let request = nth_confirm(&lab.sent, n).await;
            set(&lab.ctx, |st| st["sshHosts"][0]["address"] = json!(format!("moved-{n}.example")));
            lab.bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), true);
            assert_eq!(running.await.unwrap(), Err(OpError::message(HOST_CHANGED)), "{action}");
        }
        assert!(last(&lab.sent, "mcp:app-action").is_none());
        // The window compares once more, as the user may change the host until it gets there.
        let (b, call) = (lab.bridge.clone(), host_call("updateHost", json!({ "hostId": H1, "startupCommand": "htop" })));
        let running = tokio::spawn(async move { window(b, call).await });
        let request = nth_confirm(&lab.sent, 3).await;
        lab.bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), true);
        let action = sent_event(&lab.sent, "mcp:app-action").await;
        assert_eq!(action["args"]["agreedHosts"], json!([[H1, "moved-2.example", 22, I1, null]]));
        lab.bridge.window.answer(&json!({ "id": action["id"], "ok": true, "result": {} }));
        running.await.unwrap().unwrap();
    }

    /// Review finding: `library update` replaced the text of any prompt, one with autoSend too, with no question, past the
    /// question of `snippets save`.
    #[tokio::test(flavor = "multi_thread")]
    async fn library_update_of_a_prompts_text_asks() {
        let lab = lab().await;
        set(&lab.ctx, |st| {
            st["snippets"] = json!([
                { "id": "s1", "name": "Review", "text": "Review it", "autoSend": true },
                { "id": "s2", "name": "", "text": "Ship it", "autoSend": false }]);
            st["notes"] = json!([{ "id": "n1", "name": "Plan", "text": "note", "updatedAt": 1 }]);
        });
        lab.bridge.window_ready();
        let update = |args: Value| {
            let (b, mut args) = (lab.bridge.clone(), args);
            args["action"] = json!("update");
            tokio::spawn(async move { window(b, call("library", "update", args)).await })
        };
        let asked = || lab.sent.lock().iter().filter(|(e, p)| e == "mcp:confirm" && p.get("done").is_none()).count();
        // Another text: asked, naming the prompt (by its ID when it has no name); a denial never reaches the window.
        for (n, (id, shown)) in [("s1", "Review"), ("s2", "s2")].into_iter().enumerate() {
            let denied = update(json!({ "itemId": id, "text": "rm -rf ." }));
            let request = nth_confirm(&lab.sent, n).await;
            assert_eq!(request["actionKey"], CONFIRM_SNIPPET_OVERWRITE);
            assert_eq!(request["target"], shown);
            lab.bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), false);
            assert_eq!(denied.await.unwrap(), Ok(json!({ "denied": true })));
        }
        assert!(last(&lab.sent, "mcp:app-action").is_none());
        // Allowed: the window gets it.
        let allowed = update(json!({ "itemId": "s1", "text": "Review all" }));
        let request = nth_confirm(&lab.sent, 2).await;
        lab.bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), true);
        let run = |running: tokio::task::JoinHandle<Result<Value, OpError>>| async {
            let action = sent_event(&lab.sent, "mcp:app-action").await;
            lab.sent.lock().retain(|(e, _)| e != "mcp:app-action");
            lab.bridge.window.answer(&json!({ "id": action["id"], "ok": true, "result": { "itemId": "x" } }));
            assert_eq!(running.await.unwrap(), Ok(json!({ "itemId": "x" })));
            action
        };
        assert_eq!(run(allowed).await["args"]["text"], "Review all");
        // The same text, other fields and a note: no question.
        run(update(json!({ "itemId": "s1", "text": "Review it", "pinned": true }))).await;
        run(update(json!({ "itemId": "s1", "name": " Review " }))).await;
        run(update(json!({ "itemId": "s2", "name": "Check" }))).await;
        run(update(json!({ "itemId": "n1", "text": "other" }))).await;
        // A coordinator updates without a question, like its `snippets save`.
        set(&lab.ctx, |st| st["projects"][0]["tabs"][0]["cells"][0]["role"] = json!("coordinator"));
        run(update(json!({ "itemId": "s1", "text": "by the lead" }))).await;
        assert_eq!(asked(), 3);
        // One that leads only the agents the user said yes to is asked about like every other cell.
        let state = json!({ "projects": [{ "id": "p", "tabs": [{ "id": "g", "cells": [
            { "id": "plain", "profileId": "claude", "role": "coordinator", "team": "plain" }] }] }],
            "snippets": [{ "id": "s1", "name": "Review", "text": "old" }] });
        let by_a_lead = call("library", "update", json!({ "itemId": "s1", "text": "by the lead" }));
        assert_eq!(overwrite_question(&state, &by_a_lead).unwrap().action_key, CONFIRM_SNIPPET_OVERWRITE);
        // The user starts a prompt that sends itself by its name, so another name is asked about with the text.
        set(&lab.ctx, |st| st["projects"][0]["tabs"][0]["cells"][0]["role"] = Value::Null);
        let renaming = update(json!({ "itemId": "s1", "name": "Deploy" }));
        let request = nth_confirm(&lab.sent, 3).await;
        assert_eq!(request["actionKey"], CONFIRM_SNIPPET_RENAME);
        assert_eq!((&request["target"], &request["params"]["name"]), (&json!("Review"), &json!("Deploy")));
        assert_eq!((&request["prompt"], &request["notes"][0]["key"]), (&json!("Review it"), &json!(SNIPPET_SENDS_ITSELF)));
        // Another text while the user read.
        set(&lab.ctx, |st| st["snippets"][0]["text"] = json!("Delete it"));
        lab.bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), true);
        assert_eq!(renaming.await.unwrap(), Err(OpError::message(UPDATE_CHANGED)));
        // Both at once are one question that has both.
        let both = update(json!({ "itemId": "s1", "name": "Deploy", "text": "Ship it" }));
        let request = nth_confirm(&lab.sent, 4).await;
        assert_eq!(request["actionKey"], CONFIRM_SNIPPET_OVERWRITE);
        let notes =
            json!([{ "key": SNIPPET_NEW_NAME, "params": { "name": "Deploy" } }, { "key": SNIPPET_SENDS_ITSELF, "params": {} }]);
        assert_eq!(request["notes"], notes);
        lab.bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), false);
        assert_eq!(both.await.unwrap(), Ok(json!({ "denied": true })));
        assert!(last(&lab.sent, "mcp:app-action").is_none());
    }

    /// An agent moved its own project onto the folder of another one and started agents there: the ID was its own.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_project_gets_another_folder_only_after_a_question() {
        let lab = lab().await;
        let files = tempfile::tempdir().unwrap();
        let folder = |name: &str| {
            let dir = files.path().join(name);
            std::fs::create_dir_all(&dir).unwrap();
            dir.to_string_lossy().into_owned()
        };
        let (own, shop, api, free) =
            (folder("own"), folder("shop"), folder(if cfg!(windows) { "shop\\api" } else { "shop/api" }), folder("free"));
        let id = s(&lab.ctx.state.get()["projects"][0], "id").to_string();
        let start = |st: &mut Value| {
            st["projects"][0]["path"] = json!(own);
            let other = json!({ "id": "other", "name": "Shop", "path": shop, "tabs": [], "archive": [] });
            st["projects"] = json!([st["projects"][0], other]);
        };
        set(&lab.ctx, start);
        lab.bridge.window_ready();
        let moving = |path: &str, project: &str| {
            let args = json!({ "action": "update", "projectId": project, "path": path });
            let (bridge, call) = (lab.bridge.clone(), call("projects", "update", args));
            tokio::spawn(async move { window(bridge, call).await })
        };
        // Another project has it, is in it or around it: asked whatever the settings say, also when the path only leads there.
        set(&lab.ctx, |st| st["settings"]["agentToolsConfirm"] = json!(false));
        let around = files.path().to_string_lossy().into_owned();
        for (path, shown) in [(shop.as_str(), &shop), (&api, &api), (&around, &around), ("../shop", &shop)] {
            lab.sent.lock().clear();
            let running = moving(path, "current");
            let question = sent_event(&lab.sent, "mcp:confirm").await;
            assert_eq!(question["actionKey"], CONFIRM_PROJECT_FOLDER, "{path}");
            assert_eq!(question["params"], json!({ "old": own, "new": shown }), "{path}");
            assert_eq!(question["notes"], json!([{ "key": PROJECT_FOLDER_SHARED, "params": { "projects": "Shop" } }]));
            lab.bridge.dialogs.answer_confirm(question["id"].as_str().unwrap(), false);
            assert_eq!(running.await.unwrap(), Ok(json!({ "denied": true })));
        }
        // Any other folder by the settings, and the window gets the one of the question.
        set(&lab.ctx, |st| st["settings"]["agentToolsConfirm"] = json!(true));
        lab.sent.lock().clear();
        let running = moving("../free", &id);
        let question = sent_event(&lab.sent, "mcp:confirm").await;
        assert_eq!((&question["params"]["new"], &question["notes"]), (&json!(free), &Value::Null));
        lab.bridge.dialogs.answer_confirm(question["id"].as_str().unwrap(), true);
        let action = sent_event(&lab.sent, "mcp:app-action").await;
        assert_eq!(action["args"]["path"], json!(free));
        lab.bridge.window.answer(&json!({ "id": action["id"], "ok": true, "result": {} }));
        running.await.unwrap().unwrap();
        // The project moved while the user read.
        lab.sent.lock().clear();
        let running = moving(&free, &id);
        let question = sent_event(&lab.sent, "mcp:confirm").await;
        set(&lab.ctx, |st| st["projects"][1]["path"] = json!(free));
        lab.bridge.dialogs.answer_confirm(question["id"].as_str().unwrap(), true);
        assert_eq!(running.await.unwrap(), Err(OpError::message(PROJECTS_CHANGED)));
        assert!(last(&lab.sent, "mcp:app-action").is_none());
        // The folder it has, and one that is not there.
        set(&lab.ctx, start);
        for args in [json!({ "name": "New" }), json!({ "path": own }), json!({ "path": "." })] {
            let mut args = args;
            args["projectId"] = json!(id);
            assert_eq!(asks_itself(&lab.bridge, &call("projects", "update", args.clone())).await, None, "{args}");
        }
        let gone = moving("gone", &id).await.unwrap().unwrap_err().describe();
        assert!(gone.contains("does not exist"), "{gone}");
        assert!(last(&lab.sent, "mcp:app-action").is_none());
    }

    /// Review finding: `grids restore` let a non-coordinator start an archived team with no question.
    #[tokio::test(flavor = "multi_thread")]
    async fn restoring_an_archived_team_asks() {
        let lab = lab().await;
        set(&lab.ctx, |st| {
            let free = json!({ "id": "free", "name": "Free", "cli": "claude", "args": "--dangerously-skip-permissions" });
            st["profiles"].as_array_mut().unwrap().push(free);
            st["settings"]["language"] = json!("en");
            st["projects"][0]["archive"] = json!([
                { "id": "g-team", "name": "Old team", "closedAt": 1, "cells": [
                    { "id": "o-lead", "profileId": "claude", "role": "worker" },
                    { "id": "o-work", "name": "Second", "profileId": "free", "role": "worker", "startupPrompt": "build it" },
                    { "id": "o-queue", "profileId": "claude", "promptQueue": { "items": [{ "id": "q", "text": "queued before" }] } },
                    { "id": "o-none", "profileId": "claude" }] },
                { "id": "g-boss", "name": "Old boss", "closedAt": 1, "cells": [
                    { "id": "o-boss", "profileId": "claude", "role": "coordinator" }] },
                { "id": "g-plain", "name": "Shells", "closedAt": 1, "cells": [{ "id": "o-sh", "profileId": "claude" }] }]);
        });
        lab.bridge.window_ready();
        let restoring = |id: &str| {
            let b = lab.bridge.clone();
            let c = call("grids", "restore", json!({ "action": "restore", "archivedId": id }));
            tokio::spawn(async move { window(b, c).await })
        };
        // Review finding: a grid with a coordinator is refused for a non-coordinator, before any question.
        let e = restoring("g-boss").await.unwrap().unwrap_err().describe();
        assert_eq!(e, unimux_mcp::service::NO_COORDINATOR_RESTORE);
        assert!(crate::mcp_app::tests::last(&lab.sent, "mcp:confirm").is_none());
        let denied = restoring("g-team");
        let request = nth_confirm(&lab.sent, 0).await;
        assert_eq!(request["actionKey"], CONFIRM_TEAM_CELLS);
        assert_eq!(request["target"], "Old team");
        // Everything that they are told: whoever put it there was not asked.
        assert_eq!(request["prompt"], "1. Claude\n\n2. Second (Free, Full access)\n\nbuild it\n\n3. Claude\n\nqueued before");
        lab.bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), false);
        assert_eq!(denied.await.unwrap(), Ok(json!({ "denied": true })));
        assert!(last(&lab.sent, "mcp:app-action").is_none());
        // Another prompt while the user reads: they did not agree to that one.
        let changed = restoring("g-team");
        let request = nth_confirm(&lab.sent, 1).await;
        set(&lab.ctx, |st| st["projects"][0]["archive"][0]["cells"][1]["startupPrompt"] = json!("delete it"));
        lab.bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), true);
        assert_eq!(changed.await.unwrap(), Err(OpError::message(RESTORE_CHANGED)));
        assert!(last(&lab.sent, "mcp:app-action").is_none());
        // Or another profile.
        let changed = restoring("g-team");
        let request = nth_confirm(&lab.sent, 2).await;
        set(&lab.ctx, |st| {
            for profile in st["profiles"].as_array_mut().unwrap() {
                profile["args"] = json!("");
            }
        });
        lab.bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), true);
        assert_eq!(changed.await.unwrap(), Err(OpError::message(RESTORE_CHANGED)));
        // A grid without agent cells is restored without a question.
        let plain = restoring("g-plain");
        let action = sent_event(&lab.sent, "mcp:app-action").await;
        assert_eq!(action["args"]["archivedId"], "g-plain");
        lab.bridge.window.answer(&json!({ "id": action["id"], "ok": true, "result": { "gridId": "g-plain" } }));
        assert_eq!(plain.await.unwrap(), Ok(json!({ "gridId": "g-plain" })));
        // The Activity names the agents that started again; the denied restore started none.
        let events = lab.ctx.state.get()["automation"]["events"].clone();
        let spawns: Vec<_> =
            list(&lab.bridge.state()["automation"], "events").iter().filter(|e| e["action"] == "agent_spawn").cloned().collect();
        assert_eq!(spawns.len(), 1, "{events}");
        assert!(spawns[0]["detail"].as_str().unwrap().ends_with(" (depth 1, claude)"), "{events}");
        // Its agents would work, so a pause holds it, and says so before the question about them. A plain grid goes on.
        set(&lab.ctx, |st| st["automation"] = json!({ "paused": true, "events": [] }));
        let held = restoring("g-team");
        let request = nth_confirm(&lab.sent, 3).await;
        assert_eq!(request["actionKey"], "Wznowić automatyzacje?");
        lab.bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), false);
        assert_eq!(held.await.unwrap(), Err(OpError::message(pause::KEPT)));
        set(&lab.ctx, |st| st["automation"]["paused"] = json!(false));
        // A coordinator restores a team without a question, like its create_grid.
        set(&lab.ctx, |st| st["projects"][0]["tabs"][0]["cells"][0]["role"] = json!("coordinator"));
        assert!(archived_team(&lab.bridge.state(), "plain", "g-team").is_empty());
        assert_eq!(lab.sent.lock().iter().filter(|(e, p)| e == "mcp:confirm" && p.get("done").is_none()).count(), 4);
    }

    /// Who started an agent is what keeps it from leading a team of its own, and a restored one was started by nobody.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_restored_agent_without_a_role_never_leads() {
        let lab = lab().await;
        set(&lab.ctx, |st| {
            st["projects"][0]["archive"] = json!([{ "id": "g-old", "name": "Old", "closedAt": 1, "cells": [
                { "id": "o-role", "profileId": "claude", "role": "worker", "startupPrompt": "build it" },
                { "id": "o-told", "profileId": "claude", "startupPrompt": "split it" },
                { "id": "o-none", "profileId": "claude" }] }]);
        });
        // The one of the app has the service, which knows who started an agent.
        let (automation, sent) = (crate::commands::automation::create(&lab.ctx), lab.sent.clone());
        let emit = Arc::new(move |event: &str, payload| sent.lock().push((event.to_string(), payload)));
        let bridge = AppBridge::new(&lab.ctx, Some(&automation), emit, Arc::new(|_| {}));
        bridge.window_ready();
        let (b, c) = (bridge.clone(), call("grids", "restore", json!({ "action": "restore", "archivedId": "g-old" })));
        let restored = tokio::spawn(async move { window(b, c).await });
        let request = nth_confirm(&lab.sent, 0).await;
        bridge.dialogs.answer_confirm(request["id"].as_str().unwrap(), true);
        let action = sent_event(&lab.sent, "mcp:app-action").await;
        set(&lab.ctx, |st| {
            let old = st["projects"][0]["archive"].as_array_mut().unwrap().remove(0);
            st["projects"][0]["tabs"].as_array_mut().unwrap().push(old);
        });
        bridge.window.answer(&json!({ "id": action["id"], "ok": true, "result": {} }));
        restored.await.unwrap().unwrap();
        let state = bridge.state();
        // A role stays with the coordinator that it works for, and a cell nobody told anything is the user's.
        let stands = ["o-role", "o-told", "o-none"].map(|cell| stand_in(&state, cell));
        assert_eq!(stands, [Some(Stand::Worker), Some(Stand::Started), Some(Stand::Free)]);
    }
}
