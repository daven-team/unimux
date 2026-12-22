# Agents and local MCP

Every Claude Code and Codex cell connects to unimux's local MCP server and gets the **unimux tools** (projects, grids, SSH, databases, git, notes, snippets, files) while **Settings > Agents > unimux tools for agents** is on (the default, see [unimux tools for agents](#unimux-tools-for-agents)). Team work (tasks, messages, delegation) is optional and depends on the cell's role. New grids default to **No role**: agents keep their original startup prompts and get no delegation instructions. Existing grids do not acquire roles automatically.

## Enable selected cells

Choose a role for each agent in **New grid**:

| Role | Access |
| --- | --- |
| No role | Ordinary agent session without team tools or delegation instructions. With **unimux tools for agents** on it has the unimux tools plus `get_context` and `help`; with the switch off it does not connect to unimux at all |
| Worker | Its own tasks, result reporting, project messages and snippets |
| Coordinator | Worker tools, plus background grids, team presets and tasks assigned to other cells |

You can mix roles in one grid and save them in presets. Ordinary shell profiles and SSH cells do not use MCP. Claude Code and Codex receive local server configuration when a cell with a role starts, and with the switch on also when a cell without a role starts.

Change a role later in **AI → Agents** or the cell's context menu. The app offers to apply it and restart the agent in the same action, resuming the saved conversation when a session is known. If no session is saved yet, it explains that a new conversation will start. You can also apply the role later and restart when ready. Choosing **No role** revokes the team tools when the role is applied; with the switch off it revokes all access, and restarting also removes the configuration from the client.

The Agents panel distinguishes **Restart required**, **MCP configured · waiting for agent** and **MCP connected**. A running local MCP server alone does not mean the selected agent has loaded its configuration or called a tool: **MCP connected** appears only once the agent's client listed or called the tools, and goes away after 10 minutes without such a request. When the MCP server cannot start (security software, for example), the app retries twice and the panel offers **Try again**.

## unimux tools for agents

An agent running in unimux can manage unimux itself the way you do with the mouse: generate an SSH key, add and configure a host, put the key on the server, connect and open the host in a grid; add database connections and open them; init, clone, commit and push with git; create and open projects and grids; write notes and snippets. Just ask the agent in plain words, for example "Generate an SSH key, add the server 10.0.0.5 with the user deploy, put the key on it and open it in a new grid".

Each group is one tool with an `action` field. `help` with `topic` set to a group's name describes the fields of every action with an example; the `ssh` topic has an "SSH from zero" walk-through (`generateKey`, `addHost`, `installKey`, `test`, `open`). Results are compact JSON like the other tools (ids, names, `next` for lists, the 60,000-character cap).

| Tool | What an agent can do |
| --- | --- |
| `projects` | List and read projects (`list`, `get`), create one (`create`: `name`, `path`, optional color, icon and `createFolder`), change its name, color, icon and path (`update`), remove it from unimux (`remove`; the files stay on disk), show it (`open`), project folders (`folderCreate`, `folderRename`, `folderRemove`) and moving a project (`move`) |
| `grids` | The grids of every project with their cells, profiles, roles and SSH hosts (`list`), show a grid (`open`), bring a closed grid back from History (`restore`). Creating, extending, renaming and closing stay in `create_grid`, `update_grid` and `close_grid` (see below) |
| `ssh` | Hosts (`hosts`, `getHost`, `addHost`, `updateHost`, `removeHost`), keys (`keys` with public keys and fingerprints, `generateKey` with type Ed25519 (the default) or RSA, `updateKey`, `removeKey`), identities (`identities`, `addIdentity`, `updateIdentity`, `removeIdentity`), known hosts (`knownHosts`, `forgetKnownHost`). `test` connects to a host, authenticates and disconnects. `installKey` appends a public key to `~/.ssh/authorized_keys` on the server only when that key is not there yet (a missing `~/.ssh` is created with mode 700, the file with 600) and makes it the host's key. `open` opens a cell connected to the host in the given grid, or in a new grid of the agent's project, and shows it |
| `databases` | List, read, add (Postgres, MySQL / MariaDB, SQLite, Redis), update, remove, duplicate and test connections (`list`, `get`, `add`, `update`, `remove`, `duplicate`, `test`), a database tab (`open`), a new SQLite file (`createSqlite`). `query` runs an SQL statement or a Redis command: read-only ones (by the same rule as a connection marked read-only) right away on a session that is read-only on the server too, with a capped result; anything else, and a PostgreSQL statement that calls a function acting outside the read (`setval`, `nextval`, `pg_terminate_backend`, `lo_*` and similar), after the user allows it |
| `git` | `status`, `log`, `diff`, `branches`, `init`, `clone` (optionally adds a project), `stage`, `unstage`, `commit`, `fetch`, `pull`, `push`, `checkout`, worktrees (`worktrees`, `createWorktree`, `removeWorktree`), `githubStatus` and `publish` (a new GitHub repository; needs the GitHub sign-in the user did in unimux, the agent cannot start it). Works in the agent's own cell folder (its worktree or start folder) unless the agent gives a `projectId` and/or the `path` of a known worktree |
| `notes` | List, read, create (`projectId: "current"` is the agent's project), update, append text (`append`), remove and show in the Notes panel (`list`, `get`, `create`, `update`, `append`, `remove`, `open`) |
| `snippets` | `list`, `get`, `save` and the new `remove` for every agent; `apply` (assigns a tracked task) stays coordinator-only. An agent that is not a coordinator overwrites a snippet, or saves one that is sent automatically (`autoSend`), after the user allows it |
| `files` | `open` opens a project or local file in the editor as a tab, or beside the grid (`beside`) |

**Scope.** The unimux tools act on all projects, because creating and opening projects is their point. The default project is the agent's own (also for `ssh` `open` without a `gridId`). The team tools still see only the agent's own project. An agent cannot remove its own project or close its own grid.

**Grids and teams.** With the switch on, `create_grid`, `update_grid` and `close_grid` are available to every cell, with an optional `projectId`. Cells in `create_grid` can have `sshHostId` and `dir` (a folder relative to the project root, or absolute but inside the project; a folder outside it is refused); `save_preset` keeps both. An agent that is not a coordinator creates plain cells (no role and no prompt, such as an SSH host or a shell) without asking; cells with a role or a prompt need the user's confirmation and count against **Most agents at once** in **Settings > Agents**, one limit shared by all agents that are not coordinators. Such an agent never starts a coordinator: cells with the `coordinator` role (also from a preset) are refused, and so is `grids restore` of an archived grid with a coordinator; restoring another archived team asks like `create_grid`. Coordinators work as before. `close_grid` asks the user whenever a cell of the grid still runs: an agent, a shell or an SSH session.

**Same as the UI.** An action through MCP produces the same state as the same action clicked in the app: the same validation, normalization and limits. Errors come back as readable text the agent can act on (for example "Port must be 1-65535"). `open` actions show their result (they switch the main window to it), while `create_grid` still opens grids in the background. An identical call while the first one still runs, or a retry with the same arguments within 5 minutes after the client gave up, gets the first answer instead of running again; a call whose answer arrived is never replayed, so a second `push` or `commit` really runs. Long actions (`clone`, `installKey`, `test`, `query`, `publish`) report progress when the client asks for it and honour cancellation.

**Not included.** Claude accounts (adding, removing, switching, signing in) are left out on purpose. App settings, updates, alerts, the monitor and conversation history search are not available yet either. Agents edit project files with their own tools; through MCP they only open them.

### Settings

**Settings > Agents** has two switches and a list of functions:

- **unimux tools for agents** (on by default). Off: a cell without a role gets no MCP configuration, and cells with a role keep only their team tools. Running cells pick the change up on their next start (the Agents panel shows **Restart required**; nothing restarts automatically); calls from a no-role cell started before the switch was turned off are refused right away.
- **Ask before removing, pushing and writing to servers** (on by default). Off skips the confirmation dialogs described below, except the ones marked as always asked.
- **PostgreSQL functions that always ask for permission** (empty by default, `settings.agentSqlAskFunctions`). Your own functions whose call in a PostgreSQL `query` asks like a write, on top of the built-in list shown under the field (that list cannot be shortened or turned off). One name per line or comma separated, without the schema (`http_get`, not `net.http_get`: names are matched without their schema); `name*` covers every function starting with `name`. Case does not matter; an entry that is not a bare name is dropped (at most 200 entries of 63 characters). The list applies from the next call, without restarting the agent. No MCP tool changes settings, so an agent cannot shorten it.

### Safety

**Secrets never pass through MCP.** No action accepts or returns a password, passphrase, private key, one-time code, GitHub token or vault content. Results only say whether a password is saved (`hasPassword`). A call that carries such a field is refused and stores nothing. Revealing or exporting a private key and saving SSH or database passwords are not available through MCP. A public key is returned, because the agent may need to paste it into GitHub or onto a server.

**When a secret is needed** (a host's password or keyboard-interactive answer for `test` and `installKey`, an unknown host key, a key's passphrase, a database password for `test` and `query` when none is saved), unimux's main window shows its own dialog with the same questions as an SSH cell's card (the host key with its fingerprint, password, passphrase, keyboard-interactive), naming the agent that asks and, for SSH, the server with the address, port and user the login goes to. The user types the secret in that dialog; the "remember" option stores it in the same vaults as usual. The tool call waits for the answer and returns only the outcome to the agent. Without an answer within 5 minutes the question is cancelled. `open` actions ask in the cell's card or the database tab as before.

**Confirmation dialog.** Before an action that removes something, sends something out or writes to a server, the main window shows the agent (name and color), the action and its target in plain words, with **Allow** and **Deny**. No answer within 2 minutes counts as Deny. A denied call returns `{denied: true}`, so the agent can tell the user. The dialog works the same for Claude Code and Codex (it is not an MCP elicitation). It asks before:

- any removal (a project, a project folder, a host, a key, an identity, a database connection, a note, a snippet, a worktree) and forgetting a host key;
- `push` and `publish` (the dialog shows the folder and the branch; when the branch changes before it is sent, nothing is sent), `checkout` with local changes, `clone` and `init` into a non-empty folder;
- `close_grid` of a grid whose cells still run (agents, shells, SSH sessions), and team cells created or restored from History by an agent that is not a coordinator;
- overwriting a snippet, or saving one that is sent automatically (`autoSend`), by an agent that is not a coordinator (a new snippet is saved without a question, and every save is listed in Activity);
- always, even with the second switch off: a new, changed or deleted routine and a new workflow (they start agents later, without you), `installKey` (it writes to a server), a `query` that is not read-only (the dialog shows the statement or command itself; a Postgres query that calls a function acting outside the read, such as `pg_terminate_backend`, `dblink`, `pg_read_file` or a function that runs SQL from text such as `query_to_xml`, or a function from the **PostgreSQL functions that always ask for permission** list, asks too, also when a comment hides the name or the function is called as a field of a row (`t.f`, `(row).f`: PostgreSQL reads it as `f(t)`, so a name after a dot counts as a call, a table or column name included); text unimux cannot read for sure, such as `E'...'` with a backslash or an unclosed quote, asks as well), git in a folder unimux does not trust yet (granting trust), a host's startup command (`addHost` / `updateHost` with `startupCommand`, the command shown: it runs on the server at every connection), an `addHost` / `updateHost` that would send a saved SSH password to a new address or port or make the host sign in with another login that has one (an identity given or taken away, also by `removeIdentity`), moving an SSH host that tunnels a database connection with a saved password (the password would go through the new server), a database `update` that would send a saved password to another address, user, TLS setting or tunnel, and switching a database connection's read-only off. When unimux cannot read its password vault at that moment, it counts the password as saved and asks.

**Pause automation** also blocks every change through the unimux tools; reads keep working.

**Activity.** Every change through the unimux tools is recorded in the **Activity** list of the AI panel: which agent, what, on which target and the outcome (done, denied, failed).

**Long actions.** Codex gets `tool_timeout_sec=600` so a confirmation plus a `clone` or `push` fits in one call. If the client gives up anyway after the user allowed an action, the action still finishes: its outcome goes to Activity and, for a cell with a team role, as a message to its MCP inbox. A cell without a role has no inbox: it learns a late outcome by retrying the same call (the retry returns the first outcome, see below) and in Activity. Actions that cannot be safely repeated (`push`, `publish`, database writes, `installKey`) are never run twice by a retry: a retry within 5 minutes after the client gave up gets the first outcome, or a note that it is still running.

## Work with a team

The **AI** button opens agents, tasks, messages and activity. Tasks move through queued, in-progress, blocked, completed and cancelled states. Completed results can include a summary, changed files, branch, commit and tests. Messages have read acknowledgements. The app persists these records with its local state.

Tasks and messages always enter a durable MCP inbox. Agents use `read_inbox` to retrieve their open tasks and unread messages together (`closed: true` adds closed tasks); `acknowledge: true` also marks the returned messages as read. A message longer than 8000 characters is returned clipped with a marker and stays unread; fetch it whole with `full: true` (which acknowledges it). When idle, agents call `wait_for` instead of polling: it blocks up to `timeoutSec` (at most 600 s for Claude Code, 170 s for Codex and 45 s for other clients) and returns at once when an unread message or a startable task arrives that the agent has not been shown yet (items already returned by `read_inbox` or an earlier `wait_for` do not wake it again, so `read_inbox` followed by `wait_for` cannot spin; a blocked task counts as new once its prerequisites complete; a restart of the cell forgets what was shown). With `taskIds`, a coordinator waits until any (`all: true`: every) listed task is completed, blocked or cancelled, so it does not loop on `get_tasks`; a worker may only list its own tasks. Inbox delivery does not guarantee that a running model will wake up or begin work. Verified running Codex sessions can also receive content through `codex queue`, if their CLI supports it. Verification requires explicitly selecting a session from history; transcript timestamp matching alone is insufficient.

For Claude and unverified Codex sessions, use **Copy prompt** and paste into the terminal. A delivery failure does not delete the task; delivery can be retried. Cancelling a task changes its record but does not interrupt the model.

Each project holds up to 500 tasks and 500 messages. Finished tasks (completed or cancelled) and read messages older than 7 days are removed automatically, and when a project is full the oldest of them make room first. Open tasks, unread messages and completed tasks that an open task depends on always stay. Removing a project also removes its tasks, messages and activity. The **Tasks** and **Messages** tabs can remove one finished item or all of them (**Remove finished**, **Remove read**).

A startup prompt on a cell with a role becomes a tracked task with reporting instructions. Without a role, it stays ordinary prompt text. Agent-created grids run in the background without switching your active tab. Creating agents consumes model usage, so **Settings > Agents > AI team: coordinator** decides when a coordinator delegates: **On its own, when it pays off** (the default: a large task that splits into independent parts goes to a team the coordinator creates, small ones it does itself, and it always says what it delegated) or **Only when asked**, plus the most agents at once (4 by default). The rules reach the agent through its system instructions at launch.

**Pause automation** blocks new agent mutations and automatic delivery. Agents can still read inboxes and report results for existing tasks. You can still create a grid directly in the UI.

## Example: implement, hand off, review

Use an existing grid and enable roles for selected cells, or start a new grid from a team preset. Give the cells recognizable names and colors, and choose a CLI profile per cell. Model choices come from that profile's CLI flags, not from the MCP role.

Ask the coordinator to delegate a feature to a backend worker, a frontend worker and a reviewer. The backend worker reports a completed result with the API contract, changed files and tests, then messages the frontend worker. The frontend worker integrates the contract and reports its result. The reviewer receives a separate task referencing both results, checks the diff and tests, and messages the coordinator with any findings.

An example prompt for the coordinator:

> Add a Backend worker and a Reviewer to this grid. Give them distinct names and colors. Assign Backend the catalog validation change, and make Review depend on that task. Require changed files and test results in the completion report. Use the existing checkout, with separate file ownership. Do not create another grid.

For an existing backend change, create the review or frontend task in the current team instead of spawning another grid. Coordinators can use `create_grid` with `gridId` to expand an existing grid, or with `name` to open a new background team. It accepts per-cell names, colors, profiles, model identifiers and startup prompts. A whole team takes one `create_grid` call, with no `get_context`, `create_task` or `get_tasks` first: the default profiles are `claude` and `codex`, a cell with `count: N` is repeated N times (names get a number), and `after: [positions of earlier cells]` chains startup tasks (the cell needs `role` and `prompt`; only earlier cells may be referenced). The result carries `cellIds` and `tasks` (`{cellId: taskId}`) that go straight into `wait_for`. Example: three workers and a reviewer whose task waits for all of them: `cells: [{profileId: "codex", role: "worker", name: "Dev", count: 3, prompt: "..."}, {profileId: "claude", role: "worker", name: "Review", prompt: "...", after: [0, 1, 2]}]`. `update_grid` changes a grid's name (its color is only stored; the tab strip shows the project color); `update_agent` changes an agent's name/color/profile/model. Model identifiers must be supported by your installed CLI. Profile/model changes apply on launch; inspect `needsRestart` and `restartReason` in the result. A requested restart is attempted only when the runtime can do it safely.

Keep the handoff in the task result so another agent can continue without reconstructing the terminal conversation. In a shared checkout, agree on file ownership; use worktrees if the work should happen on independent branches.

Coordinators can close another finished grid with `close_grid({ "gridId": "..." })`. This stops its agents and archives the grid in History, preserving its conversations and worktrees. If unfinished tasks remain, closing requires `cancelTasks: true`; those tasks are cancelled. A coordinator cannot close its own grid through MCP.

## Task dependencies

Create prerequisite tasks first, then pass their IDs in `dependsOn` when creating downstream work. For example, the frontend task depends on the backend task, and the review task depends on both implementation tasks:

```json
{
  "cellId": "frontend-cell-id",
  "title": "Connect the catalog UI",
  "prompt": "Use the API contract from the backend task result. Report files and tests.",
  "dependsOn": ["backend-task-id"]
}
```

`get_tasks` returns `ready` and `blockedBy`; `get_tasks({ "readyOnly": true })` lists queued work whose prerequisites are all completed. A task cannot be claimed `in_progress` while prerequisites remain unfinished. A cancelled or blocked prerequisite does not count as completed. Dependencies govern readiness and delivery, not whether a model wakes up automatically. Use messages for clarification and task results for the durable handoff.

The worker should call `get_context` first, mark its assigned task `in_progress` before editing, and report `completed` with a summary and evidence. If it cannot proceed, it should report `blocked` with a reason. Workers call `read_inbox` when starting or finishing work and use `wait_for` while idle, rather than polling; `acknowledge: true` batches acknowledgements of the messages returned.

## Tool reference

| Tools | Purpose | Who |
| --- | --- | --- |
| `get_context`, `help` | Cell identity and inbox counts; longer guidance on demand (also a topic per unimux tool group) | every agent with MCP |
| `projects`, `grids`, `ssh`, `databases`, `git`, `notes`, `files` | unimux tools: projects, grids, SSH, databases, git, notes, opening files (see [unimux tools for agents](#unimux-tools-for-agents)) | every agent while the switch is on |
| `snippets` | `action`: `list`, `get`, `save`, `remove` - prompt library and presets; `apply` assigns a tracked task (coordinator only) | every agent with MCP |
| `list_agents` | Compact agent list (`verbose` adds details) | worker, coordinator |
| `read_inbox`, `wait_for` | Open tasks and unread messages together; bounded waiting instead of polling | worker, coordinator |
| `update_task`, `send_message` | Report a task result; message an agent | worker, coordinator |
| `update_agent` | Name and color (own; workers), profile, model, restart and other agents (coordinator only) | worker, coordinator |
| `create_task`, `get_tasks`, `deliver` | Assign tasks, project task view (paged with `next`), retry delivery | coordinator |
| `create_grid`, `update_grid`, `close_grid` | Background teams (`gridId` appends cells), grid name (color stored only), archive; optional `projectId` | coordinator; every agent while the switch is on (a team from an agent that is not a coordinator needs the user's confirmation and never has a coordinator) |
| `save_preset` | Presets | coordinator |

The tool list depends on the role: a worker receives neither the coordinator tools (`create_task`, `get_tasks`, `deliver`, `save_preset`, and with the switch off also `create_grid`, `update_grid`, `close_grid`) nor their schemas, and its `update_agent` offers only name and color. An agent without a role gets no team tools and no delegation instructions. Coordinators see all of them. The previous one-tool-per-operation names (`list_library`, `get_snippet`, `save_snippet`, `apply_snippet`, `add_agents`, `get_messages`, `acknowledge_message`, `deliver_task`, `deliver_message`) are never listed but stay callable with their original inputs and full output records, as do the coordinator tools for a worker (the service then enforces the role). Unlisted names cost no tokens. Permissions are enforced by the service, not by the tool list; only a coordinator may change profile, model or restart an agent, including its own.

Results are compact: creating a task or message returns only `id` and delivery state, `update_task` returns `id` and status, long texts end with a `...[truncated N chars; full:true for all]` marker, and lists page with `next`. A reply is a single JSON text block without `structuredContent`, so a client never counts it twice.

## Token cost

Every MCP-enabled agent pays for the tool definitions and instructions in every conversation; with **unimux tools for agents** on, that is every Claude Code and Codex cell. The unimux tools are grouped (one tool with an `action` field per group), and an agent without a role gets no team tools or delegation instructions. Estimate (characters / 3.6): coordinator about 2200 tokens (was 4425), worker about 1190 (was 4425). Measure it and the latencies with `node scripts/mcp-bench.mjs`.

Team tools are scoped to the agent's own project; the unimux tools cover all projects (see above). Workers see their own tasks and inbox; coordinators see project tasks. Agents can read global snippets, but write snippets in their project. Only the user changes roles or pauses automation.

The Streamable HTTP server listens on `127.0.0.1` on a random port. Each cell receives its own token, invalidated when the cell ends, restarts or loses its role; revoking a token also aborts that token's requests in flight (a waiting `wait_for` ends with "Agent connection has expired."). Foreign Host and Origin headers are rejected (DNS-rebinding protection). Requests are limited per token by a monotonic-clock token bucket (burst 120, 60 per second, then 429 with Retry-After) and by simultaneous requests (8 per token, 256 in total, also 429; rejected requests do not spend rate budget). Bodies are limited to 256 KB. Tokens are not placed in process arguments or persisted app state. Claude gets its token only in the cell's private `--mcp-config` file (`mcp/<cell>.json` in the app's data folder, written atomically, 0600 in a 0700 folder on macOS and Linux, under the user profile on Windows), not in its environment, so the processes the agent starts (shell tools, scripts, dev servers, npm packages) do not inherit it. The file stays while the cell's process runs (Claude may read it again on a reconnect) and goes together with the token: when the process exits or is stopped, when a start fails, on a start without MCP or as Codex, and when the cell is removed; leftovers are pruned at the next app start. With a data folder set through `MC_DATA_DIR` (development and tests only) the file is protected by that folder's permissions. Codex can take an HTTP server token only from an environment variable (`bearer_token_env_var`) or from `http_headers` in its config, which would put the token into the command typed into the cell's shell and its history, so Codex cells still get `UNIMUX_MCP_TOKEN`; Codex's default `shell_environment_policy` leaves variables with `TOKEN` in their name out of the commands it runs, unless the user changed it in their config. A process of the same user that deliberately reads the app's files can still find the token; the protection is against accidental inheritance. Cells started by 0.9.3 keep their environment token until they are restarted. Inboxes hold 500 tasks and 500 messages per project (with automatic removal of finished ones, see above). A result longer than 60,000 characters comes back as valid JSON `{truncated, hint, partial}`. A retry of a `create_grid`, `add_agents` or `close_grid` call by the same agent (same arguments) while the first is still running, or after its client gave up before the answer (within 5 minutes), gets the first answer instead of creating a second team; a call whose answer arrived is never replayed; a `create_grid` whose client disconnects while worktrees are being created removes those worktrees and keeps nothing.

## Claude Code and Codex

Claude gets `--mcp-config` with a per-cell file (`type: http`, literal header `Authorization: Bearer <cell token>`); Codex gets `-c mcp_servers.unimux.url=...`, `bearer_token_env_var="UNIMUX_MCP_TOKEN"` and `tool_timeout_sec=600` (the default 60 s is too short for a `create_grid` with many worktrees or an action the user confirms first). Both connect to the local server and see the same tools. The schemas are flat (no `$ref`, `anyOf` or `null` types) because Codex passes them to the model unchanged.

Only Codex honours the tool hints, and it asks the user before a call unless the tool is `readOnlyHint`, or both `destructiveHint` and `openWorldHint` are false (Claude Code asks according to its own permission rules). The hints are:

| Hints | Tools |
| --- | --- |
| read-only, never asks | `get_context`, `list_agents`, `wait_for`, `get_tasks`, `help` |
| quiet write (own work only) | `read_inbox` (acknowledging), `update_task` for workers, `update_grid` (also the variant every agent gets while the switch is on), `save_preset` |
| quiet in Codex, asked by unimux (`readOnlyHint`, `destructiveHint` and `openWorldHint` all false) | `projects`, `grids`, `ssh`, `databases`, `git`, `notes`, `files`, and `snippets` of workers and agents without a role: the actions that remove, push or write to servers, and overwriting or auto-sending a snippet, ask in unimux's own Allow/Deny dialog (a hint covers the whole tool, so Codex does not ask a second time) |
| asks (`openWorldHint: true`) | `send_message`, `create_task`, `deliver` (reach other agents' sessions), `snippets` of coordinators (a saved snippet can be auto-sent; `list` and `get` ask too because a hint covers the whole tool), `update_agent` (name, color; for coordinators also profile, model, restart), `create_grid` (starts agents and spends model usage; also the variant every agent gets while the switch is on) |
| asks (`destructiveHint: true`) | `close_grid` (also the variant every agent gets while the switch is on), and `update_task` for coordinators (it can cancel other cells' tasks) |

A user who trusts the team can pre-approve tools in Codex with `default_tools_approval_mode` or `tools.<name>.approval_mode` under `[mcp_servers.unimux]`.

You can check the connection without a model: `npm run test:mcp` (`scripts/verify-mcp-cli.mjs`, after `npm run build:check`) starts the check build's MCP server on scratch data, connects the installed `claude` and `codex` CLIs to it with a temporary `CLAUDE_CONFIG_DIR` / `CODEX_HOME` and the per-cell configuration unimux writes, and runs them against a local mock of the model API. A CLI that is not installed is skipped.

Claude Code 2.1.x defers MCP tools behind its ToolSearch: the model first sees only the tool names (`mcp__unimux__read_inbox`, ...) and the server instructions, and loads the schemas when it needs them.

**Questions to the user (elicitations).** A client that declares the elicitation capability (Claude Code does) gets an MCP session; a tool call can then ask the user through the agent's own window instead of failing:

- `close_grid` on a grid with unfinished tasks asks whether to cancel them and close the grid (without the question it needs `cancelTasks: true`).
- `send_message`, `create_task`, `snippets` `apply` and `update_agent` accept an exact agent name instead of a cell ID; when several agents share the name, the user picks one.

A declined or unanswered question (2 minutes; `claude -p` always declines) ends the call with an error and changes nothing. Clients without elicitation keep the stateless connection and the previous answers.

**MCP tasks.** `wait_for` is task-capable (`execution.taskSupport: "optional"`, MCP 2025-11-25): a client with task support can run it as a task it polls (`tasks/get`, `tasks/result`, `tasks/cancel`) and wait up to 3600 s. A task belongs to the cell's token (other cells never see it) and ends when the cell restarts. Claude Code 2.1.310 and Codex 0.162 do not create tasks yet, so they keep the plain call.

## Migration from 0.6.7

Intended changes for clients that called the old tools by name:

- Replies are one JSON text block; `structuredContent` (`{ "result": ... }`) is gone.
- Listed tools return compact shapes: `get_context` (`cellId`, `name`, `role`, `project`, `inbox` counts; profiles only with `profiles: true`), `list_agents` (`{ agents, grids }` instead of an array; details with `verbose`), `read_inbox` (open tasks only unless `closed: true`, no `hasMoreTasks`/`hasMoreMessages` but `more`, no `createdAt`/`projectId`; `acknowledgedMessageIds` is kept), `get_tasks` (coordinators: `{ tasks, next }` rows without prompts unless `verbose`), `create_task`, `send_message`, `update_task`, `update_agent`, `create_grid`, `close_grid`, `update_grid`, `save_preset`, `snippets` (compact acknowledgements instead of the stored record).
- `read_inbox` accepts the old inputs (`limit` up to 100, `offset`, `openOnly`); `get_tasks` accepts `limit` up to 100; the default page is 20 and 25 instead of 50.
- `read_inbox` with `acknowledge: true` leaves clipped long messages unread.
- A worker can no longer change its own profile, model or restart; `wait_for` is limited to a worker's own tasks.
- Unlisted names (`list_library`, `get_snippet`, `save_snippet`, `apply_snippet`, `add_agents`, `get_messages`, `acknowledge_message`, `deliver_task`, `deliver_message`, and coordinator tools called by workers) keep their previous inputs and outputs.

## Verify the integration

```sh
npm run typecheck
npm test
npm run test:automation
```

`npm run test:automation` builds the check build and runs `scripts/smoke-automation.mjs` on temporary data with stub agent executables, without model calls. It exercises the actual MCP connection, forms, tasks, results, messages, pause controls and persistence. It requires Node.js 22 or newer and a desktop session (the window stays off screen). For README captures with real shell output, see [screenshots](screenshots/README.md).

[Polski](MCP.md) · [README](../README.md)
